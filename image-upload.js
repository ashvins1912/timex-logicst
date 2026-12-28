import sharp from "sharp";
import defaults from "./timex.properties.json" with { type: "json" };

const reject = (message, status = 400) =>
  Object.assign(new Error(message), { status });
function setting(key, prop, min, max) {
  const n = Number(process.env[key] ?? defaults[prop]);
  if (!Number.isInteger(n) || n < min || n > max) throw Error("Invalid " + key);
  return n;
}
const quality = setting("TIMEX_JPEG_QUALITY", "jpegQuality", 10, 90);
const edge = setting("TIMEX_JPEG_MAX_EDGE", "jpegMaxEdge", 640, 2400);
const target = setting("TIMEX_JPEG_TARGET_KB", "jpegTargetKB", 20, 512) * 1024;
let running = 0;

// Decode before starting the business transaction. The final stored bytes are
// also the bytes used by the delivery receipt hash and authenticated download.
export async function compressUpload(data, pod = false) {
  const typeKey = pod ? "podType" : "mime",
    bodyKey = pod ? "podBase64" : "base64";
  const type = data[typeKey];
  if (type !== "image/jpeg" && type !== "image/png") return;
  const raw = data[bodyKey];
  if (typeof raw !== "string" || !raw.length || raw.length > 6990508)
    throw reject("Invalid image size.");
  const bytes = Buffer.from(raw, "base64");
  if (bytes.length > 5 * 1024 * 1024 || bytes.toString("base64") !== raw)
    throw reject("Invalid image upload.");
  if (running >= 2)
    throw reject("Image processing is busy. Please retry.", 503);
  running++;
  try {
    const decoder = sharp(bytes, {
      limitInputPixels: 40000000,
      failOn: "warning",
    });
    const meta = await decoder.metadata();
    if ("image/" + meta.format !== type || (meta.pages ?? 1) !== 1)
      throw Error("Type mismatch");
    let best;
    // Work from the original for every attempt to avoid compounding JPEG loss.
    let side = Math.min(edge, Math.max(meta.width, meta.height));
    for (;;) {
      const jpeg = await decoder
        .clone()
        .rotate()
        .flatten({ background: "#fff" })
        .resize({
          width: side,
          height: side,
          fit: "inside",
          withoutEnlargement: true,
        })
        .jpeg({ quality, mozjpeg: true, chromaSubsampling: "4:2:0" })
        .toBuffer();
      if (!best || jpeg.length < best.length) best = jpeg;
      if (best.length <= target || side <= 960) break;
      side = Math.max(960, Math.floor(side * 0.75));
    }
    data[typeKey] = "image/jpeg";
    data[bodyKey] = best.toString("base64");
    if (!pod && typeof data.name === "string" && data.name.trim()) {
      data.name =
        (data.name.trim().replace(/\.[^.]+$/, "") || "document").slice(0, 146) +
        ".jpg";
    }
  } catch {
    throw reject(
      "Use a valid, single-frame JPEG or PNG no larger than 40 megapixels.",
    );
  } finally {
    running--;
  }
}
