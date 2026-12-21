package br.com.ck.metrick.walk;

import br.com.ck.metrick.common.Geo;

import java.io.ByteArrayInputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.PriorityQueue;

/**
 * Grafo pedonal compacto gerado de OpenStreetMap por data/scripts/build_osm.py.
 * Nós = interseções; arestas não direcionadas com comprimento (decímetros) e geometria intermediária.
 * Formato big-endian: "MKWG", versão, nNós, nArestas, nPontos; nós (lat,lon ×1e6); arestas
 * (a, b, comprimento_dm, flags, inícioGeom, qtdGeom); pontos (lat,lon ×1e6).
 */
public final class WalkGraph {
    public static final int FLAG_STEPS = 1, FLAG_WHEELCHAIR_NO = 2, FLAG_WHEELCHAIR_YES = 4, FLAG_PEDESTRIAN = 8;

    final int[] nodeLat, nodeLon;
    final int[] edgeA, edgeB, edgeLenDm, edgeGeomStart;
    final short[] edgeGeomCount;
    final byte[] edgeFlags;
    final int[] geomLat, geomLon;
    // CSR de adjacência
    final int[] adjStart, adjEdge;
    // índice espacial em grade (~110 m)
    private final double cell = 0.001;
    private final int gx0, gy0, gw, gh;
    private final int[] gridStart, gridNodes;

    private WalkGraph(int[] nodeLat, int[] nodeLon, int[] ea, int[] eb, int[] el, byte[] ef, int[] egs, short[] egc, int[] gl, int[] go) {
        this.nodeLat = nodeLat; this.nodeLon = nodeLon; this.edgeA = ea; this.edgeB = eb; this.edgeLenDm = el;
        this.edgeFlags = ef; this.edgeGeomStart = egs; this.edgeGeomCount = egc; this.geomLat = gl; this.geomLon = go;
        int n = nodeLat.length, m = ea.length;
        int[] deg = new int[n + 1];
        for (int i = 0; i < m; i++) { deg[ea[i]]++; deg[eb[i]]++; }
        adjStart = new int[n + 1];
        for (int i = 0; i < n; i++) adjStart[i + 1] = adjStart[i] + deg[i];
        adjEdge = new int[adjStart[n]];
        int[] fill = Arrays.copyOf(adjStart, n);
        for (int i = 0; i < m; i++) { adjEdge[fill[ea[i]]++] = i; adjEdge[fill[eb[i]]++] = i; }
        int minX = Integer.MAX_VALUE, minY = Integer.MAX_VALUE, maxX = Integer.MIN_VALUE, maxY = Integer.MIN_VALUE;
        for (int i = 0; i < n; i++) {
            int cx = cellX(nodeLon[i] / 1e6), cy = cellY(nodeLat[i] / 1e6);
            minX = Math.min(minX, cx); maxX = Math.max(maxX, cx); minY = Math.min(minY, cy); maxY = Math.max(maxY, cy);
        }
        gx0 = minX; gy0 = minY; gw = maxX - minX + 1; gh = maxY - minY + 1;
        int[] cnt = new int[gw * gh + 1];
        for (int i = 0; i < n; i++) cnt[cellIndex(nodeLon[i] / 1e6, nodeLat[i] / 1e6)]++;
        gridStart = new int[gw * gh + 1];
        for (int i = 0; i < gw * gh; i++) gridStart[i + 1] = gridStart[i] + cnt[i];
        gridNodes = new int[n];
        int[] gf = Arrays.copyOf(gridStart, gw * gh);
        for (int i = 0; i < n; i++) gridNodes[gf[cellIndex(nodeLon[i] / 1e6, nodeLat[i] / 1e6)]++] = i;
    }

    private int cellX(double lon) { return (int) Math.floor(lon / cell); }
    private int cellY(double lat) { return (int) Math.floor(lat / cell); }
    private int cellIndex(double lon, double lat) { return (cellY(lat) - gy0) * gw + (cellX(lon) - gx0); }

    public static WalkGraph read(byte[] data) throws IOException {
        try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(data))) {
            byte[] magic = new byte[4];
            in.readFully(magic);
            if (!"MKWG".equals(new String(magic))) throw new IOException("Arquivo não é um grafo pedonal MetriCK (MKWG).");
            int version = in.readInt();
            if (version != 1) throw new IOException("Versão de grafo não suportada: " + version);
            int n = in.readInt(), m = in.readInt(), g = in.readInt();
            if (n <= 0 || m <= 0 || n > 20_000_000 || m > 40_000_000 || g < 0) throw new IOException("Cabeçalho de grafo inválido.");
            int[] lat = new int[n], lon = new int[n];
            for (int i = 0; i < n; i++) { lat[i] = in.readInt(); lon[i] = in.readInt(); }
            int[] a = new int[m], b = new int[m], len = new int[m], gs = new int[m];
            byte[] fl = new byte[m];
            short[] gc = new short[m];
            for (int i = 0; i < m; i++) {
                a[i] = in.readInt(); b[i] = in.readInt(); len[i] = in.readInt(); fl[i] = in.readByte(); gs[i] = in.readInt(); gc[i] = in.readShort();
                if (a[i] < 0 || a[i] >= n || b[i] < 0 || b[i] >= n || len[i] <= 0 || gs[i] < 0 || gs[i] + gc[i] > g)
                    throw new IOException("Aresta inválida no índice " + i);
            }
            int[] glat = new int[g], glon = new int[g];
            for (int i = 0; i < g; i++) { glat[i] = in.readInt(); glon[i] = in.readInt(); }
            return new WalkGraph(lat, lon, a, b, len, fl, gs, gc, glat, glon);
        }
    }

    public int nodeCount() { return nodeLat.length; }
    public int edgeCount() { return edgeA.length; }
    public double lat(int node) { return nodeLat[node] / 1e6; }
    public double lon(int node) { return nodeLon[node] / 1e6; }

    /** Nó mais próximo dentro de maxMeters, ou -1. */
    public int nearestNode(double lat, double lon, double maxMeters) {
        int r = (int) Math.ceil(maxMeters / 100.0) + 1;
        int cx = cellX(lon) - gx0, cy = cellY(lat) - gy0;
        int best = -1;
        double bestD = maxMeters;
        for (int y = cy - r; y <= cy + r; y++) {
            if (y < 0 || y >= gh) continue;
            for (int x = cx - r; x <= cx + r; x++) {
                if (x < 0 || x >= gw) continue;
                int c = y * gw + x;
                for (int k = gridStart[c]; k < gridStart[c + 1]; k++) {
                    int nd = gridNodes[k];
                    double d = Geo.haversine(lat, lon, lat(nd), lon(nd));
                    if (d < bestD) { bestD = d; best = nd; }
                }
            }
        }
        return best;
    }

    public boolean covers(double lat, double lon) {
        int cx = cellX(lon) - gx0, cy = cellY(lat) - gy0;
        return cx >= 0 && cy >= 0 && cx < gw && cy < gh;
    }

    /** Resultado de uma busca de caminho mínimo a partir de uma ou mais origens. */
    public static final class Tree {
        public final float[] dist;
        final int[] prevEdge;
        final int[] origin;

        Tree(int n) {
            dist = new float[n];
            prevEdge = new int[n];
            origin = new int[n];
            Arrays.fill(dist, Float.POSITIVE_INFINITY);
            Arrays.fill(prevEdge, -1);
            Arrays.fill(origin, -1);
        }

        public boolean reached(int node) { return !Float.isInfinite(dist[node]); }
        public int originOf(int node) { return origin[node]; }
    }

    /**
     * Dijkstra multiorigem limitado a maxMeters. initialCost em metros para cada origem.
     * avoidSteps exclui escadas (perfil de acessibilidade).
     */
    public Tree shortestPaths(int[] sources, double[] initialCost, double maxMeters, boolean avoidSteps) {
        int n = nodeCount();
        Tree t = new Tree(n);
        PriorityQueue<long[]> pq = new PriorityQueue<>((x, y) -> Long.compare(x[0], y[0]));
        for (int i = 0; i < sources.length; i++) {
            int s = sources[i];
            if (s < 0) continue;
            float c = (float) initialCost[i];
            if (c < t.dist[s]) {
                t.dist[s] = c;
                t.origin[s] = i;
                pq.add(new long[]{(long) (c * 10), s});
            }
        }
        while (!pq.isEmpty()) {
            long[] top = pq.poll();
            int u = (int) top[1];
            float du = t.dist[u];
            if ((long) (du * 10) < top[0]) continue;
            for (int k = adjStart[u]; k < adjStart[u + 1]; k++) {
                int e = adjEdge[k];
                if (avoidSteps && (edgeFlags[e] & FLAG_STEPS) != 0) continue;
                int v = edgeA[e] == u ? edgeB[e] : edgeA[e];
                float dv = du + edgeLenDm[e] / 10f;
                if (dv <= maxMeters && dv < t.dist[v]) {
                    t.dist[v] = dv;
                    t.prevEdge[v] = e;
                    t.origin[v] = t.origin[u];
                    pq.add(new long[]{(long) (dv * 10), v});
                }
            }
        }
        return t;
    }

    /** Geometria [lon,lat] do caminho da origem da árvore até o nó informado. */
    public List<double[]> pathTo(Tree t, int target) {
        List<double[]> rev = new ArrayList<>();
        int v = target;
        rev.add(new double[]{Geo.round6(lon(v)), Geo.round6(lat(v))});
        int guard = 0;
        while (t.prevEdge[v] >= 0 && guard++ < 1_000_000) {
            int e = t.prevEdge[v];
            int u = edgeA[e] == v ? edgeB[e] : edgeA[e];
            int gs = edgeGeomStart[e], gc = edgeGeomCount[e];
            // geometria interna armazenada no sentido a->b
            if (edgeA[e] == u) {
                for (int i = gc - 1; i >= 0; i--) rev.add(new double[]{Geo.round6(geomLon[gs + i] / 1e6), Geo.round6(geomLat[gs + i] / 1e6)});
            } else {
                for (int i = 0; i < gc; i++) rev.add(new double[]{Geo.round6(geomLon[gs + i] / 1e6), Geo.round6(geomLat[gs + i] / 1e6)});
            }
            rev.add(new double[]{Geo.round6(lon(u)), Geo.round6(lat(u))});
            v = u;
        }
        Collections.reverse(rev);
        return rev;
    }

    /** Número de escadas no caminho (para avisos de acessibilidade). */
    public int stepsOnPath(Tree t, int target) {
        int v = target, steps = 0, guard = 0;
        while (t.prevEdge[v] >= 0 && guard++ < 1_000_000) {
            int e = t.prevEdge[v];
            if ((edgeFlags[e] & FLAG_STEPS) != 0) steps++;
            v = edgeA[e] == v ? edgeB[e] : edgeA[e];
        }
        return steps;
    }
}
