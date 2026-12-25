-- Database connections are read-only and SQLite is no longer supported.
DELETE FROM "database_saved_queries"
WHERE "connection_id" IN (SELECT "id" FROM "database_connections" WHERE "driver" = 'sqlite');
DELETE FROM "database_query_records"
WHERE "connection_id" IN (SELECT "id" FROM "database_connections" WHERE "driver" = 'sqlite');
DELETE FROM "database_query_requests"
WHERE "connection_id" IN (SELECT "id" FROM "database_connections" WHERE "driver" = 'sqlite');
DELETE FROM "database_connection_grants"
WHERE "connection_id" IN (SELECT "id" FROM "database_connections" WHERE "driver" = 'sqlite');
DELETE FROM "database_connections" WHERE "driver" = 'sqlite';

ALTER TABLE "database_connections"
  DROP CONSTRAINT "ck_database_connections_driver";
ALTER TABLE "database_connections"
  ADD CONSTRAINT "ck_database_connections_driver"
  CHECK (driver IN ('postgres', 'mysql', 'mariadb', 'clickhouse'));
