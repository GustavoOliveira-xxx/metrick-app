package br.com.ck.metrick.cost;

import br.com.ck.metrick.journey.Dto;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.*;

/**
 * Tarifação do transporte coletivo: processa a sequência de embarques em ordem, escolhe a tarifa vigente de cada linha
 * (precedência: cadastro manual oficial &gt; importação oficial &gt; GTFS) e aplica integrações oficiais por programação
 * dinâmica, sem dupla contagem: um par integrado substitui as tarifas individuais dos dois embarques.
 */
@Service
public class FareService {
    private final JdbcClient jdbc;
    private volatile Snapshot snapshot;

    public FareService(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    public record Ride(int legSequence, String network, String routeId, String routeLabel, String railLine, int boardSecondsOfDay) {}

    public record FareQuote(BigDecimal total, BigDecimal subtotalKnown, List<Dto.CostItem> items, List<String> unknownItems,
                            List<String> assumptions, List<String> warnings, String status) {}

    record Product(String network, String route, BigDecimal amount, String payment, String origin, LocalDate from, LocalDate to, String sourceUrl,
                   String evidence, String name, Long regionId) {}

    record Rule(long id, String firstKind, String firstRef, String secondKind, String secondRef, BigDecimal total, String payment, Integer window,
                boolean ordered, int priority, String label, String sourceUrl, String evidence, String origin, LocalDate from, LocalDate to) {}

    record Snapshot(List<Product> products, List<Rule> rules, long loadedAt) {}

    public void invalidate() {
        snapshot = null;
    }

    private Snapshot snap() {
        Snapshot s = snapshot;
        if (s != null && System.currentTimeMillis() - s.loadedAt() < 300_000) return s;
        List<Product> products = jdbc.sql("""
                SELECT network, route_external_id, amount, payment_condition, origin, valid_from, valid_to, source_url, evidence, name, region_id
                FROM fare_product WHERE status = 'ACTIVE'""")
                .query((rs, i) -> new Product(rs.getString(1), rs.getString(2), rs.getBigDecimal(3), rs.getString(4), rs.getString(5),
                        rs.getDate(6).toLocalDate(), rs.getDate(7) == null ? null : rs.getDate(7).toLocalDate(), rs.getString(8), rs.getString(9),
                        rs.getString(10), (Long) rs.getObject(11))).list();
        List<Rule> rules = jdbc.sql("""
                SELECT id, first_kind, first_ref, second_kind, second_ref, total_amount, payment_condition, window_minutes, ordered, priority,
                  label, source_url, evidence, origin, valid_from, valid_to FROM transfer_rule WHERE status = 'ACTIVE'""")
                .query((rs, i) -> new Rule(rs.getLong(1), rs.getString(2), rs.getString(3), rs.getString(4), rs.getString(5), rs.getBigDecimal(6),
                        rs.getString(7), (Integer) rs.getObject(8), rs.getBoolean(9), rs.getInt(10), rs.getString(11), rs.getString(12),
                        rs.getString(13), rs.getString(14), rs.getDate(15).toLocalDate(), rs.getDate(16) == null ? null : rs.getDate(16).toLocalDate()))
                .list();
        s = new Snapshot(products, rules, System.currentTimeMillis());
        snapshot = s;
        return s;
    }

    private static int originRank(String o) {
        return switch (o) { case "OFFICIAL_MANUAL" -> 3; case "OFFICIAL_IMPORT" -> 2; default -> 1; };
    }

    private static boolean valid(LocalDate from, LocalDate to, LocalDate d) {
        return !d.isBefore(from) && (to == null || !d.isAfter(to));
    }

    private static boolean paymentMatches(String productPayment, String condition) {
        if ("ANY".equals(productPayment)) return true;
        if ("NO_INTEGRATION".equals(condition)) return "CASH".equals(productPayment);
        return productPayment.equals(condition);
    }

    /** Tarifa individual aplicável a um embarque, com aviso de divergência entre fontes. */
    public Optional<Product> fareFor(Ride r, String condition, LocalDate date, List<String> warnings) {
        List<Product> cands = new ArrayList<>();
        for (Product p : snap().products()) {
            if (!valid(p.from(), p.to(), date) || !paymentMatches(p.payment(), condition)) continue;
            boolean routeMatch = p.route() != null && p.route().equals(r.routeId());
            boolean networkMatch = p.route() == null && p.network().equals(r.network());
            if (routeMatch || networkMatch) cands.add(p);
        }
        if (cands.isEmpty()) return Optional.empty();
        cands.sort(Comparator.comparing((Product p) -> p.route() != null).thenComparing(p -> originRank(p.origin()))
                .thenComparing(p -> !"ANY".equals(p.payment())).thenComparing(Product::from).reversed());
        Product best = cands.get(0);
        if (warnings != null) {
            for (Product p : cands) {
                if (p != best && Objects.equals(p.route(), best.route()) && p.amount().compareTo(best.amount()) != 0 && "GTFS".equals(p.origin())) {
                    warnings.add("Linha " + r.routeLabel() + ": o GTFS informa R$ " + p.amount().toPlainString() + ", mas a tarifa oficial publicada é R$ "
                            + best.amount().toPlainString() + " (valor usado).");
                    break;
                }
            }
        }
        return Optional.of(best);
    }

    private static boolean matches(String kind, String ref, Ride r) {
        return switch (kind) {
            case "ROUTE" -> ref != null && (ref.equals(r.routeId()) || ref.equals(r.routeLabel()));
            case "ROUTE_SET" -> ref != null && Arrays.asList(ref.split(",")).contains(r.routeId());
            case "RAIL_NETWORK" -> "RAIL".equals(r.network());
            case "RAIL_LINE" -> "RAIL".equals(r.network()) && ref != null && ref.equals(r.railLine());
            default -> false;
        };
    }

    private Optional<Rule> integration(Ride a, Ride b, String condition, LocalDate date) {
        if ("NO_INTEGRATION".equals(condition)) return Optional.empty();
        Rule best = null;
        for (Rule rule : snap().rules()) {
            if (!valid(rule.from(), rule.to(), date) || !rule.payment().equals(condition)) continue;
            boolean fwd = matches(rule.firstKind(), rule.firstRef(), a) && matches(rule.secondKind(), rule.secondRef(), b);
            boolean rev = !rule.ordered() && matches(rule.firstKind(), rule.firstRef(), b) && matches(rule.secondKind(), rule.secondRef(), a);
            if (!fwd && !rev) continue;
            if (rule.window() != null && b.boardSecondsOfDay() - a.boardSecondsOfDay() > rule.window() * 60) continue;
            if (best == null || rule.priority() > best.priority() || (rule.priority() == best.priority() && rule.total().compareTo(best.total()) < 0))
                best = rule;
        }
        return Optional.ofNullable(best);
    }

    public FareQuote quote(List<Ride> rides, String paymentCondition, LocalDate date) {
        String cond = paymentCondition == null || paymentCondition.isBlank() ? "CARD" : paymentCondition;
        int n = rides.size();
        List<String> warnings = new ArrayList<>(), assumptions = new ArrayList<>();
        Product[] single = new Product[n];
        for (int i = 0; i < n; i++) single[i] = fareFor(rides.get(i), cond, date, warnings).orElse(null);
        Rule[] pair = new Rule[n];
        for (int i = 0; i + 1 < n; i++) pair[i] = integration(rides.get(i), rides.get(i + 1), cond, date).orElse(null);

        // dp[i] = (desconhecidos, custo) para pagar os embarques 0..i-1
        int[] unk = new int[n + 1];
        BigDecimal[] cost = new BigDecimal[n + 1];
        int[] choice = new int[n + 1]; // 1 = individual, 2 = par integrado
        Arrays.fill(unk, Integer.MAX_VALUE);
        unk[0] = 0;
        cost[0] = BigDecimal.ZERO;
        for (int i = 0; i < n; i++) {
            if (unk[i] == Integer.MAX_VALUE) continue;
            int u1 = unk[i] + (single[i] == null ? 1 : 0);
            BigDecimal c1 = cost[i].add(single[i] == null ? BigDecimal.ZERO : single[i].amount());
            if (better(u1, c1, unk[i + 1], cost[i + 1])) { unk[i + 1] = u1; cost[i + 1] = c1; choice[i + 1] = 1; }
            if (i + 1 < n && pair[i] != null) {
                BigDecimal c2 = cost[i].add(pair[i].total());
                if (better(unk[i], c2, unk[i + 2], cost[i + 2])) { unk[i + 2] = unk[i]; cost[i + 2] = c2; choice[i + 2] = 2; }
            }
        }
        List<Dto.CostItem> items = new ArrayList<>();
        List<String> unknown = new ArrayList<>();
        Set<String> statuses = new HashSet<>();
        boolean windowAssumed = false;
        int i = n;
        Deque<Dto.CostItem> stack = new ArrayDeque<>();
        while (i > 0) {
            if (choice[i] == 2) {
                Rule r = pair[i - 2];
                Ride a = rides.get(i - 2), b = rides.get(i - 1);
                Map<String, Object> params = new LinkedHashMap<>();
                params.put("rides", List.of(a.routeLabel(), b.routeLabel()));
                params.put("paymentCondition", cond);
                params.put("integration", r.label());
                if (r.window() != null) params.put("windowMinutes", r.window());
                else windowAssumed = true;
                stack.push(new Dto.CostItem("TRANSIT_INTEGRATED_FARE", a.legSequence(), r.total(), null, null, "BRL", "por pessoa",
                        sourceLabel(r.origin(), r.evidence(), r.sourceUrl()), params, r.from().toString(), true, "OFFICIAL",
                        "Integração " + a.routeLabel() + " + " + b.routeLabel()));
                statuses.add("OFFICIAL");
                i -= 2;
            } else {
                Ride a = rides.get(i - 1);
                Product p = single[i - 1];
                if (p == null) {
                    unknown.add("Tarifa da linha " + a.routeLabel());
                    stack.push(new Dto.CostItem("TRANSIT_FARE", a.legSequence(), null, null, null, "BRL", "por pessoa", null,
                            Map.of("route", a.routeLabel()), null, true, "UNAVAILABLE", "Tarifa não confirmada: linha " + a.routeLabel()));
                } else {
                    Map<String, Object> params = new LinkedHashMap<>();
                    params.put("route", a.routeLabel());
                    params.put("paymentCondition", cond);
                    params.put("origin", p.origin());
                    stack.push(new Dto.CostItem("TRANSIT_FARE", a.legSequence(), p.amount(), null, null, "BRL", "por pessoa",
                            sourceLabel(p.origin(), p.evidence(), p.sourceUrl()), params, p.from().toString(), true, "OFFICIAL", "Tarifa da linha " + a.routeLabel()));
                    statuses.add("OFFICIAL");
                }
                i -= 1;
            }
        }
        items.addAll(stack);
        if (windowAssumed) assumptions.add("A fonte oficial não publica a janela de tempo da integração; o valor integrado supõe que a conexão ocorra dentro do prazo do bilhete.");
        if ("CARD".equals(cond)) assumptions.add("Pagamento com cartão de transporte que permite integração (condição informada na consulta).");
        if ("VALE_TRANSPORTE".equals(cond)) assumptions.add("Pagamento com vale-transporte (valores integrados específicos quando publicados).");
        if ("NO_INTEGRATION".equals(cond)) assumptions.add("Pagamento sem integração: cada embarque paga a tarifa da linha.");
        BigDecimal known = cost[n] == null ? BigDecimal.ZERO : cost[n];
        boolean complete = unk[n] == 0;
        String status = complete ? "OFFICIAL" : (statuses.isEmpty() ? "UNAVAILABLE" : "INCOMPLETE");
        return new FareQuote(complete ? known : null, known, items, unknown, assumptions, warnings, status);
    }

    private static boolean better(int u, BigDecimal c, int u0, BigDecimal c0) {
        if (u0 == Integer.MAX_VALUE) return true;
        return u < u0 || (u == u0 && c.compareTo(c0) < 0);
    }

    private static String sourceLabel(String origin, String evidence, String url) {
        String o = switch (origin) {
            case "OFFICIAL_MANUAL" -> "Cadastro oficial no painel";
            case "OFFICIAL_IMPORT" -> "EMTU/ARTESP (consulta pública de linhas)";
            default -> "GTFS oficial ARTESP (fare_attributes)";
        };
        return o + (evidence != null && !evidence.isBlank() ? " · " + evidence : "") + (url != null ? " · " + url : "");
    }

    /** Integrações oficiais publicadas para uma linha (consulta pública). */
    public List<Map<String, Object>> integrationsFor(String routeId, LocalDate date) {
        List<Map<String, Object>> out = new ArrayList<>();
        for (Rule r : snap().rules()) {
            if (!valid(r.from(), r.to(), date)) continue;
            boolean first = "ROUTE".equals(r.firstKind()) && routeId.equals(r.firstRef());
            boolean second = ("ROUTE".equals(r.secondKind()) && routeId.equals(r.secondRef()))
                    || ("ROUTE_SET".equals(r.secondKind()) && r.secondRef() != null && Arrays.asList(r.secondRef().split(",")).contains(routeId));
            if (!first && !(second && !r.ordered())) continue;
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("with", first ? describe(r.secondKind(), r.secondRef(), r.label()) : "Linha " + r.firstRef());
            m.put("totalAmount", r.total());
            m.put("paymentCondition", r.payment());
            m.put("windowMinutes", r.window());
            m.put("source", sourceLabel(r.origin(), r.evidence(), r.sourceUrl()));
            m.put("validFrom", r.from());
            out.add(m);
        }
        return out;
    }

    private static String describe(String kind, String ref, String label) {
        if (label != null && !label.isBlank()) return label;
        return switch (kind) {
            case "RAIL_NETWORK" -> "Metrô/CPTM";
            case "RAIL_LINE" -> "Linha " + ref + " (trilhos)";
            case "ROUTE_SET" -> "Linhas " + ref;
            default -> "Linha " + ref;
        };
    }

    public List<Map<String, Object>> productsFor(String routeId, LocalDate date) {
        List<Map<String, Object>> out = new ArrayList<>();
        for (Product p : snap().products()) {
            if (!routeId.equals(p.route()) || !valid(p.from(), p.to(), date)) continue;
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("amount", p.amount());
            m.put("paymentCondition", p.payment());
            m.put("origin", p.origin());
            m.put("source", sourceLabel(p.origin(), p.evidence(), p.sourceUrl()));
            m.put("validFrom", p.from());
            out.add(m);
        }
        out.sort(Comparator.comparing(m -> -originRank((String) m.get("origin"))));
        return out;
    }
}
