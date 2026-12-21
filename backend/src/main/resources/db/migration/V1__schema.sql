-- MetriCK - esquema inicial (PostgreSQL 16+ com PostGIS 3)
CREATE EXTENSION IF NOT EXISTS postgis;

-- ---------------------------------------------------------------- Regiões e catálogo
CREATE TABLE region (
    id              BIGSERIAL PRIMARY KEY,
    code            VARCHAR(64)  NOT NULL UNIQUE,
    name            VARCHAR(160) NOT NULL,
    municipality_code VARCHAR(7),
    timezone        VARCHAR(64)  NOT NULL DEFAULT 'America/Sao_Paulo',
    status          VARCHAR(16)  NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','ACTIVE','INACTIVE')),
    is_pilot        BOOLEAN      NOT NULL DEFAULT FALSE,
    boundary        geometry(MultiPolygon, 4326),
    routing_extent  geometry(Polygon, 4326),
    config          JSONB        NOT NULL DEFAULT '{}'::jsonb,
    coverage_notes  TEXT,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX region_boundary_gix ON region USING gist (boundary);

CREATE TABLE data_source (
    id          BIGSERIAL PRIMARY KEY,
    code        VARCHAR(64)  NOT NULL UNIQUE,
    name        VARCHAR(200) NOT NULL,
    publisher   VARCHAR(200) NOT NULL,
    url         TEXT,
    license     VARCHAR(200),
    attribution TEXT,
    description TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE dataset_version (
    id            BIGSERIAL PRIMARY KEY,
    source_id     BIGINT NOT NULL REFERENCES data_source(id),
    region_id     BIGINT REFERENCES region(id),
    kind          VARCHAR(32) NOT NULL CHECK (kind IN ('GTFS','WALK_GRAPH','LAYER','TERRITORY','FUEL_PRICES','FARE_TABLE','INDICATORS')),
    version_label VARCHAR(120) NOT NULL,
    subject       VARCHAR(64)  NOT NULL DEFAULT '',
    checksum      VARCHAR(64)  NOT NULL,
    collected_at  TIMESTAMPTZ,
    imported_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    valid_from    DATE,
    valid_to      DATE,
    status        VARCHAR(16) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','VALIDATED','ACTIVE','REJECTED','SUPERSEDED')),
    coverage      JSONB NOT NULL DEFAULT '{}'::jsonb,
    stats         JSONB NOT NULL DEFAULT '{}'::jsonb,
    warnings      JSONB NOT NULL DEFAULT '[]'::jsonb,
    errors        JSONB NOT NULL DEFAULT '[]'::jsonb,
    source_url    TEXT,
    payload       BYTEA,
    activated_at  TIMESTAMPTZ,
    created_by    BIGINT
);
CREATE UNIQUE INDEX dataset_version_unique ON dataset_version (source_id, kind, subject, checksum, COALESCE(region_id, 0)) WHERE status <> 'REJECTED';
-- No máximo uma versão ativa por tipo/fonte/recorte
CREATE UNIQUE INDEX dataset_version_one_active ON dataset_version (kind, source_id, subject, COALESCE(region_id, 0)) WHERE status = 'ACTIVE';

CREATE TABLE map_layer (
    id                 BIGSERIAL PRIMARY KEY,
    region_id          BIGINT NOT NULL REFERENCES region(id),
    code               VARCHAR(64) NOT NULL,
    name               VARCHAR(160) NOT NULL,
    description        TEXT,
    category           VARCHAR(32) NOT NULL,
    geometry_type      VARCHAR(16) NOT NULL,
    style              JSONB NOT NULL DEFAULT '{}'::jsonb,
    dataset_version_id BIGINT REFERENCES dataset_version(id),
    feature_count      INT NOT NULL DEFAULT 0,
    data               JSONB,
    active             BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (region_id, code)
);

CREATE TABLE territory_unit (
    id           BIGSERIAL PRIMARY KEY,
    kind         VARCHAR(24) NOT NULL CHECK (kind IN ('MUNICIPALITY','CENSUS_SECTOR')),
    code         VARCHAR(20) NOT NULL,
    name         VARCHAR(160),
    parent_code  VARCHAR(20),
    situation    VARCHAR(40),
    population   INT,
    households   INT,
    area_km2     NUMERIC(14,6),
    geom         geometry(MultiPolygon, 4326) NOT NULL,
    dataset_version_id BIGINT REFERENCES dataset_version(id),
    UNIQUE (kind, code)
);
CREATE INDEX territory_unit_gix ON territory_unit USING gist (geom);

-- ---------------------------------------------------------------- Transporte coletivo (GTFS normalizado)
CREATE TABLE transit_agency (
    id BIGSERIAL PRIMARY KEY,
    dataset_version_id BIGINT NOT NULL REFERENCES dataset_version(id) ON DELETE CASCADE,
    external_id VARCHAR(64) NOT NULL,
    name VARCHAR(200) NOT NULL,
    url TEXT, phone VARCHAR(64), timezone VARCHAR(64),
    UNIQUE (dataset_version_id, external_id)
);
CREATE TABLE transit_route (
    id BIGSERIAL PRIMARY KEY,
    dataset_version_id BIGINT NOT NULL REFERENCES dataset_version(id) ON DELETE CASCADE,
    external_id VARCHAR(64) NOT NULL,
    agency_id BIGINT REFERENCES transit_agency(id) ON DELETE CASCADE,
    short_name VARCHAR(64), long_name VARCHAR(300),
    route_type INT NOT NULL,
    network VARCHAR(32) NOT NULL,
    color VARCHAR(8), text_color VARCHAR(8),
    serves_pilot BOOLEAN NOT NULL DEFAULT FALSE,
    UNIQUE (dataset_version_id, external_id)
);
CREATE TABLE transit_stop (
    id BIGSERIAL PRIMARY KEY,
    dataset_version_id BIGINT NOT NULL REFERENCES dataset_version(id) ON DELETE CASCADE,
    external_id VARCHAR(64) NOT NULL,
    name VARCHAR(300),
    geom geometry(Point, 4326) NOT NULL,
    municipality_code VARCHAR(7),
    UNIQUE (dataset_version_id, external_id)
);
CREATE INDEX transit_stop_gix ON transit_stop USING gist (geom);
CREATE TABLE transit_shape (
    id BIGSERIAL PRIMARY KEY,
    dataset_version_id BIGINT NOT NULL REFERENCES dataset_version(id) ON DELETE CASCADE,
    external_id VARCHAR(64) NOT NULL,
    geom geometry(LineString, 4326) NOT NULL,
    UNIQUE (dataset_version_id, external_id)
);
-- Padrão de parada: sequência de pontos e deslocamento de tempo comum a um conjunto de viagens.
-- stop_times do GTFS = partida da viagem + offset do padrão (compressão sem perda, verificada na importação).
CREATE TABLE transit_pattern (
    id BIGSERIAL PRIMARY KEY,
    dataset_version_id BIGINT NOT NULL REFERENCES dataset_version(id) ON DELETE CASCADE,
    route_id BIGINT NOT NULL REFERENCES transit_route(id) ON DELETE CASCADE,
    direction_id INT, headsign VARCHAR(300),
    shape_id BIGINT REFERENCES transit_shape(id) ON DELETE SET NULL,
    stop_count INT NOT NULL
);
CREATE TABLE transit_pattern_stop (
    pattern_id BIGINT NOT NULL REFERENCES transit_pattern(id) ON DELETE CASCADE,
    seq INT NOT NULL,
    stop_id BIGINT NOT NULL REFERENCES transit_stop(id) ON DELETE CASCADE,
    arrival_offset INT NOT NULL,
    departure_offset INT NOT NULL,
    PRIMARY KEY (pattern_id, seq)
);
CREATE INDEX transit_pattern_stop_stop ON transit_pattern_stop (stop_id);
CREATE TABLE transit_trip (
    id BIGSERIAL PRIMARY KEY,
    dataset_version_id BIGINT NOT NULL REFERENCES dataset_version(id) ON DELETE CASCADE,
    external_id VARCHAR(80) NOT NULL,
    pattern_id BIGINT NOT NULL REFERENCES transit_pattern(id) ON DELETE CASCADE,
    service_id VARCHAR(64) NOT NULL,
    first_departure INT NOT NULL, -- segundos desde 00:00 do dia de serviço (pode exceder 24h)
    UNIQUE (dataset_version_id, external_id)
);
CREATE INDEX transit_trip_pattern ON transit_trip (pattern_id, first_departure);
CREATE TABLE service_calendar (
    dataset_version_id BIGINT NOT NULL REFERENCES dataset_version(id) ON DELETE CASCADE,
    service_id VARCHAR(64) NOT NULL,
    days CHAR(7) NOT NULL, -- seg..dom, '1'/'0'
    start_date DATE NOT NULL, end_date DATE NOT NULL,
    PRIMARY KEY (dataset_version_id, service_id)
);
CREATE TABLE service_calendar_date (
    dataset_version_id BIGINT NOT NULL REFERENCES dataset_version(id) ON DELETE CASCADE,
    service_id VARCHAR(64) NOT NULL,
    date DATE NOT NULL,
    exception_type INT NOT NULL,
    PRIMARY KEY (dataset_version_id, service_id, date)
);

-- ---------------------------------------------------------------- Tarifas e integrações
CREATE TABLE fare_product (
    id BIGSERIAL PRIMARY KEY,
    region_id BIGINT REFERENCES region(id),
    network VARCHAR(32) NOT NULL,
    route_external_id VARCHAR(64),
    name VARCHAR(200) NOT NULL,
    operator VARCHAR(200),
    amount NUMERIC(10,2) NOT NULL CHECK (amount >= 0),
    currency CHAR(3) NOT NULL DEFAULT 'BRL',
    payment_condition VARCHAR(32) NOT NULL DEFAULT 'ANY',
    valid_from DATE NOT NULL,
    valid_to DATE,
    origin VARCHAR(24) NOT NULL CHECK (origin IN ('GTFS','OFFICIAL_IMPORT','OFFICIAL_MANUAL')),
    source_url TEXT, evidence TEXT,
    dataset_version_id BIGINT REFERENCES dataset_version(id),
    status VARCHAR(16) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','RETIRED','PENDING')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
CREATE INDEX fare_product_route ON fare_product (network, route_external_id);
CREATE TABLE transfer_rule (
    id BIGSERIAL PRIMARY KEY,
    region_id BIGINT REFERENCES region(id),
    first_kind VARCHAR(16) NOT NULL CHECK (first_kind IN ('ROUTE','RAIL_NETWORK','RAIL_LINE')),
    first_ref VARCHAR(64),
    second_kind VARCHAR(16) NOT NULL CHECK (second_kind IN ('ROUTE','RAIL_NETWORK','RAIL_LINE','ROUTE_SET')),
    second_ref VARCHAR(200),
    total_amount NUMERIC(10,2) NOT NULL CHECK (total_amount >= 0),
    payment_condition VARCHAR(32) NOT NULL,
    window_minutes INT,
    ordered BOOLEAN NOT NULL DEFAULT FALSE,
    priority INT NOT NULL DEFAULT 0,
    valid_from DATE NOT NULL, valid_to DATE,
    origin VARCHAR(24) NOT NULL,
    source_url TEXT, evidence TEXT,
    dataset_version_id BIGINT REFERENCES dataset_version(id),
    label VARCHAR(200),
    status VARCHAR(16) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','RETIRED','PENDING')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- Custos
CREATE TABLE cost_method (
    code VARCHAR(48) PRIMARY KEY,
    mode VARCHAR(32) NOT NULL,
    name VARCHAR(160) NOT NULL,
    formula TEXT NOT NULL,
    unit VARCHAR(32) NOT NULL DEFAULT 'BRL',
    assumptions TEXT,
    limitations TEXT,
    enabled BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE TABLE cost_parameter_version (
    id BIGSERIAL PRIMARY KEY,
    method_code VARCHAR(48) NOT NULL REFERENCES cost_method(code),
    region_id BIGINT REFERENCES region(id),
    version INT NOT NULL,
    params JSONB NOT NULL,
    evidence_type VARCHAR(16) NOT NULL CHECK (evidence_type IN ('OFFICIAL','STUDY','REFERENCE')),
    source TEXT NOT NULL,
    valid_from DATE NOT NULL, valid_to DATE,
    status VARCHAR(16) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','PUBLISHED','RETIRED')),
    notes TEXT,
    created_by BIGINT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    published_at TIMESTAMPTZ,
    UNIQUE (method_code, region_id, version)
);
CREATE TABLE fuel_price (
    id BIGSERIAL PRIMARY KEY,
    dataset_version_id BIGINT NOT NULL REFERENCES dataset_version(id) ON DELETE CASCADE,
    municipality_code VARCHAR(7) NOT NULL,
    product VARCHAR(64) NOT NULL,
    unit VARCHAR(16) NOT NULL,
    mean_price NUMERIC(10,3), min_price NUMERIC(10,3), max_price NUMERIC(10,3), std_dev NUMERIC(10,4),
    stations INT,
    period_start DATE NOT NULL, period_end DATE NOT NULL
);
CREATE INDEX fuel_price_mun ON fuel_price (municipality_code, product);

-- ---------------------------------------------------------------- Estudo de preços
CREATE TABLE price_observation (
    id BIGSERIAL PRIMARY KEY,
    protocol VARCHAR(24) NOT NULL UNIQUE,
    region_id BIGINT REFERENCES region(id),
    kind VARCHAR(12) NOT NULL CHECK (kind IN ('QUOTE','PAID')),
    category VARCHAR(24) NOT NULL,
    provider VARCHAR(64),
    origin_zone VARCHAR(20), destination_zone VARCHAR(20),
    distance_m INT NOT NULL CHECK (distance_m > 0),
    duration_s INT NOT NULL CHECK (duration_s > 0),
    observed_date DATE NOT NULL,
    hour_band SMALLINT NOT NULL CHECK (hour_band BETWEEN 0 AND 23),
    weekday SMALLINT NOT NULL CHECK (weekday BETWEEN 1 AND 7),
    amount NUMERIC(10,2) NOT NULL CHECK (amount > 0),
    currency CHAR(3) NOT NULL DEFAULT 'BRL',
    toll_included BOOLEAN,
    extras_amount NUMERIC(10,2),
    consent BOOLEAN NOT NULL CHECK (consent),
    status VARCHAR(16) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED','NEEDS_CHECK')),
    duplicate_of BIGINT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE model_version (
    id BIGSERIAL PRIMARY KEY,
    category VARCHAR(24) NOT NULL,
    region_id BIGINT REFERENCES region(id),
    version INT NOT NULL,
    method VARCHAR(64) NOT NULL,
    params JSONB NOT NULL,
    metrics JSONB NOT NULL,
    segments JSONB NOT NULL DEFAULT '[]'::jsonb,
    sample_count INT NOT NULL,
    period_from DATE, period_to DATE,
    status VARCHAR(16) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','PUBLISHED','RETIRED','REJECTED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), published_at TIMESTAMPTZ,
    created_by BIGINT,
    UNIQUE (category, region_id, version)
);

-- ---------------------------------------------------------------- Indicadores
CREATE TABLE mobility_indicator (
    code VARCHAR(64) PRIMARY KEY,
    name VARCHAR(200) NOT NULL,
    unit VARCHAR(32) NOT NULL,
    category VARCHAR(32) NOT NULL,
    definition TEXT NOT NULL,
    methodology TEXT NOT NULL,
    limitations TEXT,
    higher_is_better BOOLEAN,
    version INT NOT NULL DEFAULT 1,
    active BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE TABLE indicator_value (
    id BIGSERIAL PRIMARY KEY,
    indicator_code VARCHAR(64) NOT NULL REFERENCES mobility_indicator(code),
    scope_kind VARCHAR(24) NOT NULL,
    scope_code VARCHAR(20) NOT NULL,
    value NUMERIC(18,6),
    value_status VARCHAR(16) NOT NULL CHECK (value_status IN ('OK','NO_DATA','PARTIAL')),
    note TEXT,
    run_id BIGINT NOT NULL,
    computed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX indicator_value_lookup ON indicator_value (indicator_code, scope_kind, run_id);
CREATE TABLE indicator_run (
    id BIGSERIAL PRIMARY KEY,
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ,
    status VARCHAR(16) NOT NULL DEFAULT 'RUNNING',
    inputs JSONB NOT NULL DEFAULT '{}'::jsonb,
    active BOOLEAN NOT NULL DEFAULT FALSE,
    message TEXT
);

-- ---------------------------------------------------------------- Comunidade e avisos
CREATE TABLE contribution (
    id BIGSERIAL PRIMARY KEY,
    protocol VARCHAR(24) NOT NULL UNIQUE,
    region_id BIGINT REFERENCES region(id),
    type VARCHAR(24) NOT NULL CHECK (type IN ('ERROR_REPORT','SUGGESTION')),
    target_type VARCHAR(32),
    target_ref VARCHAR(120),
    message VARCHAR(2000) NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED','NEEDS_CHECK','RESOLVED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE moderation_decision (
    id BIGSERIAL PRIMARY KEY,
    subject_type VARCHAR(24) NOT NULL CHECK (subject_type IN ('CONTRIBUTION','PRICE_OBSERVATION')),
    subject_id BIGINT NOT NULL,
    decision VARCHAR(16) NOT NULL,
    reason TEXT,
    published_change TEXT,
    admin_id BIGINT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE public_notice (
    id BIGSERIAL PRIMARY KEY,
    region_id BIGINT REFERENCES region(id),
    title VARCHAR(200) NOT NULL,
    body VARCHAR(4000) NOT NULL,
    severity VARCHAR(16) NOT NULL DEFAULT 'INFO' CHECK (severity IN ('INFO','WARNING','CRITICAL')),
    reason VARCHAR(64),
    route_external_ids TEXT[] NOT NULL DEFAULT '{}',
    starts_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ends_at TIMESTAMPTZ,
    active BOOLEAN NOT NULL DEFAULT TRUE,
    created_by BIGINT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- Administração
CREATE TABLE admin_user (
    id BIGSERIAL PRIMARY KEY,
    username VARCHAR(64) NOT NULL UNIQUE,
    display_name VARCHAR(120) NOT NULL,
    password_hash VARCHAR(200) NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED')),
    failed_attempts INT NOT NULL DEFAULT 0,
    locked_until TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_login_at TIMESTAMPTZ
);
CREATE TABLE admin_session (
    token_hash CHAR(64) PRIMARY KEY,
    admin_id BIGINT NOT NULL REFERENCES admin_user(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE admin_audit (
    id BIGSERIAL PRIMARY KEY,
    admin_id BIGINT,
    action VARCHAR(64) NOT NULL,
    entity VARCHAR(64) NOT NULL,
    entity_id VARCHAR(64),
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX admin_audit_created ON admin_audit (created_at DESC);

-- Métricas agregadas de uso: apenas contagens diárias, sem IP, origem/destino ou identificadores.
CREATE TABLE usage_metric (
    day DATE NOT NULL,
    metric VARCHAR(64) NOT NULL,
    count BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (day, metric)
);

-- Tarefas assíncronas administrativas (importações, recálculos)
CREATE TABLE admin_job (
    id BIGSERIAL PRIMARY KEY,
    kind VARCHAR(48) NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING','SUCCEEDED','FAILED')),
    progress TEXT,
    result JSONB,
    error TEXT,
    started_by BIGINT,
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ
);
