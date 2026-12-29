import { useState, useEffect } from "react";
export const prefs = __TIMEX_UI__;
export const signal = () => window.dispatchEvent(new Event("timex:refresh"));
export const loginView = () => window.dispatchEvent(new Event("timex:logout"));
import {createRequestClient} from "../../../api/public/request-client.js";
const client = createRequestClient({
  onBusy: count=>window.dispatchEvent(new CustomEvent("timex:network",{detail:count})),
  onUnauthorized: loginView,
  onMutation: path=>{
    if (!["verify","login","logout","account/password"].includes(path)) signal();
    try {localStorage.setItem("timex:revision",String(Date.now()));} catch {}
  }
});
export const api=client.request, invalidate=client.invalidate, resetRequests=client.reset;
export function useData(path, revision) {
  const [state, set] = useState({});
  useEffect(() => {
    if (!path) return;
    set(previous=>({path,data:previous.path===path?previous.data:undefined,loading:true}));
    let active = true;
    api(path).then(
      (data) => {
        if (active) set({ path, data, loading:false });
      },
      (error) => {
        if (active) set(previous=>({path,data:previous.path===path?previous.data:undefined,error:error.message,loading:false}));
      },
    );
    return () => {
      active = false;
    };
  }, [path, revision]);
  return state.path === path ? state : {};
}
