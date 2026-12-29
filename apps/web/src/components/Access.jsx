import React, { useState, useEffect } from "react";
import { api } from "../api/client.js";
import { LanguageSwitcher, useTranslation } from "../i18n/index.jsx";
function useSubmit(task) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget,
      data = Object.fromEntries(new FormData(form));
    for (const field of form.elements)
      if (field.type === "password" || field.name === "code") field.value = "";
    setBusy(true);
    setError("");
    try {
      await task(data);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return { submit, busy, error, setError };
}
export function Login({ toggle, enter }) {
  const { t } = useTranslation();
  const [challenge, setChallenge] = useState("");
  const [otpRequired, setOtpRequired] = useState(true);
  const [githubEnabled,setGithubEnabled] = useState(false);
  useEffect(() => {
    let active = true;
    api("auth/config").then((config) => {
      if (active) setOtpRequired(config.otpRequired !== false);
    }).catch(() => {}); // Secure default if policy cannot be retrieved.
    return () => { active = false; };
  }, []);
  const { busy, submit, error, setError } = useSubmit(async (data) => {
    if (!challenge) {
      const result = await api("login", data);
      if (result.ok === true && result.otpRequired === false) await enter();
      else if (typeof result.challenge === "string" && result.challenge) {
        setOtpRequired(true);
        setChallenge(result.challenge);
      } else throw Error("Sign-in response unavailable. Try again.");
    } else {
      await api("verify", { challenge, code: data.code });
      await enter();
    }
  });
  useEffect(() => {
    let active=true;
    if(new URLSearchParams(location.search).get("github")==="failed"){
      setError("GitHub sign-in could not be completed. Verify your account mapping or sign in with your password.");
      history.replaceState(null,"",location.pathname);
    }
    api("auth/github/status").then(r=>{
      if(!active)return;
      setGithubEnabled(r.enabled===true);
      if(r.challenge){setOtpRequired(true);setChallenge(r.challenge);}
    }).catch(()=>{});
    return ()=>{active=false;};
  }, []);
  return (
    <div id="login" className="login">
      <section className="brand-panel">
        <div className="wordmark">
          <img
            className="mark real-logo"
            src="/assets/timex-logo.jpg"
            alt="TimeX logo"
          />
          <span>
            TimeX <small>LOGISTICS</small>
          </span>
        </div>
        <div className="brand-content">
          <p>{t("login.transportMgmt")}</p>
          <h1>
            {t("login.headline1")}
            <br />
            {t("login.headline2")}
          </h1>
          <p className="brand-sub">
            {t("login.brandSub")}
          </p>
          <div className="road">
            <span></span>
            <span></span>
            <span></span>
          </div>
        </div>
        <small>{t("login.portal")}</small>
      </section>
      <section className="login-panel">
        <div className="login-controls">
          <LanguageSwitcher />
          <button
            id="login-theme"
            onClick={toggle}
            className="theme"
            aria-label={t("login.toggleTheme")}
          >
            ◐
          </button>
        </div>
        <div className="login-card">
          <p className="eyebrow">{t("login.eyebrow")}</p>
          <h2 id="login-title">
            {challenge ? t("login.verifyIdentity") : t("login.welcomeBack")}
          </h2>
          <p id="login-sub" className="muted">
            {challenge ? t("login.otpSub") : t("login.signInSub")}
          </p>
          <form id="login-form" onSubmit={submit} hidden={!!challenge}>
            <label>
              {t("login.employeeId")}
              <input
                name="employeeId"
                autoComplete="username"
                placeholder={t("login.employeeIdPlaceholder")}
                required
                maxLength="80"
              />
            </label>
            <label>
              {t("login.password")}
              <input
                name="password"
                type="password"
                autoComplete="current-password"
                placeholder={t("login.passwordPlaceholder")}
                required
                maxLength="512"
              />
            </label>
            {otpRequired && <label>
              {t("login.otpMethod")}
              <select name="otpChannel">
                <option value="auto">{t("login.registeredDefault")}</option>
                <option value="sms">{t("login.sms")}</option>
                <option value="email">{t("login.email")}</option>
              </select>
            </label>}
            <button className="primary" type="submit" disabled={busy}>
              {otpRequired ? t("login.continueVerify") : t("login.signIn")} <span>→</span>
            </button>
          </form>
          {githubEnabled&&!challenge&&<p><a className="secondary" href="/api/auth/github/start">{t("login.signInGithub")}</a></p>}
          <form id="otp-form" hidden={!challenge} onSubmit={submit}>
            <label>
              {t("login.verificationCode")}
              <input
                name="code"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength="6"
                placeholder="000000"
                required
              />
            </label>
            <button className="primary" type="submit" disabled={busy}>
              {t("login.verifySignIn")} <span>→</span>
            </button>
            <button
              type="button"
              id="back"
              onClick={() => {
                setChallenge("");
                setError("");
              }}
              className="secondary"
            >
              {t("login.backToSignIn")}
            </button>
          </form>
          <p>
            <a className="pdf-link" href="/track">
              {t("login.customerTracking")}
            </a>
          </p>
          <p role="alert" id="auth-error" className="error">
            {error}
          </p>
          <p className="help">
            {t("login.needAccess")}
          </p>
        </div>
      </section>
    </div>
  );
}
export function Password() {
  const { t } = useTranslation();
  const { busy, error, submit } = useSubmit(async (data) => {
    if (data.newPassword !== data.confirmPassword)
      throw Error(t("password.mismatch"));
    await api("account/password", {
      currentPassword: data.currentPassword,
      newPassword: data.newPassword,
    });
    location.replace("/");
  });
  return (
    <section id="account-page" className="panel master-editor account-page">
      <p className="eyebrow">{t("password.eyebrow")}</p>
      <h1>{t("password.title")}</h1>
      <p className="muted" id="account-description">
        {t("password.subtitle")}
      </p>
      <form id="password-form" onSubmit={submit}>
        <div className="form-grid">
          <label>
            {t("password.current")}
            <input
              type="password"
              name="currentPassword"
              autoComplete="current-password"
              required
              maxLength="512"
            />
          </label>
          <label>
            {t("password.new")}
            <input
              type="password"
              name="newPassword"
              autoComplete="new-password"
              required
              minLength="12"
              maxLength="512"
            />
          </label>
          <label>
            {t("password.confirm")}
            <input
              type="password"
              name="confirmPassword"
              autoComplete="new-password"
              required
              minLength="12"
              maxLength="512"
            />
          </label>
        </div>
        <p id="password-error" role="alert" className="error">
          {error}
        </p>
        <div className="form-actions">
          <button className="primary" type="submit" disabled={busy}>
            {t("password.submit")}
          </button>
        </div>
      </form>
    </section>
  );
}
export function Tracking() {
  const { t } = useTranslation();
  const [result, setResult] = useState(null);
  const { busy, error, submit } = useSubmit(async (data) => {
    setResult(null);
    setResult(
      await api("customer-track", {
        bilty: data.bilty.trim(),
        code: data.code.trim(),
      }),
    );
  });
  return (
    <main className="login-card customer-card">
      <div className="panel-head">
        <div className="wordmark">
          <img
            className="mark real-logo"
            src="/assets/timex-logo.jpg"
            alt="TimeX logo"
          />
          <span>
            TimeX <small>LOGISTICS</small>
          </span>
        </div>
        <LanguageSwitcher />
      </div>
      <p className="eyebrow">{t("track.eyebrow")}</p>
      <h1>{t("track.title")}</h1>
      <p className="muted">
        {t("track.subtitle")}
      </p>
      <form
        id="customer-track-form"
        onSubmit={submit}
        method="post"
        autoComplete="off"
      >
        <label>
          {t("track.biltyNo")}
          <input name="bilty" required maxLength="32" spellCheck="false" />
        </label>
        <label>
          {t("track.trackingCode")}
          <input
            name="code"
            type="password"
            required
            minLength="20"
            maxLength="20"
            spellCheck="false"
            autoCapitalize="characters"
          />
        </label>
        <button className="primary" type="submit" disabled={busy}>
          {t("track.checkBtn")}
        </button>
      </form>
      <p id="customer-track-message" role="alert" className="error">
        {error}
      </p>
      <section
        id="customer-track-result"
        className="panel"
        hidden={!result}
        aria-live="polite"
      >
        {result && (
          <>
            <h2>{result.status}</h2>
            <p>{t("track.biltyNo")}: {result.bilty}</p>
            <p>{t("dash.colDestination")}: {result.destination}</p>
            {result.updatedAt && (
              <p>
                {new Date(result.updatedAt).toLocaleString("en-IN", {
                  timeZone: "Asia/Kolkata",
                })}{" "}
                IST
              </p>
            )}
          </>
        )}
      </section>
      <p className="help">
        {t("track.help")}
      </p>
      <a className="secondary pdf-link" href="/">
        {t("track.employeeSignIn")}
      </a>
    </main>
  );
}

