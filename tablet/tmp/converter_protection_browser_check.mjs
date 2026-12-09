// The converter's protection of bones not made by program (plan-which-bone-each-drawn-piece-
// belongs-to.md step 4, test 7). On the worktree's documents/skull-zanatomy.json, which must be
// a TEST COPY of the main model: the script rewrites it from <original copy> at the start.
//   a held bone with no record ("not known"): "write" refuses, the file stays byte for byte,
//   the write-over button shows what it removes;
//   the same bone recorded "edited by hand" (set in the file, as the draw pages do): refused;
//   the write-over button writes it, and the record becomes "by program" today;
//   "write" then writes it again with no write-over button (after the usual yes);
//   picking another bone hides the write-over button.
// Bones with something drawn by hand hanging on them are refused for that reason first, so the
// script takes the first held bone of the list that has none.
// Usage: node tmp/converter_protection_browser_check.mjs <port> <original copy name>
import crypto from "node:crypto";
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
const file_hash = () => crypto.createHash("sha256").update(fs.readFileSync(main_model_path)).digest("hex").slice(0, 16);
const file_document = () => JSON.parse(fs.readFileSync(main_model_path, "utf8")).document;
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
// What the next dialog answers: the usual yes of "write" over a bone made by program.
let is_accepting_dialogs = false;
const dialogs = [];
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 900 });
  page.on("console", (message) => { if (message.type() === "error") console.log(`  page error: ${message.text()}`); });
  page.on("dialog", async (dialog) => {
    dialogs.push(dialog.message());
    if (is_accepting_dialogs) await dialog.accept(); else await dialog.dismiss();
  });
  await page.goto(`http://localhost:${port}/pages/convert-bone-to-patches/`, { waitUntil: "domcontentloaded", timeout: 0 });
  await page.waitForFunction(() => /bones? done|of \d+/.test(document.getElementById("done_count")?.textContent ?? "") && document.querySelectorAll(".bone_list_row").length > 0, { timeout: 60000, polling: 200 });
  console.log(`  done count: ${await page.$eval("#done_count", (element) => element.textContent)}`);
  const message = () => page.$eval("#write_message", (element) => element.textContent);
  const over_button = () => page.$eval("#write_over_hand_edits_button", (element) => element.hidden ? null : element.textContent);
  const pick = async (name) => {
    await page.evaluate((bone_name) => [...document.querySelectorAll(".bone_list_row")].find((row) => row.textContent === bone_name).click(), name);
    await page.waitForFunction((bone_name) => document.getElementById("conversion_summary").textContent.startsWith(`${bone_name}:`), { timeout: 20000, polling: 100 }, name);
  };
  // Waits until the write ends: the write button is enabled again and the message changed.
  const press = async (selector) => {
    const message_before = await message();
    await page.click(selector);
    await page.waitForFunction((before) => !document.getElementById("write_button").disabled && document.getElementById("write_message").textContent !== before, { timeout: 30000, polling: 100 }, message_before);
    await sleep(300);
  };

  // The first held bone with nothing hanging on it.
  const held_names = await page.$$eval(".bone_list_row.is_done", (rows) => rows.map((row) => row.textContent));
  console.log(`  held bones: ${held_names.length}`);
  let bone_name = null;
  for (const name of held_names) {
    await pick(name);
    await press("#write_button");
    if (!(await message()).includes("hangs on it")) { bone_name = name; break; }
    console.log(`  ${name}: something hangs on it, next`);
  }
  if (bone_name === null) throw new Error("no held bone without hanging pieces");
  const original = file_document();
  const lines_of_bone = original.strokes.filter((stroke) => stroke.converted_from_reference_bone === bone_name).length;
  const patches_of_bone = original.patches.filter((patch) => patch.converted_from_reference_bone === bone_name).length;
  const hash_before = file_hash();

  // "not known".
  console.log(`  message: ${await message()}`);
  expect(`not known: ${bone_name} refused`, (await message()).includes("not written") && (await message()).includes("not known"), true);
  expect("not known: the file stays byte for byte", file_hash(), hash_before);
  expect("not known: no dialog", dialogs.length, 0);
  expect("not known: the write-over button says what it removes", await over_button(), `write over the hand edits: removes ${lines_of_bone} lines, ${patches_of_bone} patches of ${bone_name}`);
  const other_name = held_names.find((name) => name !== bone_name) ?? (await page.$$eval(".bone_list_row", (rows) => rows.map((row) => row.textContent))).find((name) => name !== bone_name);
  await pick(other_name);
  expect("picking another bone hides the write-over button", await over_button(), null);
  await pick(bone_name);
  expect("picking the bone back does not show it again", await over_button(), null);

  // "edited by hand" (in the file, as a draw page records it).
  const saved = JSON.parse(fs.readFileSync(main_model_path, "utf8"));
  saved.document.bone_making_by_name = { ...(saved.document.bone_making_by_name ?? {}), [bone_name]: { made: "edited by hand", changed_on: "2026-12-01" }, "Some other bone.l": { made: "edited by hand", changed_on: "2026-12-02" } };
  fs.writeFileSync(main_model_path, JSON.stringify(saved));
  const hash_by_hand = file_hash();
  await press("#write_button");
  console.log(`  message: ${await message()}`);
  expect(`edited by hand: ${bone_name} refused`, (await message()).includes("not written") && (await message()).includes("edited by hand, 2026-12-01"), true);
  expect("edited by hand: the file stays byte for byte", file_hash(), hash_by_hand);
  expect("edited by hand: the write-over button", await over_button(), `write over the hand edits: removes ${lines_of_bone} lines, ${patches_of_bone} patches of ${bone_name}`);

  // The write-over button writes; no dialog.
  await press("#write_over_hand_edits_button");
  console.log(`  message: ${await message()}`);
  const written = file_document();
  expect("write over: written", (await message()).includes(`wrote ${bone_name}`), true);
  expect("write over: no dialog", dialogs.length, 0);
  expect("write over: the record becomes by program today, the other entry kept", [written.bone_making_by_name[bone_name], written.bone_making_by_name["Some other bone.l"]], [{ made: "by program", changed_on: today }, { made: "edited by hand", changed_on: "2026-12-02" }]);
  expect("write over: the button is hidden", await over_button(), null);
  const lines_written = written.strokes.filter((stroke) => stroke.converted_from_reference_bone === bone_name).length;
  console.log(`  ${bone_name}: ${lines_of_bone} lines, ${patches_of_bone} patches before; ${lines_written} lines, ${written.patches.filter((patch) => patch.converted_from_reference_bone === bone_name).length} patches after`);

  // "write" again on the bone made by program: the usual yes, no write-over button.
  await pick(bone_name);
  is_accepting_dialogs = true;
  await press("#write_button");
  console.log(`  message: ${await message()}`);
  expect("by program: written by write", (await message()).includes(`wrote ${bone_name}`), true);
  expect("by program: one dialog, the usual question", dialogs.length === 1 && dialogs[0].includes("Replace it?"), true);
  expect("by program: no write-over button", await over_button(), null);
  expect("by program: the record", file_document().bone_making_by_name[bone_name], { made: "by program", changed_on: today });
} finally {
  await browser.close();
}
console.log(failures === 0 ? "ALL OK" : `${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
