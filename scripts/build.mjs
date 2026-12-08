import { build } from "esbuild";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");

await fs.mkdir(distDir, { recursive: true });

const backendEntries = [
  {
    in: path.join(rootDir, "src", "server", "mcp-server.ts"),
    out: path.join(distDir, "mcp-server.mjs"),
    banner: "#!/usr/bin/env node\n// agy-memory-harness MCP Server (bundled zero-dependency ESM)\n",
    executable: true,
  },
  {
    in: path.join(rootDir, "src", "hooks", "hook-cli.ts"),
    out: path.join(distDir, "hook.mjs"),
    banner: "// agy-memory-harness Lifecycle Hook Runner (bundled zero-dependency ESM)\n",
    executable: false,
  },
];

for (const entry of backendEntries) {
  const result = await build({
    entryPoints: [entry.in],
    bundle: true,
    write: false,
    platform: "node",
    target: "node20",
    format: "esm",
    minify: false,
    sourcemap: false,
    legalComments: "none",
    banner: { js: entry.banner },
  });
  const text = (result.outputFiles[0]?.text || "").replace(/\r\n/g, "\n");
  if (!text) {
    throw new Error(`Backend build produced empty bundle for ${entry.in}`);
  }
  await fs.writeFile(entry.out, text, "utf8");
  if (entry.executable && process.platform !== "win32") {
    await fs.chmod(entry.out, 0o755);
  }
  const st = await fs.stat(entry.out);
  console.log(`Built ${path.relative(rootDir, entry.out)} (${(st.size / 1024).toFixed(1)} KB)`);
}

// Bundle self-contained single-file MCP App HTML
const uiResult = await build({
  entryPoints: [path.join(rootDir, "src", "ui", "app.ts")],
  bundle: true,
  write: false,
  platform: "browser",
  target: "es2022",
  format: "iife",
  minify: true,
  sourcemap: false,
  legalComments: "none",
});

const rawJs = (uiResult.outputFiles[0]?.text || "").replace(/\r\n/g, "\n");
if (!rawJs) {
  throw new Error("UI build produced empty JavaScript bundle");
}
// Prevent literal </script> inside bundled strings from prematurely terminating the inline <script> tag
const safeJs = rawJs.replace(/<\/script/gi, "<\\/script");
const css = (await fs.readFile(path.join(rootDir, "src", "ui", "styles.css"), "utf8")).replace(/\r\n/g, "\n");

const appHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Memory Harness</title>
  <style>${css}</style>
</head>
<body>
  <div id="root"></div>
  <script>${safeJs}</script>
</body>
</html>
`.replace(/\r\n/g, "\n");

const appHtmlPath = path.join(distDir, "app.html");
await fs.writeFile(appHtmlPath, appHtml, "utf8");
const htmlStat = await fs.stat(appHtmlPath);
console.log(`Built ${path.relative(rootDir, appHtmlPath)} (${(htmlStat.size / 1024).toFixed(1)} KB)`);
if (htmlStat.size >= 1.5 * 1024 * 1024) {
  throw new Error(`dist/app.html size (${htmlStat.size}) exceeds 1.5 MB budget`);
}
