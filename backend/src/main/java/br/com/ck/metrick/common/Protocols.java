package br.com.ck.metrick.common;

import java.security.SecureRandom;

/** Protocolos opacos para contribuições (sem relação com dados pessoais). */
public final class Protocols {
    private static final SecureRandom RND = new SecureRandom();
    private static final char[] ALPHA = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789".toCharArray();

    private Protocols() {}

    public static String next(String prefix) {
        StringBuilder sb = new StringBuilder(prefix).append('-');
        for (int i = 0; i < 10; i++) sb.append(ALPHA[RND.nextInt(ALPHA.length)]);
        return sb.toString();
    }
}
