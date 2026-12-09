// plan-which-bone-each-drawn-piece-belongs-to.md step 6 (2026-12-09): a bone list problem link
// in its main model form, /draw/?page=skull-draw&select_layer=..&strokes=.., selects those lines.
// Read only: a frozen copy of the main model is answered for skull-zanatomy, every non-GET aborted.
// Usage: node tmp/main_model_selection_link_check.mjs <port> <path of a main model copy>
import fs from "node:fs";
import puppeteer from "file:///C:/Users/vodan/AppData/Roaming/npm/node_modules/@mermaid-js/mermaid-cli/node_modules/puppeteer/lib/puppeteer/puppeteer.js";

const [port, document_path] = process.argv.slice(2);
const body = fs.readFileSync(document_path);
const main_model = JSON.parse(body).document;
const femur_ids = main_model.strokes.filter((stroke) => stroke.converted_from_reference_bone === "Femur.l").map((stroke) => stroke.id).slice(0, 3);
const browser = await puppeteer.launch({ headless: true, args: ["--window-size=1280,800"] });
let ok = false;
try {
  const page = await browser.newPage();
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() !== "GET") return request.abort();
    if (url.pathname === "/api/documents/skull-zanatomy") return request.respond({ status: 200, headers: { "Content-Type": "application/json", "X-Revision": "frozen" }, body });
    if (url.pathname === "/api/documents") return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify([{ name: "skull-zanatomy", mtime_ms: 0, revision: "frozen" }]) });
    request.continue();
  });
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warn") console.log(`page ${message.type()}:`, message.text());
  });
  await page.goto(`http://localhost:${port}/draw/?page=skull-draw&select_layer=leg&strokes=${femur_ids.join(",")}`, { waitUntil: "load" });
  await page.waitForFunction(() => window.tablet_document?.strokes?.length > 0 && typeof window.debug_selected_stroke_ids === "function", { timeout: 30000 });
  await new Promise((resolve) => setTimeout(resolve, 2000));
  const selected = await page.evaluate(() => ({ ids: window.debug_selected_stroke_ids(), readout: window.debug_selection_text?.() ?? null, panel: window.debug_bone_name_panel_text?.() ?? null }));
  ok = JSON.stringify([...selected.ids].sort()) === JSON.stringify([...femur_ids].sort());
  console.log(ok ? "ok  " : "FAIL", "wanted", JSON.stringify(femur_ids), "got", JSON.stringify(selected));
} finally {
  await browser.close();
}
process.exit(ok ? 0 : 1);
