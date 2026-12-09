// Read-only browser check of the "merge patches" button on the main model page: the main
// model copy is answered for skull-zanatomy, every non-GET aborted (nothing saved).
// The Femur.l ring selected by link, the button clicked: merged patches carry Femur.l and
// the record says Femur.l "edited by hand" today (the real end_edit_step). ctrl+z: both gone.
// Usage: node merge_patches_button_browser_check.mjs <port> <path of a main model copy>
import fs from "node:fs";
import puppeteer from "file:///C:/Users/vodan/AppData/Roaming/npm/node_modules/@mermaid-js/mermaid-cli/node_modules/puppeteer/lib/puppeteer/puppeteer.js";

const [port, document_path] = process.argv.slice(2);
const body = fs.readFileSync(document_path);
const ring = [361, 362, 364, 365];
const now = new Date();
const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
let failures = 0;
function expect(label, actual, wanted) {
  const ok = JSON.stringify(actual) === JSON.stringify(wanted);
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}: ${JSON.stringify(actual)}${ok ? "" : ` (wanted ${JSON.stringify(wanted)})`}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const browser = await puppeteer.launch({ headless: true, args: ["--window-size=1280,800"] });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  await page.setRequestInterception(true);
  let aborted_writes = 0;
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() !== "GET") { aborted_writes++; return request.abort(); }
    if (url.pathname === "/api/documents/skull-zanatomy") return request.respond({ status: 200, headers: { "Content-Type": "application/json", "X-Revision": "frozen" }, body });
    if (url.pathname === "/api/documents") return request.respond({ status: 200, contentType: "application/json", body: JSON.stringify([{ name: "skull-zanatomy", mtime_ms: 0, revision: "frozen" }]) });
    request.continue();
  });
  page.on("console", (message) => { if (message.type() === "error") console.log("page error:", message.text()); });
  page.on("dialog", async (dialog) => { console.log(`dialog: ${dialog.message()}`); await dialog.dismiss(); });
  await page.goto(`http://localhost:${port}/draw/?page=skull-draw&select_layer=leg&strokes=${ring.join(",")}`, { waitUntil: "load" });
  await page.waitForFunction(() => window.tablet_document?.strokes?.length > 0 && typeof window.debug_selected_stroke_ids === "function", { timeout: 30000 });
  await sleep(2000);
  await page.evaluate(() => window.debug_render_now());
  expect("selected", [...(await page.evaluate(() => window.debug_selected_stroke_ids()))].sort(), ring);
  const before = await page.evaluate(() => ({ patches: window.tablet_document.patches.length, record: window.tablet_document.bone_making_by_name ?? null, next_patch_id: window.tablet_document.next_patch_id }));
  console.log(`before: ${before.patches} patches, record ${JSON.stringify(before.record)}`);
  const button = await page.evaluate(() => { const b = document.getElementById("merge_patches_button"); return { hidden: b.hidden, disabled: b.disabled, title: b.title }; });
  console.log(`merge patches button: ${JSON.stringify(button)}`);
  expect("button shown", button.hidden, false);
  await page.click("#merge_patches_button");
  await sleep(500);
  const after = await page.evaluate((next_patch_id) => ({
    patches: window.tablet_document.patches.length,
    merged_names: window.tablet_document.patches.filter((patch) => patch.id >= next_patch_id).map((patch) => patch.converted_from_reference_bone ?? null),
    ring_lines_left: window.tablet_document.strokes.filter((stroke) => [361, 362, 364, 365].includes(stroke.id)).length,
    femur_record: window.tablet_document.bone_making_by_name?.["Femur.l"] ?? null,
    panel: window.debug_bone_name_panel_text(),
  }), before.next_patch_id);
  console.log(`after: ${JSON.stringify(after)}`);
  expect("after: patch count", after.patches, before.patches - 4);
  expect("after: merged patches carry Femur.l", after.merged_names, ["Femur.l", "Femur.l", "Femur.l", "Femur.l"]);
  expect("after: ring lines gone", after.ring_lines_left, 0);
  expect("after: record Femur.l", after.femur_record, { made: "edited by hand", changed_on: today });
  // ctrl+z as a person presses it, on the canvas.
  await page.focus("canvas").catch(() => {});
  await page.keyboard.down("Control");
  await page.keyboard.press("z");
  await page.keyboard.up("Control");
  await sleep(500);
  const undone = await page.evaluate(() => ({ patches: window.tablet_document.patches.length, record: window.tablet_document.bone_making_by_name ?? null, ring_lines: window.tablet_document.strokes.filter((stroke) => [361, 362, 364, 365].includes(stroke.id)).length }));
  console.log(`after ctrl+z: ${JSON.stringify(undone)}`);
  expect("undo: patch count", undone.patches, before.patches);
  expect("undo: ring lines back", undone.ring_lines, 4);
  expect("undo: record as before", undone.record, before.record);
  console.log(`writes aborted (autosave): ${aborted_writes}`);
} finally {
  await browser.close();
}
console.log(failures === 0 ? "ALL OK" : `${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
