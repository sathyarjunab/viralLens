-- One-time setup for a managed Postgres (Render, Neon, RDS…), where docker/postgres/init doesn't run.
-- Run as the database owner:
--   psql "$DATABASE_ADMIN_URL" -v app_password='<a strong password>' -f docker/postgres/create-app-role.sql
-- Then set DATABASE_URL to connect as docchat_app with that password.
--
-- docchat_app is not a superuser, cannot bypass row-level security and owns no tables, so the
-- RLS policies always apply to it. The API refuses to start in production with a role that can
-- bypass RLS.
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS citext;

SELECT format(
  'CREATE ROLE docchat_app LOGIN PASSWORD %L NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE',
  :'app_password'
)
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'docchat_app')
\gexec

SELECT format('GRANT CONNECT ON DATABASE %I TO docchat_app', current_database()) \gexec
GRANT USAGE ON SCHEMA public TO docchat_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO docchat_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO docchat_app;
-- Tables that already exist (if migrations ran before this script):
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO docchat_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO docchat_app;
