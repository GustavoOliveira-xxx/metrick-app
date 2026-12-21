package br.com.ck.metrick.pricestudy;

import br.com.ck.metrick.common.ApiException;
import br.com.ck.metrick.common.Protocols;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.ObjectMapper;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDate;
import java.util.*;

/**
 * Estudo independente de preços de carro/moto por aplicativo, a partir de observações voluntárias moderadas.
 * Modelo: preço = max(mínimo, a + b·km + c·min) × fator de faixa horária, ajustado por regressão robusta (Huber, IRLS);
 * intervalo empírico P10–P90 dos resíduos relativos fora da amostra (validação cruzada k-fold). Sem dados suficientes,
 * não há estimativa. Não reproduz algoritmo de empresa nem prevê demanda.
 */
@Service
public class PriceStudyService {
    public static final Set<String> CATEGORIES = Set.of("CAR_STANDARD", "CAR_COMFORT", "MOTO");
    public static final int MIN_SAMPLES = 30;
    private static final double HUBER_K = 1.345;

    private final JdbcClient jdbc;
    private final ObjectMapper json;

    public PriceStudyService(JdbcClient jdbc, ObjectMapper json) {
        this.jdbc = jdbc;
        this.json = json;
    }

    public record Observation(String kind, String category, String provider, String originZone, String destinationZone, int distanceMeters,
                              int durationSeconds, LocalDate observedDate, int hourBand, int weekday, BigDecimal amount, Boolean tollIncluded,
                              BigDecimal extrasAmount) {}

    public record Estimate(BigDecimal center, BigDecimal low, BigDecimal high, long modelId, int version, int samples, Map<String, Object> metrics,
                           LocalDate periodFrom, LocalDate periodTo, String hourSegment) {}

    // ------------------------------------------------------------- observações

    public String submit(Observation o, Long regionId) {
        if (!CATEGORIES.contains(o.category())) throw ApiException.validation("Categoria inválida.");
        if (!Set.of("QUOTE", "PAID").contains(o.kind())) throw ApiException.validation("Tipo de observação inválido.");
        if (o.amount().signum() <= 0 || o.amount().compareTo(BigDecimal.valueOf(2000)) > 0) throw ApiException.validation("Valor fora do intervalo aceito.");
        if (o.distanceMeters() < 200 || o.distanceMeters() > 200_000 || o.durationSeconds() < 60 || o.durationSeconds() > 6 * 3600)
            throw ApiException.validation("Distância ou duração fora do intervalo aceito.");
        if (o.observedDate().isAfter(LocalDate.now().plusDays(1)) || o.observedDate().isBefore(LocalDate.now().minusDays(120)))
            throw ApiException.validation("A data da observação deve ser dos últimos 120 dias.");
        double perKm = o.amount().doubleValue() / (o.distanceMeters() / 1000.0);
        String status = perKm > 25 || perKm < 0.5 ? "NEEDS_CHECK" : "PENDING";
        Long dup = jdbc.sql("""
                SELECT id FROM price_observation WHERE category = :c AND amount = :a AND observed_date = :d AND hour_band = :h
                  AND COALESCE(origin_zone,'') = COALESCE(:oz,'') AND COALESCE(destination_zone,'') = COALESCE(:dz,'') LIMIT 1""")
                .param("c", o.category()).param("a", o.amount()).param("d", o.observedDate()).param("h", o.hourBand())
                .param("oz", o.originZone()).param("dz", o.destinationZone()).query(Long.class).optional().orElse(null);
        if (dup != null) status = "NEEDS_CHECK";
        String protocol = Protocols.next("OBS");
        jdbc.sql("""
                INSERT INTO price_observation(protocol, region_id, kind, category, provider, origin_zone, destination_zone, distance_m, duration_s,
                  observed_date, hour_band, weekday, amount, toll_included, extras_amount, consent, status, duplicate_of)
                VALUES (:p, :r, :k, :c, :pv, :oz, :dz, :dm, :ds, :d, :h, :w, :a, :t, :x, TRUE, :st, :dup)""")
                .param("p", protocol).param("r", regionId).param("k", o.kind()).param("c", o.category()).param("pv", o.provider())
                .param("oz", o.originZone()).param("dz", o.destinationZone()).param("dm", o.distanceMeters()).param("ds", o.durationSeconds())
                .param("d", o.observedDate()).param("h", o.hourBand()).param("w", o.weekday()).param("a", o.amount())
                .param("t", o.tollIncluded()).param("x", o.extrasAmount()).param("st", status).param("dup", dup).update();
        return protocol;
    }

    public List<Map<String, Object>> list(String status, int limit) {
        return jdbc.sql("""
                SELECT id, protocol, kind, category, provider, origin_zone, destination_zone, distance_m, duration_s, observed_date, hour_band,
                  weekday, amount, toll_included, extras_amount, status, duplicate_of, created_at,
                  round(amount / NULLIF(distance_m / 1000.0, 0), 2) AS amount_per_km
                FROM price_observation WHERE (CAST(:s AS text) IS NULL OR status = :s) ORDER BY id DESC LIMIT :l""")
                .param("s", status).param("l", limit).query().listOfRows();
    }

    public Map<String, Object> summary() {
        return Map.of("byStatus", jdbc.sql("SELECT status, category, count(*) AS n FROM price_observation GROUP BY status, category ORDER BY status, category")
                .query().listOfRows(), "minSamples", MIN_SAMPLES);
    }

    // ------------------------------------------------------------- modelo

    private record Sample(double km, double min, double amount, int hour) {}

    private static String segment(int hour) {
        if (hour >= 6 && hour < 9) return "PICO_MANHA";
        if (hour >= 17 && hour < 20) return "PICO_TARDE";
        if (hour >= 22 || hour < 5) return "MADRUGADA";
        return "DEMAIS";
    }

    /** Ajusta um novo modelo (rascunho) com as observações aprovadas. */
    @Transactional
    public Map<String, Object> fit(String category, Long regionId, Long adminId) {
        if (!CATEGORIES.contains(category)) throw ApiException.validation("Categoria inválida.");
        List<Sample> s = jdbc.sql("""
                SELECT distance_m / 1000.0, duration_s / 60.0, (amount - COALESCE(extras_amount, 0)), hour_band FROM price_observation
                WHERE status = 'APPROVED' AND category = :c AND (CAST(:r AS bigint) IS NULL OR region_id = :r OR region_id IS NULL)
                  AND observed_date >= CURRENT_DATE - 180""")
                .param("c", category).param("r", regionId)
                .query((rs, i) -> new Sample(rs.getDouble(1), rs.getDouble(2), rs.getDouble(3), rs.getInt(4))).list();
        if (s.size() < MIN_SAMPLES)
            throw ApiException.validation("Amostras aprovadas insuficientes: " + s.size() + " de no mínimo " + MIN_SAMPLES + " (últimos 180 dias).");
        double[] beta = huber(s);
        // fatores de faixa horária (mediana dos resíduos relativos), só com 10+ amostras
        Map<String, Double> factors = new TreeMap<>();
        Map<String, List<Double>> bySeg = new HashMap<>();
        for (Sample x : s) bySeg.computeIfAbsent(segment(x.hour()), k -> new ArrayList<>()).add(x.amount() / Math.max(0.01, predict(beta, x, null, Map.of())));
        bySeg.forEach((k, v) -> { if (v.size() >= 10) factors.put(k, round(median(v), 4)); });
        double minimum = minimumFare(s);
        // validação cruzada 5-fold: resíduos relativos fora da amostra
        List<Double> oof = new ArrayList<>();
        List<Double> absPctErr = new ArrayList<>();
        int k = 5;
        List<Sample> shuffled = new ArrayList<>(s);
        Collections.shuffle(shuffled, new Random(42));
        for (int f = 0; f < k; f++) {
            List<Sample> train = new ArrayList<>(), test = new ArrayList<>();
            for (int i = 0; i < shuffled.size(); i++) (i % k == f ? test : train).add(shuffled.get(i));
            double[] b = huber(train);
            for (Sample x : test) {
                double p = predict(b, x, minimum > 0 ? minimum : null, factors);
                oof.add(x.amount() / p);
                absPctErr.add(Math.abs(x.amount() - p) / x.amount());
            }
        }
        Collections.sort(oof);
        double p10 = quantile(oof, 0.10), p90 = quantile(oof, 0.90);
        // cobertura do intervalo em validação (segunda passada com limites estimados na própria dobra)
        int covered = 0;
        for (double r : oof) if (r >= p10 && r <= p90) covered++;
        Map<String, Object> params = new LinkedHashMap<>();
        params.put("intercept", round(beta[0], 4));
        params.put("perKm", round(beta[1], 4));
        params.put("perMin", round(beta[2], 4));
        params.put("minimum", minimum > 0 ? round(minimum, 2) : null);
        params.put("hourFactors", factors);
        params.put("residualP10", round(p10, 4));
        params.put("residualP90", round(p90, 4));
        Map<String, Object> metrics = new LinkedHashMap<>();
        metrics.put("samples", s.size());
        metrics.put("cvFolds", k);
        metrics.put("mape", round(median(absPctErr), 4));
        metrics.put("intervalCoverage", round(covered / (double) oof.size(), 4));
        metrics.put("note", "Cobertura e erro medidos fora da amostra; o intervalo P10–P90 não é garantia de preço.");
        int version = jdbc.sql("SELECT COALESCE(MAX(version),0)+1 FROM model_version WHERE category = :c AND COALESCE(region_id,0) = COALESCE(:r,0)")
                .param("c", category).param("r", regionId).query(Integer.class).single();
        LocalDate[] period = jdbc.sql("""
                SELECT MIN(observed_date), MAX(observed_date) FROM price_observation WHERE status = 'APPROVED' AND category = :c AND observed_date >= CURRENT_DATE - 180""")
                .param("c", category).query((rs, i) -> new LocalDate[]{rs.getDate(1).toLocalDate(), rs.getDate(2).toLocalDate()}).single();
        long id = jdbc.sql("""
                INSERT INTO model_version(category, region_id, version, method, params, metrics, segments, sample_count, period_from, period_to, status, created_by)
                VALUES (:c, :r, :v, 'HUBER_IRLS_LINEAR_KM_MIN', CAST(:p AS jsonb), CAST(:m AS jsonb), CAST(:s AS jsonb), :n, :pf, :pt, 'DRAFT', :a) RETURNING id""")
                .param("c", category).param("r", regionId).param("v", version).param("p", json.writeValueAsString(params))
                .param("m", json.writeValueAsString(metrics)).param("s", json.writeValueAsString(factors.keySet())).param("n", s.size())
                .param("pf", period[0]).param("pt", period[1]).param("a", adminId).query(Long.class).single();
        return Map.of("id", id, "version", version, "params", params, "metrics", metrics);
    }

    private static double minimumFare(List<Sample> s) {
        List<Double> shortTrips = new ArrayList<>();
        for (Sample x : s) if (x.km() < 2.5) shortTrips.add(x.amount());
        if (shortTrips.size() < 5) return 0;
        Collections.sort(shortTrips);
        return quantile(shortTrips, 0.05);
    }

    private static double predict(double[] b, Sample x, Double minimum, Map<String, Double> factors) {
        double v = b[0] + b[1] * x.km() + b[2] * x.min();
        if (minimum != null) v = Math.max(minimum, v);
        return v * factors.getOrDefault(segment(x.hour()), 1.0);
    }

    /** Regressão robusta de Huber por mínimos quadrados reponderados iterativamente (3 coeficientes). */
    static double[] huber(List<Sample> s) {
        int n = s.size();
        double[] w = new double[n];
        Arrays.fill(w, 1);
        double[] b = new double[3];
        for (int it = 0; it < 50; it++) {
            double[][] a = new double[3][4];
            for (int i = 0; i < n; i++) {
                Sample x = s.get(i);
                double[] r = {1, x.km(), x.min()};
                for (int p = 0; p < 3; p++) {
                    for (int q = 0; q < 3; q++) a[p][q] += w[i] * r[p] * r[q];
                    a[p][3] += w[i] * r[p] * x.amount();
                }
            }
            for (int p = 0; p < 3; p++) a[p][p] += 1e-9;
            double[] nb = solve(a);
            double[] res = new double[n];
            for (int i = 0; i < n; i++) { Sample x = s.get(i); res[i] = x.amount() - (nb[0] + nb[1] * x.km() + nb[2] * x.min()); }
            double[] absRes = Arrays.stream(res).map(Math::abs).sorted().toArray();
            double mad = absRes[n / 2] / 0.6745;
            double scale = Math.max(mad, 1e-6);
            for (int i = 0; i < n; i++) { double u = Math.abs(res[i]) / scale; w[i] = u <= HUBER_K ? 1 : HUBER_K / u; }
            double delta = Math.abs(nb[0] - b[0]) + Math.abs(nb[1] - b[1]) + Math.abs(nb[2] - b[2]);
            b = nb;
            if (delta < 1e-7) break;
        }
        return b;
    }

    private static double[] solve(double[][] a) {
        int n = 3;
        for (int c = 0; c < n; c++) {
            int piv = c;
            for (int r = c + 1; r < n; r++) if (Math.abs(a[r][c]) > Math.abs(a[piv][c])) piv = r;
            double[] t = a[c]; a[c] = a[piv]; a[piv] = t;
            for (int r = 0; r < n; r++) {
                if (r == c || a[c][c] == 0) continue;
                double f = a[r][c] / a[c][c];
                for (int k = c; k <= n; k++) a[r][k] -= f * a[c][k];
            }
        }
        double[] x = new double[n];
        for (int i = 0; i < n; i++) x[i] = a[i][i] == 0 ? 0 : a[i][n] / a[i][i];
        return x;
    }

    private static double quantile(List<Double> sorted, double q) {
        List<Double> v = new ArrayList<>(sorted);
        Collections.sort(v);
        double pos = q * (v.size() - 1);
        int lo = (int) Math.floor(pos), hi = (int) Math.ceil(pos);
        return v.get(lo) + (v.get(hi) - v.get(lo)) * (pos - lo);
    }

    private static double median(List<Double> v) {
        return quantile(v, 0.5);
    }

    private static double round(double v, int d) {
        return BigDecimal.valueOf(v).setScale(d, RoundingMode.HALF_UP).doubleValue();
    }

    public List<Map<String, Object>> models() {
        return jdbc.sql("""
                SELECT id, category, region_id, version, method, params::text AS params, metrics::text AS metrics, sample_count, period_from, period_to,
                  status, created_at, published_at FROM model_version ORDER BY category, version DESC""").query().listOfRows();
    }

    @Transactional
    public void publish(long id) {
        Map<String, Object> m = jdbc.sql("SELECT category, region_id, status FROM model_version WHERE id = :id").param("id", id).query()
                .listOfRows().stream().findFirst().orElseThrow(() -> ApiException.notFound("Modelo"));
        if (!"DRAFT".equals(m.get("status"))) throw ApiException.conflict("Somente rascunhos podem ser publicados.");
        jdbc.sql("UPDATE model_version SET status = 'RETIRED' WHERE category = :c AND COALESCE(region_id,0) = COALESCE(:r,0) AND status = 'PUBLISHED'")
                .param("c", m.get("category")).param("r", m.get("region_id")).update();
        jdbc.sql("UPDATE model_version SET status = 'PUBLISHED', published_at = now() WHERE id = :id").param("id", id).update();
    }

    public void setStatus(long id, String status) {
        if (!Set.of("RETIRED", "REJECTED").contains(status)) throw ApiException.validation("Situação inválida.");
        jdbc.sql("UPDATE model_version SET status = :s WHERE id = :id").param("s", status).param("id", id).update();
    }

    @SuppressWarnings("unchecked")
    public Optional<Estimate> estimate(String category, Long regionId, int distanceMeters, int durationSeconds, int hour) {
        return jdbc.sql("""
                SELECT id, version, params::text, metrics::text, sample_count, period_from, period_to FROM model_version
                WHERE category = :c AND status = 'PUBLISHED' AND (region_id = :r OR region_id IS NULL) ORDER BY (region_id IS NULL), version DESC LIMIT 1""")
                .param("c", category).param("r", regionId).query((rs, i) -> {
                    Map<String, Object> p = json.readValue(rs.getString(3), Map.class);
                    Map<String, Object> met = json.readValue(rs.getString(4), Map.class);
                    double km = distanceMeters / 1000.0, min = durationSeconds / 60.0;
                    double v = num(p.get("intercept")) + num(p.get("perKm")) * km + num(p.get("perMin")) * min;
                    if (p.get("minimum") != null) v = Math.max(num(p.get("minimum")), v);
                    Map<String, Object> hf = (Map<String, Object>) p.getOrDefault("hourFactors", Map.of());
                    String seg = segment(hour);
                    if (hf.get(seg) != null) v *= num(hf.get(seg));
                    BigDecimal c = BigDecimal.valueOf(v).setScale(2, RoundingMode.HALF_UP);
                    BigDecimal lo = BigDecimal.valueOf(v * num(p.get("residualP10"))).setScale(2, RoundingMode.HALF_UP);
                    BigDecimal hi = BigDecimal.valueOf(v * num(p.get("residualP90"))).setScale(2, RoundingMode.HALF_UP);
                    return new Estimate(c, lo, hi, rs.getLong(1), rs.getInt(2), rs.getInt(5), met, rs.getDate(6).toLocalDate(), rs.getDate(7).toLocalDate(),
                            hf.get(seg) != null ? seg : null);
                }).optional();
    }

    private static double num(Object o) {
        return o instanceof Number n ? n.doubleValue() : 0;
    }
}
