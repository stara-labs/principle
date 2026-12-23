BEGIN;
SET LOCAL search_path = pg_catalog;

-- On private deployments only the scoped owner can create its schema.
-- Disposable Prisma shadow databases instead use the database creator.
DO $$
BEGIN
  IF NOT has_database_privilege(current_database(), 'CREATE') THEN
    SET LOCAL ROLE principle_access_owner;
  END IF;
  CREATE SCHEMA firm_access AUTHORIZATION principle_access_owner;
END $$;
SET LOCAL ROLE principle_access_owner;
REVOKE ALL ON SCHEMA firm_access FROM PUBLIC;
GRANT USAGE ON SCHEMA firm_access TO principle_audit_owner, principle_staff_issuer, principle_staff_observer, principle_staff_sender;

CREATE TABLE "firm_access"."approvals" (
    "id" UUID NOT NULL,
    "partner_id" UUID NOT NULL,
    "administrator_name" TEXT NOT NULL,
    "work_email" TEXT COLLATE "C" NOT NULL,
    "replaces" UUID,
    "retired" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "approvals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "approvals_administrator_name_check" CHECK ((btrim(administrator_name) <> ''::text)),
    CONSTRAINT "approvals_work_email_check" CHECK (((length(work_email) <= 254)
        AND (work_email ~ '^[A-Za-z0-9_+%-]+([.][A-Za-z0-9_+%-]+)*@[A-Za-z0-9-]+([.][A-Za-z0-9-]+)+$'::text)))
);

CREATE TABLE "firm_access"."events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp(),
    "login_oid" OID NOT NULL,
    "actor_id" UUID,
    "operator_email" TEXT,
    "action" TEXT NOT NULL DEFAULT 'organization.provision_and_invite',
    "reason" TEXT NOT NULL DEFAULT 'initial_administrator_onboarding',
    "approval_id" UUID,
    "organization_id" UUID,
    "invitation_id" UUID,
    "cancelled_invitation_id" UUID,
    "lifetime_minutes" INTEGER,
    "outcome" TEXT NOT NULL,

    CONSTRAINT "events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "events_outcome_check" CHECK ((outcome = ANY (ARRAY['created'::text, 'replaced'::text, 'replayed'::text, 'failed'::text, 'denied'::text])))
);

CREATE TABLE "firm_access"."feature_operators" (
    "actor_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,

    CONSTRAINT "feature_operators_pkey" PRIMARY KEY ("actor_id","organization_id")
);

CREATE TABLE "firm_access"."feature_releases" (
    "feature" TEXT COLLATE "C" NOT NULL,
    "released" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "feature_releases_pkey" PRIMARY KEY ("feature"),
    CONSTRAINT "feature_releases_feature_check" CHECK ((feature = ANY (ARRAY['staffInvitations'::text, 'memberEntry'::text, 'membershipManagement'::text])))
);

CREATE TABLE "firm_access"."firm_features" (
    "organization_id" UUID NOT NULL,
    "feature" TEXT COLLATE "C" NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "version" UUID NOT NULL DEFAULT gen_random_uuid(),

    CONSTRAINT "firm_features_pkey" PRIMARY KEY ("organization_id","feature")
);

CREATE TABLE "firm_access"."identities" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "issuer" TEXT COLLATE "C" NOT NULL,
    "tenant" TEXT COLLATE "C" NOT NULL,
    "subject" TEXT COLLATE "C" NOT NULL,
    "verified_email" TEXT COLLATE "C" NOT NULL,

    CONSTRAINT "identities_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "identities_subject_check" CHECK (((length(subject) >= 1)
        AND (length(subject) <= 128)))
);

CREATE TABLE "firm_access"."identity_tenants" (
    "organization_id" UUID NOT NULL,
    "project" TEXT COLLATE "C" NOT NULL,
    "tenant" TEXT COLLATE "C" NOT NULL,

    CONSTRAINT "identity_tenants_pkey" PRIMARY KEY ("organization_id"),
    CONSTRAINT "identity_tenants_project_check" CHECK ((project ~ '^[a-z][a-z0-9-]{4,28}[a-z0-9]$'::text)),
    CONSTRAINT "identity_tenants_tenant_check" CHECK ((tenant ~ '^[A-Za-z0-9-]+$'::text))
);

CREATE TABLE "firm_access"."initial_checks" (
    "approval_id" UUID NOT NULL,
    "actor_id" UUID NOT NULL,
    "evidence_id" UUID NOT NULL,
    "mfa_at" TIMESTAMPTZ(6) NOT NULL,
    "verification" TEXT NOT NULL,
    "organization_name" TEXT NOT NULL,
    "verified_at" TIMESTAMPTZ(6) NOT NULL,
    "valid_until" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "initial_checks_pkey" PRIMARY KEY ("approval_id"),
    CONSTRAINT "initial_checks_check" CHECK ((isfinite(valid_until)
        AND (valid_until > GREATEST(verified_at, mfa_at)))),
    CONSTRAINT "initial_checks_mfa_at_check" CHECK (isfinite(mfa_at)),
    CONSTRAINT "initial_checks_organization_name_check" CHECK (((length(btrim(organization_name)) >= 1)
        AND (length(btrim(organization_name)) <= 120))),
    CONSTRAINT "initial_checks_verification_check" CHECK ((verification = 'existing_contact_confirmed'::text)),
    CONSTRAINT "initial_checks_verified_at_check" CHECK (isfinite(verified_at))
);

CREATE TABLE "firm_access"."initial_handoffs" (
    "invitation_id" UUID NOT NULL,
    "attempt" UUID NOT NULL DEFAULT gen_random_uuid(),
    "reference" UUID NOT NULL DEFAULT gen_random_uuid(),
    "delivery" TEXT NOT NULL DEFAULT 'unknown',

    CONSTRAINT "initial_handoffs_pkey" PRIMARY KEY ("invitation_id"),
    CONSTRAINT "initial_handoffs_delivery_check" CHECK ((delivery = ANY (ARRAY['unknown'::text, 'accepted'::text, 'failed'::text])))
);

CREATE TABLE "firm_access"."invitations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "approval_id" UUID NOT NULL,
    "administrator_name" TEXT NOT NULL,
    "work_email" TEXT COLLATE "C" NOT NULL,
    "issued_at" TIMESTAMPTZ(6) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "cancelled_at" TIMESTAMPTZ(6),
    "consumed_at" TIMESTAMPTZ(6),

    CONSTRAINT "invitations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "invitations_check" CHECK ((expires_at > issued_at)),
    CONSTRAINT "invitations_check1" CHECK (((consumed_at IS NULL)
        OR ((cancelled_at IS NULL)
        AND (consumed_at >= issued_at)
        AND (consumed_at < expires_at))))
);

CREATE TABLE "firm_access"."operator_sessions" (
    "digest" BYTEA NOT NULL,
    "actor_id" UUID NOT NULL,
    "mfa_at" TIMESTAMPTZ(6) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),

    CONSTRAINT "operator_sessions_pkey" PRIMARY KEY ("digest"),
    CONSTRAINT "operator_sessions_check" CHECK ((isfinite(expires_at)
        AND (expires_at > mfa_at))),
    CONSTRAINT "operator_sessions_digest_check" CHECK ((octet_length(digest) = 32)),
    CONSTRAINT "operator_sessions_mfa_at_check" CHECK (isfinite(mfa_at))
);

CREATE TABLE "firm_access"."operators" (
    "login_oid" OID NOT NULL,
    "login_name" name COLLATE "C" NOT NULL,
    "actor_id" UUID NOT NULL,
    "operator_name" TEXT NOT NULL,
    "verified_email" TEXT NOT NULL,

    CONSTRAINT "operators_pkey" PRIMARY KEY ("login_oid"),
    CONSTRAINT "operators_operator_name_check" CHECK ((btrim(operator_name) <> ''::text)),
    CONSTRAINT "operators_verified_email_check" CHECK ((btrim(verified_email) <> ''::text))
);

CREATE TABLE "firm_access"."organizations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "partner_id" UUID NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "invitation_minutes" INTEGER NOT NULL DEFAULT 10,
    "reauthentication_minutes" INTEGER NOT NULL DEFAULT 10,
    "authentication_after" TIMESTAMPTZ(6),
    "restoring_transaction" xid8,

    CONSTRAINT "organizations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "organizations_invitation_minutes_check" CHECK (((invitation_minutes >= 5)
        AND (invitation_minutes <= 60))),
    CONSTRAINT "organizations_reauthentication_minutes_check" CHECK (((reauthentication_minutes >= 1)
        AND (reauthentication_minutes <= 10))),
    CONSTRAINT "restoration_barrier" CHECK ((((restoring_transaction IS NULL)
        AND ((authentication_after IS NULL)
        OR isfinite(authentication_after)))
        OR ((restoring_transaction IS NOT NULL)
        AND (NOT (authentication_after IS DISTINCT FROM 'infinity'::timestamp with time zone)))))
);

CREATE TABLE "firm_access"."sessions" (
    "token_hash" BYTEA NOT NULL,
    "organization_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "started_at" TIMESTAMPTZ(6) NOT NULL,
    "idle_until" TIMESTAMPTZ(6) NOT NULL,
    "hard_until" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "membership_ended" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("token_hash"),
    CONSTRAINT "membership_cutoff" CHECK (((NOT membership_ended)
        OR (revoked_at IS NOT NULL))),
    CONSTRAINT "sessions_token_hash_check" CHECK ((octet_length(token_hash) = 32))
);

CREATE UNIQUE INDEX "current_approval" ON "firm_access"."approvals"("partner_id") WHERE (NOT retired);

ALTER TABLE firm_access.identities ADD CONSTRAINT "identities_issuer_tenant_subject_key" UNIQUE (issuer, tenant, subject);

ALTER TABLE firm_access.identities ADD CONSTRAINT "identities_organization_id_id_key" UNIQUE (organization_id, id);

ALTER TABLE firm_access.identities ADD CONSTRAINT "identities_organization_id_verified_email_key" UNIQUE (organization_id, verified_email);

ALTER TABLE firm_access.identity_tenants ADD CONSTRAINT "identity_tenants_project_tenant_key" UNIQUE (project, tenant);

ALTER TABLE firm_access.initial_checks ADD CONSTRAINT "initial_checks_evidence_id_key" UNIQUE (evidence_id);

ALTER TABLE firm_access.initial_handoffs ADD CONSTRAINT "initial_handoffs_attempt_key" UNIQUE (attempt);

ALTER TABLE firm_access.initial_handoffs ADD CONSTRAINT "initial_handoffs_reference_key" UNIQUE (reference);

CREATE UNIQUE INDEX "current_initial_invitation" ON "firm_access"."invitations"("organization_id") WHERE (cancelled_at IS NULL);

ALTER TABLE firm_access.invitations ADD CONSTRAINT "invitations_approval_id_key" UNIQUE (approval_id);

ALTER TABLE firm_access.invitations ADD CONSTRAINT "invitations_organization_id_id_key" UNIQUE (organization_id, id);

ALTER TABLE firm_access.operators ADD CONSTRAINT "operators_login_name_key" UNIQUE (login_name);

ALTER TABLE firm_access.operators ADD CONSTRAINT "operators_actor_id_key" UNIQUE (actor_id);

ALTER TABLE firm_access.operators ADD CONSTRAINT "operators_verified_email_key" UNIQUE (verified_email);

ALTER TABLE firm_access.organizations ADD CONSTRAINT "organizations_partner_id_key" UNIQUE (partner_id);

CREATE INDEX "live_firm_sessions" ON "firm_access"."sessions"("organization_id", "membership_id") WHERE (revoked_at IS NULL);

GRANT SELECT ON firm_access.initial_checks TO principle_audit_owner;
GRANT TRIGGER ON firm_access.events TO principle_audit_owner;
GRANT TRIGGER ON firm_access.initial_handoffs TO principle_audit_owner;
GRANT REFERENCES (id) ON firm_access.organizations TO principle_audit_owner;
GRANT SELECT (id, lifetime_minutes, outcome) ON firm_access.events TO principle_audit_owner;
GRANT SELECT (id, organization_id, approval_id, work_email, cancelled_at, consumed_at) ON firm_access.invitations TO principle_audit_owner;
GRANT SELECT (id, organization_id, verified_email) ON firm_access.identities TO principle_audit_owner;
GRANT SELECT (id, partner_id) ON firm_access.organizations TO principle_audit_owner;
GRANT SELECT (id, partner_id, replaces, retired) ON firm_access.approvals TO principle_audit_owner;
GRANT SELECT (invitation_id, reference, delivery) ON firm_access.initial_handoffs TO principle_audit_owner;
GRANT SELECT (login_oid, login_name, actor_id, verified_email) ON firm_access.operators TO principle_audit_owner;
GRANT SELECT (organization_id, membership_id, started_at) ON firm_access.sessions TO principle_audit_owner;

-- Start with every feature disabled and no operator assignments.
INSERT INTO firm_access.feature_releases (feature)
VALUES ('staffInvitations'), ('memberEntry'), ('membershipManagement');

COMMIT;
