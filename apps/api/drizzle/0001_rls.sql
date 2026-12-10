-- Row-level security: defence in depth for tenant isolation.
-- The app sets `app.user_id` per transaction (see src/db/client.ts → withUser). If it is not set,
-- app_current_user_id() is NULL and every policy matches zero rows: a forgotten scope fails closed.
-- FORCE makes the policies apply even to the table owner; only superusers bypass them, and the
-- API refuses to start as a superuser in production (see src/db/client.ts → assertSafeDbRole).

CREATE OR REPLACE FUNCTION app_current_user_id() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;
--> statement-breakpoint

ALTER TABLE documents ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE documents FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON documents
  USING (user_id = app_current_user_id()) WITH CHECK (user_id = app_current_user_id());--> statement-breakpoint

ALTER TABLE document_versions ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE document_versions FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON document_versions
  USING (user_id = app_current_user_id()) WITH CHECK (user_id = app_current_user_id());--> statement-breakpoint

ALTER TABLE chunks ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE chunks FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON chunks
  USING (user_id = app_current_user_id()) WITH CHECK (user_id = app_current_user_id());--> statement-breakpoint

ALTER TABLE conversations ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE conversations FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON conversations
  USING (user_id = app_current_user_id()) WITH CHECK (user_id = app_current_user_id());--> statement-breakpoint

ALTER TABLE messages ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE messages FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON messages
  USING (user_id = app_current_user_id()) WITH CHECK (user_id = app_current_user_id());--> statement-breakpoint

ALTER TABLE message_citations ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE message_citations FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON message_citations
  USING (user_id = app_current_user_id()) WITH CHECK (user_id = app_current_user_id());--> statement-breakpoint

-- Grant the least-privilege app role (created by docker/postgres/init) access, when it exists.
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'docchat_app') THEN
    GRANT USAGE ON SCHEMA public TO docchat_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO docchat_app;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO docchat_app;
    GRANT EXECUTE ON FUNCTION app_current_user_id() TO docchat_app;
  END IF;
END
$$;
