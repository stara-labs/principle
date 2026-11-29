# Private staging HTTPS

The new staging project has exactly one HTTPS listener at
`staging.principle.tax`. It uses the existing protected staging marker,
a global static address managed in the separate address root, a managed
certificate, and the Google-managed organization-only IAP login.
Only the explicitly approved reviewer initially gets browser access.
The existing private Cloud Run URL remains available to IAM-authenticated CI.

The edge uses separate state and a dedicated main-only CI identity. No
production, marketing, legacy, or DNS resource is managed here.
