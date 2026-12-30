SELECT bool_and(firm_access.customer_binding(pair.firm, $2, pair.tenant)) AS verified
FROM unnest($1::uuid[], $3::text[]) AS pair(firm, tenant);
