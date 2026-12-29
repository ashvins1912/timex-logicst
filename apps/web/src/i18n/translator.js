import en from "./locales/en.js";
import hi from "./locales/hi.js";
import hinglish from "./locales/hinglish.js";

export const LOCALES = { en, hi, hinglish };

export const SUPPORTED_LANGUAGES = [
  { code: "en", label: "English", short: "EN", htmlLang: "en" },
  { code: "hi", label: "हिन्दी", short: "हिन्दी", htmlLang: "hi" },
  { code: "hinglish", label: "Hinglish", short: "Hinglish", htmlLang: "hi-Latn" },
];

export const STORAGE_KEY = "timex-lang";

const EN_VALUE_TO_KEY = new Map();
for (const [k, v] of Object.entries(en.keys)) {
  if (typeof v === "string" && v && !EN_VALUE_TO_KEY.has(v)) {
    EN_VALUE_TO_KEY.set(v, k);
  }
}

export function normalizeLang(code) {
  return LOCALES[code] ? code : "en";
}

export function getStoredLanguage() {
  try {
    if (typeof localStorage !== "undefined") {
      return normalizeLang(localStorage.getItem(STORAGE_KEY));
    }
  } catch {
    // ignore storage errors
  }
  return "en";
}

function interpolate(template, vars) {
  if (!vars || typeof template !== "string") return template;
  return template.replace(/\{(\w+)\}/g, (_, k) =>
    vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : `{${k}}`,
  );
}

export function translateKey(key, vars, lang = "en") {
  const code = normalizeLang(lang);
  const dict = LOCALES[code]?.keys || en.keys;
  const raw = dict[key] ?? en.keys[key] ?? key;
  return interpolate(raw, vars);
}

function translateDynamicPattern(trimmed, lang) {
  let m;
  if ((m = /^(\d[\d,]*) records displayed(.*)$/.exec(trimmed))) {
    return lang === "hi"
      ? `${m[1]} रिकॉर्ड दिखाए गए${m[2] ? " · नवीनतम 250" : ""}`
      : `${m[1]} records dikhaye gaye${m[2] ? " · latest 250" : ""}`;
  }
  if ((m = /^(\d[\d,]*) records$/.exec(trimmed))) {
    return lang === "hi" ? `${m[1]} रिकॉर्ड` : `${m[1]} records`;
  }
  if ((m = /^Page (\d+) of (\d+)$/.exec(trimmed))) {
    return lang === "hi" ? `पृष्ठ ${m[1]} / ${m[2]}` : `Page ${m[1]} / ${m[2]}`;
  }
  if (
    (m =
      /^Matching bookings: ([\d,]+) \| NAG ([\d,]+) \| PAID ([^|]+) \| TO-PAY ([^(]+) \(booking amounts\)$/.exec(
        trimmed,
      ))
  ) {
    return lang === "hi"
      ? `मेल खाती बुकिंग: ${m[1]} | नग ${m[2]} | PAID ${m[3].trim()} | TO-PAY ${m[4].trim()} (बुकिंग राशि)`
      : `Matching bookings: ${m[1]} | NAG ${m[2]} | PAID ${m[3].trim()} | TO-PAY ${m[4].trim()} (booking rakam)`;
  }
  if ((m = /^Preset Locked · ([\d,]+) rows$/.exec(trimmed))) {
    return lang === "hi"
      ? `प्रीसेट लॉक · ${m[1]} पंक्तियाँ`
      : `Preset Locked · ${m[1]} rows`;
  }
  if ((m = /^Sync Parties \(([\d,]+) missing\)$/.exec(trimmed))) {
    return lang === "hi"
      ? `पार्टियां सिंक करें (${m[1]} अनुपस्थित)`
      : `Parties Sync Karein (${m[1]} missing)`;
  }
  if ((m = /^(\d+) selected$/.exec(trimmed))) {
    return lang === "hi" ? `${m[1]} चयनित` : `${m[1]} chune gaye`;
  }
  if ((m = /^Bilty ([^\s·]+) · (.+)$/.exec(trimmed))) {
    const rest = translateText(m[2], lang);
    return lang === "hi" ? `बिल्टी ${m[1]} · ${rest}` : `Bilty ${m[1]} · ${rest}`;
  }
  if ((m = /^(Edit|New|Create) (.+)$/.exec(trimmed))) {
    const verb =
      m[1] === "Edit"
        ? lang === "hi"
          ? "संपादित करें"
          : "Edit karein"
        : m[1] === "New"
          ? lang === "hi"
            ? "नया"
            : "Naya"
          : lang === "hi"
            ? "बनाएं"
            : "Banayein";
    return `${verb} ${translateText(m[2], lang)}`;
  }
  return null;
}

export function translateText(rawText, lang = "en") {
  if (typeof rawText !== "string" || !rawText) return rawText;
  const code = normalizeLang(lang);
  if (code === "en") return rawText;

  const lead = rawText.match(/^\s*/)?.[0] || "";
  const trail = rawText.match(/\s*$/)?.[0] || "";
  const trimmed = rawText.trim();
  if (!trimmed) return rawText;

  const locale = LOCALES[code];
  const direct = locale?.phrases?.[trimmed];
  if (direct) return lead + direct + trail;

  const key = EN_VALUE_TO_KEY.get(trimmed);
  if (key && locale?.keys?.[key]) {
    return lead + locale.keys[key] + trail;
  }

  const dynamic = translateDynamicPattern(trimmed, code);
  if (dynamic) return lead + dynamic + trail;

  return rawText;
}
