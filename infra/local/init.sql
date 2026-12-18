-- For a new, isolated local Compose volume only. Match the Azure application
-- role and schema, without installing or simulating an Entra extension.
BEGIN;
CREATE ROLE vivant_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
REVOKE ALL ON DATABASE vivant FROM PUBLIC;
GRANT CONNECT ON DATABASE vivant TO vivant_app;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
CREATE SCHEMA vivant;
GRANT USAGE, CREATE ON SCHEMA vivant TO vivant_app;
ALTER ROLE vivant_app IN DATABASE vivant SET search_path = vivant;
COMMIT;
