import defaults from "../../../../config/timex.properties.json" with { type: "json" };
export function settings(env = process.env) {
  const deployment = env.TIMEX_DEPLOYMENT ?? defaults.deployment;
  const refreshSeconds = Number(
    env.TIMEX_REFRESH_SECONDS ?? defaults.refreshSeconds,
  );
  const remember = String(
    env.TIMEX_REMEMBER_PREFERENCES ?? defaults.rememberPreferences,
  );
  const pdf = env.TIMEX_PDF ?? defaults.pdf;
  if (
    !["vercel", "proxy"].includes(deployment) ||
    !["function", "disabled"].includes(pdf) ||
    !["true", "false"].includes(remember) ||
    !Number.isInteger(refreshSeconds) ||
    refreshSeconds < 5 ||
    refreshSeconds > 600
  )
    throw Error("Invalid TimeX settings");
  return {
    deployment,
    refreshSeconds,
    rememberPreferences: remember === "true",
    pdf,
  };
}
