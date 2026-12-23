BEGIN;
SET LOCAL search_path = pg_catalog;

SET LOCAL ROLE principle_access_owner;

ALTER TABLE "firm_access"."feature_operators" ADD CONSTRAINT "feature_operators_actor_id_fkey"
  FOREIGN KEY ("actor_id")
  REFERENCES "firm_access"."operators"("actor_id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "firm_access"."feature_operators" ADD CONSTRAINT "feature_operators_organization_id_fkey"
  FOREIGN KEY ("organization_id")
  REFERENCES "firm_access"."organizations"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "firm_access"."firm_features" ADD CONSTRAINT "firm_features_feature_fkey"
  FOREIGN KEY ("feature")
  REFERENCES "firm_access"."feature_releases"("feature") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "firm_access"."firm_features" ADD CONSTRAINT "firm_features_organization_id_fkey"
  FOREIGN KEY ("organization_id")
  REFERENCES "firm_access"."organizations"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "firm_access"."identities" ADD CONSTRAINT "identities_organization_id_fkey"
  FOREIGN KEY ("organization_id")
  REFERENCES "firm_access"."organizations"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "firm_access"."identity_tenants" ADD CONSTRAINT "identity_tenants_organization_id_fkey"
  FOREIGN KEY ("organization_id")
  REFERENCES "firm_access"."organizations"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "firm_access"."initial_checks" ADD CONSTRAINT "initial_checks_approval_id_fkey"
  FOREIGN KEY ("approval_id")
  REFERENCES "firm_access"."approvals"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "firm_access"."initial_handoffs" ADD CONSTRAINT "initial_handoffs_invitation_id_fkey"
  FOREIGN KEY ("invitation_id")
  REFERENCES "firm_access"."invitations"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "firm_access"."invitations" ADD CONSTRAINT "invitations_approval_id_fkey"
  FOREIGN KEY ("approval_id")
  REFERENCES "firm_access"."approvals"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "firm_access"."invitations" ADD CONSTRAINT "invitations_organization_id_fkey"
  FOREIGN KEY ("organization_id")
  REFERENCES "firm_access"."organizations"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "firm_access"."membership_actions" ADD CONSTRAINT "membership_actions_organization_id_actor_id_fkey"
  FOREIGN KEY ("organization_id", "actor_id")
  REFERENCES "firm_access"."memberships"("organization_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "firm_access"."membership_actions" ADD CONSTRAINT "membership_actions_organization_id_target_id_fkey"
  FOREIGN KEY ("organization_id", "target_id")
  REFERENCES "firm_access"."memberships"("organization_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "firm_access"."memberships" ADD CONSTRAINT "memberships_organization_id_identity_id_fkey"
  FOREIGN KEY ("organization_id", "identity_id")
  REFERENCES "firm_access"."identities"("organization_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "firm_access"."memberships" ADD CONSTRAINT "memberships_organization_id_invitation_id_fkey"
  FOREIGN KEY ("organization_id", "invitation_id")
  REFERENCES "firm_access"."invitations"("organization_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "firm_access"."memberships" ADD CONSTRAINT "staff_origin"
  FOREIGN KEY ("organization_id", "staff_invitation_id")
  REFERENCES "firm_access"."staff_invitations"("organization_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "firm_access"."operator_sessions" ADD CONSTRAINT "operator_sessions_actor_id_fkey"
  FOREIGN KEY ("actor_id")
  REFERENCES "firm_access"."operators"("actor_id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "firm_access"."sessions" ADD CONSTRAINT "sessions_organization_id_membership_id_fkey"
  FOREIGN KEY ("organization_id", "membership_id")
  REFERENCES "firm_access"."memberships"("organization_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "firm_access"."staff_actions" ADD CONSTRAINT "staff_actions_organization_id_actor_id_fkey"
  FOREIGN KEY ("organization_id", "actor_id")
  REFERENCES "firm_access"."memberships"("organization_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "firm_access"."staff_actions" ADD CONSTRAINT "staff_actions_organization_id_invitation_id_fkey"
  FOREIGN KEY ("organization_id", "invitation_id")
  REFERENCES "firm_access"."staff_invitations"("organization_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "firm_access"."staff_actions" ADD CONSTRAINT "staff_actions_organization_id_target_id_fkey"
  FOREIGN KEY ("organization_id", "target_id")
  REFERENCES "firm_access"."staff_invitations"("organization_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "firm_access"."staff_invitations" ADD CONSTRAINT "staff_invitations_organization_id_issuer_id_fkey"
  FOREIGN KEY ("organization_id", "issuer_id")
  REFERENCES "firm_access"."memberships"("organization_id", "id") ON DELETE NO ACTION ON UPDATE NO ACTION;

SET LOCAL ROLE principle_audit_owner;

ALTER TABLE "protected_audit"."case_targets" ADD CONSTRAINT "case_targets_organization_id_fkey"
  FOREIGN KEY ("organization_id")
  REFERENCES "firm_access"."organizations"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "protected_audit"."custodians" ADD CONSTRAINT "custodians_organization_id_fkey"
  FOREIGN KEY ("organization_id")
  REFERENCES "firm_access"."organizations"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "protected_audit"."diagnostics" ADD CONSTRAINT "diagnostics_organization_id_fkey"
  FOREIGN KEY ("organization_id")
  REFERENCES "firm_access"."organizations"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "protected_audit"."events" ADD CONSTRAINT "events_organization_id_fkey"
  FOREIGN KEY ("organization_id")
  REFERENCES "firm_access"."organizations"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "protected_audit"."feature_events" ADD CONSTRAINT "feature_events_organization_id_fkey"
  FOREIGN KEY ("organization_id")
  REFERENCES "firm_access"."organizations"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "protected_audit"."initial_delivery" ADD CONSTRAINT "initial_delivery_receipt_id_fkey"
  FOREIGN KEY ("receipt_id")
  REFERENCES "protected_audit"."events"("receipt_id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "protected_audit"."membership_effects" ADD CONSTRAINT "membership_effects_receipt_id_fkey"
  FOREIGN KEY ("receipt_id")
  REFERENCES "protected_audit"."events"("receipt_id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "protected_audit"."membership_notices" ADD CONSTRAINT "membership_notices_receipt_id_fkey"
  FOREIGN KEY ("receipt_id")
  REFERENCES "protected_audit"."membership_effects"("receipt_id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "protected_audit"."purges" ADD CONSTRAINT "purges_organization_id_fkey"
  FOREIGN KEY ("organization_id")
  REFERENCES "firm_access"."organizations"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

COMMIT;
