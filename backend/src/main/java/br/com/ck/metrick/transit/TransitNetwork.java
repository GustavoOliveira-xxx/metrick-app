package br.com.ck.metrick.transit;

import java.time.DayOfWeek;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** Rede de transporte coletivo imutável em memória, construída a partir da versão GTFS ativa. */
public final class TransitNetwork {
    public final long datasetVersionId;
    public final String versionLabel;
    public final List<String> warnings;

    // Pontos
    public final int stopCount;
    public final long[] stopDbId;
    public final String[] stopExtId, stopName;
    public final double[] stopLat, stopLon;
    public final int[] stopWalkNode;      // nó do grafo pedonal ou -1
    public final float[] stopSnapMeters;  // distância do ponto ao nó
    public final int[][] stopPatterns;    // pares (padrão, posição) achatados
    public final int[][] transferTo;      // pontos alcançáveis a pé
    public final int[][] transferSeconds;
    public final int[][] transferMeters;

    // Linhas
    public final String[] routeExtId, routeShort, routeLong, routeNetwork, routeColor;
    public final int[] routeType;

    // Padrões
    public final int patternCount;
    public final long[] patternDbId;
    public final int[] patternRoute;
    public final String[] patternHeadsign;
    public final int[][] patternStops;
    public final int[][] patternArr, patternDep;
    public final double[][] patternShape; // lon,lat intercalados ou null
    public final int[][] tripDeparture;   // por padrão, ordenado
    public final int[][] tripService;     // índice do serviço
    public final String[][] tripExtId;

    // Serviços
    public final String[] serviceId;
    public final String[] serviceDays;
    public final LocalDate[] serviceStart, serviceEnd;
    public final Map<Integer, Set<LocalDate>> serviceAdded, serviceRemoved;
    public final boolean hasCalendarDates;

    public TransitNetwork(long datasetVersionId, String versionLabel, List<String> warnings, int stopCount, long[] stopDbId, String[] stopExtId,
                          String[] stopName, double[] stopLat, double[] stopLon, int[] stopWalkNode, float[] stopSnapMeters,
                          int[][] stopPatterns, int[][] transferTo, int[][] transferSeconds, int[][] transferMeters,
                          String[] routeExtId, String[] routeShort, String[] routeLong, String[] routeNetwork, String[] routeColor, int[] routeType,
                          int patternCount, long[] patternDbId, int[] patternRoute, String[] patternHeadsign, int[][] patternStops,
                          int[][] patternArr, int[][] patternDep, double[][] patternShape, int[][] tripDeparture, int[][] tripService,
                          String[][] tripExtId, String[] serviceId, String[] serviceDays, LocalDate[] serviceStart, LocalDate[] serviceEnd,
                          Map<Integer, Set<LocalDate>> serviceAdded, Map<Integer, Set<LocalDate>> serviceRemoved, boolean hasCalendarDates) {
        this.datasetVersionId = datasetVersionId; this.versionLabel = versionLabel; this.warnings = warnings;
        this.stopCount = stopCount; this.stopDbId = stopDbId; this.stopExtId = stopExtId; this.stopName = stopName;
        this.stopLat = stopLat; this.stopLon = stopLon; this.stopWalkNode = stopWalkNode; this.stopSnapMeters = stopSnapMeters;
        this.stopPatterns = stopPatterns; this.transferTo = transferTo; this.transferSeconds = transferSeconds; this.transferMeters = transferMeters;
        this.routeExtId = routeExtId; this.routeShort = routeShort; this.routeLong = routeLong; this.routeNetwork = routeNetwork;
        this.routeColor = routeColor; this.routeType = routeType;
        this.patternCount = patternCount; this.patternDbId = patternDbId; this.patternRoute = patternRoute; this.patternHeadsign = patternHeadsign;
        this.patternStops = patternStops; this.patternArr = patternArr; this.patternDep = patternDep; this.patternShape = patternShape;
        this.tripDeparture = tripDeparture; this.tripService = tripService; this.tripExtId = tripExtId;
        this.serviceId = serviceId; this.serviceDays = serviceDays; this.serviceStart = serviceStart; this.serviceEnd = serviceEnd;
        this.serviceAdded = serviceAdded; this.serviceRemoved = serviceRemoved; this.hasCalendarDates = hasCalendarDates;
    }

    /** Serviços ativos na data (calendar + calendar_dates). */
    public boolean[] activeServices(LocalDate date) {
        boolean[] a = new boolean[serviceId.length];
        int dow = date.getDayOfWeek().getValue() - DayOfWeek.MONDAY.getValue();
        for (int i = 0; i < a.length; i++) {
            boolean on = serviceDays[i] != null && serviceStart[i] != null && !date.isBefore(serviceStart[i]) && !date.isAfter(serviceEnd[i])
                    && serviceDays[i].charAt(dow) == '1';
            Set<LocalDate> add = serviceAdded.get(i), rem = serviceRemoved.get(i);
            if (add != null && add.contains(date)) on = true;
            if (rem != null && rem.contains(date)) on = false;
            a[i] = on;
        }
        return a;
    }

    public boolean coversDate(LocalDate date) {
        for (int i = 0; i < serviceId.length; i++) {
            if (serviceStart[i] != null && !date.isBefore(serviceStart[i]) && !date.isAfter(serviceEnd[i])) return true;
            Set<LocalDate> add = serviceAdded.get(i);
            if (add != null && add.contains(date)) return true;
        }
        return false;
    }
}
