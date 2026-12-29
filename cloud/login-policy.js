// Server environment only. Missing, false, and unrecognized values require OTP.
export function loginOtpRequired(env = process.env) {
  return env.TIMEX_DISABLE_LOGIN_OTP !== 'true';
}
