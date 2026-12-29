import { useState, useEffect } from "react";
export const prefs = __TIMEX_UI__;
export const signal = () => window.dispatchEvent(new Event("timex:refresh"));
export const loginView = () => window.dispatchEvent(new Event("timex:logout"));
const pending = new Map();
let generation = 0;
export function invalidate() {
  generation++;
  pending.clear();
}
export async function api(path, data) {
  const read = data === undefined,
    key = generation + ":" + path,
    customer = path === "customer-track";
  if (read && pending.has(key)) return pending.get(key);
  const request = (async () => {
    const r = await fetch("/api/" + path, {
      cache: "no-store",
      credentials: customer ? "omit" : "same-origin",
      ...(read
        ? {}
        : {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(data),
          }),
    });
    const payload = await r.json().catch(() => null);
    if (
      r.status === 401 &&
      !["login", "verify", "customer-track"].includes(path)
    )
      loginView();
    if (!r.ok || !payload)
      throw Object.assign(
        Error(payload?.error || "Service unavailable. Please retry."),
        { status: r.status },
      );
    if (!read && !customer) {
      invalidate();
      if (!["verify", "login", "logout", "account/password"].includes(path))
        signal();
      try {
        if (prefs.rememberPreferences)
          localStorage.setItem("timex:revision", String(Date.now()));
      } catch {}
    }
    return payload;
  })();
  if (read) pending.set(key, request);
  try {
    return await request;
  } finally {
    pending.delete(key);
  }
}
export function useData(path, revision) {
  const [state, set] = useState({});
  useEffect(() => {
    if (!path) return;
    let active = true;
    api(path).then(
      (data) => {
        if (active) set({ path, data });
      },
      (error) => {
        if (active) set({ path, error: error.message });
      },
    );
    return () => {
      active = false;
    };
  }, [path, revision]);
  return state.path === path ? state : {};
}
