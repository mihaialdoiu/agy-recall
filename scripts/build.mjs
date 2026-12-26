import { build } from "esbuild";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");

const entrypoints = [
  {
    in: path.join(rootDir, "src", "mcp-server.ts"),
    out: path.join(distDir, "mcp-server.mjs"),
    banner: "#!/usr/bin/env node\n// agy-recall MCP Stdio Server & CLI (bundled zero-dependency ESM)\n",
  },
  {
    in: path.join(rootDir, "src", "session-start.ts"),
    out: path.join(distDir, "session-start.mjs"),
    banner: "// agy-recall SessionStart Hook (bundled zero-dependency ESM)\n",
  },
];

await fs.mkdir(distDir, { recursive: true });

for (const entry of entrypoints) {
  await build({
    entryPoints: [entry.in],
    outfile: entry.out,
    bundle: true,
    platform: "node",
    target: "node20",
    format: "esm",
    minify: false,
    sourcemap: false,
    legalComments: "none",
    external: ["node:sqlite"],
    banner: { js: entry.banner },
  });
  const stat = await fs.stat(entry.out);
  const rel = path.relative(rootDir, entry.out);
  console.log(`Built ${rel} (${(stat.size / 1024).toFixed(1)} KB)`);
}

// Build self-contained MCP App HTML bundle (zero runtime dependencies, CSP-safe)
const dashboardBundle = await build({
  entryPoints: [path.join(rootDir, "src", "dashboard-app.ts")],
  bundle: true,
  write: false,
  platform: "browser",
  target: "es2022",
  format: "iife",
  minify: true,
  sourcemap: false,
  legalComments: "none",
});
const dashboardJs = (dashboardBundle.outputFiles[0]?.text || "").replace(/<\/script/gi, "<\\/script");
const dashboardCss = await fs.readFile(path.join(rootDir, "src", "dashboard.css"), "utf8");
const dashboardHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>agy-recall Dashboard</title>
  <style>${dashboardCss}</style>
</head>
<body>
  <script>${dashboardJs}</script>
</body>
</html>
`;
const dashboardOut = path.join(distDir, "dashboard.html");
await fs.writeFile(dashboardOut, dashboardHtml, "utf8");
const dashStat = await fs.stat(dashboardOut);
console.log(`Built ${path.relative(rootDir, dashboardOut)} (${(dashStat.size / 1024).toFixed(1)} KB)`);
