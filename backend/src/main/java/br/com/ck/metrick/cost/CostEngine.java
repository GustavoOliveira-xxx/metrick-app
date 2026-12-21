package br.com.ck.metrick.cost;

import br.com.ck.metrick.journey.Dto;
import br.com.ck.metrick.pricestudy.PriceStudyService;
import org.springframework.stereotype.Service;

import java.math.BigDecimal;
import java.time.DayOfWeek;
import java.time.LocalDateTime;
import java.util.*;

/** Fórmulas de custo por modalidade (seção 4.2 da especificação). */
@Service
public class CostEngine {
    private final FuelPriceService fuel;
    private final CostParameterService params;
    private final PriceStudyService priceStudy;

    public CostEngine(FuelPriceService fuel, CostParameterService params, PriceStudyService priceStudy) {
        this.fuel = fuel;
        this.params = params;
        this.priceStudy = priceStudy;
    }

    public record RoadTrip(int distanceMeters, int durationSeconds, Boolean hasToll, String originMunicipality, String fallbackMunicipality,
                           LocalDateTime departure, Long regionId) {}

    public record Result(Dto.CostBreakdown cost, Double emissionsKgCo2, String emissionsNote) {}

    private static String fmt(BigDecimal v) {
        return "R$ " + v.setScale(2, java.math.RoundingMode.HALF_UP).toPlainString().replace('.', ',');
    }

    public Result walk() {
        Breakdown b = new Breakdown().method("WALK");
        b.item("NO_DIRECT_COST", null, BigDecimal.ZERO.setScale(2), "CALCULATED", "Regra da modalidade", "Sem desembolso direto", null, null);
        return new Result(b.build(), 0.0, null);
    }

    public Result bikeOwn(Dto.JourneyQuery q, int distanceMeters) {
        Breakdown b = new Breakdown().method("BIKE_OWN");
        b.item("NO_DIRECT_COST", null, BigDecimal.ZERO.setScale(2), "CALCULATED", "Regra da modalidade", "Bicicleta própria: sem desembolso direto", null, null);
        b.assume("Manutenção da bicicleta não é somada ao desembolso imediato.");
        economic(b, q, distanceMeters);
        return new Result(b.build(), 0.0, null);
    }

    public Result bikeShare(int durationSeconds, RoadTrip t) {
        Breakdown b = new Breakdown().method("BIKE_SHARE");
        Optional<CostParameterService.Param> p = params.published("BIKE_SHARE", t.regionId(), t.departure().toLocalDate());
        if (p.isEmpty()) return new Result(b.unavailable("Tarifa oficial de bicicleta compartilhada não cadastrada para a região.").build(), null, null);
        CostParameterService.Param pp = p.get();
        double minutes = Math.ceil(durationSeconds / 60.0);
        double v = pp.num("unlockFee").orElse(0.0) + Math.max(0, minutes - pp.num("includedMinutes").orElse(0.0)) * pp.num("perMinute").orElse(0.0);
        b.method(pp.label()).item("BIKE_SHARE_FEE", null, Breakdown.money(v), "OFFICIAL", pp.source(), "Bicicleta compartilhada (" + (int) minutes + " min)",
                pp.params(), pp.validFrom().toString());
        return new Result(b.build(), 0.0, null);
    }

    private void economic(Breakdown b, Dto.JourneyQuery q, int distanceMeters) {
        if (q.includeEconomicCost() != null && q.includeEconomicCost() && q.vehiclePreferences() != null && q.vehiclePreferences().economicCostPerKm() != null) {
            b.economic = Breakdown.money(distanceMeters / 1000.0 * q.vehiclePreferences().economicCostPerKm().doubleValue());
            b.assume("Custo econômico (desgaste, manutenção, depreciação) informado por você e exibido separadamente do desembolso.");
        }
    }

    /** Carro/moto a combustão ou elétrico. mode = CAR, MOTO ou EV. */
    public Result vehicle(String mode, RoadTrip t, Dto.JourneyQuery q) {
        Breakdown b = new Breakdown().perVehicle();
        Dto.VehiclePreferences vp = q.vehiclePreferences();
        double km = t.distanceMeters() / 1000.0;
        Double emissions = null;
        String emNote = null;
        Optional<CostParameterService.Param> ef = params.published("EMISSION_FACTORS", t.regionId(), t.departure().toLocalDate());
        if (mode.equals("EV")) {
            b.method("EV_ENERGY");
            BigDecimal kwhKm = vp == null ? null : vp.evKwhPerKm();
            BigDecimal price = vp == null ? null : vp.evPricePerKwh();
            double loss = vp == null || vp.evChargingLoss() == null ? 0 : vp.evChargingLoss().doubleValue();
            if (kwhKm == null) b.missing("Consumo do veículo elétrico (kWh/km)");
            if (price == null) b.missing("Preço da energia (R$/kWh)");
            if (kwhKm != null && price != null) {
                double kwh = km * kwhKm.doubleValue() / (1 - loss);
                b.item("ENERGY", null, Breakdown.money(kwh * price.doubleValue()), "CALCULATED", "Consumo e preço informados por você",
                        "Energia (" + String.format(Locale.ROOT, "%.1f", kwh) + " kWh)", Map.of("kwhPerKm", kwhKm, "pricePerKwh", price, "chargingLoss", loss), null);
                if (ef.isPresent() && ef.get().num("ELECTRICITY").isPresent()) emissions = kwh * ef.get().num("ELECTRICITY").get();
            }
        } else {
            boolean moto = mode.equals("MOTO");
            b.method(moto ? "MOTO_FUEL" : "CAR_FUEL");
            BigDecimal kmpl = vp == null ? null : (moto ? vp.motoKmPerLiter() : vp.carKmPerLiter());
            String fuelCode = vp == null ? null : (moto ? vp.motoFuel() : vp.carFuel());
            if (fuelCode == null || !FuelPriceService.PRODUCTS.containsKey(fuelCode)) fuelCode = "GASOLINA_COMUM";
            String consumptionSource = "Consumo informado por você";
            if (kmpl == null) {
                Optional<CostParameterService.Param> ref = params.published(moto ? "MOTO_FUEL" : "CAR_FUEL", t.regionId(), t.departure().toLocalDate());
                Optional<Double> r = ref.flatMap(p -> p.num("referenceKmPerLiter_" + (vp == null ? "GASOLINA_COMUM" : String.valueOf(moto ? vp.motoFuel() : vp.carFuel())))
                        .or(() -> p.num("referenceKmPerLiter")));
                if (r.isPresent()) {
                    kmpl = BigDecimal.valueOf(r.get());
                    consumptionSource = "Consumo de referência publicado (" + ref.get().label() + ": " + ref.get().source() + ")";
                    b.method(ref.get().label());
                    b.assume("Consumo de referência usado porque você não informou o consumo do seu veículo.");
                }
            }
            BigDecimal price = vp == null ? null : vp.fuelPricePerLiter();
            String priceSource = "Preço informado por você";
            String validAt = null;
            if (price == null) {
                Optional<FuelPriceService.FuelPrice> fp = fuel.price(t.originMunicipality(), fuelCode);
                if (fp.isEmpty() && t.fallbackMunicipality() != null) {
                    fp = fuel.price(t.fallbackMunicipality(), fuelCode);
                    if (fp.isPresent()) b.warn("Sem preço ANP para o município de origem; usada a média de " + fp.get().municipalityName() + ".");
                }
                if (fp.isPresent()) {
                    price = fp.get().mean();
                    priceSource = "ANP, média semanal em " + fp.get().municipalityName() + " (" + fp.get().stations() + " postos, " + fp.get().periodStart()
                            + " a " + fp.get().periodEnd() + ")";
                    validAt = fp.get().periodEnd().toString();
                }
            }
            if (kmpl == null) b.missing("Consumo do veículo (km por " + (fuelCode.equals("GNV") ? "m³" : "litro") + ")");
            if (price == null) b.missing("Preço do combustível");
            if (kmpl != null && price != null) {
                double liters = km / kmpl.doubleValue();
                Map<String, Object> pm = new LinkedHashMap<>();
                pm.put("distanceKm", Math.round(km * 100) / 100.0);
                pm.put("kmPerUnit", kmpl);
                pm.put("pricePerUnit", price);
                pm.put("fuel", fuelCode);
                pm.put("consumptionSource", consumptionSource);
                b.item("FUEL", null, Breakdown.money(liters * price.doubleValue()), "CALCULATED", priceSource,
                        "Combustível (" + String.format(Locale.ROOT, "%.2f", liters).replace('.', ',') + (fuelCode.equals("GNV") ? " m³)" : " L)"), pm, validAt);
                if (ef.isPresent() && ef.get().num(fuelCode).isPresent()) emissions = liters * ef.get().num(fuelCode).get();
            }
            if (moto) b.warn("Rota de motocicleta aproximada pelo perfil de automóvel; restrições específicas de motocicleta não são consideradas.");
        }
        // pedágio
        if (q.tollCost() != null) {
            b.item("TOLL", null, q.tollCost().setScale(2, java.math.RoundingMode.HALF_UP), "CALCULATED", "Valor informado por você", "Pedágio", null, null);
            b.fee("toll", true);
        } else if (Boolean.TRUE.equals(t.hasToll())) {
            b.missing("Pedágio (a rota usa via pedagiada; valor não cadastrado; informe o valor)");
            b.fee("toll", false);
        } else if (Boolean.FALSE.equals(t.hasToll())) {
            b.assume("O provedor de rotas não identificou trechos pedagiados nesta rota.");
            b.fee("toll", true);
        } else {
            b.fee("toll", false);
            b.warn("Não foi possível verificar pedágios nesta rota.");
        }
        // estacionamento
        if (q.parkingCost() != null) {
            b.item("PARKING", null, q.parkingCost().setScale(2, java.math.RoundingMode.HALF_UP), "CALCULATED", "Valor informado por você", "Estacionamento", null, null);
            b.fee("parking", true);
        } else {
            b.fee("parking", false);
            b.assume("Estacionamento não incluído (informe o valor, se houver).");
        }
        economic(b, q, t.distanceMeters());
        if (emissions == null) emNote = ef.isEmpty() ? "Fatores de emissão não publicados no painel." : "Emissão não calculada: consumo não informado.";
        return new Result(b.build(), emissions, emNote);
    }

    public Result taxi(RoadTrip t) {
        Breakdown b = new Breakdown().perVehicle().method("TAXI_OFFICIAL");
        Optional<CostParameterService.Param> p = params.published("TAXI_OFFICIAL", t.regionId(), t.departure().toLocalDate());
        if (p.isEmpty()) return new Result(b.unavailable("Tabela oficial de táxi não cadastrada para a região; sem preço apresentado.").build(), null, null);
        CostParameterService.Param pp = p.get();
        boolean flag2 = isFlag2(pp, t.departure());
        double perKm = flag2 ? pp.num("perKmFlag2").orElse(pp.num("perKm").orElse(0.0)) : pp.num("perKm").orElse(0.0);
        double base = pp.num("flagFare").orElse(0.0);
        double v = base + perKm * t.distanceMeters() / 1000.0;
        String status = "OFFICIAL".equals(pp.evidenceType()) ? "OFFICIAL" : "ESTIMATED";
        b.method(pp.label()).item("TAXI_METER", null, Breakdown.money(v), status, pp.source(),
                "Bandeirada + quilometragem (" + (flag2 ? "bandeira 2" : "bandeira 1") + ")", pp.params(), pp.validFrom().toString());
        if (pp.num("perHourStopped").isPresent()) b.missing("Tempo parado cobrado pelo taxímetro (depende do trânsito)");
        if (Boolean.TRUE.equals(t.hasToll())) b.missing("Pedágio da rota");
        return new Result(b.build(), null, null);
    }

    private static boolean isFlag2(CostParameterService.Param p, LocalDateTime when) {
        Object hours = p.params().get("flag2Hours"); // ex.: "20-6"
        boolean sunday = Boolean.TRUE.equals(p.params().get("flag2Sundays")) && when.getDayOfWeek() == DayOfWeek.SUNDAY;
        if (hours instanceof String s && s.matches("\\d{1,2}-\\d{1,2}")) {
            int a = Integer.parseInt(s.split("-")[0]), z = Integer.parseInt(s.split("-")[1]), h = when.getHour();
            boolean in = a <= z ? (h >= a && h < z) : (h >= a || h < z);
            return in || sunday;
        }
        return sunday;
    }

    /** Carro/moto por aplicativo: cotação informada &gt; modelo publicado &gt; simulação com parâmetros do visitante. */
    public Result rideHail(String category, RoadTrip t, Dto.RideHailInput in) {
        Breakdown b = new Breakdown().perVehicle();
        b.assume("Carro por aplicativo: valor não é cotação da empresa e não implica disponibilidade de motorista.");
        if (in != null && in.quoteAmount() != null) {
            b.method("RIDE_HAIL_QUOTE").item("RIDE_HAIL_QUOTE", null, in.quoteAmount().setScale(2, java.math.RoundingMode.HALF_UP), "OBSERVED",
                    "Cotação informada por você" + (in.quoteObservedAt() != null ? " em " + in.quoteObservedAt() : ""), "Cotação do aplicativo", null, in.quoteObservedAt());
            return new Result(b.build(), null, null);
        }
        Optional<PriceStudyService.Estimate> e = priceStudy.estimate(category, t.regionId(), t.distanceMeters(), t.durationSeconds(), t.departure().getHour());
        if (e.isPresent()) {
            PriceStudyService.Estimate est = e.get();
            Map<String, Object> pm = new LinkedHashMap<>();
            pm.put("samples", est.samples());
            pm.put("period", est.periodFrom() + " a " + est.periodTo());
            pm.put("metrics", est.metrics());
            if (est.hourSegment() != null) pm.put("hourSegment", est.hourSegment());
            b.method("RIDE_HAIL_MODEL v" + est.version()).range("RIDE_HAIL_MODEL", null, est.center(), est.low(), est.high(), "ESTIMATED",
                    "Estudo independente MetriCK (" + est.samples() + " observações voluntárias moderadas)", "Estimativa independente (faixa P10–P90)", pm, est.periodTo().toString());
            if (Boolean.TRUE.equals(t.hasToll())) b.warn("A rota tem via pedagiada; o pedágio pode ser cobrado à parte.");
            return new Result(b.build(), null, null);
        }
        if (in != null && in.simPerKm() != null) {
            double v = (in.simBase() == null ? 0 : in.simBase().doubleValue()) + in.simPerKm().doubleValue() * t.distanceMeters() / 1000.0
                    + (in.simPerMin() == null ? 0 : in.simPerMin().doubleValue()) * t.durationSeconds() / 60.0;
            if (in.simMinimum() != null) v = Math.max(v, in.simMinimum().doubleValue());
            b.method("RIDE_HAIL_SIM").item("RIDE_HAIL_SIM", null, Breakdown.money(v), "ESTIMATED", "Simulação com parâmetros informados por você",
                    "Simulação (sem confiança empírica)", Map.of("base", in.simBase() == null ? 0 : in.simBase(), "perKm", in.simPerKm(),
                            "perMin", in.simPerMin() == null ? 0 : in.simPerMin()), null);
            return new Result(b.build(), null, null);
        }
        return new Result(b.method("RIDE_HAIL_MODEL").unavailable(
                "Sem dados suficientes para estimar: informe uma cotação do aplicativo ou parâmetros de simulação. A estimativa independente depende de observações voluntárias.")
                .build(), null, null);
    }

    public Result transit(FareService.FareQuote fq, int passengers) {
        Breakdown b = new Breakdown().method("TRANSIT_FARE");
        if (passengers <= 1) b.addAll(fq.items());
        else for (Dto.CostItem i : fq.items()) {
            b.items.add(new Dto.CostItem(i.component(), i.legSequence(), i.amount() == null ? null : i.amount().multiply(BigDecimal.valueOf(passengers)),
                    null, null, i.currency(), passengers + " pessoas", i.source(), i.parameters(), i.validAt(), i.applicable(), i.status(),
                    i.label() + " × " + passengers));
        }
        if (passengers > 1) b.assume("Bilhetes individuais: o valor é multiplicado pelo número de pessoas, sem divisão.");
        fq.unknownItems().forEach(b::missing);
        fq.assumptions().forEach(b::assume);
        fq.warnings().forEach(b::warn);
        return new Result(b.build(), null, null);
    }
}
