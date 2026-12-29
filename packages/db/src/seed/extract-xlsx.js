/**
 * Zero-dependency pure Node.js XLSX extractor for TimeX Logistics workbooks.
 * Works identically on local Node.js, VPS, and Vercel serverless (no Python required).
 */
import { createHash } from "node:crypto";
import { inflateRawSync } from "node:zlib";

const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30);

const DATE_COL_HINTS = new Set([
  "Booking Date",
  "Delivery Date",
  "Receipt Recorded Date",
  "Hisaab Date",
  "Payment Date",
  "Date",
  "Month",
  "Payment Month",
  "Advance Date",
  "Paid Date",
  "Invoice Date",
  "Period From",
  "Period To",
  "Transfer Date",
  "Checkpoint Date",
  "Print Date",
  "Print Start Date",
  "Closing Date",
  "Source Date",
]);

const DATETIME_COL_HINTS = new Set([
  "Delivered At",
  "Booking Saved At",
  "Saved At",
]);

const RENDER_SHEETS = new Set([
  "Billing First Invoice Snapshot",
  "Sonu Date Range Print Render",
  "TimeX Shahdol Print Render",
  "Surydev Print Render",
  "Rajesh Print Render",
  "GS Mohan Print Render",
  "Sandhya Print Render",
  "Sonu Print Render",
  "Inactive Staff Print Template",
  "Manish Print Render",
  "Ansh Print Render",
  "Manifest Print",
  "Billing Prototype - Credit",
  "Billing Prototype - Courier",
  "Billing Invoice Render",
  "Billing Supporting Render",
  "Billing Combined Print",
]);

const MAX_ENTRIES = 500;
const MAX_ENTRY_UNCOMPRESSED = 64 * 1024 * 1024;
const MAX_TOTAL_UNCOMPRESSED = 128 * 1024 * 1024;

function decodeXmlEntities(str) {
  return str
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function getAttr(attrStr, name) {
  const re = new RegExp(`(?:^|\\s)${name.replace(":", "\\:")}\\s*=\\s*"([^"]*)"`);
  const m = re.exec(attrStr);
  return m ? decodeXmlEntities(m[1]) : null;
}

/**
 * Minimal ZIP reader supporting STORE (0) and DEFLATE (8) entries via End-of-Central-Directory.
 */
function readZipEntries(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) {
    throw new Error("Invalid XLSX/ZIP buffer.");
  }
  // Locate EOCD signature 0x06054b50 from end
  const minOffset = Math.max(0, buf.length - 65557);
  let eocd = -1;
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Invalid XLSX archive (missing ZIP central directory).");

  const entryCount = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (entryCount > MAX_ENTRIES) {
    throw new Error("XLSX archive has too many internal entries.");
  }

  const entries = new Map();
  let pos = cdOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < entryCount; i++) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error("Corrupted ZIP central directory entry.");
    }
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");
    pos += 46 + nameLen + extraLen + commentLen;

    if (uncompSize > MAX_ENTRY_UNCOMPRESSED) {
      throw new Error(`XLSX entry too large: ${name}`);
    }
    totalUncompressed += uncompSize;
    if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED) {
      throw new Error("XLSX uncompressed size exceeds safety limit.");
    }

    if (
      name === "xl/workbook.xml" ||
      name === "xl/_rels/workbook.xml.rels" ||
      name === "xl/sharedStrings.xml" ||
      /^xl\/worksheets\/.+\.xml$/i.test(name)
    ) {
      if (localHeaderOffset + 30 > buf.length || buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
        throw new Error(`Corrupted ZIP local header for ${name}`);
      }
      const lNameLen = buf.readUInt16LE(localHeaderOffset + 26);
      const lExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
      const compData = buf.subarray(dataStart, dataStart + compSize);
      if (method === 0) {
        entries.set(name, compData.toString("utf8"));
      } else if (method === 8) {
        const inflated = inflateRawSync(compData, { maxOutputLength: MAX_ENTRY_UNCOMPRESSED });
        entries.set(name, inflated.toString("utf8"));
      } else {
        throw new Error(`Unsupported ZIP compression method (${method}) in ${name}`);
      }
    }
  }
  return entries;
}

function colToIdx(ref) {
  const m = /^([A-Z]+)/.exec(ref || "");
  if (!m) return 0;
  let n = 0;
  for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64);
  return Math.max(0, n - 1);
}

function isExcelSerial(val) {
  const s = val.trim();
  if (!/^\d+(\.\d+)?$/.test(s)) return false;
  const f = Number(s);
  return Number.isFinite(f) && f >= 35000 && f <= 60000;
}

function formatExcelDate(val, includeTime = false) {
  const f = Number(val.trim());
  const ms = EXCEL_EPOCH_MS + Math.round(f * 86400 * 1000);
  const iso = new Date(ms).toISOString();
  if (includeTime || Math.abs(f - Math.round(f)) > 1e-6) {
    return iso.slice(0, 19);
  }
  return iso.slice(0, 10);
}

function cleanCell(header, raw, cellType) {
  if (raw === null || raw === undefined) return "";
  const s = String(raw).replace(/\r\n/g, "\n").trim();
  if (!s) return "";
  if (cellType === "s" || cellType === "inlineStr") return s;
  if (DATETIME_COL_HINTS.has(header) && isExcelSerial(s)) {
    return formatExcelDate(s, true);
  }
  if (DATE_COL_HINTS.has(header) && isExcelSerial(s)) {
    return formatExcelDate(s, false);
  }
  if ((cellType === null || cellType === "n") && /^-?\d+\.0$/.test(s)) {
    return s.slice(0, -2);
  }
  return s;
}

function extractTextTags(xmlChunk) {
  let out = "";
  const tRe = /<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g;
  let m;
  while ((m = tRe.exec(xmlChunk)) !== null) {
    out += decodeXmlEntities(m[1]);
  }
  return out;
}

function parseSharedStrings(xml) {
  if (!xml) return [];
  const shared = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let m;
  while ((m = siRe.exec(xml)) !== null) {
    shared.push(extractTextTags(m[1]));
  }
  return shared;
}

function parseSheetRows(xml, shared) {
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
  const vRe = /<v\b[^>]*>([\s\S]*?)<\/v>/;
  const parsedRaw = [];
  let rm;
  while ((rm = rowRe.exec(xml)) !== null) {
    const rowBody = rm[1];
    const cells = new Map();
    let maxC = -1;
    let cm;
    cellRe.lastIndex = 0;
    while ((cm = cellRe.exec(rowBody)) !== null) {
      const attrs = cm[1] || "";
      const body = cm[2] || "";
      const ref = getAttr(attrs, "r") || "A1";
      const ci = colToIdx(ref);
      const ctype = getAttr(attrs, "t");
      let val = "";
      if (ctype === "inlineStr") {
        val = extractTextTags(body);
      } else {
        const vm = vRe.exec(body);
        if (vm) {
          const rawV = decodeXmlEntities(vm[1]);
          if (ctype === "s") {
            const idx = parseInt(rawV, 10);
            val = Number.isInteger(idx) && idx >= 0 && idx < shared.length ? shared[idx] : "";
          } else {
            val = rawV;
          }
        }
      }
      cells.set(ci, [val, ctype]);
      if (ci > maxC) maxC = ci;
    }
    parsedRaw.push([cells, maxC]);
  }
  return parsedRaw;
}

/**
 * Extract an XLSX Buffer into the canonical `timex-workbook-extract-v1` bundle.
 */
export function extractXlsxBuffer(buffer, sourceFile = "upload.xlsx") {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const sourceSha256 = createHash("sha256").update(buf).digest("hex");
  const entries = readZipEntries(buf);

  const wbXml = entries.get("xl/workbook.xml");
  const relsXml = entries.get("xl/_rels/workbook.xml.rels");
  if (!wbXml || !relsXml) {
    throw new Error("Invalid XLSX workbook (missing workbook.xml or rels).");
  }

  const relMap = new Map();
  const relRe = /<Relationship\b([^>]*?)\/?>/g;
  let relM;
  while ((relM = relRe.exec(relsXml)) !== null) {
    const id = getAttr(relM[1], "Id");
    const target = getAttr(relM[1], "Target");
    if (id && target) relMap.set(id, target);
  }

  const shared = parseSharedStrings(entries.get("xl/sharedStrings.xml") || "");
  const sheetsMeta = [];
  const sheets = {};

  const sheetRe = /<sheet\b([^>]*?)\/?>/g;
  let sm;
  let index = 0;
  while ((sm = sheetRe.exec(wbXml)) !== null) {
    index++;
    const attrs = sm[1];
    const name = getAttr(attrs, "name") || `Sheet${index}`;
    const state = getAttr(attrs, "state") || "visible";
    const rid = getAttr(attrs, "r:id");
    let target = "xl/" + String(relMap.get(rid) || "").replace(/^\/+/, "");
    if (target.startsWith("xl/xl/")) target = target.slice(3);
    const sheetXml = entries.get(target);
    if (!sheetXml) continue;

    const parsedRaw = parseSheetRows(sheetXml, shared);
    let headers = [];
    const dataRows = [];

    if (parsedRaw.length > 0) {
      const [hCells, hMax] = parsedRaw[0];
      const seen = new Map();
      for (let i = 0; i <= hMax; i++) {
        const rawH = String(hCells.get(i)?.[0] ?? "").trim();
        const label = rawH || `col_${i + 1}`;
        const prev = seen.get(label) || 0;
        seen.set(label, prev + 1);
        headers.push(prev > 0 ? `${label}_${prev + 1}` : label);
      }
      for (let rIdx = 1; rIdx < parsedRaw.length; rIdx++) {
        const [rCells, rMax] = parsedRaw[rIdx];
        if (rMax < 0) continue;
        const limit = Math.max(headers.length, rMax + 1);
        const rowObj = {};
        let hasValue = false;
        for (let i = 0; i < limit; i++) {
          const colName = i < headers.length ? headers[i] : `col_${i + 1}`;
          const cell = rCells.get(i);
          const cleaned = cell ? cleanCell(colName, cell[0], cell[1]) : "";
          if (cleaned !== "") {
            hasValue = true;
            rowObj[colName] = cleaned;
          }
        }
        if (hasValue) dataRows.push(rowObj);
      }
    }

    const isRender = RENDER_SHEETS.has(name);
    sheetsMeta.push({
      index,
      name,
      state,
      isRender,
      headers,
      rowCount: dataRows.length,
    });
    if (isRender) {
      sheets[name] = {
        _kind: "render_snapshot",
        rowCount: dataRows.length,
        sampleRows: dataRows.slice(0, 25),
      };
    } else {
      sheets[name] = dataRows;
    }
  }

  return {
    schema: "timex-workbook-extract-v1",
    sourceFile: String(sourceFile || "upload.xlsx").replace(/[^a-zA-Z0-9._ -]/g, "_").slice(0, 200),
    sourceSha256,
    extractedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    sheetCount: sheetsMeta.length,
    sheetsMeta,
    sheets,
  };
}
