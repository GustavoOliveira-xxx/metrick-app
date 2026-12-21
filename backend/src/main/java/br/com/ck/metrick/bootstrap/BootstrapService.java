package br.com.ck.metrick.bootstrap;

import br.com.ck.metrick.catalog.DatasetService;
import br.com.ck.metrick.catalog.ImportService;
import br.com.ck.metrick.config.MetrickProperties;
import br.com.ck.metrick.jobs.JobService;
import br.com.ck.metrick.transit.RuntimeData;
import br.com.ck.metrick.transit.TransitDataService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.event.EventListener;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.OffsetDateTime;
import java.util.*;

/**
 * Carga inicial idempotente a partir dos artefatos reprodutíveis em data/artifacts (gerados de fontes oficiais e abertas
 * por data/scripts) e do GTFS oficial da ARTESP. Nada é inventado: cada etapa só roda se o artefato existir.
 * Executa em segundo plano para que o serviço responda (health) enquanto carrega.
 */
@Service
public class BootstrapService {
    private static final Logger log = LoggerFactory.getLogger(BootstrapService.class);
    public static final String PILOT_CODE = "taboao-da-serra";
    private static final String PILOT_MUNICIPALITY = "3552809";

    private final JdbcClient jdbc;
    private final ImportService imports;
    private final DatasetService datasets;
    private final TransitDataService transitData;
    private final RuntimeData runtime;
    private final JobService jobs;
    private final ObjectMapper json;
    private final MetrickProperties props;
    private final ApplicationEventPublisher events;
    private volatile String state = "PENDING";
    private volatile String message = "";

    public BootstrapService(JdbcClient jdbc, ImportService imports, DatasetService datasets, TransitDataService transitData, RuntimeData runtime,
                            JobService jobs, ObjectMapper json, MetrickProperties props, ApplicationEventPublisher events) {
        this.jdbc = jdbc;
        this.imports = imports;
        this.datasets = datasets;
        this.transitData = transitData;
        this.runtime = runtime;
        this.jobs = jobs;
        this.json = json;
        this.props = props;
        this.events = events;
    }

    /** Publicado ao fim da carga, para recálculos dependentes (ex.: indicadores). */
    public record Completed(boolean dataChanged) {}

    public String state() { return state; }
    public String message() { return message; }

    @EventListener(ApplicationReadyEvent.class)
    public void onReady() {
        jobs.failInterrupted();
        Thread t = new Thread(this::run, "metrick-bootstrap");
        t.setDaemon(true);
        t.start();
    }

    private void step(String m) {
        message = m;
        log.info("Carga inicial: {}", m);
    }

    void run() {
        state = "RUNNING";
        boolean changed = false;
        try {
            Path dir = Path.of(props.data().artifactsDir());
            if (props.data().bootstrap() && Files.isDirectory(dir)) {
                changed |= ensurePilotRegion(dir);
                long regionId = jdbc.sql("SELECT id FROM region WHERE code = :c").param("c", PILOT_CODE).query(Long.class).single();
                changed |= territory(dir);
                changed |= layers(dir, regionId);
                changed |= walkGraph(dir);
                changed |= fileDataset(dir.resolve("emtu_fares.json"), "FARE_TABLE", "EMTU_FARES", "", regionId,
                        "Tarifas e integrações EMTU (consulta pública de linhas)");
                changed |= fileDataset(dir.resolve("anp_prices.json"), "FUEL_PRICES", "ANP_LPC", "", null, "Preços de combustíveis ANP (resumo semanal)");
            } else {
                log.info("Carga inicial por artefatos desativada ou diretório ausente: {}", dir.toAbsolutePath());
            }
            runtime.reloadWalk();
            Optional<Long> pilot = jdbc.sql("SELECT id FROM region WHERE code = :c").param("c", PILOT_CODE).query(Long.class).optional();
            if (props.data().bootstrap() && pilot.isPresent() && datasets.activeIds("GTFS").isEmpty()) {
                step("Obtendo GTFS oficial da ARTESP");
                try {
                    Map<String, Object> r = transitData.fetchAndActivateArtesp(pilot.get(), null, this::step);
                    log.info("GTFS ARTESP: {}", r.get("status"));
                    changed = true;
                } catch (Exception e) {
                    log.error("Não foi possível obter o GTFS da ARTESP agora; tente pelo painel administrativo.", e);
                    message = "GTFS ARTESP indisponível na carga inicial: " + e.getMessage();
                }
            }
            runtime.reloadTransit();
            state = "DONE";
            if (!message.startsWith("GTFS ARTESP indisponível")) message = "Concluída";
            events.publishEvent(new Completed(changed));
        } catch (Exception e) {
            state = "FAILED";
            message = "Falha na carga inicial: " + e.getMessage();
            log.error(message, e);
            runtime.reloadAll();
        }
    }

    private boolean ensurePilotRegion(Path dir) throws Exception {
        if (jdbc.sql("SELECT count(*) FROM region WHERE code = :c").param("c", PILOT_CODE).query(Integer.class).single() > 0) return false;
        Path boundary = dir.resolve("municipio_" + PILOT_MUNICIPALITY + ".geojson");
        Path extent = dir.resolve("routing_extent.json");
        if (!Files.exists(boundary) || !Files.exists(extent)) return false;
        step("Criando a região piloto");
        JsonNode b = json.readTree(Files.readAllBytes(boundary));
        JsonNode e = json.readTree(Files.readAllBytes(extent));
        JsonNode bbox = e.path("bbox");
        ObjectNode config = json.createObjectNode();
        config.put("municipalityCode", PILOT_MUNICIPALITY);
        config.put("defaultZoom", 13);
        config.put("timezone", "America/Sao_Paulo");
        config.put("currency", "BRL");
        config.put("routingExtentMethod", e.path("method").asString(""));
        ArrayNode modes = config.putArray("enabledModes");
        for (String m : List.of("WALK", "BIKE", "CAR", "MOTO", "EV", "TRANSIT", "RIDE_HAIL", "TAXI", "WHEELCHAIR")) modes.add(m);
        jdbc.sql("""
                INSERT INTO region(code, name, municipality_code, status, is_pilot, boundary, routing_extent, config, coverage_notes)
                VALUES (:c, 'Taboão da Serra', :m, 'ACTIVE', TRUE,
                  ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON(:b), 4326)), ST_MakeEnvelope(:x0, :y0, :x1, :y1, 4326), CAST(:cfg AS jsonb), :notes)""")
                .param("c", PILOT_CODE).param("m", PILOT_MUNICIPALITY).param("b", json.writeValueAsString(b.path("geometry")))
                .param("x0", bbox.get(0).asDouble()).param("y0", bbox.get(1).asDouble()).param("x1", bbox.get(2).asDouble()).param("y1", bbox.get(3).asDouble())
                .param("cfg", json.writeValueAsString(config))
                .param("notes", """
                        Origem e destino podem estar em Taboão da Serra ou na área de roteamento (municípios vizinhos atendidos pelas linhas \
                        intermunicipais que passam pela cidade). Transporte coletivo: linhas metropolitanas ARTESP/EMTU (GTFS oficial). \
                        Linhas municipais de Taboão da Serra, ônibus SPTrans, Metrô e CPTM ainda não possuem dados oficiais carregados.""")
                .update();
        return true;
    }

    private boolean territory(Path dir) throws Exception {
        boolean changed = false;
        Path munList = dir.resolve("municipalities.json");
        if (Files.exists(munList)) {
            JsonNode list = json.readTree(Files.readAllBytes(munList));
            ObjectNode fc = json.createObjectNode();
            fc.put("type", "FeatureCollection");
            ArrayNode feats = fc.putArray("features");
            for (JsonNode m : list.path("municipalities")) {
                Path f = dir.resolve("municipio_" + m.path("code").asString() + ".geojson");
                if (!Files.exists(f)) continue;
                ObjectNode feat = (ObjectNode) json.readTree(Files.readAllBytes(f));
                ObjectNode p = (ObjectNode) feat.path("properties");
                p.put("population", m.path("population2022").asInt());
                feats.add(feat);
            }
            if (!feats.isEmpty()) changed |= ingest("TERRITORY", "IBGE_MALHAS", "MUNICIPALITY", null,
                    "Municípios (IBGE malhas 2022 + Censo 2022)", json.writeValueAsBytes(fc), "https://www.ibge.gov.br/geociencias/organizacao-do-territorio/malhas-territoriais.html", Map.of());
        }
        Path sectors = dir.resolve("setores_" + PILOT_MUNICIPALITY + ".geojson");
        if (Files.exists(sectors)) changed |= ingest("TERRITORY", "IBGE_MALHAS", "CENSUS_SECTOR", null,
                "Setores censitários de Taboão da Serra (Censo 2022)", Files.readAllBytes(sectors),
                "https://www.ibge.gov.br/estatisticas/sociais/trabalho/22827-censo-demografico-2022.html", Map.of());
        return changed;
    }

    private boolean layers(Path dir, long regionId) throws Exception {
        boolean changed = false;
        for (String code : ImportService.LAYER_META.keySet()) {
            Path f = dir.resolve("layer_" + code + ".geojson");
            if (Files.exists(f)) changed |= ingest("LAYER", "OSM", code, regionId, "Camada " + code + " (OpenStreetMap)", Files.readAllBytes(f),
                    "https://www.openstreetmap.org/copyright", Map.of());
        }
        return changed;
    }

    private boolean walkGraph(Path dir) throws Exception {
        Path f = dir.resolve("walk_graph.bin");
        if (!Files.exists(f)) return false;
        return ingest("WALK_GRAPH", "OSM", "", null, "Grafo pedonal (OpenStreetMap)", Files.readAllBytes(f), "https://www.openstreetmap.org/copyright", Map.of());
    }

    private boolean fileDataset(Path f, String kind, String source, String subject, Long regionId, String label) throws Exception {
        if (!Files.exists(f)) return false;
        byte[] data = Files.readAllBytes(f);
        JsonNode root = json.readTree(data);
        String url = root.path("sourceUrl").asString(root.path("source").asString(null));
        return ingest(kind, source, subject, regionId, label, data, url, Map.of());
    }

    /** Importa e ativa, somente se for um arquivo novo; versões já ativas permanecem. */
    private boolean ingest(String kind, String source, String subject, Long regionId, String label, byte[] data, String url,
                           Map<String, Object> meta) {
        step("Importando " + label);
        ImportService.Outcome o = imports.importData(new ImportService.Request(kind, source, subject, regionId, label, data, url,
                collectedAt(data), meta, null));
        if (!o.errors().isEmpty()) {
            log.warn("{} rejeitado: {}", label, o.errors());
            return false;
        }
        String status = jdbc.sql("SELECT status FROM dataset_version WHERE id = :id").param("id", o.datasetVersionId()).query(String.class).single();
        // Uma versão substituída (SUPERSEDED) ou pendente de revisão não é reativada automaticamente se já houver outra ativa.
        boolean hasActive = jdbc.sql("""
                SELECT count(*) FROM dataset_version dv JOIN data_source s ON s.id = dv.source_id
                WHERE dv.kind = :k AND s.code = :s AND dv.subject = :sub AND COALESCE(dv.region_id,0) = COALESCE(:r,0) AND dv.status = 'ACTIVE'""")
                .param("k", kind).param("s", source).param("sub", subject).param("r", regionId).query(Integer.class).single() > 0;
        if ("ACTIVE".equals(status) || (hasActive && o.duplicate())) return false;
        if (hasActive && !o.duplicate()) {
            // Artefato novo no pacote da aplicação: segue o fluxo normal e substitui a versão anterior.
            log.info("Nova versão de {} encontrada nos artefatos; ativando.", label);
        }
        imports.activate(o.datasetVersionId());
        return true;
    }

    private OffsetDateTime collectedAt(byte[] data) {
        try {
            if (data.length > 0 && data[0] == '{') {
                JsonNode r = json.readTree(data);
                String c = r.path("collectedAt").asString("");
                if (!c.isEmpty()) return OffsetDateTime.parse(c);
            }
        } catch (Exception ignored) { }
        return OffsetDateTime.now();
    }
}
