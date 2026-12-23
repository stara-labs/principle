SELECT approval, evidence, organization, recipient, email, replacement,
  firm, expiry, delivery, reference, until_at, clock_timestamp() AS sampled
FROM firm_access.operator_queue($1);
