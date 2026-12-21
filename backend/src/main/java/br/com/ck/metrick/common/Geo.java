package br.com.ck.metrick.common;

import java.util.ArrayList;
import java.util.List;

public final class Geo {
    private Geo() {}

    public static final double EARTH_R = 6371008.8;

    public static double haversine(double lat1, double lon1, double lat2, double lon2) {
        double p1 = Math.toRadians(lat1), p2 = Math.toRadians(lat2);
        double dp = p2 - p1, dl = Math.toRadians(lon2 - lon1);
        double a = Math.sin(dp / 2) * Math.sin(dp / 2) + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
        return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(a)));
    }

    /** Coordenadas [lon, lat] arredondadas a 6 casas (padrão GeoJSON). */
    public static List<double[]> line(double[] lats, double[] lons) {
        List<double[]> out = new ArrayList<>(lats.length);
        for (int i = 0; i < lats.length; i++) out.add(new double[]{round6(lons[i]), round6(lats[i])});
        return out;
    }

    public static double round6(double v) {
        return Math.round(v * 1e6) / 1e6;
    }

    public static double lengthMeters(List<double[]> coords) {
        double s = 0;
        for (int i = 1; i < coords.size(); i++) {
            double[] a = coords.get(i - 1), b = coords.get(i);
            s += haversine(a[1], a[0], b[1], b[0]);
        }
        return s;
    }
}
