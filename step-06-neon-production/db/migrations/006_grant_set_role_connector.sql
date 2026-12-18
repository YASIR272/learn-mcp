-- Migration 006: Allow the owner role to assume `stockroom_connector` via SET ROLE for least-privilege testing.
-- PostgreSQL 16+ does not automatically allow SET ROLE on newly created roles without an explicit GRANT.
-- This membership is strictly one-way: `stockroom_connector` receives NO privileges from the owner role.

DO $$
BEGIN
	EXECUTE format('GRANT stockroom_connector TO %I', current_user);
END $$;
