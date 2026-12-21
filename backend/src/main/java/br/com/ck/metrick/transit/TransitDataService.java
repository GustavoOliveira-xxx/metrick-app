package br.com.ck.metrick.transit;

import br.com.ck.metrick.catalog.DatasetService;
import br.com.ck.metrick.common.ApiException;
import br.com.ck.metrick.config.MetrickProperties;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.Map;

/** Ciclo de vida das versões GTFS: obtenção na fonte oficial, importação, ativação e recarga da rede em memória. */
@Service
public class TransitDataService {
    private static final Logger log = LoggerFactory.getLogger(TransitDataService.class);

    private final GtfsImporter importer;
    private final DatasetService datasets;
    private final RuntimeData runtime;
    private final JdbcClient jdbc;
    private final TransactionTemplate tx;
    private final HttpClient http;
    private final ObjectMapper json;
    private final MetrickProperties props;

    public TransitDataService(GtfsImporter importer, DatasetService datasets, RuntimeData runtime, JdbcClient jdbc, TransactionTemplate tx,
                              HttpClient http, ObjectMapper json, MetrickProperties props) {
        this.importer = importer;
        this.datasets = datasets;
        this.runtime = runtime;
        this.jdbc = jdbc;
        this.tx = tx;
        this.http = http;
        this.json = json;
        this.props = props;
    }

    public record Download(Path file, String url, OffsetDateTime lastModified) {}

    /** Localiza o arquivo GTFS mais recente publicado no portal de dados abertos da ARTESP (CKAN) e o baixa. */
    public Download downloadArtesp() throws IOException, InterruptedException {
        String url = props.data().artespGtfsUrl();
        OffsetDateTime modified = null;
        if (url == null || url.isBlank()) {
            HttpResponse<String> r = http.send(HttpRequest.newBuilder(URI.create(props.data().artespPackageApi()))
                    .timeout(Duration.ofSeconds(30)).header("User-Agent", "MetriCK/1.0").GET().build(), HttpResponse.BodyHandlers.ofString());
            if (r.statusCode() != 200) throw new IOException("Portal ARTESP respondeu HTTP " + r.statusCode());
            JsonNode best = null;
            for (JsonNode res : json.readTree(r.body()).path("result").path("resources")) {
                String u = res.path("url").asString("");
                if (!u.toLowerCase().endsWith(".zip")) continue;
                if (best == null || res.path("last_modified").asString("").compareTo(best.path("last_modified").asString("")) > 0
                        && !res.path("last_modified").asString("").isEmpty()) best = res;
            }
            if (best == null) throw new IOException("Nenhum arquivo GTFS (.zip) encontrado no conjunto de dados da ARTESP.");
            url = best.path("url").asString();
            String lm = best.path("last_modified").asString(best.path("created").asString(""));
            if (!lm.isEmpty()) {
                try { modified = java.time.LocalDateTime.parse(lm).atOffset(ZoneOffset.UTC); } catch (Exception ignored) { }
            }
        }
        Path tmp = Files.createTempFile("artesp-gtfs-", ".zip");
        HttpResponse<Path> r = http.send(HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofMinutes(10))
                .header("User-Agent", "MetriCK/1.0").GET().build(), HttpResponse.BodyHandlers.ofFile(tmp));
        if (r.statusCode() != 200) {
            Files.deleteIfExists(tmp);
            throw new IOException("Download do GTFS ARTESP respondeu HTTP " + r.statusCode());
        }
        log.info("GTFS ARTESP baixado de {} ({} bytes)", url, Files.size(tmp));
        return new Download(tmp, url, modified != null ? modified : OffsetDateTime.now());
    }

    public GtfsImporter.Result importFile(Path zip, String sourceCode, long regionId, String sourceUrl, OffsetDateTime collectedAt, Long adminId)
            throws IOException {
        double[] extent = jdbc.sql("""
                SELECT ARRAY[ST_XMin(routing_extent), ST_YMin(routing_extent), ST_XMax(routing_extent), ST_YMax(routing_extent)]
                FROM region WHERE id = :r AND routing_extent IS NOT NULL""").param("r", regionId)
                .query((rs, i) -> {
                    Double[] a = (Double[]) rs.getArray(1).getArray();
                    return new double[]{a[0], a[1], a[2], a[3]};
                }).optional().orElseThrow(() -> ApiException.validation("Região sem extensão de roteamento definida."));
        return importer.importZip(zip, sourceCode, regionId, extent, sourceUrl, collectedAt, adminId);
    }

    /** Ativa a versão GTFS, promove suas tarifas do feed e aposenta as da versão anterior da mesma fonte. */
    public void activate(long datasetVersionId) {
        String kind = jdbc.sql("SELECT kind FROM dataset_version WHERE id = :id").param("id", datasetVersionId).query(String.class).optional()
                .orElseThrow(() -> ApiException.notFound("Versão de dados"));
        if (!"GTFS".equals(kind)) throw ApiException.validation("A versão informada não é GTFS.");
        tx.executeWithoutResult(s -> {
            datasets.activate(datasetVersionId);
            jdbc.sql("""
                    UPDATE fare_product SET status = 'RETIRED', valid_to = GREATEST(valid_from, CURRENT_DATE - 1)
                    WHERE origin = 'GTFS' AND status IN ('ACTIVE','PENDING') AND dataset_version_id <> :d AND dataset_version_id IN (
                      SELECT id FROM dataset_version WHERE source_id = (SELECT source_id FROM dataset_version WHERE id = :d))""")
                    .param("d", datasetVersionId).update();
            jdbc.sql("UPDATE fare_product SET status = 'ACTIVE' WHERE dataset_version_id = :d AND status = 'PENDING'")
                    .param("d", datasetVersionId).update();
        });
        runtime.reloadTransit();
    }

    public Map<String, Object> fetchAndActivateArtesp(long regionId, Long adminId, java.util.function.Consumer<String> progress) throws Exception {
        progress.accept("Baixando GTFS no portal de dados abertos da ARTESP");
        Download d = downloadArtesp();
        try {
            progress.accept("Validando e importando o GTFS (recorte da região)");
            GtfsImporter.Result r = importFile(d.file(), "ARTESP_GTFS", regionId, d.url(), d.lastModified(), adminId);
            if ("REJECTED".equals(r.status())) return Map.of("datasetVersionId", r.datasetVersionId(), "status", r.status(), "errors", r.errors());
            boolean active = "ACTIVE".equals(jdbc.sql("SELECT status FROM dataset_version WHERE id = :id").param("id", r.datasetVersionId())
                    .query(String.class).single());
            if (!active) {
                progress.accept("Ativando a versão importada");
                activate(r.datasetVersionId());
            }
            return Map.of("datasetVersionId", r.datasetVersionId(), "status", r.duplicate() ? "DUPLICATE" : "ACTIVE", "stats", r.stats(),
                    "warnings", r.warnings());
        } finally {
            Files.deleteIfExists(d.file());
        }
    }
}
