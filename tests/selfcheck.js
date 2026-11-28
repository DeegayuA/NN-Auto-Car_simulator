/**
 * selfcheck.js — Dependency-free test runner for the v3 simulator.
 *
 *   node tests/selfcheck.js              # every tests/test_*.js
 *   node tests/selfcheck.js brain route  # only files whose name contains a filter
 *
 * Each test file exports { name, run(t) }. `t` offers assert/approx/log and
 * loadSim (see headless.js). Exit code 1 if any check fails.
 */
const fs = require("fs");
const path = require("path");
const { loadSim } = require("./headless");

async function main() {
  const filters = process.argv.slice(2);
  const files = fs
    .readdirSync(__dirname)
    .filter((f) => /^test_.*\.js$/.test(f))
    .filter((f) => !filters.length || filters.some((x) => f.includes(x)))
    .sort();

  let passed = 0;
  let failed = 0;
  for (const file of files) {
    const mod = require(path.join(__dirname, file));
    const name = mod.name || file;
    console.log(`\n== ${name} (${file})`);
    const t = {
      loadSim,
      log: (msg) => console.log(`   · ${msg}`),
      assert(cond, msg, detail) {
        if (cond) {
          passed++;
          console.log(`   PASS ${msg}`);
        } else {
          failed++;
          console.log(`   FAIL ${msg}${detail !== undefined ? `  -> ${detail}` : ""}`);
        }
        return !!cond;
      },
      approx(a, b, tol, msg) {
        return t.assert(Math.abs(a - b) <= tol, msg, `${a} vs ${b} (tol ${tol})`);
      },
    };
    const t0 = Date.now();
    try {
      await mod.run(t);
    } catch (err) {
      failed++;
      console.log(`   FAIL threw: ${err && err.stack ? err.stack : err}`);
    }
    console.log(`   (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  }
  console.log(`\n${failed ? "FAILED" : "ALL PASS"}: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main();
