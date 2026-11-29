/**
 * writeEnv.js — write env.js from environment variables for a deploy build.
 *
 * Reads CARTO_KEY from the environment (e.g. Netlify: Site configuration →
 * Environment variables) or, failing that, from a local .env file, and writes
 * env.js so the deployed app draws the CARTO base map. The committed env.js
 * stays empty, so the key never enters the repository.
 *
 * Usage:  node tools/writeEnv.js            (on Netlify/CI; elsewhere it explains and stops)
 *         node tools/writeEnv.js --force    (write locally, e.g. before a drag-and-drop
 *                                            deploy; do not commit the result)
 *         node tools/writeEnv.js --out=FILE (write somewhere else)
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const args = process.argv.slice(2);
const out = args.find((a) => a.startsWith("--out="))?.slice(6) || path.join(ROOT, "env.js");
const deployBuild = process.env.NETLIFY === "true" || !!process.env.CI;

/** KEY=value lines of a .env file (no quotes or expansion needed here). */
function readDotEnv(file) {
  if (!fs.existsSync(file)) return {};
  const vars = {};
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !line.trim().startsWith("#")) vars[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return vars;
}

const key = (process.env.CARTO_KEY || readDotEnv(path.join(ROOT, ".env")).CARTO_KEY || "").trim();
if (!/^[A-Za-z0-9_\-]*$/.test(key)) {
  console.error("CARTO_KEY has unexpected characters; env.js not written.");
  process.exit(1);
}
if (!deployBuild && !args.includes("--force") && !args.some((a) => a.startsWith("--out="))) {
  console.log("Not a deploy build, so env.js is left as committed (no key).");
  console.log("Locally, paste the key in the app: Settings → CARTO key. To write env.js anyway: --force (then don't commit it).");
  process.exit(0);
}
fs.writeFileSync(
  out,
  `// Written by tools/writeEnv.js for a deployment. Do not commit this version.\nwindow.NNAC_CARTO_KEY = ${JSON.stringify(key)};\n`
);
console.log(`wrote ${path.relative(process.cwd(), out)} (${key ? "CARTO key set" : "no CARTO key"})`);
