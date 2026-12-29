import React, { lazy, Suspense, useEffect, useState, useRef } from "react";
import { createRoot } from "react-dom/client";
import { modules, available } from "./nav.js";
import { prefs, api, signal, invalidate, resetRequests, loginView } from "./api/client.js";
import { Login, Password, Tracking } from "./components/Access.jsx";
import Dashboard from "./components/Dashboard.jsx";
import { I18nProvider, LanguageSwitcher, useTranslation } from "./i18n/index.jsx";
const Masters = lazy(() => import("./components/Masters.jsx"));
const Panels = lazy(() => import("./components/Panels.jsx"));
const WorkbookHub = lazy(() => import("./components/WorkbookHub.jsx"));
const FleetGpsHub = lazy(() => import("./components/FleetGpsHub.jsx"));
const MigrationsHub = lazy(() => import("./components/MigrationsHub.jsx"));
function preference() {
  try {
    return prefs.rememberPreferences &&
      localStorage.getItem("timex-theme") === "dark"
      ? "dark"
      : "light";
  } catch {
    return "light";
  }
}
function Workspace({ employee, toggle, revision, warning }) {
  const { t } = useTranslation();
  const items = modules.filter(([name]) => available(name, employee));
  const [page, setPage] = useState(items[0][0]),
    [branch, setBranch] = useState(""),
    [refresh, setRefresh] = useState(0),
    [update, setUpdate] = useState(false),
    [failure, setFailure] = useState(""), [network, setNetwork] = useState(0);
  useEffect(()=>{const listen=e=>setNetwork(e.detail);window.addEventListener("timex:network",listen);return ()=>window.removeEventListener("timex:network",listen);},[]);
  const dirty = useRef(false);
  const business = ![
    "Dashboard",
    "Branches",
    "Employee Master",
    "Workbook Data",
    "Fleet & GPS",
    "Deploy & Migrations",
    "My password",
  ].includes(page);
  function go(name) {
    dirty.current = false;
    setPage(name);
    setRefresh((r) => r + 1);
    setUpdate(false);
    window.scrollTo(0, 0);
  }
  useEffect(() => {
    if (!business) return;
    if (dirty.current) setUpdate(true);
    else setRefresh((v) => v + 1);
  }, [revision]);
  const nav = (entries) =>
    entries.map(([name, icon]) => (
      <button
        key={name}
        data-page={name}
        aria-current={page === name ? "page" : undefined}
        className={"nav-button" + (page === name ? " active" : "")}
        onClick={() => go(name)}
      >
        <span className="nav-icon">{icon}</span>
        <span>{t("nav." + name)}</span>
      </button>
    ));
  async function logout() {
    try {
      await api("logout", {});
      loginView();
    } catch (e) {
      setFailure(e.message);
    }
  }
  return (
    <div className="workspace">
      <aside className="sidebar">
        <div className="wordmark">
          <img className="mark real-logo" src="/assets/timex-logo.jpg" alt="" />
          <span>
            TimeX <small>LOGISTICS</small>
          </span>
        </div>
        <p className="nav-label">{t("common.workspace")}</p>
        <nav id="nav" aria-label="Main navigation">
          {nav(items)}
        </nav>
      </aside>
      <main>
        <header className="topbar">
          <strong>{t("nav." + page)}</strong>
          {network>0 && <span className="sync-loader" role="status"><span aria-hidden="true" className="sync-spinner"/> Synchronizing…</span>}
          <div className="top-actions">
            <LanguageSwitcher />
            <button
              className="theme"
              aria-label={t("common.checkChanges")}
              onClick={signal}
            >
              ↻
            </button>
            <button
              className="theme"
              aria-label={t("common.switchTheme")}
              onClick={toggle}
            >
              ◐
            </button>
            <span className="avatar">{employee.name.slice(0, 1)}</span>
            <button className="secondary" id="logout" onClick={logout}>
              {t("common.signOut")}
            </button>
          </div>
        </header>
        <div
          className="page"
          onInputCapture={() => {
            if (business) dirty.current = true;
          }}
        >
          {(failure || warning) && (
            <p className="notice" role="alert">
              {failure || warning}
            </p>
          )}
          {update && (
            <p className="notice" role="status">
              {t("common.recordsChanged")}{" "}
              <button onClick={() => go(page)}>{t("common.reloadView")}</button>
            </p>
          )}
          {page === "Dashboard" && (
            <Dashboard {...{ items, go, revision, branch, setBranch }} />
          )}
          {page === "My password" && <Password />}
          <Suspense fallback={<p>{t("common.loadingWorkspace")}</p>}>
            {["Branches", "Employee Master"].includes(page) && (
              <Masters key={page} {...{ employee, page, revision }} />
            )}
            {page === "Workbook Data" && (
              <WorkbookHub {...{ employee, revision, go }} />
            )}
            {page === "Fleet & GPS" && (
              <FleetGpsHub {...{ employee, revision }} />
            )}
            {page === "Deploy & Migrations" && (
              <MigrationsHub {...{ employee, revision }} />
            )}
            {!employee.must_change_password && (
              <Panels {...{ page, employee, refresh }} />
            )}
          </Suspense>
        </div>
      </main>
      <nav className="bottom-nav" aria-label="Mobile navigation">
        {nav(
          items.filter(
            ([n]) =>
              [
                "Dashboard",
                "Bilty booking",
                "Manifest",
                "Tracking",
                "Staff Cash",
                "My password",
                "GST billing",
              ].includes(n) &&
              (n !== "GST billing" || employee.role === "accountant"),
          ),
        )}
      </nav>
    </div>
  );
}
function App() {
  const [setup, setSetup] = useState(false);
  const [theme, setTheme] = useState(preference),
    [employee, setEmployee] = useState(undefined),
    [warning, setWarning] = useState(""),
    [revision, setRevision] = useState(0);
  const tag = useRef(""),
    ticket = useRef(0);
  document.documentElement.dataset.theme = theme;
  function toggle() {
    const next = theme === "light" ? "dark" : "light";
    setTheme(next);
    try {
      if (prefs.rememberPreferences) localStorage.setItem("timex-theme", next);
    } catch {}
  }
  function clear() {
    ticket.current++;
    resetRequests();
    tag.current = "";
    setEmployee(null);
    setWarning("");
  }
  async function check(force = false) {
    const number = ++ticket.current;
    try {
      const r = await fetch("/api/me", {
        cache: "no-store",
        headers: !force && tag.current ? { "If-None-Match": tag.current } : {},
      });
      if (ticket.current !== number) return;
      setWarning("");
      if (r.status === 503) {
        const body = await r.json().catch(() => null);
        if (ticket.current !== number) return;
        if (body?.code === "SETUP_REQUIRED") {
          clear();
          setSetup(true);
          return;
        }
      }
      setSetup(false);
      if (r.status === 401) {
        clear();
        return;
      }
      if (r.status === 304) return;
      if (!r.ok) throw Error();
      const next = (await r.json()).employee;
      if (ticket.current !== number) return;
      invalidate();
      tag.current = r.headers.get("etag");
      setEmployee((old) =>
        JSON.stringify(old) === JSON.stringify(next) ? old : next,
      );
      setRevision((v) => v + 1);
    } catch {
      if (ticket.current === number) {
        setWarning("Unable to refresh. Check your connection.");
        setEmployee((old) => old ?? null);
      }
    }
  }
  useEffect(() => {
    check(true);
    const refresh = () => check(true),
      wake = () => {
        if (!document.hidden) check();
      },
      storage = (e) => {
        if (e.key === "timex:revision") wake();
      };
    const events = {
      "timex:logout": clear,
      "timex:refresh": refresh,
      focus: wake,
      online: wake,
      storage,
    };
    for (const [k, fn] of Object.entries(events))
      window.addEventListener(k, fn);
    document.addEventListener("visibilitychange", wake);
    return () => {
      for (const [k, fn] of Object.entries(events))
        window.removeEventListener(k, fn);
      document.removeEventListener("visibilitychange", wake);
    };
  }, []);
  useEffect(() => {
    if (!employee) return;
    const id = setInterval(() => {
      if (!document.hidden) check();
    }, prefs.refreshSeconds * 1000);
    return () => clearInterval(id);
  }, [employee]);
  if (setup)
    return (
      <main className="customer-page">
        <section className="login-card customer-card">
          <div className="wordmark">
            <img
              className="mark real-logo"
              src="/assets/timex-logo.jpg"
              alt=""
            />
            TimeX Logistics
          </div>
          <h1>Setup required</h1>
          <p role="status">
            Sign-in is unavailable until the administrator completes the server
            configuration.
          </p>
          <button className="primary" onClick={() => location.reload()}>
            Check again
          </button>
        </section>
      </main>
    );
  if (employee === undefined) return <p role="status">Opening TimeX…</p>;
  return employee ? (
    <Workspace
      key={JSON.stringify(employee)}
      {...{ employee, toggle, revision, warning }}
    />
  ) : (
    <>
      {warning && <p role="alert">{warning}</p>}
      <Login toggle={toggle} enter={() => check(true)} />
    </>
  );
}
createRoot(document.getElementById("root")).render(
  <I18nProvider>
    {location.pathname.startsWith("/track") ? <Tracking /> : <App />}
  </I18nProvider>,
);
