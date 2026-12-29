import React, { useState, useEffect } from "react";
import { api } from "../api/client.js";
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
          <p>TRANSPORT MANAGEMENT</p>
          <h1>
            Every shipment.
            <br />
            One system.
          </h1>
          <p className="brand-sub">
            Booking, branch operations and business management in one connected
            workspace.
          </p>
          <div className="road">
            <span></span>
            <span></span>
            <span></span>
          </div>
        </div>
        <small>TimeX Logistics · Employee portal</small>
      </section>
      <section className="login-panel">
        <button
          id="login-theme"
          onClick={toggle}
          className="theme"
          aria-label="Toggle light or dark mode"
        >
          ◐
        </button>
        <div className="login-card">
          <p className="eyebrow">EMPLOYEE ACCESS</p>
          <h2 id="login-title">
            {challenge ? "Verify your identity" : "Welcome back"}
          </h2>
          <p id="login-sub" className="muted">
            {challenge
              ? "Enter the six-digit code sent to your registered contact. It expires in 5 minutes."
              : "Sign in with your employee credentials."}
          </p>
          <form id="login-form" onSubmit={submit} hidden={!!challenge}>
            <label>
              Employee ID
              <input
                name="employeeId"
                autoComplete="username"
                placeholder="Enter employee ID"
                required
                maxLength="80"
              />
            </label>
            <label>
              Password
              <input
                name="password"
                type="password"
                autoComplete="current-password"
                placeholder="Enter password"
                required
                maxLength="512"
              />
            </label>
            {otpRequired && <label>
              OTP method
              <select name="otpChannel">
                <option value="auto">Registered default</option>
                <option value="sms">SMS</option>
                <option value="email">Email</option>
              </select>
            </label>}
            <button className="primary" type="submit" disabled={busy}>
              {otpRequired ? "Continue to verification" : "Sign in"} <span>→</span>
            </button>
          </form>
          {githubEnabled&&!challenge&&<p><a className="secondary" href="/api/auth/github/start">Sign in with GitHub</a></p>}
          <form id="otp-form" hidden={!challenge} onSubmit={submit}>
            <label>
              Verification code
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
              Verify and sign in <span>→</span>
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
              Back to sign in
            </button>
          </form>
          <p>
            <a className="pdf-link" href="/track">
              Customer parcel tracking / पार्सल ट्रैकिंग
            </a>
          </p>
          <p role="alert" id="auth-error" className="error">
            {error}
          </p>
          <p className="help">
            Need access? Contact your branch administrator.
          </p>
        </div>
      </section>
    </div>
  );
}
export function Password() {
  const { busy, error, submit } = useSubmit(async (data) => {
    if (data.newPassword !== data.confirmPassword)
      throw Error("Passwords do not match.");
    await api("account/password", {
      currentPassword: data.currentPassword,
      newPassword: data.newPassword,
    });
    location.replace("/");
  });
  return (
    <section id="account-page" className="panel master-editor account-page">
      <p className="eyebrow">EMPLOYEE SECURITY</p>
      <h1>Change password</h1>
      <p className="muted" id="account-description">
        Choose a strong, unique password.
      </p>
      <form id="password-form" onSubmit={submit}>
        <div className="form-grid">
          <label>
            Current password
            <input
              type="password"
              name="currentPassword"
              autoComplete="current-password"
              required
              maxLength="512"
            />
          </label>
          <label>
            New password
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
            Confirm new password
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
            Change password & sign in again
          </button>
        </div>
      </form>
    </section>
  );
}
export function Tracking() {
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
      <p className="eyebrow">CUSTOMER TRACKING · पार्सल की स्थिति</p>
      <h1>Track your parcel</h1>
      <p className="muted">
        Enter the bilty number exactly as printed and the private tracking code
        supplied by TimeX.
      </p>
      <form
        id="customer-track-form"
        onSubmit={submit}
        method="post"
        autoComplete="off"
      >
        <label>
          Bilty number / बिल्टी नंबर
          <input name="bilty" required maxLength="32" spellCheck="false" />
        </label>
        <label>
          Tracking code / ट्रैकिंग कोड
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
          Check shipment status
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
            <p>Bilty {result.bilty}</p>
            <p>Destination {result.destination}</p>
            {result.updatedAt && (
              <p>
                Updated{" "}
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
        This shows confirmed shipment updates, not live vehicle location. For
        help, contact your booking branch.
      </p>
      <a className="secondary pdf-link" href="/">
        Employee sign in
      </a>
    </main>
  );
}

