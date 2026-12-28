-- The deployment transaction holds locks until Prisma exits. Check the row
-- afterwards so an ALTER TABLE in the child process never waits for this read.
SELECT count(*) = 1 AS valid FROM public.database_readiness WHERE id = 1;
