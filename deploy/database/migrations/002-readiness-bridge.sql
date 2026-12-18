-- Old images probe this single compatibility version. New history lives
-- separately. The constraint also distinguishes adoption from a lost ledger.
ALTER TABLE public.schema_migrations
  ADD CONSTRAINT readiness_v1 CHECK (version = 1);
