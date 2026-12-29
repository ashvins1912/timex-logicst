const normalizeKey = (raw) =>
  String(raw ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .toUpperCase();

const cleanText = (raw, max = 160) =>
  String(raw ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, max);

const titleCase = (raw) =>
  cleanText(raw, 100)
    .toLowerCase()
    .replace(/\b([a-z])/g, (m) => m.toUpperCase());

function bumpCount(map, key) {
  if (!key) return;
  map.set(key, (map.get(key) || 0) + 1);
}

function topKey(map) {
  let best = "";
  let bestCount = 0;
  for (const [k, n] of map.entries()) {
    if (n > bestCount || (n === bestCount && k < best)) {
      best = k;
      bestCount = n;
    }
  }
  return best;
}

/**
 * Counts how many distinct normalized party names in `workbook_bookings`
 * do not yet exist in `parties`. Safe on both SQLite and PostgreSQL.
 */
export function countMissingBookingParties(db) {
  const existing = new Set(
    db
      .prepare("SELECT name FROM parties")
      .all()
      .map((r) => normalizeKey(r.name))
      .filter(Boolean),
  );
  const rows = db
    .prepare(
      "SELECT from_party, to_party FROM workbook_bookings WHERE from_party<>'' OR to_party<>''",
    )
    .all();
  const missing = new Set();
  for (const r of rows) {
    const f = normalizeKey(r.from_party);
    if (f && !existing.has(f)) missing.add(f);
    const t = normalizeKey(r.to_party);
    if (t && !existing.has(t)) missing.add(t);
  }
  return missing.size;
}

/**
 * Collects rich party metadata (name, role, phones, addresses, GSTIN,
 * dominant source_station / destination city) from workbook tables.
 */
export function collectWorkbookPartyMeta(db) {
  const meta = new Map();
  const touch = (rawName) => {
    const name = cleanText(rawName, 120);
    if (!name) return null;
    const key = normalizeKey(name);
    if (!key) return null;
    let rec = meta.get(key);
    if (!rec) {
      rec = {
        key,
        name,
        phone: "",
        address: "",
        gstin: "",
        sourceStations: new Map(),
        destinations: new Map(),
        isConsignor: false,
        isConsignee: false,
      };
      meta.set(key, rec);
    }
    return rec;
  };

  // 1. Primary operational source: workbook_bookings
  const bookings = db
    .prepare(
      `SELECT from_party, from_phone, from_address, to_party, to_phone, to_address,
              source_station, destination
       FROM workbook_bookings`,
    )
    .all();
  for (const r of bookings) {
    const src = normalizeKey(r.source_station);
    const dst = normalizeKey(r.destination);
    const f = touch(r.from_party);
    if (f) {
      f.isConsignor = true;
      if (src) bumpCount(f.sourceStations, src);
      if (!f.phone && r.from_phone) f.phone = cleanText(r.from_phone, 40);
      if (!f.address && r.from_address) f.address = cleanText(r.from_address, 240);
    }
    const t = touch(r.to_party);
    if (t) {
      t.isConsignee = true;
      if (dst) bumpCount(t.destinations, dst);
      if (!t.phone && r.to_phone) t.phone = cleanText(r.to_phone, 40);
      if (!t.address && r.to_address) t.address = cleanText(r.to_address, 240);
    }
  }

  // 2. Archive enrichment (if workbook_rows exists & populated)
  const enrichSheets = [
    "Party Catalog",
    "Party Catalog - Phone Numbers",
    "Billing Party Details",
    "Billing Party Profiles",
  ];
  const stmt = db.prepare(
    "SELECT data_json FROM workbook_rows WHERE sheet_name=?",
  );
  for (const sheetName of enrichSheets) {
    const rows = stmt.all(sheetName);
    for (const row of rows) {
      let data;
      try {
        data = JSON.parse(row.data_json || "{}");
      } catch {
        continue;
      }
      if (sheetName === "Party Catalog") {
        const f = touch(data["From Party"]);
        if (f) f.isConsignor = true;
        const t = touch(data["To Party"]);
        if (t) t.isConsignee = true;
      } else if (sheetName === "Party Catalog - Phone Numbers") {
        const f = touch(data["FROM PARTY"]);
        if (f) {
          f.isConsignor = true;
          if (!f.phone && data["FROM PARTY PHONE"]) {
            f.phone = cleanText(data["FROM PARTY PHONE"], 40);
          }
        }
        const t = touch(data["TO PARTY"]);
        if (t) {
          t.isConsignee = true;
          if (!t.phone && data["TO PARTY PHONE"]) {
            t.phone = cleanText(data["TO PARTY PHONE"], 40);
          }
        }
      } else {
        const p = touch(data["Party Name"]);
        if (!p) continue;
        if (!p.address && data["Party Address"]) {
          p.address = cleanText(data["Party Address"], 240);
        }
        if (!p.gstin && data["Party GSTIN"]) {
          p.gstin = cleanText(data["Party GSTIN"], 15).toUpperCase();
        }
        if (!p.phone && data["Party Contact No"]) {
          p.phone = cleanText(data["Party Contact No"], 40);
        }
      }
    }
  }

  return meta;
}

/**
 * Idempotently syncs & enriches `parties` from `workbook_bookings` and
 * `workbook_rows` without deleting or overwriting manual edits.
 *
 * Fixes:
 * - Inserts consignors/consignees missing from the original catalog-only seed.
 * - Backfills blank phone, address, and valid 15-char GSTIN fields.
 * - Replaces the old hardcoded "Shahdol" placeholder city on `WB-*` parties
 *   with the party's real dominant source_station or destination city.
 * - Assigns unreferenced `WB-*` parties from the default branch to their real
 *   dominant branch when clearly rooted at another branch.
 */
export function syncPartiesFromWorkbook(db, { alreadyInTransaction = false } = {}) {
  const branches = db
    .prepare("SELECT id, name, code FROM branches ORDER BY id")
    .all();
  if (!branches.length) {
    return {
      inserted: 0,
      enriched: 0,
      cityUpdated: 0,
      reassigned: 0,
      totalParties: 0,
      missingBefore: 0,
    };
  }

  const branchByName = new Map();
  for (const b of branches) {
    branchByName.set(normalizeKey(b.name), Number(b.id));
  }
  const defaultBranchId =
    branchByName.get("JABALPUR") ||
    branchByName.get("SHAHDOL") ||
    Number(branches[0].id);
  const defaultBranchName =
    branches.find((b) => Number(b.id) === defaultBranchId)?.name || "Jabalpur";

  const meta = collectWorkbookPartyMeta(db);
  if (!meta.size) {
    const total = Number(
      db.prepare("SELECT COUNT(*) AS n FROM parties").get()?.n || 0,
    );
    return {
      inserted: 0,
      enriched: 0,
      cityUpdated: 0,
      reassigned: 0,
      totalParties: total,
      missingBefore: 0,
    };
  }

  const resolvePartyHome = (p) => {
    const topSrc = topKey(p.sourceStations);
    const topDst = topKey(p.destinations);
    // Consignors belong to their primary dispatch station; consignees to their
    // destination city/branch when it maps to a known branch.
    const preferredStation =
      (p.isConsignor && topSrc && branchByName.has(topSrc) && topSrc) ||
      (topDst && branchByName.has(topDst) && topDst) ||
      (topSrc && branchByName.has(topSrc) && topSrc) ||
      "";
    const branchId = preferredStation
      ? branchByName.get(preferredStation)
      : defaultBranchId;
    const rawCity =
      (p.isConsignor && topSrc) || topDst || topSrc || defaultBranchName;
    const city = titleCase(rawCity) || titleCase(defaultBranchName);
    return { branchId, city, hasInferredCity: Boolean(topSrc || topDst) };
  };

  const run = () => {
    const existingRows = db
      .prepare(
        "SELECT id, branch_id, code, name, city, address, phone, gstin, active FROM parties ORDER BY id",
      )
      .all();

    // Never move parties already referenced by live operational/billing tables.
    const lockedIds = new Set();
    for (const q of [
      "SELECT consignor_id AS id FROM booking_details",
      "SELECT consignee_id AS id FROM booking_details",
      "SELECT credit_party_id AS id FROM booking_details WHERE credit_party_id IS NOT NULL",
      "SELECT party_id AS id FROM credit_rates",
      "SELECT party_id AS id FROM freight_invoices",
    ]) {
      try {
        for (const r of db.prepare(q).all()) {
          if (r.id != null) lockedIds.add(Number(r.id));
        }
      } catch {
        // Optional tables may not exist in minimal test schemas.
      }
    }

    const byKey = new Map();
    const usedCodesByBranch = new Map();
    const nextSeqByBranch = new Map();
    for (const b of branches) {
      usedCodesByBranch.set(Number(b.id), new Set());
      nextSeqByBranch.set(Number(b.id), 1);
    }
    const trackCode = (bId, code) => {
      if (!usedCodesByBranch.has(bId)) usedCodesByBranch.set(bId, new Set());
      usedCodesByBranch.get(bId).add(String(code).toUpperCase());
      const m = /^WB-(\d+)$/i.exec(String(code));
      if (m) {
        const n = Number(m[1]) + 1;
        if (n > (nextSeqByBranch.get(bId) || 1)) nextSeqByBranch.set(bId, n);
      }
    };
    const allocCode = (bId) => {
      if (!usedCodesByBranch.has(bId)) usedCodesByBranch.set(bId, new Set());
      const set = usedCodesByBranch.get(bId);
      let seq = nextSeqByBranch.get(bId) || 1;
      let code;
      do {
        code = "WB-" + String(seq++).padStart(4, "0");
      } while (set.has(code));
      set.add(code);
      nextSeqByBranch.set(bId, seq);
      return code;
    };

    for (const r of existingRows) {
      const k = normalizeKey(r.name);
      if (!byKey.has(k)) byKey.set(k, r);
      trackCode(Number(r.branch_id), r.code);
    }

    const missingBefore = [...meta.keys()].filter((k) => !byKey.has(k)).length;
    let inserted = 0;
    let enriched = 0;
    let cityUpdated = 0;
    let reassigned = 0;

    const insertStmt = db.prepare(
      `INSERT INTO parties(branch_id, code, name, city, address, phone, gstin, active)
       VALUES(?, ?, ?, ?, ?, ?, ?, 1)`,
    );
    const updateMetaStmt = db.prepare(
      `UPDATE parties SET phone=?, address=?, gstin=?, city=?, branch_id=?, code=? WHERE id=?`,
    );

    const sortedEntries = [...meta.values()].sort((a, b) =>
      a.key.localeCompare(b.key),
    );
    for (const p of sortedEntries) {
      const validGstin =
        p.gstin && /^[0-9A-Z]{15}$/.test(p.gstin) ? p.gstin : "";
      const home = resolvePartyHome(p);
      const ex = byKey.get(p.key);
      if (!ex) {
        const code = allocCode(home.branchId);
        insertStmt.run(
          home.branchId,
          code,
          p.name,
          home.city,
          p.address,
          p.phone,
          validGstin,
        );
        inserted++;
        byKey.set(p.key, {
          branch_id: home.branchId,
          code,
          name: p.name,
          city: home.city,
          address: p.address,
          phone: p.phone,
          gstin: validGstin,
        });
        continue;
      }

      // Non-destructive enrichment of existing party records
      const isSeededWb = /^WB-\d+$/i.test(String(ex.code || ""));
      let nextPhone = ex.phone || "";
      let nextAddr = ex.address || "";
      let nextGstin = ex.gstin || "";
      let nextCity = ex.city || "";
      let nextBranchId = Number(ex.branch_id);
      let nextCode = ex.code;
      let changedMeta = false;
      let changedCity = false;
      let changedBranch = false;

      if (!nextPhone && p.phone) {
        nextPhone = p.phone;
        changedMeta = true;
      }
      if (!nextAddr && p.address) {
        nextAddr = p.address;
        changedMeta = true;
      }
      if (!nextGstin && validGstin) {
        nextGstin = validGstin;
        changedMeta = true;
      }
      if (
        isSeededWb &&
        home.hasInferredCity &&
        (!nextCity || nextCity.toLowerCase() === "shahdol") &&
        nextCity.toLowerCase() !== home.city.toLowerCase()
      ) {
        nextCity = home.city;
        changedCity = true;
      }
      if (
        isSeededWb &&
        !lockedIds.has(Number(ex.id)) &&
        nextBranchId === defaultBranchId &&
        home.branchId !== defaultBranchId &&
        home.hasInferredCity
      ) {
        const targetCodes = usedCodesByBranch.get(home.branchId);
        if (targetCodes && targetCodes.has(String(nextCode).toUpperCase())) {
          nextCode = allocCode(home.branchId);
        } else {
          trackCode(home.branchId, nextCode);
        }
        nextBranchId = home.branchId;
        changedBranch = true;
      }

      if (changedMeta || changedCity || changedBranch) {
        updateMetaStmt.run(
          nextPhone,
          nextAddr,
          nextGstin,
          nextCity,
          nextBranchId,
          nextCode,
          ex.id,
        );
        if (changedMeta) enriched++;
        if (changedCity) cityUpdated++;
        if (changedBranch) reassigned++;
      }
    }

    const totalParties = Number(
      db.prepare("SELECT COUNT(*) AS n FROM parties").get()?.n || 0,
    );
    return {
      inserted,
      enriched,
      cityUpdated,
      reassigned,
      totalParties,
      missingBefore,
    };
  };

  if (alreadyInTransaction) return run();
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = run();
    db.exec("COMMIT");
    return out;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/**
 * Idempotently syncs `workbook_billing_rates` (`party_type='CREDIT'`) into
 * `credit_rates` for matched parties without overwriting existing rules.
 */
export function syncCreditRatesFromWorkbook(db, actorId, { alreadyInTransaction = false } = {}) {
  if (!actorId) return { inserted: 0, skipped: 0, totalCreditRates: 0 };
  const run = () => {
    let rates = [];
    try {
      rates = db
        .prepare(
          "SELECT party_name, location, rate_paise, min_freight_paise FROM workbook_billing_rates WHERE party_type='CREDIT'",
        )
        .all();
    } catch {
      return { inserted: 0, skipped: 0, totalCreditRates: 0 };
    }
    if (!rates.length) {
      const total = Number(db.prepare("SELECT COUNT(*) AS n FROM credit_rates").get()?.n || 0);
      return { inserted: 0, skipped: 0, totalCreditRates: total };
    }
    const partyByKey = new Map();
    for (const p of db.prepare("SELECT id, branch_id, name FROM parties ORDER BY id").all()) {
      const k = normalizeKey(p.name);
      if (k && !partyByKey.has(k)) partyByKey.set(k, p);
    }
    const existing = new Set(
      db
        .prepare("SELECT branch_id, party_id, destination_key FROM credit_rates")
        .all()
        .map((r) => `${r.branch_id}|${r.party_id}|${r.destination_key}`),
    );
    const insertStmt = db.prepare(
      `INSERT OR IGNORE INTO credit_rates(branch_id, party_id, destination, destination_key, rate_mode, rate_paise, minimum_paise, active, updated_by, updated_at)
       VALUES(?, ?, ?, ?, 'NAG', ?, ?, 1, ?, ?)`,
    );
    const now = new Date().toISOString();
    let inserted = 0;
    let skipped = 0;
    for (const r of rates) {
      const p = partyByKey.get(normalizeKey(r.party_name));
      const ratePaise = Number(r.rate_paise || 0);
      if (!p || ratePaise <= 0) {
        skipped++;
        continue;
      }
      const dest = cleanText(r.location, 120);
      const destKey = dest.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
      const k = `${p.branch_id}|${p.id}|${destKey}`;
      if (existing.has(k)) {
        skipped++;
        continue;
      }
      insertStmt.run(
        p.branch_id,
        p.id,
        dest,
        destKey,
        ratePaise,
        Math.max(0, Number(r.min_freight_paise || 0)),
        actorId,
        now,
      );
      existing.add(k);
      inserted++;
    }
    const totalCreditRates = Number(db.prepare("SELECT COUNT(*) AS n FROM credit_rates").get()?.n || 0);
    return { inserted, skipped, totalCreditRates };
  };

  if (alreadyInTransaction) return run();
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = run();
    db.exec("COMMIT");
    return out;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
