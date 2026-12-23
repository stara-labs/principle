SELECT migration_name AS name, checksum, finished_at IS NOT NULL AS complete
FROM public._prisma_migrations
WHERE rolled_back_at IS NULL
ORDER BY migration_name COLLATE "C";
