package br.com.ck.metrick.catalog;

import br.com.ck.metrick.common.ApiException;
import br.com.ck.metrick.common.ClientKeys;
import br.com.ck.metrick.walk.WalkGraph;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.*;

/**
 * Importação versionada de conjuntos de dados não GTFS. Fluxo uniforme: importar (validar e guardar o arquivo
 * como versão) → revisar avisos/erros → ativar (materializar nas tabelas de consulta). Reimportar o mesmo arquivo
 * é idempotente (checksum).
 */
@Service
public class ImportService {
    public static final Set<String> KINDS = Set.of("TERRITORY", "LAYER", "WALK_GRAPH", "FARE_TABLE", "FUEL_PRICES");

    /** Metadados das camadas temáticas derivadas do OpenStreetMap. */
    public static final Map<String, String[]> LAYER_META = Map.of(
            "escolas", new String[]{"Escolas", "EQUIPMENT", "Escolas e instituições de ensino mapeadas no OpenStreetMap."},
            "saude", new String[]{"Saúde", "EQUIPMENT", "Hospitais, clínicas, UBS e consultórios mapeados no OpenStreetMap."},
            "ciclovias", new String[]{"Ciclovias e ciclofaixas", "MOBILITY", "Infraestrutura cicloviária mapeada no OpenStreetMap."},
            "estacoes", new String[]{"Estações de metrô e trem", "MOBILITY", "Estações ferroviárias e de metrô mapeadas no OpenStreetMap."},
            "terminais", new String[]{"Terminais de ônibus", "MOBILITY", "Terminais rodoviários urbanos mapeados no OpenStreetMap."},
            "bicicletas", new String[]{"Bicicletas compartilhadas", "MOBILITY", "Estações de bicicletas compartilhadas mapeadas no OpenStreetMap."},
            "trilhos", new String[]{"Linhas de metrô e trem", "MOBILITY", "Traçado das linhas ferroviárias e de metrô no OpenStreetMap."});

    private final JdbcClient jdbc;
    private final JdbcTemplate tpl;
    private final DatasetService datasets;
    private final ObjectMapper json;
    private final TransactionTemplate tx;

    public ImportService(JdbcClient jdbc, JdbcTemplate tpl, DatasetService datasets, ObjectMapper json, TransactionTemplate tx) {
        this.jdbc = jdbc;
        this.tpl = tpl;
        this.datasets = datasets;
        this.json = json;
        this.tx = tx;
    }

    public record Outcome(long datasetVersionId, boolean duplicate, String status, Map<String, Object> stats, List<String> warnings,
                          List<String> errors) {}

    public record Request(String kind, String sourceCode, String subject, Long regionId, String label, byte[] data, String sourceUrl,
                          OffsetDateTime collectedAt, Map<String, Object> meta, Long adminId) {}

    public Outcome importData(Request r) {
        if (!KINDS.contains(r.kind())) throw ApiException.validation("Tipo de conjunto de dados não suportado: " + r.kind());
        if (r.data() == null || r.data().length == 0) throw ApiException.validation("Arquivo vazio.");
        String subject = r.subject() == null ? "" : r.subject().trim();
        String checksum = ClientKeys.sha256(r.data());
        Optional<Long> dup = datasets.findByChecksum(r.sourceCode(), r.kind(), subject, checksum, r.regionId());
        if (dup.isPresent()) {
            return new Outcome(dup.get(), true, "DUPLICATE", Map.of(), List.of("Arquivo idêntico já importado (mesmo checksum)."), List.of());
        }
        List<String> warnings = new ArrayList<>(), errors = new ArrayList<>();
        Map<String, Object> stats = new LinkedHashMap<>();
        Map<String, Object> coverage = new LinkedHashMap<>(r.meta() == null ? Map.of() : r.meta());
        LocalDate[] validity = new LocalDate[2];
        try {
            switch (r.kind()) {
                case "TERRITORY" -> validateTerritory(subject, r.data(), stats, warnings, errors);
                case "LAYER" -> validateLayer(subject, r.data(), stats, coverage, warnings, errors);
                case "WALK_GRAPH" -> {
                    WalkGraph g = WalkGraph.read(r.data());
                    stats.put("nodes", g.nodeCount());
                    stats.put("edges", g.edgeCount());
                }
                case "FARE_TABLE" -> validateFares(r.data(), stats, warnings, errors, validity);
                case "FUEL_PRICES" -> validateFuel(r.data(), stats, warnings, errors, validity);
                default -> errors.add("Tipo não suportado.");
            }
        } catch (Exception e) {
            errors.add("Arquivo inválido: " + Objects.requireNonNullElse(e.getMessage(), e.getClass().getSimpleName()));
        }
        String label = r.label() != null && !r.label().isBlank() ? r.label()
                : r.kind() + (subject.isEmpty() ? "" : " " + subject) + " " + LocalDate.now();
        long id = datasets.create(new DatasetService.NewVersion(r.sourceCode(), r.regionId(), r.kind(), label, checksum, r.collectedAt(),
                validity[0], validity[1], r.sourceUrl(), coverage, stats, warnings, errors, r.data(), r.adminId(), subject));
        return new Outcome(id, false, errors.isEmpty() ? "VALIDATED" : "REJECTED", stats, warnings, errors);
    }

    /** Ativa e materializa, numa única transação. Recarregamentos em memória ficam a cargo do chamador. */
    public String activate(long id) {
        Map<String, Object> row = jdbc.sql("SELECT kind, subject, region_id, status, coverage::text AS coverage FROM dataset_version WHERE id = :id")
                .param("id", id).query().listOfRows().stream().findFirst().orElseThrow(() -> ApiException.notFound("Versão de dados"));
        String kind = (String) row.get("kind");
        if ("GTFS".equals(kind)) throw ApiException.validation("Use a ativação de GTFS.");
        tx.executeWithoutResult(s -> {
            datasets.activate(id);
            byte[] data = datasets.payload(id);
            Long regionId = row.get("region_id") == null ? null : ((Number) row.get("region_id")).longValue();
            switch (kind) {
                case "TERRITORY" -> materializeTerritory(id, (String) row.get("subject"), data);
                case "LAYER" -> materializeLayer(id, regionId, (String) row.get("subject"), data, read((String) row.get("coverage")));
                case "FARE_TABLE" -> materializeFares(id, regionId, data);
                case "FUEL_PRICES" -> materializeFuel(id, data);
                default -> { }
            }
        });
        return kind;
    }

    // ---------------------------------------------------------------- Territórios

    private void validateTerritory(String subject, byte[] data, Map<String, Object> stats, List<String> warnings, List<String> errors) {
        if (!Set.of("MUNICIPALITY", "CENSUS_SECTOR").contains(subject)) {
            errors.add("Informe o recorte: MUNICIPALITY ou CENSUS_SECTOR.");
            return;
        }
        JsonNode fc = json.readTree(data);
        int n = 0, noPop = 0;
        long pop = 0;
        for (JsonNode f : features(fc)) {
            String type = f.path("geometry").path("type").asString("");
            if (!type.equals("Polygon") && !type.equals("MultiPolygon")) { errors.add("Geometria não poligonal na feição " + n); break; }
            String code = territoryCode(f.path("properties"));
            if (code == null || code.isBlank()) { errors.add("Feição sem código IBGE na posição " + n); break; }
            Integer p = intOrNull(f.path("properties"), "population", "pop", "population2022");
            if (p == null) noPop++; else pop += p;
            n++;
        }
        if (n == 0) errors.add("Nenhuma feição encontrada.");
        if (noPop > 0) warnings.add(noPop + " unidade(s) sem população informada; indicadores ficarão parciais.");
        stats.put("units", n);
        stats.put("population", pop);
    }

    private void materializeTerritory(long dsv, String subject, byte[] data) {
        JsonNode fc = json.readTree(data);
        for (JsonNode f : features(fc)) {
            JsonNode p = f.path("properties");
            String code = territoryCode(p);
            String parent = "CENSUS_SECTOR".equals(subject) && code.length() >= 7 ? code.substring(0, 7) : null;
            jdbc.sql("""
                    INSERT INTO territory_unit(kind, code, name, parent_code, situation, population, households, area_km2, geom, dataset_version_id)
                    VALUES (:k, :c, :n, :parent, :sit, :pop, :dom, :area,
                      ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(:g), 4326)), 3)), :d)
                    ON CONFLICT (kind, code) DO UPDATE SET name = EXCLUDED.name, parent_code = EXCLUDED.parent_code,
                      situation = EXCLUDED.situation, population = EXCLUDED.population, households = EXCLUDED.households,
                      area_km2 = EXCLUDED.area_km2, geom = EXCLUDED.geom, dataset_version_id = EXCLUDED.dataset_version_id""")
                    .param("k", subject).param("c", code).param("n", text(p, "name", "NM_MUN", "nome"))
                    .param("parent", parent).param("sit", text(p, "situation", "SITUACAO"))
                    .param("pop", intOrNull(p, "population", "pop", "population2022"))
                    .param("dom", intOrNull(p, "households", "dom"))
                    .param("area", decOrNull(p, "area_km2", "AREA_KM2"))
                    .param("g", json.writeValueAsString(f.path("geometry"))).param("d", dsv).update();
        }
        // área calculada quando ausente
        jdbc.sql("UPDATE territory_unit SET area_km2 = ST_Area(geom::geography) / 1e6 WHERE area_km2 IS NULL AND dataset_version_id = :d")
                .param("d", dsv).update();
    }

    private static String territoryCode(JsonNode p) {
        String c = text(p, "code", "CD_SETOR", "CD_MUN", "codigo");
        return c == null ? null : c.trim();
    }

    // ---------------------------------------------------------------- Camadas

    private void validateLayer(String subject, byte[] data, Map<String, Object> stats, Map<String, Object> coverage,
                               List<String> warnings, List<String> errors) {
        if (!subject.matches("[a-z0-9_-]{2,48}")) { errors.add("Código da camada inválido (use letras minúsculas, números, _ ou -)."); return; }
        JsonNode fc = json.readTree(data);
        Map<String, Integer> types = new TreeMap<>();
        int n = 0;
        for (JsonNode f : features(fc)) {
            types.merge(f.path("geometry").path("type").asString("?"), 1, Integer::sum);
            n++;
        }
        if (n == 0) errors.add("Nenhuma feição encontrada.");
        if (types.size() > 1) warnings.add("Tipos de geometria mistos: " + types);
        stats.put("features", n);
        stats.put("geometryTypes", types);
        String[] meta = LAYER_META.get(subject);
        coverage.putIfAbsent("name", meta != null ? meta[0] : subject);
        coverage.putIfAbsent("category", meta != null ? meta[1] : "OTHER");
        coverage.putIfAbsent("description", meta != null ? meta[2] : "");
        coverage.put("geometryType", types.isEmpty() ? "Unknown" : types.keySet().iterator().next().replace("Multi", ""));
    }

    private void materializeLayer(long dsv, Long regionId, String code, byte[] data, Map<String, Object> meta) {
        if (regionId == null) throw ApiException.validation("Camadas exigem uma região.");
        int count = 0;
        for (JsonNode ignored : features(json.readTree(data))) count++;
        jdbc.sql("""
                INSERT INTO map_layer(region_id, code, name, description, category, geometry_type, dataset_version_id, feature_count, data, active, updated_at)
                VALUES (:r, :c, :n, :desc, :cat, :gt, :d, :cnt, CAST(:data AS jsonb), TRUE, now())
                ON CONFLICT (region_id, code) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description,
                  category = EXCLUDED.category, geometry_type = EXCLUDED.geometry_type, dataset_version_id = EXCLUDED.dataset_version_id,
                  feature_count = EXCLUDED.feature_count, data = EXCLUDED.data, active = TRUE, updated_at = now()""")
                .param("r", regionId).param("c", code).param("n", String.valueOf(meta.getOrDefault("name", code)))
                .param("desc", String.valueOf(meta.getOrDefault("description", ""))).param("cat", String.valueOf(meta.getOrDefault("category", "OTHER")))
                .param("gt", String.valueOf(meta.getOrDefault("geometryType", "Unknown"))).param("d", dsv).param("cnt", count)
                .param("data", new String(data, java.nio.charset.StandardCharsets.UTF_8)).update();
    }

    // ---------------------------------------------------------------- Tarifas

    /** Item normalizado de tarifa. */
    private record FareItem(String network, String route, String name, String operator, BigDecimal amount, String payment, String sourceUrl,
                            String evidence) {}

    private record RuleItem(String firstKind, String firstRef, String secondKind, String secondRef, BigDecimal total, String payment,
                            Integer windowMinutes, boolean ordered, String label, String sourceUrl, String evidence) {}

    private record FareTable(LocalDate validFrom, List<FareItem> fares, List<RuleItem> rules) {}

    /**
     * Formatos aceitos: (a) consulta pública de linhas EMTU gerada por data/scripts/fetch_emtu_fares.py; (b) formato genérico
     * {"validFrom","fares":[{network,route,name,operator,amount,paymentCondition,sourceUrl}],"transferRules":[...]}.
     */
    private FareTable parseFares(byte[] data, List<String> warnings) {
        JsonNode root = json.readTree(data);
        List<FareItem> fares = new ArrayList<>();
        List<RuleItem> rules = new ArrayList<>();
        LocalDate validFrom;
        if (root.has("lines")) {
            String collected = root.path("collectedAt").asString("");
            validFrom = collected.length() >= 10 ? LocalDate.parse(collected.substring(0, 10)) : LocalDate.now();
            String ev = "Tarifa Autorizada publicada na consulta de linhas da EMTU, coletada em " + validFrom;
            for (Map.Entry<String, JsonNode> e : root.path("lines").properties()) {
                JsonNode l = e.getValue();
                String line = l.path("line").asString(e.getKey());
                String url = l.path("sourceUrl").asString(null);
                if (l.path("authorizedFare").isNumber()) {
                    fares.add(new FareItem("ARTESP", line, "Linha " + line + " · " + l.path("name").asString(""), l.path("operator").asString(null),
                            money(l.path("authorizedFare").decimalValue()), "ANY", url, ev));
                } else warnings.add("Linha " + line + " sem tarifa autorizada publicada.");
                for (JsonNode i : l.path("integrations")) {
                    JsonNode t = i.path("target");
                    String type = t.path("type").asString("");
                    String ref = switch (type) {
                        case "ROUTE" -> t.path("route").asString(null);
                        case "RAIL_LINE" -> t.path("railLine").asString(null);
                        case "ROUTE_SET" -> {
                            List<String> rs = new ArrayList<>();
                            for (JsonNode x : t.path("routes")) rs.add(x.asString());
                            yield String.join(",", rs);
                        }
                        default -> null;
                    };
                    if (!Set.of("ROUTE", "RAIL_LINE", "ROUTE_SET", "RAIL_NETWORK").contains(type)) {
                        warnings.add("Integração não reconhecida na linha " + line + ": " + t.path("label").asString(""));
                        continue;
                    }
                    String label = t.path("label").asString("");
                    String iev = "Quadro de Integrações da linha " + line + " (EMTU), coletado em " + validFrom;
                    if (i.path("integratedFare").isNumber())
                        rules.add(new RuleItem("ROUTE", line, type, ref, money(i.path("integratedFare").decimalValue()), "CARD", null, false, label, url, iev));
                    if (i.path("integratedFareValeTransporte").isNumber())
                        rules.add(new RuleItem("ROUTE", line, type, ref, money(i.path("integratedFareValeTransporte").decimalValue()), "VALE_TRANSPORTE",
                                null, false, label, url, iev));
                }
            }
        } else {
            validFrom = root.hasNonNull("validFrom") ? LocalDate.parse(root.path("validFrom").asString()) : LocalDate.now();
            for (JsonNode f : root.path("fares")) {
                fares.add(new FareItem(f.path("network").asString("ARTESP"), f.path("route").asString(null), f.path("name").asString("Tarifa"),
                        f.path("operator").asString(null), money(f.path("amount").decimalValue()), f.path("paymentCondition").asString("ANY"),
                        f.path("sourceUrl").asString(null), f.path("evidence").asString(null)));
            }
            for (JsonNode t : root.path("transferRules")) {
                rules.add(new RuleItem(t.path("firstKind").asString("ROUTE"), t.path("firstRef").asString(null), t.path("secondKind").asString("ROUTE"),
                        t.path("secondRef").asString(null), money(t.path("totalAmount").decimalValue()), t.path("paymentCondition").asString("CARD"),
                        t.path("windowMinutes").isNumber() ? t.path("windowMinutes").asInt() : null, t.path("ordered").asBoolean(false),
                        t.path("label").asString(null), t.path("sourceUrl").asString(null), t.path("evidence").asString(null)));
            }
        }
        return new FareTable(validFrom, fares, rules);
    }

    private void validateFares(byte[] data, Map<String, Object> stats, List<String> warnings, List<String> errors, LocalDate[] validity) {
        FareTable t = parseFares(data, warnings);
        validity[0] = t.validFrom();
        for (FareItem f : t.fares()) {
            if (f.amount() == null || f.amount().signum() <= 0 || f.amount().compareTo(BigDecimal.valueOf(100)) > 0)
                errors.add("Valor de tarifa fora do intervalo plausível: " + f.route() + " = " + f.amount());
            if (f.route() == null && f.network() == null) errors.add("Tarifa sem linha e sem rede.");
        }
        for (RuleItem r : t.rules()) {
            if (r.total() == null || r.total().signum() <= 0 || r.total().compareTo(BigDecimal.valueOf(200)) > 0)
                errors.add("Valor integrado fora do intervalo plausível: " + r.firstRef() + " → " + r.secondRef());
        }
        if (t.fares().isEmpty()) errors.add("Nenhuma tarifa encontrada no arquivo.");
        stats.put("fares", t.fares().size());
        stats.put("transferRules", t.rules().size());
        stats.put("validFrom", String.valueOf(t.validFrom()));
    }

    private void materializeFares(long dsv, Long regionId, byte[] data) {
        String sourceCode = jdbc.sql("SELECT s.code FROM dataset_version dv JOIN data_source s ON s.id = dv.source_id WHERE dv.id = :d")
                .param("d", dsv).query(String.class).single();
        String origin = "ADMIN_MANUAL".equals(sourceCode) ? "OFFICIAL_MANUAL" : "OFFICIAL_IMPORT";
        FareTable t = parseFares(data, new ArrayList<>());
        LocalDate end = t.validFrom().minusDays(1);
        // Versões anteriores importadas da mesma fonte deixam de valer (histórico preservado).
        jdbc.sql("""
                UPDATE fare_product SET status = 'RETIRED', valid_to = GREATEST(valid_from, :end)
                WHERE status = 'ACTIVE' AND origin = :o AND dataset_version_id IN (
                  SELECT dv.id FROM dataset_version dv WHERE dv.source_id = (SELECT source_id FROM dataset_version WHERE id = :d) AND dv.id <> :d)""")
                .param("end", end).param("o", origin).param("d", dsv).update();
        jdbc.sql("""
                UPDATE transfer_rule SET status = 'RETIRED', valid_to = GREATEST(valid_from, :end)
                WHERE status = 'ACTIVE' AND dataset_version_id IN (
                  SELECT dv.id FROM dataset_version dv WHERE dv.source_id = (SELECT source_id FROM dataset_version WHERE id = :d) AND dv.id <> :d)""")
                .param("end", end).param("d", dsv).update();
        tpl.batchUpdate("""
                INSERT INTO fare_product(region_id, network, route_external_id, name, operator, amount, payment_condition, valid_from, origin,
                  source_url, evidence, dataset_version_id, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'ACTIVE')""",
                t.fares().stream().map(f -> new Object[]{regionId, f.network(), f.route(), f.name(), f.operator(), f.amount(), f.payment(),
                        t.validFrom(), origin, f.sourceUrl(), f.evidence(), dsv}).toList());
        tpl.batchUpdate("""
                INSERT INTO transfer_rule(region_id, first_kind, first_ref, second_kind, second_ref, total_amount, payment_condition, window_minutes,
                  ordered, priority, valid_from, origin, source_url, evidence, dataset_version_id, label, status)
                VALUES (?,?,?,?,?,?,?,?,?,0,?,?,?,?,?,?,'ACTIVE')""",
                t.rules().stream().map(r -> new Object[]{regionId, r.firstKind(), r.firstRef(), r.secondKind(), r.secondRef(), r.total(), r.payment(),
                        r.windowMinutes(), r.ordered(), t.validFrom(), origin, r.sourceUrl(), r.evidence(), dsv, r.label()}).toList());
    }

    // ---------------------------------------------------------------- Combustíveis (ANP)

    private void validateFuel(byte[] data, Map<String, Object> stats, List<String> warnings, List<String> errors, LocalDate[] validity) {
        JsonNode root = json.readTree(data);
        int n = 0;
        Set<String> muns = new TreeSet<>();
        LocalDate start = null, end = null;
        for (JsonNode p : root.path("prices")) {
            if (!p.path("mean").isNumber()) { warnings.add("Preço sem média: " + p.path("municipality").asString("") + " " + p.path("product").asString("")); continue; }
            double mean = p.path("mean").asDouble();
            String unit = p.path("unit").asString("");
            if (!isVehicularFuel(p.path("product").asString(""), unit)) continue;
            if (mean <= 0 || mean > 50) errors.add("Preço médio fora do intervalo plausível: " + p.path("product").asString("") + " = " + mean);
            muns.add(p.path("municipalityCode").asString());
            LocalDate s = LocalDate.parse(p.path("periodStart").asString()), e = LocalDate.parse(p.path("periodEnd").asString());
            start = start == null || s.isBefore(start) ? s : start;
            end = end == null || e.isAfter(end) ? e : end;
            n++;
        }
        if (n == 0) errors.add("Nenhum preço encontrado.");
        validity[0] = start;
        validity[1] = end;
        stats.put("prices", n);
        stats.put("municipalities", muns.size());
        stats.put("period", start + " a " + end);
    }

    private void materializeFuel(long dsv, byte[] data) {
        JsonNode root = json.readTree(data);
        List<Object[]> rows = new ArrayList<>();
        for (JsonNode p : root.path("prices")) {
            if (!p.path("mean").isNumber() || !isVehicularFuel(p.path("product").asString(""), p.path("unit").asString(""))) continue;
            rows.add(new Object[]{dsv, p.path("municipalityCode").asString(), p.path("product").asString(), p.path("unit").asString("R$/l"),
                    p.path("mean").decimalValue(), dec(p.path("min")), dec(p.path("max")), dec(p.path("stdDev")),
                    p.path("stations").isNumber() ? p.path("stations").asInt() : null,
                    LocalDate.parse(p.path("periodStart").asString()), LocalDate.parse(p.path("periodEnd").asString())});
        }
        tpl.batchUpdate("""
                INSERT INTO fuel_price(dataset_version_id, municipality_code, product, unit, mean_price, min_price, max_price, std_dev, stations,
                  period_start, period_end) VALUES (?,?,?,?,?,?,?,?,?,?,?)""", rows);
    }

    /** Somente combustíveis veiculares por litro ou m³ (GLP em botijão de 13 kg não é usado no cálculo de deslocamento). */
    private static boolean isVehicularFuel(String product, String unit) {
        return !product.toUpperCase().startsWith("GLP") && (unit.equals("R$/l") || unit.equals("R$/m³") || unit.equals("R$/m3"));
    }

    // ---------------------------------------------------------------- utilitários

    private static Iterable<JsonNode> features(JsonNode fc) {
        if ("Feature".equals(fc.path("type").asString(""))) return List.of(fc);
        if (!fc.path("features").isArray()) throw new IllegalArgumentException("GeoJSON sem FeatureCollection.");
        return fc.path("features");
    }

    private static String text(JsonNode p, String... keys) {
        for (String k : keys) if (p.hasNonNull(k)) return p.path(k).asString();
        return null;
    }

    private static Integer intOrNull(JsonNode p, String... keys) {
        for (String k : keys) if (p.path(k).isNumber()) return p.path(k).asInt();
        return null;
    }

    private static BigDecimal decOrNull(JsonNode p, String... keys) {
        for (String k : keys) if (p.path(k).isNumber()) return p.path(k).decimalValue();
        return null;
    }

    private static BigDecimal dec(JsonNode n) {
        return n.isNumber() ? n.decimalValue() : null;
    }

    private static BigDecimal money(BigDecimal v) {
        return v == null ? null : v.setScale(2, RoundingMode.HALF_UP);
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> read(String s) {
        return s == null ? Map.of() : json.readValue(s, Map.class);
    }
}
