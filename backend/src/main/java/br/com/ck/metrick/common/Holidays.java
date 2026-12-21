package br.com.ck.metrick.common;

import java.time.LocalDate;
import java.time.MonthDay;
import java.util.Map;
import java.util.Optional;

/** Feriados nacionais (Lei 662/1949 e alterações) e datas móveis derivadas da Páscoa. Feriados municipais não são conhecidos. */
public final class Holidays {
    private Holidays() {}

    private static final Map<MonthDay, String> FIXED = Map.of(
            MonthDay.of(1, 1), "Confraternização Universal", MonthDay.of(4, 21), "Tiradentes", MonthDay.of(5, 1), "Dia do Trabalho",
            MonthDay.of(9, 7), "Independência", MonthDay.of(10, 12), "Nossa Senhora Aparecida", MonthDay.of(11, 2), "Finados",
            MonthDay.of(11, 15), "Proclamação da República", MonthDay.of(11, 20), "Dia Nacional de Zumbi e da Consciência Negra",
            MonthDay.of(12, 25), "Natal", MonthDay.of(7, 9), "Revolução Constitucionalista (SP)");

    static LocalDate easter(int y) {
        int a = y % 19, b = y / 100, c = y % 100, d = b / 4, e = b % 4, f = (b + 8) / 25, g = (b - f + 1) / 3, h = (19 * a + b - d - g + 15) % 30;
        int i = c / 4, k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = (a + 11 * h + 22 * l) / 451;
        int month = (h + l - 7 * m + 114) / 31, day = ((h + l - 7 * m + 114) % 31) + 1;
        return LocalDate.of(y, month, day);
    }

    /** Feriado ou ponto facultativo nacional relevante para a operação do transporte. */
    public static Optional<String> name(LocalDate d) {
        String f = FIXED.get(MonthDay.from(d));
        if (f != null) return Optional.of(f);
        LocalDate e = easter(d.getYear());
        if (d.equals(e.minusDays(2))) return Optional.of("Sexta-feira Santa");
        if (d.equals(e.minusDays(47)) || d.equals(e.minusDays(48))) return Optional.of("Carnaval (ponto facultativo)");
        if (d.equals(e.plusDays(60))) return Optional.of("Corpus Christi (ponto facultativo)");
        return Optional.empty();
    }
}
