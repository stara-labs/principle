BEGIN;
SET LOCAL search_path = pg_catalog;

-- On private deployments only the scoped owner can create its schema.
-- Disposable Prisma shadow databases instead use the database creator.
DO $$
BEGIN
  IF NOT has_database_privilege(current_database(), 'CREATE') THEN
    SET LOCAL ROLE principle_audit_owner;
  END IF;
  CREATE SCHEMA protected_audit AUTHORIZATION principle_audit_owner;
END $$;
SET LOCAL ROLE principle_audit_owner;
REVOKE ALL ON SCHEMA protected_audit FROM PUBLIC;
GRANT USAGE ON SCHEMA protected_audit TO principle_access_owner;

CREATE TABLE "protected_audit"."case_targets" (
    "organization_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "basis" TEXT NOT NULL,
    "receipt_id" UUID NOT NULL,
    "tier" TEXT NOT NULL,
    "hold_actor" UUID NOT NULL,
    "hold_before" TIMESTAMPTZ(6) NOT NULL,
    "release_actor" UUID,
    "held_at" TIMESTAMPTZ(6),
    "released_at" TIMESTAMPTZ(6),

    CONSTRAINT "case_targets_pkey" PRIMARY KEY ("organization_id","case_id","receipt_id","tier"),
    CONSTRAINT "case_targets_basis_check" CHECK ((basis = ANY (ARRAY['incident'::text, 'legal'::text]))),
    CONSTRAINT "case_targets_check" CHECK (((released_at IS NULL)
        OR ((held_at IS NOT NULL)
        AND (release_actor IS NOT NULL)
        AND (released_at >= held_at)))),
    CONSTRAINT "case_targets_hold_before_check" CHECK (isfinite(hold_before)),
    CONSTRAINT "case_targets_tier_check" CHECK ((tier = ANY (ARRAY['core'::text, 'supplementary'::text])))
);

CREATE TABLE "protected_audit"."custodians" (
    "organization_id" UUID NOT NULL,
    "login_oid" OID NOT NULL,
    "login_name" name COLLATE "C" NOT NULL,
    "actor_id" UUID NOT NULL,
    "can_purge" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "custodians_pkey" PRIMARY KEY ("organization_id","login_oid")
);

CREATE TABLE "protected_audit"."diagnostics" (
    "receipt_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "elapsed_ms" INTEGER NOT NULL,

    CONSTRAINT "diagnostics_pkey" PRIMARY KEY ("receipt_id"),
    CONSTRAINT "diagnostics_elapsed_ms_check" CHECK (((elapsed_ms >= 0)
        AND (elapsed_ms <= 600000)))
);

CREATE TABLE "protected_audit"."events" (
    "receipt_id" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp(),
    "organization_id" UUID NOT NULL,
    "invitation_id" UUID NOT NULL,
    "cancelled_invitation_id" UUID,
    "actor_id" UUID NOT NULL,
    "verified_email" TEXT COLLATE "C" NOT NULL,
    "actor_role" TEXT NOT NULL DEFAULT 'provisioning_operator',
    "source" TEXT NOT NULL DEFAULT 'firm_access.provision',
    "action" TEXT NOT NULL DEFAULT 'organization.provision_and_invite',
    "reason" TEXT NOT NULL DEFAULT 'initial_administrator_onboarding',
    "outcome" TEXT NOT NULL,

    CONSTRAINT "events_pkey" PRIMARY KEY ("receipt_id"),
    CONSTRAINT "events_check" CHECK ((((source = 'firm_access.provision'::text)
        AND (actor_role = 'provisioning_operator'::text)
        AND (action = 'organization.provision_and_invite'::text)
        AND (outcome = ANY (ARRAY['created'::text, 'replaced'::text, 'replayed'::text])))
        OR ((source = 'firm_access.activate'::text)
        AND (actor_role = 'administrator'::text)
        AND (action = 'invitation.accept_activate_and_start_session'::text)
        AND (outcome = 'activated'::text))
        OR ((source = 'firm_access.accept_staff'::text)
        AND (actor_role = 'member'::text)
        AND (action = 'invitation.accept_activate_and_start_session'::text)
        AND (outcome = 'activated'::text))
        OR ((source = 'firm_access.organization_entry'::text)
        AND (actor_role = ANY (ARRAY['administrator'::text, 'member'::text]))
        AND (action = 'organization.enter'::text)
        AND (outcome = 'entered'::text))
        OR ((source = 'firm_access.sign_in'::text)
        AND (actor_role = ANY (ARRAY['administrator'::text, 'member'::text]))
        AND (action = 'session.start'::text)
        AND (outcome = 'signed_in'::text))
        OR ((source = 'firm_access.membership'::text)
        AND (actor_role = ANY (ARRAY['administrator'::text, 'member'::text]))
        AND ((actor_role = 'administrator'::text)
        OR (outcome = 'denied'::text))
        AND (((action = 'membership.directory'::text)
        AND (outcome = ANY (ARRAY['denied'::text, 'read'::text])))
        OR ((action = ANY (ARRAY['membership.suspend'::text, 'membership.reactivate'::text, 'membership.remove'::text]))
        AND (outcome = ANY (ARRAY['changed'::text, 'replayed'::text, 'denied'::text, 'failed'::text]))))))),
    CONSTRAINT "events_check1" CHECK (((outcome = 'replaced'::text) = (cancelled_invitation_id IS NOT NULL))),
    CONSTRAINT "events_reason_check" CHECK ((((source = 'firm_access.membership'::text)
        AND (reason = 'membership_management'::text))
        OR ((source = 'firm_access.sign_in'::text)
        AND (reason = 'verified_return'::text))
        OR ((source = 'firm_access.accept_staff'::text)
        AND (reason = 'staff_onboarding'::text))
        OR ((source = 'firm_access.organization_entry'::text)
        AND (reason = ANY (ARRAY['staff_onboarding'::text, 'initial_administrator_onboarding'::text])))
        OR ((source = ANY (ARRAY['firm_access.provision'::text, 'firm_access.activate'::text]))
        AND (reason = 'initial_administrator_onboarding'::text)))),
    CONSTRAINT "events_verified_email_check" CHECK (((length(verified_email) <= 254)
        AND (verified_email ~ '^[A-Za-z0-9_+%-]+([.][A-Za-z0-9_+%-]+)*@[A-Za-z0-9-]+([.][A-Za-z0-9-]+)+$'::text)))
);

CREATE TABLE "protected_audit"."feature_events" (
    "receipt_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp(),
    "organization_id" UUID NOT NULL,
    "actor_id" UUID NOT NULL,
    "verified_email" TEXT COLLATE "C" NOT NULL,
    "feature" TEXT COLLATE "C" NOT NULL,
    "previous_enabled" BOOLEAN NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "reason" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,

    CONSTRAINT "feature_events_pkey" PRIMARY KEY ("receipt_id"),
    CONSTRAINT "feature_events_check" CHECK (((outcome = 'changed'::text) = (previous_enabled <> enabled))),
    CONSTRAINT "feature_events_feature_check" CHECK ((feature = ANY (ARRAY['staffInvitations'::text, 'memberEntry'::text, 'membershipManagement'::text]))),
    CONSTRAINT "feature_events_outcome_check" CHECK ((outcome = ANY (ARRAY['changed'::text, 'denied'::text]))),
    CONSTRAINT "feature_events_reason_check" CHECK ((reason = ANY (ARRAY['approved_rollout'::text, 'support_request'::text, 'incident_response'::text])))
);

CREATE TABLE "protected_audit"."initial_delivery" (
    "receipt_id" UUID NOT NULL,
    "reference" UUID NOT NULL,
    "evidence_id" UUID NOT NULL,
    "verified_at" TIMESTAMPTZ(6) NOT NULL,
    "lifetime_minutes" INTEGER NOT NULL,
    "observed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp(),
    "outcome" TEXT NOT NULL,

    CONSTRAINT "initial_delivery_pkey" PRIMARY KEY ("receipt_id","outcome"),
    CONSTRAINT "initial_delivery_outcome_check" CHECK ((outcome = ANY (ARRAY['unknown'::text, 'accepted'::text, 'failed'::text])))
);

CREATE TABLE "protected_audit"."membership_effects" (
    "receipt_id" UUID NOT NULL,
    "action_id" UUID,
    "target_id" UUID,
    "target_role" TEXT,
    "target_email" TEXT COLLATE "C",
    "prior_state" TEXT,
    "resulting_state" TEXT,
    "reason" TEXT NOT NULL,
    "reauthenticated" BOOLEAN,
    "sessions_revoked" INTEGER NOT NULL,
    "invitations_cancelled" UUID[],
    "notification_required" BOOLEAN NOT NULL,

    CONSTRAINT "membership_effects_pkey" PRIMARY KEY ("receipt_id"),
    CONSTRAINT "membership_effects_prior_state_check" CHECK ((prior_state = ANY (ARRAY['active'::text, 'suspended'::text, 'removed'::text]))),
    CONSTRAINT "membership_effects_reason_check" CHECK ((reason = ANY (ARRAY['authority'::text, 'directory'::text, 'standing'::text, 'reauthentication'::text, 'confirmation'::text, 'last_admin'::text, 'transition'::text, 'retry'::text, 'unavailable'::text]))),
    CONSTRAINT "membership_effects_resulting_state_check" CHECK ((resulting_state = ANY (ARRAY['active'::text, 'suspended'::text, 'removed'::text]))),
    CONSTRAINT "membership_effects_sessions_revoked_check" CHECK ((sessions_revoked >= 0)),
    CONSTRAINT "membership_effects_target_role_check" CHECK ((target_role = ANY (ARRAY['administrator'::text, 'member'::text])))
);

CREATE TABLE "protected_audit"."membership_notices" (
    "receipt_id" UUID NOT NULL,
    "observed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp(),
    "outcome" TEXT NOT NULL,

    CONSTRAINT "membership_notices_pkey" PRIMARY KEY ("receipt_id"),
    CONSTRAINT "membership_notices_outcome_check" CHECK ((outcome = ANY (ARRAY['accepted'::text, 'failed'::text, 'unknown'::text])))
);

CREATE TABLE "protected_audit"."purges" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "actor_id" UUID NOT NULL,
    "cutoff" TIMESTAMPTZ(6) NOT NULL,
    "core_deleted" BIGINT NOT NULL,
    "supplementary_deleted" BIGINT NOT NULL,

    CONSTRAINT "purges_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "protected_audit"."staff_failures" (
    "receipt_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp(),
    "organization_id" UUID,
    "actor_id" UUID,
    "verified_email" TEXT,
    "actor_role" TEXT,
    "operation" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "action_id" UUID,

    CONSTRAINT "staff_failures_pkey" PRIMARY KEY ("receipt_id"),
    CONSTRAINT "staff_failures_check" CHECK (((stage = 'observation'::text) = (action_id IS NOT NULL))),
    CONSTRAINT "staff_failures_check1" CHECK (((num_nonnulls(organization_id, actor_id, verified_email, actor_role) = 4)
        OR ((stage = 'denial'::text)
        AND (num_nonnulls(organization_id, actor_id, verified_email, actor_role) = 0)))),
    CONSTRAINT "staff_failures_operation_check" CHECK ((operation = ANY (ARRAY['issue'::text, 'resend'::text, 'cancel'::text, 'correct'::text, 'list'::text, 'check'::text]))),
    CONSTRAINT "staff_failures_stage_check" CHECK ((stage = ANY (ARRAY['command'::text, 'denial'::text, 'observation'::text])))
);

CREATE TABLE "protected_audit"."staff_issuance" (
    "receipt_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "occurred_at" TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp(),
    "organization_id" UUID,
    "actor_id" UUID,
    "verified_email" TEXT,
    "actor_role" TEXT,
    "operation" TEXT NOT NULL,
    "action_id" UUID,
    "unknown_receipt_id" UUID,
    "target_id" UUID,
    "invitation_id" UUID,
    "reason" TEXT,
    "outcome" TEXT NOT NULL,

    CONSTRAINT "staff_issuance_pkey" PRIMARY KEY ("receipt_id"),
    CONSTRAINT "staff_issuance_check" CHECK (((outcome = 'confirmed_sent'::text) = (unknown_receipt_id IS NOT NULL))),
    CONSTRAINT "staff_issuance_check1" CHECK (((outcome = 'denied'::text) = (action_id IS NULL))),
    CONSTRAINT "staff_issuance_check2" CHECK (((outcome = 'denied'::text) = (reason IS NOT NULL))),
    CONSTRAINT "staff_issuance_check3" CHECK (((outcome = 'denied'::text) = (invitation_id IS NULL))),
    CONSTRAINT "staff_issuance_check4" CHECK (((num_nonnulls(organization_id, actor_id, verified_email, actor_role) = 4)
        OR ((outcome = 'denied'::text)
        AND (num_nonnulls(organization_id, actor_id, verified_email, actor_role) = 0)))),
    CONSTRAINT "staff_issuance_operation_check" CHECK (((operation = ANY (ARRAY['issue'::text, 'resend'::text, 'cancel'::text, 'correct'::text, 'list'::text, 'check'::text]))
        OR ((operation = 'accept'::text)
        AND (outcome = 'denied'::text)))),
    CONSTRAINT "staff_issuance_outcome_check" CHECK ((outcome = ANY (ARRAY['created'::text, 'cancelled'::text, 'corrected'::text, 'resend_requested'::text, 'replayed'::text, 'denied'::text, 'sent'::text, 'failed'::text, 'unknown'::text, 'confirmed_sent'::text, 'expired'::text]))),
    CONSTRAINT "staff_issuance_reason_check" CHECK (((reason = ANY (ARRAY['authority'::text, 'conflict'::text, 'recipient_or_request'::text]))
        OR ((operation = 'accept'::text)
        AND (outcome = 'denied'::text)
        AND (reason = 'unconfirmed'::text))))
);

ALTER TABLE protected_audit.custodians ADD CONSTRAINT "custodians_organization_id_actor_id_key" UNIQUE (organization_id, actor_id);

CREATE UNIQUE INDEX "one_required_membership_notice" ON "protected_audit"."membership_effects"("action_id") WHERE (notification_required);

ALTER TABLE protected_audit.staff_issuance ADD CONSTRAINT "staff_issuance_unknown_receipt_id_key" UNIQUE (unknown_receipt_id);

CREATE UNIQUE INDEX "one_staff_expiry" ON "protected_audit"."staff_issuance"("invitation_id") WHERE (outcome = 'expired'::text);

COMMIT;
