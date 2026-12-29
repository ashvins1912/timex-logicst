import test from "node:test";
import assert from "node:assert/strict";
import {
  LOCALES,
  SUPPORTED_LANGUAGES,
  translateKey,
  translateText,
} from "../apps/web/src/i18n/translator.js";

test("i18n supports English, Hindi, and Hinglish with complete key and phrase parity", () => {
  assert.deepEqual(
    SUPPORTED_LANGUAGES.map((l) => l.code),
    ["en", "hi", "hinglish"],
  );

  const enKeys = Object.keys(LOCALES.en.keys);
  assert.ok(enKeys.length >= 100);

  for (const code of ["hi", "hinglish"]) {
    const dict = LOCALES[code].keys;
    const missing = enKeys.filter((k) => !dict[k]);
    assert.deepEqual(missing, [], `Missing keys in ${code}`);
  }

  const hiPhrases = Object.keys(LOCALES.hi.phrases);
  const hgPhrases = Object.keys(LOCALES.hinglish.phrases);
  assert.deepEqual(
    hiPhrases.filter((p) => !LOCALES.hinglish.phrases[p]),
    [],
    "Missing phrases in hinglish",
  );
  assert.deepEqual(
    hgPhrases.filter((p) => !LOCALES.hi.phrases[p]),
    [],
    "Missing phrases in hi",
  );
});

test("i18n translates keys, interpolation, static phrases, and dynamic patterns cleanly", () => {
  assert.equal(translateKey("nav.Dashboard", null, "en"), "Dashboard");
  assert.equal(translateKey("nav.Dashboard", null, "hi"), "डैशबोर्ड");
  assert.equal(translateKey("nav.Bilty booking", null, "hinglish"), "Bilty Booking");

  assert.equal(
    translateKey("masters.recordsCount", { count: 42 }, "hi"),
    "42 रिकॉर्ड",
  );
  assert.equal(
    translateKey("masters.recordsCount", { count: 42 }, "hinglish"),
    "42 records",
  );

  // Static phrase translation (used for Panels.jsx & *-client.js)
  assert.equal(translateText("Pending delivery", "hi"), "डिलीवरी बाकी");
  assert.equal(translateText("Pending delivery", "hinglish"), "Delivery baaki");
  assert.equal(translateText("Pending delivery", "en"), "Pending delivery");

  // Dynamic patterns
  assert.equal(translateText("Page 2 of 5", "hi"), "पृष्ठ 2 / 5");
  assert.equal(translateText("Page 2 of 5", "hinglish"), "Page 2 / 5");
  assert.equal(
    translateText("Preset Locked · 6,876 rows", "hi"),
    "प्रीसेट लॉक · 6,876 पंक्तियाँ",
  );
  assert.equal(
    translateText("Sync Parties (238 missing)", "hinglish"),
    "Parties Sync Karein (238 missing)",
  );
});
