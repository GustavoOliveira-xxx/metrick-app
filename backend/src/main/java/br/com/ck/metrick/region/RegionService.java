package br.com.ck.metrick.region;

import br.com.ck.metrick.common.ApiException;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

import java.util.List;
import java.util.Map;
import java.util.Optional;

@Service
public class RegionService {
    private final JdbcClient jdbc;

    public RegionService(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    public record RegionRef(long id, String code, String name, String municipalityCode, String timezone, String status,
                            double[] extent) {}

    private static final String SELECT = """
            SELECT id, code, name, municipality_code, timezone, status,
              ST_XMin(routing_extent) x0, ST_YMin(routing_extent) y0, ST_XMax(routing_extent) x1, ST_YMax(routing_extent) y1
            FROM region""";

    private RegionRef map(Map<String, Object> r) {
        double[] ext = r.get("x0") == null ? null : new double[]{((Number) r.get("x0")).doubleValue(), ((Number) r.get("y0")).doubleValue(),
                ((Number) r.get("x1")).doubleValue(), ((Number) r.get("y1")).doubleValue()};
        return new RegionRef(((Number) r.get("id")).longValue(), (String) r.get("code"), (String) r.get("name"),
                (String) r.get("municipality_code"), (String) r.get("timezone"), (String) r.get("status"), ext);
    }

    public Optional<RegionRef> byCode(String code) {
        return jdbc.sql(SELECT + " WHERE code = :c").param("c", code).query().listOfRows().stream().findFirst().map(this::map);
    }

    public RegionRef require(String code) {
        return byCode(code).orElseThrow(() -> ApiException.notFound("Região"));
    }

    public Optional<RegionRef> pilot() {
        return jdbc.sql(SELECT + " WHERE is_pilot ORDER BY id LIMIT 1").query().listOfRows().stream().findFirst().map(this::map);
    }

    /** Região ATIVA cujo limite contém o ponto. */
    public Optional<RegionRef> containing(double lat, double lon) {
        return jdbc.sql(SELECT + " WHERE status = 'ACTIVE' AND ST_Contains(boundary, ST_SetSRID(ST_MakePoint(:lon,:lat),4326)) LIMIT 1")
                .param("lat", lat).param("lon", lon).query().listOfRows().stream().findFirst().map(this::map);
    }

    /** Região ATIVA cuja extensão de roteamento contém o ponto. */
    public Optional<RegionRef> extentContaining(double lat, double lon) {
        return jdbc.sql(SELECT + " WHERE status = 'ACTIVE' AND ST_Contains(routing_extent, ST_SetSRID(ST_MakePoint(:lon,:lat),4326)) ORDER BY is_pilot DESC LIMIT 1")
                .param("lat", lat).param("lon", lon).query().listOfRows().stream().findFirst().map(this::map);
    }

    public Optional<String> municipalityAt(double lat, double lon) {
        return jdbc.sql("""
                SELECT code FROM territory_unit WHERE kind = 'MUNICIPALITY'
                AND ST_Contains(geom, ST_SetSRID(ST_MakePoint(:lon,:lat),4326)) LIMIT 1""")
                .param("lat", lat).param("lon", lon).query(String.class).optional();
    }

    public Optional<String> municipalityName(String code) {
        return jdbc.sql("SELECT name FROM territory_unit WHERE kind='MUNICIPALITY' AND code = :c").param("c", code).query(String.class).optional();
    }

    public List<Map<String, Object>> listPublic() {
        return jdbc.sql("""
                SELECT code, name, municipality_code, timezone, status, is_pilot, coverage_notes, config::text AS config,
                  ST_AsGeoJSON(boundary, 6)::text AS boundary, ST_AsGeoJSON(routing_extent, 6)::text AS routing_extent,
                  ST_XMin(routing_extent) AS min_lon, ST_YMin(routing_extent) AS min_lat,
                  ST_XMax(routing_extent) AS max_lon, ST_YMax(routing_extent) AS max_lat
                FROM region WHERE status = 'ACTIVE' ORDER BY is_pilot DESC, name""").query().listOfRows();
    }
}
