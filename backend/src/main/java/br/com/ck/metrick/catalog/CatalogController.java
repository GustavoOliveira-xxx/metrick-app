package br.com.ck.metrick.catalog;

import br.com.ck.metrick.common.ApiException;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.time.Duration;
import java.util.List;
import java.util.Map;

/** Camadas do mapa e fontes de dados (transparência: licença, atribuição, versão, cobertura). */
@RestController
@RequestMapping("/api/v1")
public class CatalogController {
    private final JdbcClient jdbc;

    public CatalogController(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    @GetMapping("/layers")
    public List<Map<String, Object>> layers(@RequestParam(defaultValue = "taboao-da-serra") String region) {
        return jdbc.sql("""
                SELECT l.code, l.name, l.description, l.category, l.geometry_type, l.style::text AS style, l.feature_count,
                       l.updated_at, s.name AS source_name, s.attribution, s.license, dv.version_label, dv.collected_at
                FROM map_layer l JOIN region r ON r.id = l.region_id
                LEFT JOIN dataset_version dv ON dv.id = l.dataset_version_id
                LEFT JOIN data_source s ON s.id = dv.source_id
                WHERE r.code = :r AND l.active ORDER BY l.category, l.name""").param("r", region).query().listOfRows();
    }

    @GetMapping(value = "/layers/{code}/data", produces = "application/geo+json")
    public ResponseEntity<String> layerData(@PathVariable String code, @RequestParam(defaultValue = "taboao-da-serra") String region) {
        String data = jdbc.sql("""
                SELECT l.data::text FROM map_layer l JOIN region r ON r.id = l.region_id
                WHERE r.code = :r AND l.code = :c AND l.active""").param("r", region).param("c", code)
                .query(String.class).optional().orElseThrow(() -> ApiException.notFound("Camada"));
        return ResponseEntity.ok().cacheControl(CacheControl.maxAge(Duration.ofHours(6)).cachePublic())
                .contentType(MediaType.parseMediaType("application/geo+json")).body(data);
    }

    @GetMapping("/sources")
    public List<Map<String, Object>> sources() {
        return jdbc.sql("""
                SELECT s.code, s.name, s.publisher, s.url, s.license, s.attribution, s.description,
                  (SELECT json_agg(json_build_object('kind', dv.kind, 'version', dv.version_label, 'collectedAt', dv.collected_at,
                     'importedAt', dv.imported_at, 'validFrom', dv.valid_from, 'validTo', dv.valid_to, 'warnings', dv.warnings,
                     'coverage', dv.coverage, 'sourceUrl', dv.source_url) ORDER BY dv.kind)::text
                   FROM dataset_version dv WHERE dv.source_id = s.id AND dv.status = 'ACTIVE') AS active_versions
                FROM data_source s ORDER BY s.id""").query().listOfRows();
    }
}
