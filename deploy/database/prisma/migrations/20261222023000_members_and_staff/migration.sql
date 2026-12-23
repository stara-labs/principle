BEGIN;
SET LOCAL search_path = pg_catalog;
SET LOCAL ROLE principle_access_owner;

CREATE TABLE "firm_access"."membership_actions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "actor_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "target_id" UUID NOT NULL,
    "prior_version" UUID NOT NULL,
    "target_role" TEXT NOT NULL,
    "operation" TEXT NOT NULL,

    CONSTRAINT "membership_actions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "membership_actions_check" CHECK ((actor_id <> target_id)),
    CONSTRAINT "membership_actions_operation_check" CHECK ((operation = ANY (ARRAY['suspend'::text, 'reactivate'::text, 'remove'::text]))),
    CONSTRAINT "membership_actions_target_role_check" CHECK ((target_role = ANY (ARRAY['administrator'::text, 'member'::text])))
);

CREATE TABLE "firm_access"."memberships" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "invitation_id" UUID,
    "identity_id" UUID NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'administrator',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "staff_invitation_id" UUID,
    "display_name" TEXT,
    "removed_at" TIMESTAMPTZ(6),
    "reactivated_at" TIMESTAMPTZ(6),
    "access_version" UUID NOT NULL DEFAULT gen_random_uuid(),

    CONSTRAINT "memberships_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "membership_origin" CHECK ((num_nonnulls(invitation_id, staff_invitation_id) = 1)),
    CONSTRAINT "membership_role" CHECK ((role = ANY (ARRAY['administrator'::text, 'member'::text]))),
    CONSTRAINT "removed_inactive" CHECK (((removed_at IS NULL)
        OR ((NOT active)
        AND isfinite(removed_at)))),
    CONSTRAINT "staff_name" CHECK (((staff_invitation_id IS NULL)
        OR ((display_name IS NOT NULL)
        AND ((length(display_name) >= 1)
        AND (length(display_name) <= 128))
        AND (display_name = btrim(display_name))
        AND (display_name !~ '[[:cntrl:]]'::text))))
);

CREATE TABLE "firm_access"."staff_actions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "actor_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "operation" TEXT NOT NULL,
    "target_id" UUID,
    "invitation_id" UUID NOT NULL,
    "attempt_id" UUID,
    "delivery" TEXT,
    "observed_at" TIMESTAMPTZ(6),
    "sender_ack_at" TIMESTAMPTZ(6),
    "ordinal" BIGINT GENERATED ALWAYS AS IDENTITY,

    CONSTRAINT "staff_actions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "staff_actions_check" CHECK (((operation = 'issue'::text) = (target_id IS NULL))),
    CONSTRAINT "staff_actions_check1" CHECK (((operation = 'cancel'::text) = (attempt_id IS NULL))),
    CONSTRAINT "staff_actions_check2" CHECK (((operation = 'cancel'::text) = (delivery IS NULL))),
    CONSTRAINT "staff_actions_delivery_check" CHECK ((delivery = ANY (ARRAY['unknown'::text, 'sent'::text, 'failed'::text]))),
    CONSTRAINT "staff_actions_operation_check" CHECK ((operation = ANY (ARRAY['issue'::text, 'resend'::text, 'cancel'::text, 'correct'::text])))
);

CREATE TABLE "firm_access"."staff_invitations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "issuer_id" UUID NOT NULL,
    "work_email" TEXT COLLATE "C" NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'member',
    "issued_at" TIMESTAMPTZ(6) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "retired_at" TIMESTAMPTZ(6),
    "accepted_at" TIMESTAMPTZ(6),

    CONSTRAINT "staff_invitations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "staff_acceptance_window" CHECK (((accepted_at IS NULL)
        OR ((retired_at IS NOT NULL)
        AND (retired_at = accepted_at)
        AND (accepted_at >= issued_at)
        AND (accepted_at < expires_at)))),
    CONSTRAINT "staff_invitations_check" CHECK ((expires_at > issued_at)),
    CONSTRAINT "staff_invitations_role_check" CHECK ((role = 'member'::text))
);

ALTER TABLE firm_access.membership_actions ADD CONSTRAINT "membership_actions_organization_id_request_id_key" UNIQUE (organization_id, request_id);

ALTER TABLE firm_access.membership_actions ADD CONSTRAINT "membership_actions_organization_id_target_id_prior_version_key" UNIQUE (organization_id, target_id, prior_version);

CREATE UNIQUE INDEX "one_initial_membership" ON "firm_access"."memberships"("organization_id") WHERE (invitation_id IS NOT NULL);

ALTER TABLE firm_access.memberships ADD CONSTRAINT "memberships_identity_id_key" UNIQUE (identity_id);

ALTER TABLE firm_access.memberships ADD CONSTRAINT "memberships_staff_invitation_id_key" UNIQUE (staff_invitation_id);

ALTER TABLE firm_access.memberships ADD CONSTRAINT "memberships_organization_id_id_key" UNIQUE (organization_id, id);

CREATE UNIQUE INDEX "one_unresolved_send" ON "firm_access"."staff_actions"("invitation_id") WHERE (delivery = 'unknown'::text);

ALTER TABLE firm_access.staff_actions ADD CONSTRAINT "staff_actions_attempt_id_key" UNIQUE (attempt_id);

CREATE INDEX "staff_attempt_order" ON "firm_access"."staff_actions"("invitation_id", "ordinal" DESC);

ALTER TABLE firm_access.staff_actions ADD CONSTRAINT "staff_actions_organization_id_request_id_key" UNIQUE (organization_id, request_id);

CREATE UNIQUE INDEX "pending_staff_address" ON "firm_access"."staff_invitations"("organization_id", "work_email") WHERE (retired_at IS NULL);

ALTER TABLE firm_access.staff_invitations ADD CONSTRAINT "staff_invitations_organization_id_id_key" UNIQUE (organization_id, id);

GRANT SELECT (id, organization_id, actor_id, operation, target_id, invitation_id) ON firm_access.staff_actions TO principle_audit_owner;
GRANT SELECT (id, organization_id, invitation_id, identity_id, role, active, staff_invitation_id, removed_at) ON firm_access.memberships TO principle_audit_owner;
GRANT SELECT (id, organization_id, work_email, accepted_at) ON firm_access.staff_invitations TO principle_audit_owner;

COMMIT;
