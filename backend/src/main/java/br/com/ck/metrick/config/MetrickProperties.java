package br.com.ck.metrick.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

import java.util.List;

/**
 * Configuração por ambiente. Segredos (chave ORS, senha inicial do administrador, URL do banco)
 * chegam exclusivamente por variáveis de ambiente; nunca por código ou repositório.
 */
@ConfigurationProperties(prefix = "metrick")
public record MetrickProperties(
        Cors cors,
        Ors ors,
        Data data,
        Admin admin,
        Limits limits,
        Transit transit) {

    public record Cors(List<String> allowedOrigins) {}

    /** OpenRouteService (HeiGIT). Quotas do plano Standard gratuito; ajustáveis se o plano mudar. */
    public record Ors(String apiKey, String baseUrl, int directionsPerDay, int directionsPerMinute,
                      int matrixPerDay, int matrixPerMinute, int geocodePerDay, int geocodePerMinute, int timeoutSeconds) {
        public boolean configured() {
            return apiKey != null && !apiKey.isBlank();
        }
    }

    /** Diretório dos artefatos reprodutíveis gerados por data/scripts. */
    public record Data(String artifactsDir, boolean bootstrap, String artespGtfsUrl, String artespPackageApi) {}

    /** Administrador inicial: criado somente se informado por variável de ambiente. Sem credencial padrão. */
    public record Admin(String initialUsername, String initialPassword, int sessionHours, int maxFailedAttempts, int lockMinutes) {}

    public record Limits(int comparePerMinute, int geocodePerMinute, int contributionsPerHour, long maxUploadBytes) {}

    public record Transit(int maxWalkMeters, double walkSpeedMps, int maxTransfers, int transferRadiusMeters,
                          int searchWindowMinutes) {}
}
