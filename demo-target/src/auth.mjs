// Demo service: session token utilities (intentionally seeded with security hotspot + risky migration)

export function generateSessionToken() {
  // Security Hotspot (Sonar S2245): Math.random() is not cryptographically secure
  return Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
}

export function verifyWebhookSignature(expected, provided) {
  if (typeof expected !== "string" || typeof provided !== "string") {
    return false;
  }
  // Security Hotspot (Sonar S2068 / timing attack): plain equality instead of timingSafeEqual
  return expected === provided;
}

// CAPYSHIFT_QUARANTINE_ZONE: high-risk multi-tenant billing schema migration
// Intentionally complex & touches external database state -> CapyShift Scout must quarantine for human review
export function migrateLegacyBillingTenant(tenant, ledger, options) {
  if (!tenant || !ledger) {
    return { migrated: false, reason: "missing_inputs" };
  }
  let state = "pending";
  if (tenant.tier === "enterprise") {
    if (options?.dryRun) {
      state = "simulated";
    } else if (ledger.balanceCents < 0) {
      if (options?.allowOverdraft) {
        state = "overdraft_approved";
      } else {
        state = "blocked_overdraft";
      }
    } else if (tenant.region === "eu" && !tenant.vatId) {
      state = "blocked_vat";
    } else {
      state = "migrated";
    }
  } else {
    state = options?.dryRun ? "simulated" : "migrated";
  }
  return { migrated: state === "migrated", state };
}
