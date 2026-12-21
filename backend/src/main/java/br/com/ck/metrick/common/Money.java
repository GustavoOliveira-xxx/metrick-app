package br.com.ck.metrick.common;

import java.math.BigDecimal;
import java.math.RoundingMode;

/** Valores monetários sempre em BigDecimal; apresentação em centavos. */
public final class Money {
    private Money() {}

    public static BigDecimal of(double v) {
        return BigDecimal.valueOf(v).setScale(2, RoundingMode.HALF_UP);
    }

    public static BigDecimal cents(BigDecimal v) {
        return v == null ? null : v.setScale(2, RoundingMode.HALF_UP);
    }

    public static BigDecimal sum(BigDecimal a, BigDecimal b) {
        if (a == null) return b;
        if (b == null) return a;
        return a.add(b);
    }
}
