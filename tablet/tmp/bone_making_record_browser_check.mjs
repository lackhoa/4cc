// The bone making record in the browser (plan-which-bone-each-drawn-piece-belongs-to.md
// step 1, test 6). On the worktree's documents/skull-zanatomy.json, which must be a TEST COPY
// of the main model (the main model's marking runs only under that name): the script
// rewrites it from <original copy> at the start.
//   main model page: a femur handle nudged marks Femur.l "edited by hand" today, ctrl+z takes
//   the mark back, a line with no bone name nudged marks nothing;
//   the femur's own page: opened and left alone, the file stays byte for byte; a line drawn
//   there and saved marks Femur.l "edited by hand" today and keeps another bone's entry;
//   ctrl+z there and saved again keeps the mark (the put changed the part again).
// Usage: node tmp/bone_making_record_browser_check.mjs <port> <original copy name>
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "file:///C:/Users/vodan/AppData/Roaming/npm/node_modules/@mermaid-js/mermaid-cli/node_modules/puppeteer/lib/puppeteer/puppeteer.js";

const AUTOSAVE_WAIT_MS = 5000;
const [port, original_name] = process.argv.slice(2);
if (port === undefined || original_name === undefined) throw new Error("usage: <port> <original copy name>");
const documents_directory = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "documents");
const main_model_path = path.join(documents_directory, "skull-zanatomy.json");
const original_path = path.join(documents_directory, `${original_name}.json`);
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const file_hash = () => crypto.createHash("sha256").update(fs.readFileSync(main_model_path)).digest("hex").slice(0, 16);
const file_record = () => JSON.parse(fs.readFileSync(main_model_path, "utf8")).document.bone_making_by_name ?? null;
const now = new Date();
const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

let failures = 0;
function expect(label, actual, wanted) {
  const ok = JSON.stringify(actual) === JSON.stringify(wanted);
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${ok ? "" : `: got ${JSON.stringify(actual)}, wanted ${JSON.stringify(wanted)}`}`);
}

fs.copyFileSync(original_path, main_model_path);
const browser = await puppeteer.launch({ headless: true, args: ["--window-size=1200,900"] });
async function open_page(address) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 900 });
  page.on("console", (message) => { if (message.type() === "error") console.log(`  page error: ${message.text()}`); });
  page.on("dialog", async (dialog) => { console.log(`  dialog: ${dialog.message()}`); await dialog.dismiss(); });
  await page.goto(`http://localhost:${port}${address}`, { waitUntil: "domcontentloaded", timeout: 0 });
  await page.waitForFunction(() => typeof window.tablet_has_unsaved_edits === "function" && document.getElementById("save_status")?.textContent === "saved", { timeout: 60000, polling: 200 });
  await sleep(1000);
  return page;
}
async function press_undo(page) {
  await page.keyboard.down("Control");
  await page.keyboard.press("z");
  await page.keyboard.up("Control");
  await sleep(300);
}
try {
  // The main model page.
  const main_page = await open_page("/draw/?page=skull-draw");
  const record = () => main_page.evaluate(() => window.tablet_document.bone_making_by_name ?? null);
  expect("main page: an old file has no record", await record(), null);
  const femur_stroke_id = await main_page.evaluate(() => window.tablet_document.strokes.find((stroke) => stroke.converted_from_reference_bone === "Femur.l").id);
  await main_page.evaluate((stroke_id) => { window.debug_select_stroke(stroke_id, "p1"); window.debug_nudge_selected_handle(1, 0, 0, false, false); }, femur_stroke_id);
  expect(`main page: femur line ${femur_stroke_id} handle nudged`, await record(), { "Femur.l": { made: "edited by hand", changed_on: today } });
  await press_undo(main_page);
  expect("main page: ctrl+z takes the mark back", await record(), null);
  const unnamed_stroke_id = await main_page.evaluate(() => window.tablet_document.strokes.find((stroke) => stroke.converted_from_reference_bone === undefined).id);
  await main_page.evaluate((stroke_id) => { window.debug_select_stroke(stroke_id, "p1"); window.debug_nudge_selected_handle(1, 0, 0, false, false); }, unnamed_stroke_id);
  const unnamed_changed = await main_page.evaluate(() => window.tablet_has_unsaved_edits());
  expect(`main page: line ${unnamed_stroke_id} with no bone name nudged (a change: ${unnamed_changed}) marks nothing`, await record(), null);
  await press_undo(main_page);
  await sleep(AUTOSAVE_WAIT_MS);
  await main_page.close();

  // The femur's own page, on a file whose record holds another bone.
  const seeded = JSON.parse(fs.readFileSync(original_path, "utf8"));
  seeded.document.bone_making_by_name = { "Tibia.l": { made: "by program", changed_on: "2026-01-01" } };
  fs.writeFileSync(main_model_path, JSON.stringify(seeded, null, 1));
  const hash_before_opening = file_hash();
  const bone_page = await open_page("/pages/test-bone-shape-cuts/?bone=Femur.l");
  await sleep(AUTOSAVE_WAIT_MS);
  await bone_page.close();
  await sleep(500);
  expect("bone page opened and left alone: the file is byte for byte the same", file_hash(), hash_before_opening);

  const bone_page_again = await open_page("/pages/test-bone-shape-cuts/?bone=Femur.l");
  const stroke_count = () => bone_page_again.evaluate(() => window.tablet_document.strokes.length);
  const strokes_before_line = await stroke_count();
  await bone_page_again.keyboard.press("l");
  const box = await (await bone_page_again.$("canvas")).boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await bone_page_again.mouse.move(x - 100, y);
  await bone_page_again.mouse.down();
  for (let step = 1; step <= 10; step++) await bone_page_again.mouse.move(x - 100 + step * 20, y + step * 5);
  await bone_page_again.mouse.up();
  console.log(`  bone page lines: ${strokes_before_line} before the line tool drag, ${await stroke_count()} after`);
  await sleep(AUTOSAVE_WAIT_MS + 1000);
  console.log(`  bone page save status: "${await bone_page_again.$eval("#save_status", (element) => element.textContent)}"`);
  expect("bone page: a line drawn and saved", file_record(), { "Tibia.l": { made: "by program", changed_on: "2026-01-01" }, "Femur.l": { made: "edited by hand", changed_on: today } });
  await press_undo(bone_page_again);
  await sleep(AUTOSAVE_WAIT_MS + 1000);
  expect("bone page: ctrl+z and saved again keeps the mark", file_record(), { "Tibia.l": { made: "by program", changed_on: "2026-01-01" }, "Femur.l": { made: "edited by hand", changed_on: today } });
  await bone_page_again.close();
} finally {
  await browser.close();
}
console.log(failures === 0 ? "ALL OK" : `${failures} FAILED`);
