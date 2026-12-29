import { makeServer } from "../api/src/server.js";
import { readFileSync } from "node:fs";
import { postgres } from "../../packages/db/src/cloud/postgres.js";
if (process.env.NODE_ENV === "production" || process.env.VERCEL)
  throw Error("Development only");
const db =
  process.env.TIMEX_LOCAL_DATABASE === "postgres" ? postgres() : undefined;
const server = makeServer({ db, secure: false });
const route = server.listeners("request")[0];
server.removeListener("request", route);
server.on("request", (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  if (path.startsWith("/api/") || path === "/healthz") return route(req, res);
  const file =
    path === "/"
      ? "index.html"
      : path === "/track"
        ? "customer-track.html"
        : path.slice(1);
  const mime = {
    js: "text/javascript",
    css: "text/css",
    html: "text/html",
    jpg: "image/jpeg",
  };
  if (
    /^(?:index\.html|customer-track\.html|style\.css|assets\/timex-logo\.jpg|(?:app|chunk)-[A-Z0-9]+\.js)$/.test(
      file,
    )
  ) {
    try {
      const bytes = readFileSync("timex-vercel-output/" + file);
      res.setHeader("Content-Type", mime[file.split(".").pop()]);
      res.end(bytes);
      return;
    } catch {}
  }
  res.writeHead(404);
  res.end();
});
server.listen(Number(process.env.PORT || 3000), "127.0.0.1", () =>
  console.log("Local React on http://127.0.0.1:" + server.address().port),
);
