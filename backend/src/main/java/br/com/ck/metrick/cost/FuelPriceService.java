package br.com.ck.metrick.cost;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/** Preços médios de combustíveis da versão ANP ativa (levantamento semanal por município). */
@Service
public class FuelPriceService {
    public static final Map<String, String> PRODUCTS = Map.of(
            "GASOLINA_COMUM", "GASOLINA COMUM", "GASOLINA_ADITIVADA", "GASOLINA ADITIVADA", "ETANOL", "ETANOL HIDRATADO",
            "DIESEL_S10", "OLEO DIESEL S10", "DIESEL", "OLEO DIESEL", "GNV", "GNV");

    private final JdbcClient jdbc;

    public FuelPriceService(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    public record FuelPrice(String municipalityCode, String municipalityName, String product, String unit, BigDecimal mean, BigDecimal min,
                            BigDecimal max, Integer stations, LocalDate periodStart, LocalDate periodEnd, String sourceUrl) {}

    public Optional<FuelPrice> price(String municipalityCode, String fuelCode) {
        String product = PRODUCTS.get(fuelCode);
        if (product == null || municipalityCode == null) return Optional.empty();
        return jdbc.sql("""
                SELECT f.municipality_code, t.name, f.product, f.unit, f.mean_price, f.min_price, f.max_price, f.stations, f.period_start, f.period_end, dv.source_url
                FROM fuel_price f JOIN dataset_version dv ON dv.id = f.dataset_version_id AND dv.status = 'ACTIVE'
                LEFT JOIN territory_unit t ON t.kind = 'MUNICIPALITY' AND t.code = f.municipality_code
                WHERE f.municipality_code = :m AND f.product = :p ORDER BY f.period_end DESC LIMIT 1""")
                .param("m", municipalityCode).param("p", product)
                .query((rs, i) -> new FuelPrice(rs.getString(1), rs.getString(2), rs.getString(3), rs.getString(4), rs.getBigDecimal(5),
                        rs.getBigDecimal(6), rs.getBigDecimal(7), (Integer) rs.getObject(8), rs.getDate(9).toLocalDate(), rs.getDate(10).toLocalDate(),
                        rs.getString(11)))
                .optional();
    }

    public List<Map<String, Object>> all() {
        return jdbc.sql("""
                SELECT f.municipality_code, t.name AS municipality, f.product, f.unit, f.mean_price, f.min_price, f.max_price, f.stations,
                  f.period_start, f.period_end
                FROM fuel_price f JOIN dataset_version dv ON dv.id = f.dataset_version_id AND dv.status = 'ACTIVE'
                LEFT JOIN territory_unit t ON t.kind = 'MUNICIPALITY' AND t.code = f.municipality_code
                ORDER BY t.name, f.product""").query().listOfRows();
    }
}
