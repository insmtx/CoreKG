ALTER TABLE "database_connections"
  DROP CONSTRAINT "ck_database_connections_driver";
ALTER TABLE "database_connections"
  ADD CONSTRAINT "ck_database_connections_driver"
  CHECK (driver IN ('postgres', 'mysql', 'mariadb', 'sqlite'));
ALTER TABLE "database_connections"
  ADD COLUMN "last_test_ok" boolean,
  ADD COLUMN "last_tested_at" timestamptz;

CREATE TABLE "database_connection_grants" (
  "id" bigserial PRIMARY KEY,
  "public_id" varchar(16) NOT NULL,
  "org_id" bigint NOT NULL REFERENCES "organizations"("id"),
  "namespace_id" bigint NOT NULL REFERENCES "namespaces"("id"),
  "connection_id" bigint NOT NULL REFERENCES "database_connections"("id"),
  "api_key_id" bigint REFERENCES "api_keys"("id"),
  "level" varchar(16) NOT NULL,
  "status" varchar(16) NOT NULL DEFAULT 'active',
  "created_by" bigint NOT NULL DEFAULT 0,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "ck_database_connection_grants_level"
    CHECK (level IN ('read', 'ask', 'write', 'none')),
  CONSTRAINT "ck_database_connection_grants_status"
    CHECK (status IN ('active', 'archived'))
);
CREATE UNIQUE INDEX "uk_database_connection_grants_public_id"
  ON "database_connection_grants"("public_id");
CREATE UNIQUE INDEX "uk_database_connection_grants_default"
  ON "database_connection_grants"("connection_id")
  WHERE "api_key_id" IS NULL AND "status" = 'active';
CREATE UNIQUE INDEX "uk_database_connection_grants_override"
  ON "database_connection_grants"("connection_id", "api_key_id")
  WHERE "api_key_id" IS NOT NULL AND "status" = 'active';
CREATE INDEX "idx_database_connection_grants_namespace_status"
  ON "database_connection_grants"("namespace_id", "status");

CREATE TABLE "database_query_requests" (
  "id" bigserial PRIMARY KEY,
  "public_id" varchar(16) NOT NULL,
  "org_id" bigint NOT NULL REFERENCES "organizations"("id"),
  "namespace_id" bigint NOT NULL REFERENCES "namespaces"("id"),
  "connection_id" bigint REFERENCES "database_connections"("id"),
  "api_key_id" bigint NOT NULL REFERENCES "api_keys"("id"),
  "request_kind" varchar(16) NOT NULL,
  "action" varchar(16),
  "reason" varchar(1024) NOT NULL DEFAULT '',
  "sql" text NOT NULL DEFAULT '',
  "params" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "params_text" text NOT NULL DEFAULT '',
  "target_hash" varchar(64) NOT NULL DEFAULT '',
  "status" varchar(16) NOT NULL DEFAULT 'pending',
  "answer" jsonb,
  "response_expires_at" timestamptz,
  "resolved_by" bigint,
  "resolved_at" timestamptz,
  "consumed_at" timestamptz,
  "expires_at" timestamptz NOT NULL DEFAULT now() + interval '5 minutes',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "ck_database_query_requests_kind"
    CHECK (request_kind IN ('access', 'execute')),
  CONSTRAINT "ck_database_query_requests_action"
    CHECK (action IS NULL OR action IN ('query', 'execute')),
  CONSTRAINT "ck_database_query_requests_status"
    CHECK (status IN ('pending', 'executing', 'granted', 'completed', 'denied', 'failed', 'unknown', 'unavailable'))
);
CREATE UNIQUE INDEX "uk_database_query_requests_public_id"
  ON "database_query_requests"("public_id");
CREATE UNIQUE INDEX "uk_database_query_requests_active_key"
  ON "database_query_requests"("api_key_id")
  WHERE "status" IN ('pending', 'executing');
CREATE INDEX "idx_database_query_requests_namespace_status"
  ON "database_query_requests"("namespace_id", "status");

CREATE TABLE "database_query_records" (
  "id" bigserial PRIMARY KEY,
  "public_id" varchar(16) NOT NULL,
  "org_id" bigint NOT NULL REFERENCES "organizations"("id"),
  "namespace_id" bigint NOT NULL REFERENCES "namespaces"("id"),
  "connection_id" bigint NOT NULL REFERENCES "database_connections"("id"),
  "principal_kind" varchar(16) NOT NULL,
  "principal_id" bigint NOT NULL,
  "action" varchar(16) NOT NULL,
  "sql" text NOT NULL DEFAULT '',
  "sql_complete" boolean NOT NULL DEFAULT TRUE,
  "parameterized" boolean NOT NULL DEFAULT FALSE,
  "sql_sha256" varchar(64) NOT NULL,
  "success" boolean NOT NULL,
  "error_code" varchar(64),
  "row_count" integer NOT NULL DEFAULT 0,
  "affected_rows" bigint,
  "elapsed_ms" integer NOT NULL DEFAULT 0,
  "truncated" boolean NOT NULL DEFAULT FALSE,
  "target_hash" varchar(64) NOT NULL DEFAULT '',
  "result" jsonb,
  "request_public_id" varchar(16),
  "status" varchar(16) NOT NULL DEFAULT 'active',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "ck_database_query_records_principal_kind"
    CHECK (principal_kind IN ('user', 'api_key')),
  CONSTRAINT "ck_database_query_records_action"
    CHECK (action IN ('schema', 'query', 'execute')),
  CONSTRAINT "ck_database_query_records_status"
    CHECK (status IN ('active', 'archived'))
);
CREATE UNIQUE INDEX "uk_database_query_records_public_id"
  ON "database_query_records"("public_id");
CREATE INDEX "idx_database_query_records_namespace_status"
  ON "database_query_records"("namespace_id", "status");
CREATE INDEX "idx_database_query_records_connection_created"
  ON "database_query_records"("connection_id", "created_at" DESC);

CREATE TABLE "database_saved_queries" (
  "id" bigserial PRIMARY KEY,
  "public_id" varchar(16) NOT NULL,
  "org_id" bigint NOT NULL REFERENCES "organizations"("id"),
  "namespace_id" bigint NOT NULL REFERENCES "namespaces"("id"),
  "connection_id" bigint NOT NULL REFERENCES "database_connections"("id"),
  "created_by" bigint NOT NULL DEFAULT 0,
  "sql" text NOT NULL,
  "sql_sha256" varchar(64) NOT NULL,
  "status" varchar(16) NOT NULL DEFAULT 'active',
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "ck_database_saved_queries_status"
    CHECK (status IN ('active', 'archived'))
);
CREATE UNIQUE INDEX "uk_database_saved_queries_public_id"
  ON "database_saved_queries"("public_id");
CREATE UNIQUE INDEX "uk_database_saved_queries_connection_sql"
  ON "database_saved_queries"("connection_id", "sql_sha256")
  WHERE "status" = 'active';
CREATE INDEX "idx_database_saved_queries_namespace_status"
  ON "database_saved_queries"("namespace_id", "status");
