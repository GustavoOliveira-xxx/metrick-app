package br.com.ck.metrick.journey;

import jakarta.validation.Valid;
import jakarta.validation.constraints.DecimalMax;
import jakarta.validation.constraints.DecimalMin;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

import java.math.BigDecimal;
import java.util.List;
import java.util.Map;

/** Contratos públicos de comparação de deslocamentos (seção 11.1 da especificação). */
public final class Dto {
    private Dto() {}

    public record Place(
            @NotNull @DecimalMin("-90") @DecimalMax("90") Double lat,
            @NotNull @DecimalMin("-180") @DecimalMax("180") Double lon,
            @Size(max = 200) String label) {}

    /** Parâmetros individuais opcionais. Nada aqui é persistido no servidor. */
    public record VehiclePreferences(
            @DecimalMin("0.5") @DecimalMax("80") BigDecimal carKmPerLiter,
            @Size(max = 32) String carFuel,                 // GASOLINA_COMUM, ETANOL, DIESEL_S10, GNV
            @DecimalMin("0.5") @DecimalMax("80") BigDecimal motoKmPerLiter,
            @Size(max = 32) String motoFuel,
            @DecimalMin("0.01") @DecimalMax("20") BigDecimal fuelPricePerLiter, // preço informado pelo visitante
            @DecimalMin("0.01") @DecimalMax("1") BigDecimal evKwhPerKm,
            @DecimalMin("0.01") @DecimalMax("10") BigDecimal evPricePerKwh,
            @DecimalMin("0") @DecimalMax("0.5") BigDecimal evChargingLoss,
            @DecimalMin("0") @DecimalMax("10") BigDecimal economicCostPerKm) {}

    public record RideHailInput(
            @DecimalMin("0.01") @DecimalMax("2000") BigDecimal quoteAmount,
            @Size(max = 40) String quoteObservedAt,
            @DecimalMin("0") @DecimalMax("200") BigDecimal simBase,
            @DecimalMin("0") @DecimalMax("50") BigDecimal simPerKm,
            @DecimalMin("0") @DecimalMax("20") BigDecimal simPerMin,
            @DecimalMin("0") @DecimalMax("200") BigDecimal simMinimum) {}

    public record JourneyQuery(
            @Size(max = 64) String requestId,
            @NotNull @Valid Place origin,
            @NotNull @Valid Place destination,
            @Size(max = 40) String departureAt,              // ISO local (America/Sao_Paulo); vazio = agora
            @Size(max = 12) List<@Size(max = 32) String> modes,
            @Valid VehiclePreferences vehiclePreferences,
            @Size(max = 32) String paymentCondition,         // CARD (padrão), VALE_TRANSPORTE, NO_INTEGRATION
            @DecimalMin("0") @DecimalMax("500") BigDecimal parkingCost,
            @DecimalMin("0") @DecimalMax("500") BigDecimal tollCost,
            @Min(1) @Max(8) Integer passengers,
            Boolean includeEconomicCost,
            Boolean wheelchair,
            @Valid RideHailInput rideHail) {}

    public record CostItem(String component, Integer legSequence, BigDecimal amount, BigDecimal amountLow, BigDecimal amountHigh,
                           String currency, String unit, String source, Map<String, Object> parameters, String validAt,
                           boolean applicable, String status, String label) {}

    public record CostBreakdown(String currency, String status, BigDecimal total, BigDecimal subtotalKnown,
                                BigDecimal intervalLow, BigDecimal intervalHigh, List<CostItem> items, List<String> unknownItems,
                                Map<String, Boolean> feesIncluded, String methodVersion, List<String> assumptions,
                                List<String> warnings, String perUnit, BigDecimal economicCost) {}

    public record JourneyLeg(int sequence, String mode, double[] from, double[] to, String fromName, String toName,
                             int distanceMeters, int durationSeconds, String departure, String arrival,
                             Map<String, Object> route, List<String> stopIds, Integer waitSeconds,
                             BigDecimal estimatedCost, List<double[]> geometry, String source, String status, List<String> notes) {}

    public record Coverage(String level, String description) {}

    public record JourneyAlternative(String id, String title, List<String> modes, List<JourneyLeg> orderedLegs,
                                     int distanceMeters, int durationSeconds, Integer waitSeconds, int walkingDistanceMeters,
                                     int transfers, String departure, String arrival, CostBreakdown cost, Coverage coverage,
                                     String routingProvider, List<String> warnings, String routeDataVersion,
                                     Double emissionsKgCo2, Map<String, Object> extras) {}

    public record ModeStatus(String mode, String status, String message) {}

    public record JourneyResponse(String requestId, String regionCode, String regionName, String departureAt,
                                  List<JourneyAlternative> alternatives, List<ModeStatus> modes, List<String> warnings,
                                  Map<String, Object> sorting, List<Map<String, Object>> notices) {}
}
