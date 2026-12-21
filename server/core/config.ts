/** Configuração lida do ambiente. Nenhum segredo tem valor padrão. */
const env = (k: string, d = '') => (process.env[k] ?? d).trim();
const num = (k: string, d: number) => {
  const v = Number(process.env[k]);
  return Number.isFinite(v) && v > 0 ? v : d;
};

export const config = {
  databaseUrl: env('DATABASE_URL') || env('POSTGRES_URL'),
  ors: {
    apiKey: env('ORS_API_KEY'),
    baseUrl: env('ORS_BASE_URL', 'https://api.openrouteservice.org'),
    directionsPerDay: num('ORS_DIRECTIONS_PER_DAY', 2000),
    directionsPerMinute: num('ORS_DIRECTIONS_PER_MINUTE', 40),
    matrixPerDay: num('ORS_MATRIX_PER_DAY', 500),
    matrixPerMinute: num('ORS_MATRIX_PER_MINUTE', 40),
    geocodePerDay: num('ORS_GEOCODE_PER_DAY', 1000),
    geocodePerMinute: num('ORS_GEOCODE_PER_MINUTE', 100),
    timeoutMs: num('ORS_TIMEOUT_MS', 12000),
  },
  admin: {
    initialUsername: env('METRICK_ADMIN_USERNAME'),
    initialPassword: env('METRICK_ADMIN_INITIAL_PASSWORD'),
    sessionHours: num('METRICK_ADMIN_SESSION_HOURS', 8),
    maxFailedAttempts: 5,
    lockMinutes: 15,
  },
  limits: { comparePerMinute: num('LIMIT_COMPARE_PER_MINUTE', 12), geocodePerMinute: num('LIMIT_GEOCODE_PER_MINUTE', 60), contributionsPerHour: 10 },
  transit: { maxWalkMeters: 1200, walkSpeedMps: 1.333, maxTransfers: 3, transferRadiusMeters: 400, searchWindowMinutes: 120 },
  github: { token: env('GITHUB_DATA_WORKFLOW_TOKEN'), repo: env('GITHUB_REPOSITORY_SLUG'), workflow: env('GITHUB_DATA_WORKFLOW', 'update-data.yml'), ref: env('GITHUB_DATA_WORKFLOW_REF', 'main') },
  timezone: 'America/Sao_Paulo',
};
