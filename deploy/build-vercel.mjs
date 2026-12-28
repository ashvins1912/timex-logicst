import { build } from "esbuild";
import {
  readFileSync,
  rmSync,
  copyFileSync,
  mkdirSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { settings } from "../cloud/settings.js";
const { refreshSeconds, rememberPreferences } = settings();
const output = "timex-vercel-output";
rmSync(output, { recursive: true, force: true });
mkdirSync(output + "/assets", { recursive: true });
for (const name of ["style.css", "assets/timex-logo.jpg"])
  copyFileSync("public/" + name, output + "/" + name);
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
const modules = readFileSync("public/upload.js", "utf8") + "\n" + files
  .map((name) =>
    readFileSync("public/" + name + "-client.js", "utf8")
      .replaceAll("window.Timex", "controllers.")
      .replaceAll("window.addEventListener(", "subscribe(")
      .replace(
        "setInterval(()=>sync(false),30000)",
        "every(()=>sync(false),prefs.refreshSeconds*1000)",
      ),
  )
  .join("\n;\n");
const result = await build({
  entryPoints: ["ui/main.jsx"],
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
          contents: readFileSync("ui/controllers.js", "utf8").replace(
            "/* MODULES */",
            () => modules,
          ),
          resolveDir: resolve("ui"),
        }));
      },
    },
  ],
});
const script = Object.entries(result.metafile.outputs)
  .find(([, v]) => v.entryPoint === "ui/main.jsx")[0]
  .split("/")
  .pop();
for (const page of ["index", "customer-track"]) {
  const tracking = page !== "index";
  writeFileSync(
    output + "/" + page + ".html",
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>TimeX Logistics | ${tracking ? "Tracking" : "Operations"}</title><link rel="stylesheet" href="/style.css"><script type="module" src="/${script}"></script></head><body class="${tracking ? "customer-page" : ""}"><div id="root"></div></body></html>`,
  );
}
