-- Run with psql as the environment's Entra administrator group on postgres.
-- app_object_id is the application UAMI's principalId, never its clientId.
\set ON_ERROR_STOP on

BEGIN;
SET LOCAL search_path = pg_catalog;
SELECT set_config('vivant.setup_oid', (:'app_object_id'::uuid)::text, true);
DO $bootstrap$
DECLARE
  expected_oid uuid := current_setting('vivant.setup_oid')::uuid;
BEGIN
  IF current_database() <> 'postgres' OR NOT EXISTS (SELECT FROM pg_database WHERE datname = 'vivant') THEN
    RAISE EXCEPTION 'Connect to postgres on the dedicated VIVANT server first';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'vivant_app') THEN
    PERFORM pg_catalog.pgaadauth_create_principal_with_oid(
      'vivant_app', expected_oid::text, 'service', false, false
    );
  END IF;

  -- Never rebind a conflicting role or grant access to an administrator.
  IF NOT EXISTS (
    SELECT FROM pg_catalog.pgaadauth_list_principals(false)
        AS p(role_name, principal_type, object_id, tenant_id, is_mfa, is_admin)
      JOIN pg_roles r ON r.rolname = p.role_name
    WHERE r.rolname = 'vivant_app' AND p.principal_type = 'service'
      AND p.object_id::uuid = expected_oid AND p.is_admin = 0
      AND r.rolcanlogin AND NOT r.rolsuper AND NOT r.rolcreaterole AND NOT r.rolcreatedb
      AND NOT r.rolreplication AND NOT r.rolbypassrls
      AND NOT pg_has_role(r.oid, 'azure_pg_admin', 'MEMBER')
  ) THEN
    RAISE EXCEPTION 'Unexpected identity or elevated role for vivant_app';
  END IF;
END
$bootstrap$;
COMMIT;

-- Reuse the same host, administrator and TLS connection settings.
\connect vivant
BEGIN;
SET LOCAL search_path = pg_catalog;
GRANT CONNECT ON DATABASE vivant TO CURRENT_USER;
REVOKE ALL ON DATABASE vivant FROM PUBLIC, vivant_app;
GRANT CONNECT ON DATABASE vivant TO vivant_app;
REVOKE ALL ON SCHEMA public FROM PUBLIC, vivant_app;
CREATE SCHEMA IF NOT EXISTS vivant AUTHORIZATION CURRENT_USER;
REVOKE ALL ON SCHEMA vivant FROM PUBLIC;
-- ledger.ts creates and migrates its own unqualified tables and indexes.
GRANT USAGE, CREATE ON SCHEMA vivant TO vivant_app;
ALTER ROLE vivant_app IN DATABASE vivant SET search_path = vivant;

DO $verify$
BEGIN
  IF has_database_privilege('vivant_app', 'vivant', 'CREATE,TEMPORARY')
    OR NOT has_database_privilege('vivant_app', 'vivant', 'CONNECT')
    OR has_schema_privilege('vivant_app', 'public', 'USAGE,CREATE')
    OR NOT has_schema_privilege('vivant_app', 'vivant', 'USAGE')
    OR NOT has_schema_privilege('vivant_app', 'vivant', 'CREATE') THEN
    RAISE EXCEPTION 'Unexpected database or schema grants for vivant_app';
  END IF;
END
$verify$;
COMMIT;
