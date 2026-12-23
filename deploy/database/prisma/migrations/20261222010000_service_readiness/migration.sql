BEGIN;
SET LOCAL search_path = pg_catalog;

CREATE TABLE public."database_readiness" (
    "id" INTEGER NOT NULL,

    CONSTRAINT "database_readiness_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "readiness_singleton" CHECK ((id = 1))
);

CREATE TABLE public."synthetic_records" (
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,

    CONSTRAINT "synthetic_records_pkey" PRIMARY KEY ("key")
);
INSERT INTO public.database_readiness (id) VALUES (1);

-- Keep migration history private. Local development uses its own database owner.
DO $$
BEGIN
  IF to_regrole('principle_staging_runtime') IS NOT NULL THEN
    GRANT SELECT ON public.synthetic_records, public.database_readiness TO principle_staging_runtime;
  END IF;
END $$;

COMMIT;
