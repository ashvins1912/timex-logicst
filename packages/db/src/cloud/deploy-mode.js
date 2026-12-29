/**
 * Deployment data mode guard for new environment rollouts.
 *
 * TIMEX_DEPLOY_MODE:
 *   - "retain" (default): Keep all existing database records and apply only additive migrations.
 *   - "fresh": Initialize a clean operational dataset. Requires explicit safety confirmation
 *              TIMEX_CONFIRM_FRESH_DEPLOY=YES_INITIALIZE_FRESH so production data can never
 *              be wiped by accident.
 */
export function resolveDeployMode(env = process.env) {
  const raw = String(env.TIMEX_DEPLOY_MODE || "retain").trim().toLowerCase();
  if (!["retain", "fresh"].includes(raw)) {
    throw new Error(
      `Invalid TIMEX_DEPLOY_MODE "${raw}". Expected "retain" or "fresh".`,
    );
  }
  const confirmed =
    String(env.TIMEX_CONFIRM_FRESH_DEPLOY || "").trim() ===
    "YES_INITIALIZE_FRESH";
  return {
    mode: raw,
    freshAllowed: raw === "fresh" && confirmed,
    confirmed,
    requiresConfirmation: raw === "fresh" && !confirmed,
  };
}

export function assertDeployModeSafe(env = process.env) {
  const state = resolveDeployMode(env);
  if (state.requiresConfirmation) {
    throw new Error(
      "TIMEX_DEPLOY_MODE=fresh requires TIMEX_CONFIRM_FRESH_DEPLOY=YES_INITIALIZE_FRESH.",
    );
  }
  return state;
}
