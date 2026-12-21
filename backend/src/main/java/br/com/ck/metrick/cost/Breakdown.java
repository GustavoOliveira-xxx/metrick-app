package br.com.ck.metrick.cost;

import br.com.ck.metrick.journey.Dto;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.*;

/** Acumulador de componentes de custo; aplica as regras de natureza do preço (nunca trata desconhecido como zero). */
public final class Breakdown {
    final List<Dto.CostItem> items = new ArrayList<>();
    final List<String> unknown = new ArrayList<>();
    final List<String> assumptions = new ArrayList<>();
    final List<String> warnings = new ArrayList<>();
    final Map<String, Boolean> fees = new LinkedHashMap<>();
    String methodVersion;
    String perUnit = "PERSON";
    BigDecimal economic;
    boolean unavailable;

    public static BigDecimal money(double v) {
        return BigDecimal.valueOf(v).setScale(2, RoundingMode.HALF_UP);
    }

    public Breakdown method(String m) { this.methodVersion = m; return this; }
    public Breakdown perVehicle() { this.perUnit = "VEHICLE"; return this; }
    public Breakdown assume(String a) { if (a != null && !assumptions.contains(a)) assumptions.add(a); return this; }
    public Breakdown warn(String w) { if (w != null && !warnings.contains(w)) warnings.add(w); return this; }
    public Breakdown fee(String k, boolean included) { fees.put(k, included); return this; }
    public Breakdown missing(String what) { unknown.add(what); return this; }
    public Breakdown unavailable(String why) { unavailable = true; warn(why); return this; }

    public Breakdown item(String component, Integer leg, BigDecimal amount, String status, String source, String label, Map<String, Object> params,
                          String validAt) {
        items.add(new Dto.CostItem(component, leg, amount, null, null, "BRL", perUnit.equals("VEHICLE") ? "por veículo" : "por pessoa", source,
                params == null ? Map.of() : params, validAt, true, status, label));
        return this;
    }

    public Breakdown range(String component, Integer leg, BigDecimal center, BigDecimal low, BigDecimal high, String status, String source, String label,
                           Map<String, Object> params, String validAt) {
        items.add(new Dto.CostItem(component, leg, center, low, high, "BRL", perUnit.equals("VEHICLE") ? "por veículo" : "por pessoa", source,
                params == null ? Map.of() : params, validAt, true, status, label));
        return this;
    }

    public Breakdown addAll(List<Dto.CostItem> its) { items.addAll(its); return this; }
    public Breakdown add(Dto.CostItem it) { items.add(it); return this; }

    public Dto.CostBreakdown build() {
        BigDecimal known = BigDecimal.ZERO, lo = BigDecimal.ZERO, hi = BigDecimal.ZERO;
        boolean anyRange = false;
        Set<String> st = new LinkedHashSet<>();
        for (Dto.CostItem i : items) {
            if (i.amount() == null) continue;
            known = known.add(i.amount());
            lo = lo.add(i.amountLow() != null ? i.amountLow() : i.amount());
            hi = hi.add(i.amountHigh() != null ? i.amountHigh() : i.amount());
            if (i.amountLow() != null) anyRange = true;
            st.add(i.status());
        }
        String status;
        if (unavailable && items.stream().noneMatch(i -> i.amount() != null)) status = "UNAVAILABLE";
        else if (!unknown.isEmpty()) status = st.isEmpty() ? "UNAVAILABLE" : "INCOMPLETE";
        else if (st.isEmpty()) status = "UNAVAILABLE";
        else if (st.size() == 1) status = st.iterator().next();
        else if (st.contains("ESTIMATED") || st.contains("OBSERVED")) status = "MIXED";
        else if (st.contains("CALCULATED")) status = "CALCULATED";
        else status = st.iterator().next();
        boolean complete = !status.equals("UNAVAILABLE") && !status.equals("INCOMPLETE");
        return new Dto.CostBreakdown("BRL", status, complete ? known : null, status.equals("UNAVAILABLE") ? null : known,
                complete && anyRange ? lo : null, complete && anyRange ? hi : null, List.copyOf(items), List.copyOf(unknown), Map.copyOf(fees),
                methodVersion, List.copyOf(assumptions), List.copyOf(warnings), perUnit, economic);
    }
}
