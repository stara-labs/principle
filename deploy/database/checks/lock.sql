-- Cover validation on both sides of the separate Prisma deploy process.
SELECT pg_advisory_xact_lock(hashtextextended('principle.prisma.release', 0));
