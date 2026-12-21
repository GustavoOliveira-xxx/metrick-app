package br.com.ck.metrick.transit;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Leitor CSV RFC 4180 em streaming (aspas, vírgulas e BOM), suficiente para GTFS. */
public final class Csv implements AutoCloseable {
    private final BufferedReader reader;
    private final Map<String, Integer> header = new HashMap<>();
    private List<String> row;
    private long line;

    public Csv(InputStream in) throws IOException {
        this.reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8), 1 << 16);
        List<String> h = readRecord();
        if (h == null) throw new IOException("Arquivo CSV vazio.");
        for (int i = 0; i < h.size(); i++) {
            String name = h.get(i).trim();
            if (i == 0 && !name.isEmpty() && name.charAt(0) == '\uFEFF') name = name.substring(1);
            header.put(name, i);
        }
    }

    public boolean has(String col) {
        return header.containsKey(col);
    }

    public boolean next() throws IOException {
        do {
            row = readRecord();
        } while (row != null && row.size() == 1 && row.get(0).isEmpty());
        return row != null;
    }

    public String get(String col) {
        Integer i = header.get(col);
        if (i == null || i >= row.size()) return null;
        String v = row.get(i).trim();
        return v.isEmpty() ? null : v;
    }

    public long line() {
        return line;
    }

    private List<String> readRecord() throws IOException {
        String l = reader.readLine();
        if (l == null) return null;
        line++;
        List<String> out = new ArrayList<>();
        StringBuilder cur = new StringBuilder();
        boolean quoted = false;
        while (true) {
            for (int i = 0; i < l.length(); i++) {
                char c = l.charAt(i);
                if (quoted) {
                    if (c == '"') {
                        if (i + 1 < l.length() && l.charAt(i + 1) == '"') { cur.append('"'); i++; }
                        else quoted = false;
                    } else cur.append(c);
                } else if (c == '"') quoted = true;
                else if (c == ',') { out.add(cur.toString()); cur.setLength(0); }
                else cur.append(c);
            }
            if (!quoted) break;
            String nl = reader.readLine();
            if (nl == null) break;
            line++;
            cur.append('\n');
            l = nl;
        }
        out.add(cur.toString());
        return out;
    }

    @Override
    public void close() throws IOException {
        reader.close();
    }

    /** Converte HH:MM:SS (pode exceder 24h) em segundos; null se vazio. */
    public static Integer seconds(String t) {
        if (t == null || t.isBlank()) return null;
        String[] p = t.trim().split(":");
        if (p.length != 3) throw new IllegalArgumentException("Horário inválido: " + t);
        return Integer.parseInt(p[0]) * 3600 + Integer.parseInt(p[1]) * 60 + Integer.parseInt(p[2]);
    }
}
