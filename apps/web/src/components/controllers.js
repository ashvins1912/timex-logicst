import {uuid,createBookingWriter} from "../../../api/public/request-client.js";
import { api, signal, loginView, prefs } from "../api/client.js";
export function install(profile) {
  const listeners = new AbortController(),
    timers = [];
  const subscribe = (event, fn) =>
    window.addEventListener(event, fn, { signal: listeners.signal });
  const every = (fn, ms) => timers.push(window.setInterval(fn, ms));
  let current = "",
    viewVersion = 0;
  const dashboard = async () => signal();
  const controllers = {};
  /* MODULES */
  const routes = [
    [
      "operations",
      "Operations",
      [
        "Party Master",
        "Vehicle Master",
        "Credit Rate Master",
        "Bilty booking",
        "Approvals",
      ],
    ],
    ["manifest", "Manifest", ["Manifest"]],
    ["tracking", "Tracking", ["Tracking"]],
    ["accounting", "Accounting", ["Accounts", "GST billing"]],
    ["hr", "HR", ["HR & salary"]],
    ["reports", "Reports", ["Reports"]],
    ["staff-cash", "StaffCash", ["Staff Cash"]],
    ["vendor", "Vendor", ["Vendor Payment"]],
    ["security", "Security", ["Security & backup"]],
  ];
  if (profile.role !== "accountant") controllers.Operations.warm();
  return {
    show(name) {
      current = name;
      viewVersion++;
      for (const [id, key, names] of routes) {
        const active = names.includes(name),
          element = document.getElementById(id + "-page");
        if (!active && !element.hidden) controllers[key].clear();
        element.hidden = !active;
        if (active)
          controllers[key].open(
            ...(names.length > 1 ? [name, viewVersion] : [viewVersion]),
          );
      }
    },
    dispose() {
      viewVersion++;
      profile = null;
      listeners.abort();
      timers.forEach(clearInterval);
    },
  };
}
