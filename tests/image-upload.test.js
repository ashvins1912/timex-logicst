import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { compressUpload } from "../apps/api/src/services/image-upload.js";

test("large images become compact JPEGs with orientation corrected and metadata removed", async () => {
  const original = await sharp({
    create: { width: 2500, height: 1250, channels: 3, background: "white" },
  })
    .jpeg()
    .withMetadata({ orientation: 6 })
    .toBuffer();
  const data = {
    name: "id.jpeg",
    mime: "image/jpeg",
    base64: original.toString("base64"),
  };
  await compressUpload(data);
  const bytes = Buffer.from(data.base64, "base64");
  const meta = await sharp(bytes).metadata();
  assert.equal(meta.format, "jpeg");
  assert.equal(data.name, "id.jpg");
  assert.equal(meta.exif, undefined);
  assert.equal(meta.height, 1600);
  assert.equal(meta.width, 800);
  assert.ok(bytes.length < original.length);
});
test("transparency becomes white, not black, and small images are not upscaled", async () => {
  const png = await sharp({
    create: { width: 12, height: 10, channels: 4, background: "#0000" },
  })
    .png()
    .toBuffer();
  const data = { podType: "image/png", podBase64: png.toString("base64") };
  await compressUpload(data, true);
  assert.equal(data.podType, "image/jpeg");
  const { data: pixels, info } = await sharp(
    Buffer.from(data.podBase64, "base64"),
  )
    .raw()
    .toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [12, 10]);
  assert.ok(pixels.every((x) => x > 245));
});
test("damaged, mislabeled and malformed image uploads fail closed while PDF bytes stay untouched", async () => {
  const pdf = {
    mime: "application/pdf",
    base64: Buffer.from("%PDF-1.4").toString("base64"),
  };
  const before = { ...pdf };
  await compressUpload(pdf);
  assert.deepEqual(pdf, before);
  for (const base64 of [
    "////",
    "bad!",
    pdf.base64,
    Buffer.from([255, 216, 255]).toString("base64"),
  ]) {
    await assert.rejects(compressUpload({ mime: "image/jpeg", base64 }), {
      status: 400,
    });
  }
});
