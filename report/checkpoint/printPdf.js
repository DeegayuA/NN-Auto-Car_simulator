/**
 * printPdf.js — print an HTML file to PDF with headless Chrome over the
 * DevTools protocol, so the page footer can carry "Page X of N".
 * No dependencies: Node's built-in WebSocket talks to Chrome directly.
 *
 *   const { printPdf } = require("./printPdf");
 *   await printPdf("in.html", "out.pdf", { footer: "<div>…<span class=pageNumber></span>…</div>" });
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForFile(file, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fs.existsSync(file)) {
      const text = fs.readFileSync(file, "utf8").trim();
      if (text.includes("\n")) return text;
    }
    await sleep(50);
  }
  throw new Error(`Chrome did not start (no ${path.basename(file)})`);
}

async function printPdf(htmlFile, pdfFile, opts = {}) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "nnac-print-"));
  const chrome = spawn(
    CHROME,
    ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"],
    { stdio: "ignore" }
  );
  try {
    const [port, browserPath] = (await waitForFile(path.join(profile, "DevToolsActivePort"), 20000)).split("\n");
    const ws = new WebSocket(`ws://127.0.0.1:${port}${browserPath}`);
    await new Promise((res, rej) => {
      ws.onopen = res;
      ws.onerror = () => rej(new Error("DevTools socket failed"));
    });

    let nextId = 1;
    const pending = new Map();
    const waiters = [];
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        msg.error ? rej(new Error(msg.error.message)) : res(msg.result);
      } else if (msg.method) {
        for (const w of waiters.slice()) if (w.method === msg.method) { waiters.splice(waiters.indexOf(w), 1); w.res(msg.params); }
      }
    };
    const send = (method, params = {}, sessionId) =>
      new Promise((res, rej) => {
        const id = nextId++;
        pending.set(id, { res, rej });
        ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
      });
    const once = (method) => new Promise((res) => waiters.push({ method, res }));

    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    await send("Page.enable", {}, sessionId);
    const loaded = once("Page.loadEventFired");
    await send("Page.navigate", { url: "file://" + path.resolve(htmlFile) }, sessionId);
    await loaded;
    // Fonts and any late layout (figures are inline SVG) must settle first.
    await send("Runtime.evaluate", { expression: "document.fonts.ready.then(() => true)", awaitPromise: true }, sessionId);
    await sleep(opts.settleMs ?? 300);

    const mm = (x) => x / 25.4; // DevTools wants inches
    const m = opts.marginMm || { top: 18, bottom: 20, left: 20, right: 20 };
    const { data } = await send(
      "Page.printToPDF",
      {
        paperWidth: mm(210),
        paperHeight: mm(297),
        marginTop: mm(m.top),
        marginBottom: mm(m.bottom),
        marginLeft: mm(m.left),
        marginRight: mm(m.right),
        printBackground: true,
        displayHeaderFooter: !!(opts.header || opts.footer),
        headerTemplate: opts.header || "<span></span>",
        footerTemplate: opts.footer || "<span></span>",
        preferCSSPageSize: false,
      },
      sessionId
    );
    fs.writeFileSync(pdfFile, Buffer.from(data, "base64"));
    await send("Browser.close").catch(() => {});
    ws.close();
  } finally {
    chrome.kill();
    await sleep(200);
    fs.rmSync(profile, { recursive: true, force: true });
  }
  return pdfFile;
}

module.exports = { printPdf };

if (require.main === module) {
  const [, , input, output] = process.argv;
  printPdf(input, output, {
    footer: `<div style="width:100%;font-family:Charter,serif;font-size:7.5px;color:#666;padding:0 20mm;display:flex;justify-content:space-between"><span>Footer left</span><span>Centre</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span></div>`,
  })
    .then((f) => console.log("wrote", f))
    .catch((e) => { console.error(e); process.exit(1); });
}
