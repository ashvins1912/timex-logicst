import { build } from "esbuild";
import {
  readFileSync,
  rmSync,
  copyFileSync,
  mkdirSync,
  writeFileSync,
} from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { settings } from "../../packages/db/src/cloud/settings.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, "../..");
const publicDir = resolve(rootDir, "apps/api/public");
const uiSrcDir = resolve(__dirname, "src");
const output = resolve(rootDir, "timex-vercel-output");

const { refreshSeconds, rememberPreferences } = settings();
rmSync(output, { recursive: true, force: true });
mkdirSync(resolve(output, "assets"), { recursive: true });
for (const name of ["style.css", "assets/timex-logo.jpg"]) {
  copyFileSync(resolve(publicDir, name), resolve(output, name));
}

const files = [
  "operations",
  "manifest",
  "tracking",
  "accounting",
  "hr",
  "reports",
  "staff-cash",
  "vendor",
  "security",
];
const modules =
  readFileSync(resolve(publicDir, "upload.js"), "utf8") +
  "\n" +
  files
    .map((name) =>
      readFileSync(resolve(publicDir, name + "-client.js"), "utf8")
        .replaceAll("window.Timex", "controllers.")
        .replaceAll("window.timexUuid()", "uuid()")
        .replaceAll("window.addEventListener(", "subscribe(")
        .replace(
          "setInterval(()=>sync(false),30000)",
          "every(()=>sync(false),prefs.refreshSeconds*1000)",
        ),
    )
    .join("\n;\n");

const entry = resolve(uiSrcDir, "main.jsx");
const result = await build({
  entryPoints: [entry],
  outdir: output,
  format: "esm",
  splitting: true,
  bundle: true,
  minify: true,
  metafile: true,
  entryNames: "app-[hash]",
  chunkNames: "chunk-[hash]",
  define: {
    __TIMEX_UI__: JSON.stringify({ refreshSeconds, rememberPreferences }),
  },
  plugins: [
    {
      name: "module-controllers",
      setup(builder) {
        builder.onResolve({ filter: /^timex:controllers$/ }, () => ({
          path: "controllers",
          namespace: "timex",
        }));
        builder.onLoad({ filter: /.*/, namespace: "timex" }, () => ({
          contents: readFileSync(
            resolve(uiSrcDir, "components/controllers.js"),
            "utf8",
          ).replace("/* MODULES */", () => modules),
          resolveDir: resolve(uiSrcDir, "components"),
        }));
      },
    },
  ],
});

const script = Object.entries(result.metafile.outputs)
  .find(([, v]) => v.entryPoint?.endsWith("apps/web/src/main.jsx") || v.entryPoint?.endsWith("main.jsx"))[0]
  .split("/")
  .pop();

for (const page of ["index", "customer-track"]) {
  const tracking = page !== "index";
  writeFileSync(
    resolve(output, page + ".html"),
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>TimeX Logistics | ${tracking ? "Tracking" : "Operations"}</title><link rel="stylesheet" href="/style.css"><script type="module" src="/${script}"></script></head><body class="${tracking ? "customer-page" : ""}"><div id="root"></div></body></html>`,
  );
}
console.log(`Built React UI -> ${output} (${script})`);
