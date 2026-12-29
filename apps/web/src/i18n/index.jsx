import React, { createContext, useContext, useEffect, useMemo, useState } from "react";
import {
  LOCALES,
  SUPPORTED_LANGUAGES,
  STORAGE_KEY,
  normalizeLang,
  getStoredLanguage,
  translateKey,
  translateText,
} from "./translator.js";

export { LOCALES, SUPPORTED_LANGUAGES, translateKey, translateText };

const origTextMap = new WeakMap();
const origAttrMap = new WeakMap();
const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "CODE", "PRE", "TEXTAREA"]);
const ATTRS = ["placeholder", "aria-label", "title"];

function shouldSkipElement(el) {
  if (!el || el.nodeType !== 1) return false;
  if (SKIP_TAGS.has(el.tagName)) return true;
  if (el.hasAttribute?.("data-no-i18n")) return true;
  return false;
}

export function translateDomTree(root, lang) {
  if (!root || typeof document === "undefined") return;
  const code = normalizeLang(lang);

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.nodeType === Node.ELEMENT_NODE) {
        return shouldSkipElement(node)
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT;
      }
      if (node.parentElement && shouldSkipElement(node.parentElement)) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  let current = walker.currentNode;
  while (current) {
    if (current.nodeType === Node.TEXT_NODE) {
      const val = current.nodeValue;
      if (val && val.trim()) {
        if (!origTextMap.has(current)) {
          origTextMap.set(current, val);
        }
        const source = origTextMap.get(current);
        const next = code === "en" ? source : translateText(source, code);
        if (current.nodeValue !== next) {
          current.nodeValue = next;
        }
      }
    } else if (current.nodeType === Node.ELEMENT_NODE) {
      let saved = origAttrMap.get(current);
      if (!saved) {
        saved = {};
        origAttrMap.set(current, saved);
      }
      for (const attr of ATTRS) {
        if (!current.hasAttribute(attr)) continue;
        if (saved[attr] === undefined) {
          saved[attr] = current.getAttribute(attr);
        }
        const source = saved[attr];
        const next = code === "en" ? source : translateText(source, code);
        if (current.getAttribute(attr) !== next) {
          current.setAttribute(attr, next);
        }
      }
    }
    current = walker.nextNode();
  }
}

const I18nContext = createContext({
  lang: "en",
  setLang: () => {},
  t: (k, v) => translateKey(k, v, "en"),
  languages: SUPPORTED_LANGUAGES,
});

export function I18nProvider({ children }) {
  const [lang, setLangState] = useState(getStoredLanguage);

  const setLang = (next) => {
    const code = normalizeLang(next);
    setLangState(code);
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(STORAGE_KEY, code);
      }
    } catch {
      // ignore storage errors
    }
  };

  useEffect(() => {
    const info = SUPPORTED_LANGUAGES.find((l) => l.code === lang) || SUPPORTED_LANGUAGES[0];
    if (typeof document !== "undefined") {
      document.documentElement.lang = info.htmlLang;
    }
    if (typeof window !== "undefined") {
      window.__TIMEX_I18N__ = {
        lang,
        setLang,
        t: (k, v) => translateKey(k, v, lang),
        translateText: (s) => translateText(s, lang),
      };
    }
  }, [lang]);

  useEffect(() => {
    if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
    const root = document.getElementById("root") || document.body;
    if (!root) return;

    let applying = false;
    const apply = () => {
      if (applying) return;
      applying = true;
      try {
        translateDomTree(root, lang);
      } finally {
        applying = false;
      }
    };

    apply();

    const observer = new MutationObserver(() => {
      if (!applying && lang !== "en") {
        apply();
      }
    });
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [lang]);

  const value = useMemo(
    () => ({
      lang,
      setLang,
      t: (key, vars) => translateKey(key, vars, lang),
      languages: SUPPORTED_LANGUAGES,
    }),
    [lang],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useTranslation() {
  return useContext(I18nContext);
}

export function LanguageSwitcher({ className = "lang-select" }) {
  const { lang, setLang, t, languages } = useTranslation();
  return (
    <select
      className={className}
      aria-label={t("common.language")}
      value={lang}
      onChange={(e) => setLang(e.target.value)}
      data-no-i18n="true"
    >
      {languages.map((l) => (
        <option key={l.code} value={l.code}>
          {l.label}
        </option>
      ))}
    </select>
  );
}
