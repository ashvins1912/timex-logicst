import { otpConfiguration } from "../../../../apps/api/src/services/messaging.js";
import { loginOtpRequired } from "./login-policy.js";

// Never derive a trusted origin from the request's Host or forwarded headers.
export function publicOrigin(env = process.env) {
  let value = env.TIMEX_PUBLIC_ORIGIN?.trim();
  if (!value && env.VERCEL === "1") {
    const host =
      (env.VERCEL_ENV === "production" && env.VERCEL_PROJECT_PRODUCTION_URL) ||
      env.VERCEL_URL;
    if (host && /^[a-z0-9.-]+$/i.test(host)) value = "https://" + host;
  }
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash &&
      value.replace(/\/$/, "") === url.origin
      ? url.origin
      : null;
  } catch {
    return null;
  }
}

export function missingSettings(env = process.env) {
  const missing = [];
  if (!publicOrigin(env)) missing.push("TIMEX_PUBLIC_ORIGIN");
  if (!env.DATABASE_URL?.trim()) missing.push("DATABASE_URL");
  if (!(env.TIMEX_OTP_SECRET?.length >= 32))
    missing.push("TIMEX_OTP_SECRET (32+ characters)");
  if (loginOtpRequired(env) && !otpConfiguration(env))
    missing.push("OTP provider configuration (docs/messaging.md)");
  if (env.TIMEX_DEV_OTP === "1") missing.push("disable TIMEX_DEV_OTP");
  return missing;
}

