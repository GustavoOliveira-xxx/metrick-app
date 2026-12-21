package br.com.ck.metrick.transit;

import br.com.ck.metrick.catalog.DatasetService;
import br.com.ck.metrick.config.MetrickProperties;
import br.com.ck.metrick.walk.WalkGraph;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;

import java.time.LocalDate;
import java.util.*;

/**
 * Mantém em memória o grafo pedonal e a rede de transporte das versões ATIVAS.
 * Recarregado após ativações; falhas deixam a versão anterior em uso (resiliência).
 */
@Component
public class RuntimeData {
    private static final Logger log = LoggerFactory.getLogger(RuntimeData.class);

    private final JdbcClient jdbc;
    private final DatasetService datasets;
    private final MetrickProperties props;
    private volatile WalkGraph walk;
    private volatile long walkVersion = -1;
    private volatile TransitNetwork transit;
    private volatile String lastError;

    public RuntimeData(JdbcClient jdbc, DatasetService datasets, MetrickProperties props) {
        this.jdbc = jdbc;
        this.datasets = datasets;
        this.props = props;
    }

    public WalkGraph walk() { return walk; }
    public long walkVersion() { return walkVersion; }
    public TransitNetwork transit() { return transit; }
    public String lastError() { return lastError; }

    public synchronized void reloadAll() {
        reloadWalk();
        reloadTransit();
    }

    public synchronized void reloadWalk() {
        try {
            Optional<Long> id = datasets.activeIds("WALK_GRAPH").stream().findFirst();
            if (id.isEmpty()) { walk = null; walkVersion = -1; return; }
            if (id.get() == walkVersion && walk != null) return;
            WalkGraph g = WalkGraph.read(datasets.payload(id.get()));
            walk = g;
            walkVersion = id.get();
            log.info("Grafo pedonal ativo: versão {} ({} nós, {} arestas)", id.get(), g.nodeCount(), g.edgeCount());
        } catch (Exception e) {
            lastError = "Falha ao carregar grafo pedonal: " + e.getMessage();
            log.error(lastError, e);
        }
    }

    public synchronized void reloadTransit() {
        try {
            List<Long> ids = datasets.activeIds("GTFS");
            if (ids.isEmpty()) { transit = null; return; }
            // Várias fontes GTFS ativas (ex.: ARTESP + SPTrans) são combinadas em uma única rede.
            transit = build(ids);
            log.info("Rede de transporte ativa: versões {} ({} pontos, {} padrões)", ids, transit.stopCount, transit.patternCount);
        } catch (Exception e) {
            lastError = "Falha ao carregar rede de transporte: " + e.getMessage();
            log.error(lastError, e);
        }
    }

    private TransitNetwork build(List<Long> dsvs) {
        long started = System.currentTimeMillis();
        String in = String.join(",", dsvs.stream().map(String::valueOf).toList());
        String label = String.join(" + ", jdbc.sql("SELECT version_label FROM dataset_version WHERE id IN (" + in + ") ORDER BY id").query(String.class).list());
        List<String> warnings = new ArrayList<>();
        jdbc.sql("SELECT warnings::text FROM dataset_version WHERE id IN (" + in + ")").query(String.class).list()
                .forEach(w -> { if (w != null && w.length() > 2) warnings.add(w); });

        // Pontos
        List<Object[]> stops = jdbc.sql("SELECT id, external_id, name, ST_Y(geom), ST_X(geom) FROM transit_stop WHERE dataset_version_id IN (" + in + ") ORDER BY id")
                .query((rs, i) -> new Object[]{rs.getLong(1), rs.getString(2), rs.getString(3), rs.getDouble(4), rs.getDouble(5)}).list();
        int n = stops.size();
        long[] sDb = new long[n];
        String[] sExt = new String[n], sName = new String[n];
        double[] sLat = new double[n], sLon = new double[n];
        Map<Long, Integer> stopIdx = new HashMap<>();
        for (int i = 0; i < n; i++) {
            Object[] r = stops.get(i);
            sDb[i] = (Long) r[0]; sExt[i] = (String) r[1]; sName[i] = (String) r[2]; sLat[i] = (Double) r[3]; sLon[i] = (Double) r[4];
            stopIdx.put(sDb[i], i);
        }
        // Linhas
        List<Object[]> routes = jdbc.sql("SELECT id, external_id, short_name, long_name, network, color, route_type FROM transit_route WHERE dataset_version_id IN (" + in + ") ORDER BY id")
                .query((rs, i) -> new Object[]{rs.getLong(1), rs.getString(2), rs.getString(3), rs.getString(4), rs.getString(5), rs.getString(6), rs.getInt(7)}).list();
        int rn = routes.size();
        String[] rExt = new String[rn], rShort = new String[rn], rLong = new String[rn], rNet = new String[rn], rColor = new String[rn];
        int[] rType = new int[rn];
        Map<Long, Integer> routeIdx = new HashMap<>();
        for (int i = 0; i < rn; i++) {
            Object[] r = routes.get(i);
            routeIdx.put((Long) r[0], i);
            rExt[i] = (String) r[1]; rShort[i] = (String) r[2]; rLong[i] = (String) r[3]; rNet[i] = (String) r[4]; rColor[i] = (String) r[5]; rType[i] = (Integer) r[6];
        }
        // Padrões
        List<Object[]> pats = jdbc.sql("""
                SELECT p.id, p.route_id, p.headsign, CASE WHEN s.geom IS NULL THEN NULL ELSE ST_AsText(s.geom) END
                FROM transit_pattern p LEFT JOIN transit_shape s ON s.id = p.shape_id
                WHERE p.dataset_version_id IN (""" + in + ") ORDER BY p.id")
                .query((rs, i) -> new Object[]{rs.getLong(1), rs.getLong(2), rs.getString(3), rs.getString(4)}).list();
        int pn = pats.size();
        long[] pDb = new long[pn];
        int[] pRoute = new int[pn];
        String[] pHead = new String[pn];
        double[][] pShape = new double[pn][];
        Map<Long, Integer> patIdx = new HashMap<>();
        for (int i = 0; i < pn; i++) {
            Object[] r = pats.get(i);
            pDb[i] = (Long) r[0];
            patIdx.put(pDb[i], i);
            pRoute[i] = routeIdx.get((Long) r[1]);
            pHead[i] = (String) r[2];
            pShape[i] = parseLine((String) r[3]);
        }
        List<List<int[]>> ps = new ArrayList<>(pn);
        for (int i = 0; i < pn; i++) ps.add(new ArrayList<>());
        jdbc.sql("SELECT ps.pattern_id, ps.seq, ps.stop_id, ps.arrival_offset, ps.departure_offset FROM transit_pattern_stop ps JOIN transit_pattern p ON p.id = ps.pattern_id WHERE p.dataset_version_id IN (" + in + ") ORDER BY ps.pattern_id, ps.seq")
                .query((rs, i) -> {
                    ps.get(patIdx.get(rs.getLong(1))).add(new int[]{stopIdx.get(rs.getLong(3)), rs.getInt(4), rs.getInt(5)});
                    return null;
                }).list();
        int[][] pStops = new int[pn][], pArr = new int[pn][], pDep = new int[pn][];
        for (int i = 0; i < pn; i++) {
            List<int[]> l = ps.get(i);
            pStops[i] = new int[l.size()]; pArr[i] = new int[l.size()]; pDep[i] = new int[l.size()];
            for (int j = 0; j < l.size(); j++) { pStops[i][j] = l.get(j)[0]; pArr[i][j] = l.get(j)[1]; pDep[i][j] = l.get(j)[2]; }
        }
        // Serviços
        Map<String, Integer> svcIdx = new LinkedHashMap<>();
        List<String> svcDays = new ArrayList<>();
        List<LocalDate> svcStart = new ArrayList<>(), svcEnd = new ArrayList<>();
        jdbc.sql("SELECT dataset_version_id, service_id, days, start_date, end_date FROM service_calendar WHERE dataset_version_id IN (" + in + ")")
                .query((rs, i) -> {
                    String key = rs.getLong(1) + ":" + rs.getString(2);
                    svcIdx.put(key, svcIdx.size());
                    svcDays.add(rs.getString(3));
                    svcStart.add(rs.getDate(4).toLocalDate());
                    svcEnd.add(rs.getDate(5).toLocalDate());
                    return null;
                }).list();
        Map<Integer, Set<LocalDate>> added = new HashMap<>(), removed = new HashMap<>();
        boolean[] hasDates = {false};
        jdbc.sql("SELECT dataset_version_id, service_id, date, exception_type FROM service_calendar_date WHERE dataset_version_id IN (" + in + ")")
                .query((rs, i) -> {
                    hasDates[0] = true;
                    String key = rs.getLong(1) + ":" + rs.getString(2);
                    Integer idx = svcIdx.get(key);
                    if (idx == null) {
                        idx = svcIdx.size();
                        svcIdx.put(key, idx);
                        svcDays.add(null); svcStart.add(null); svcEnd.add(null);
                    }
                    (rs.getInt(4) == 1 ? added : removed).computeIfAbsent(idx, x -> new HashSet<>()).add(rs.getDate(3).toLocalDate());
                    return null;
                }).list();
        // Viagens
        List<List<long[]>> trips = new ArrayList<>(pn);
        List<List<String>> tripIds = new ArrayList<>(pn);
        for (int i = 0; i < pn; i++) { trips.add(new ArrayList<>()); tripIds.add(new ArrayList<>()); }
        jdbc.sql("SELECT pattern_id, first_departure, dataset_version_id, service_id, external_id FROM transit_trip WHERE dataset_version_id IN (" + in + ") ORDER BY pattern_id, first_departure")
                .query((rs, i) -> {
                    int p = patIdx.get(rs.getLong(1));
                    Integer svc = svcIdx.get(rs.getLong(3) + ":" + rs.getString(4));
                    trips.get(p).add(new long[]{rs.getInt(2), svc == null ? -1 : svc});
                    tripIds.get(p).add(rs.getString(5));
                    return null;
                }).list();
        int sv = svcIdx.size();
        int[][] tDep = new int[pn][], tSvc = new int[pn][];
        String[][] tExt = new String[pn][];
        for (int i = 0; i < pn; i++) {
            List<long[]> l = trips.get(i);
            List<String> ids = tripIds.get(i);
            List<Integer> keep = new ArrayList<>();
            for (int j = 0; j < l.size(); j++) if (l.get(j)[1] >= 0) keep.add(j);
            tDep[i] = new int[keep.size()]; tSvc[i] = new int[keep.size()]; tExt[i] = new String[keep.size()];
            for (int j = 0; j < keep.size(); j++) {
                tDep[i][j] = (int) l.get(keep.get(j))[0]; tSvc[i][j] = (int) l.get(keep.get(j))[1]; tExt[i][j] = ids.get(keep.get(j));
            }
        }
        // Índice ponto -> padrões
        List<List<Integer>> sp = new ArrayList<>(n);
        for (int i = 0; i < n; i++) sp.add(new ArrayList<>());
        for (int p = 0; p < pn; p++) for (int j = 0; j < pStops[p].length; j++) { sp.get(pStops[p][j]).add(p); sp.get(pStops[p][j]).add(j); }
        int[][] stopPatterns = new int[n][];
        for (int i = 0; i < n; i++) stopPatterns[i] = sp.get(i).stream().mapToInt(Integer::intValue).toArray();

        // Ligação com a rede pedonal e transferências a pé
        WalkGraph g = walk;
        int[] walkNode = new int[n];
        float[] snap = new float[n];
        Arrays.fill(walkNode, -1);
        int[][] tTo = new int[n][], tSec = new int[n][], tMet = new int[n][];
        double speed = props.transit().walkSpeedMps();
        int radius = props.transit().transferRadiusMeters();
        if (g != null) {
            Map<Integer, List<Integer>> nodeStops = new HashMap<>();
            for (int i = 0; i < n; i++) {
                int nd = g.nearestNode(sLat[i], sLon[i], 200);
                walkNode[i] = nd;
                if (nd >= 0) {
                    snap[i] = (float) br.com.ck.metrick.common.Geo.haversine(sLat[i], sLon[i], g.lat(nd), g.lon(nd));
                    nodeStops.computeIfAbsent(nd, x -> new ArrayList<>()).add(i);
                }
            }
            for (int i = 0; i < n; i++) {
                if (walkNode[i] < 0) { tTo[i] = new int[0]; tSec[i] = new int[0]; tMet[i] = new int[0]; continue; }
                WalkGraph.Tree t = g.shortestPaths(new int[]{walkNode[i]}, new double[]{snap[i]}, radius, false);
                List<int[]> list = new ArrayList<>();
                for (int j = 0; j < n; j++) {
                    if (j == i || walkNode[j] < 0) continue;
                    if (Math.abs(sLat[j] - sLat[i]) > 0.006 || Math.abs(sLon[j] - sLon[i]) > 0.006) continue;
                    if (!t.reached(walkNode[j])) continue;
                    double d = t.dist[walkNode[j]] + snap[j];
                    if (d <= radius) list.add(new int[]{j, (int) Math.round(d / speed), (int) Math.round(d)});
                }
                tTo[i] = list.stream().mapToInt(x -> x[0]).toArray();
                tSec[i] = list.stream().mapToInt(x -> x[1]).toArray();
                tMet[i] = list.stream().mapToInt(x -> x[2]).toArray();
            }
        } else {
            warnings.add("Grafo pedonal indisponível: sem caminhadas de acesso e transferência.");
            for (int i = 0; i < n; i++) { tTo[i] = new int[0]; tSec[i] = new int[0]; tMet[i] = new int[0]; }
        }
        String[] sid = new String[sv];
        svcIdx.forEach((k, v) -> sid[v] = k);
        log.info("Rede construída em {} ms", System.currentTimeMillis() - started);
        return new TransitNetwork(dsvs.get(0), label, warnings, n, sDb, sExt, sName, sLat, sLon, walkNode, snap, stopPatterns, tTo, tSec, tMet,
                rExt, rShort, rLong, rNet, rColor, rType, pn, pDb, pRoute, pHead, pStops, pArr, pDep, pShape, tDep, tSvc, tExt,
                sid, svcDays.toArray(new String[0]), svcStart.toArray(new LocalDate[0]), svcEnd.toArray(new LocalDate[0]),
                added, removed, hasDates[0]);
    }

    private static double[] parseLine(String wkt) {
        if (wkt == null) return null;
        String body = wkt.substring(wkt.indexOf('(') + 1, wkt.lastIndexOf(')'));
        String[] pts = body.split(",");
        double[] out = new double[pts.length * 2];
        for (int i = 0; i < pts.length; i++) {
            String[] xy = pts[i].trim().split(" ");
            out[2 * i] = Double.parseDouble(xy[0]);
            out[2 * i + 1] = Double.parseDouble(xy[1]);
        }
        return out;
    }
}
