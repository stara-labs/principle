-- Read verified rows first. A concurrent confirmation between these two
-- volatile reads may hide a row until refresh. Each write checks it again.
SELECT approval, evidence, NULL::uuid AS request_id, organization, recipient, email,
  replacement, firm, expiry, delivery, reference, until_at, clock_timestamp() AS sampled
FROM firm_access.operator_queue($1)
UNION ALL
SELECT approval, NULL, request_id, organization, recipient, email,
  replacement, firm, NULL, NULL, NULL, until_at, clock_timestamp()
FROM firm_access.pending_verifications($1);
