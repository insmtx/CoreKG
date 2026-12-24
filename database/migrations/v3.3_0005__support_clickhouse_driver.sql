ALTER TABLE "database_connections"
  DROP CONSTRAINT "ck_database_connections_driver";
ALTER TABLE "database_connections"
  ADD CONSTRAINT "ck_database_connections_driver"
  CHECK (driver IN ('postgres', 'mysql', 'mariadb', 'sqlite', 'clickhouse'));
