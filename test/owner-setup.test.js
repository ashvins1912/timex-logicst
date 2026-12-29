import test from "node:test";
import assert from "node:assert/strict";
import handler from "../api/index.js";
import { config } from "../vercel.mjs";

test("former owner setup paths are permanently retired before configuration or database access", async () => {
  assert.ok(!config.rewrites.some(r => r.source.startsWith("/owner-setup")));
  for (const path of [
    "/owner-setup", "/owner-setup.js", "/api/owner-setup-page",
    "/api/owner-setup-script", "/api/owner-setup/start", "/api/owner-setup/finish",
    "/api/index?__route=owner-setup-page",
    "/api/index?__route=owner-setup/start",
    "/api/index?__route=owner-setup/finish",
  ]) {
    for (const method of ["GET", "POST"]) {
      const result = {};
      await handler({ url: path, method, headers: {} }, {
        writeHead(status, headers) { Object.assign(result, {status, headers}); },
        end(body) { result.body = body; },
      });
      assert.equal(result.status, 404, path);
      assert.equal(result.headers["Cache-Control"], "private, no-store");
      assert.deepEqual(JSON.parse(result.body), {error: "Not found."});
    }
  }
});
