SELECT firm, label, feature, released, enabled, version
FROM firm_access.panel_features($1) ORDER BY label, firm, feature;
