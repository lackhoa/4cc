// The main model page's bone panel in the browser (plan-which-bone-each-drawn-piece-belongs-to.md
// steps 2 and 3, tests 2 to 5). On the worktree's documents/skull-zanatomy.json, which must be a
// TEST COPY of the main model (the panel shows only on the main model file): the script rewrites
// it from <original copy> at the start.
//   test 2: an old file: every bone name reads "not known";
//   test 3: a femur line selected shows Femur.l; "select the whole bone" selects exactly the
//   lines named Femur.l in the file.
// Usage: node tmp/bone_panel_browser_check.mjs <port> <original copy name>
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "file:///C:/Users/vodan/AppData/Roaming/npm/node_modules/@mermaid-js/mermaid-cli/node_modules/puppeteer/lib/puppeteer/puppeteer.js";

const [port, original_name] = process.argv.slice(2);
if (port === undefined || original_name === undefined) throw new Error("usage: <port> <original copy name>");
const documents_directory = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "documents");
const main_model_path = path.join(documents_directory, "skull-zanatomy.json");
const original_path = path.join(documents_directory, `${original_name}.json`);
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const original = JSON.parse(fs.readFileSync(original_path, "utf8")).document;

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
// Selects the line and waits for a frame, so the panel shows it.
async function select_line(page, stroke_id) {
  await page.evaluate((id) => { window.debug_select_stroke(id, null); window.debug_render_now(); }, stroke_id);
}
const panel_text = (page) => page.evaluate(() => window.debug_bone_panel_text());
const shown_panel_text = (page) => page.$eval("#bone_panel", (element) => element.hidden ? "" : element.innerText);

try {
  const page = await open_page("/draw/?page=skull-draw");

  // Test 2.
  const bone_names = [...new Set(original.strokes.map((stroke) => stroke.converted_from_reference_bone).filter((name) => name !== undefined))];
  const not_known_count = await page.evaluate((names) => names.filter((name) => {
    const stroke = window.tablet_document.strokes.find((each) => each.converted_from_reference_bone === name);
    window.debug_select_stroke(stroke.id, null);
    return window.debug_bone_panel_text() === `bone name: ${name} (not known)`;
  }).length, bone_names);
  expect(`test 2: an old file, bone names that read "not known" (of ${bone_names.length})`, not_known_count, bone_names.length);

  // Test 3.
  const femur_ids = original.strokes.filter((stroke) => stroke.converted_from_reference_bone === "Femur.l").map((stroke) => stroke.id);
  await select_line(page, femur_ids[0]);
  expect(`test 3: femur line ${femur_ids[0]} selected, the panel`, await panel_text(page), "bone name: Femur.l (not known)");
  console.log(`  shown: ${JSON.stringify(await shown_panel_text(page))}`);
  const buttons = await page.$$("#bone_panel button");
  expect("test 3: one select-the-whole-bone button", await Promise.all(buttons.map((button) => button.evaluate((element) => element.textContent))), ["select the whole bone"]);
  await buttons[0].click();
  await page.evaluate(() => window.debug_render_now());
  const selected = await page.evaluate(() => window.debug_selected_stroke_ids());
  expect(`test 3: "select the whole bone" selects the ${femur_ids.length} lines named Femur.l in the file`, [...selected].sort((a, b) => a - b), [...femur_ids].sort((a, b) => a - b));
  const unnamed_id = original.strokes.find((stroke) => stroke.converted_from_reference_bone === undefined).id;
  await page.evaluate((id) => { window.debug_select_stroke(id, null); window.debug_render_now(); }, unnamed_id);
  expect(`test 3: line ${unnamed_id} with no name`, await panel_text(page), "no bone name");
  await page.close();
} finally {
  await browser.close();
}
console.log(failures === 0 ? "ALL OK" : `${failures} FAILED`);
