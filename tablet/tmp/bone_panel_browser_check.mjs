// The main model page's bone panel in the browser (plan-which-bone-each-drawn-piece-belongs-to.md
// steps 2 and 3, tests 2 to 5). On the worktree's documents/skull-zanatomy.json, which must be a
// TEST COPY of the main model (the panel shows only on the main model file): the script rewrites
// it from <original copy> at the start.
//   test 2: an old file: every bone name reads "not known";
//   test 3: a femur line selected shows Femur.l; "select the whole bone" selects exactly the
//   lines named Femur.l in the file;
//   test 4: "set bone" alone (a femur line to Tibia.l) is unsaved, marks Femur.l and Tibia.l
//   "edited by hand" today, ctrl+z (no reload) takes both back, set again it saves and survives
//   a reload;
//   test 5: "no bone" on a femur line stays after its ends are taken off the bone and one is
//   welded back (an unflagged line is named again by that: the control) and after a reload;
//   test 9: on a fresh copy, a femur patch's lines set to Tibia.l (the patch follows) and one
//   line to no bone, saved: the counts equal the original's, and only the names, the flag and
//   the record changed.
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
async function wait_loaded(page) {
  await page.waitForFunction(() => typeof window.tablet_has_unsaved_edits === "function" && document.getElementById("save_status")?.textContent === "saved", { timeout: 60000, polling: 200 });
  await sleep(1000);
}
async function open_page(address) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 900 });
  page.on("console", (message) => { if (message.type() === "error") console.log(`  page error: ${message.text()}`); });
  page.on("dialog", async (dialog) => { console.log(`  dialog: ${dialog.message()}`); await dialog.dismiss(); });
  await page.goto(`http://localhost:${port}${address}`, { waitUntil: "domcontentloaded", timeout: 0 });
  await wait_loaded(page);
  return page;
}
// Waits for the autosave: nothing unsaved and the status "saved".
async function wait_saved(page) {
  await page.waitForFunction(() => !window.tablet_has_unsaved_edits() && document.getElementById("save_status")?.textContent === "saved", { timeout: 20000, polling: 200 });
  await sleep(300);
}
async function press_undo(page) {
  await page.keyboard.down("Control");
  await page.keyboard.press("z");
  await page.keyboard.up("Control");
  await sleep(300);
}
// Picks `name` in the bone panel's "set bone" list as a person does: focus, pick (the change
// event), then a frame.
async function set_bone(page, name) {
  await page.focus("#bone_name_panel select");
  await page.select("#bone_name_panel select", name);
  await page.evaluate(() => window.debug_render_now());
}
const file_document = () => JSON.parse(fs.readFileSync(main_model_path, "utf8")).document;
const file_stroke = (stroke_id) => file_document().strokes.find((stroke) => stroke.id === stroke_id);
const now = new Date();
const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
// Selects the line and waits for a frame, so the panel shows it.
async function select_line(page, stroke_id) {
  await page.evaluate((id) => { window.debug_select_stroke(id, null); window.debug_render_now(); }, stroke_id);
}
const panel_text = (page) => page.evaluate(() => window.debug_bone_name_panel_text());
const shown_panel_text = (page) => page.$eval("#bone_name_panel", (element) => element.hidden ? "" : `${element.firstElementChild.innerText} | list of ${element.querySelector("select").options.length}`);

try {
  const page = await open_page("/draw/?page=skull-draw");

  // Test 2.
  const bone_names = [...new Set(original.strokes.map((stroke) => stroke.converted_from_reference_bone).filter((name) => name !== undefined))];
  const not_known_count = await page.evaluate((names) => names.filter((name) => {
    const stroke = window.tablet_document.strokes.find((each) => each.converted_from_reference_bone === name);
    window.debug_select_stroke(stroke.id, null);
    return window.debug_bone_name_panel_text() === `bone name: ${name} (not known)`;
  }).length, bone_names);
  expect(`test 2: an old file, bone names that read "not known" (of ${bone_names.length})`, not_known_count, bone_names.length);

  // Test 3.
  const femur_ids = original.strokes.filter((stroke) => stroke.converted_from_reference_bone === "Femur.l").map((stroke) => stroke.id);
  await select_line(page, femur_ids[0]);
  expect(`test 3: femur line ${femur_ids[0]} selected, the panel`, await panel_text(page), "bone name: Femur.l (not known)");
  console.log(`  shown: ${JSON.stringify(await shown_panel_text(page))}`);
  const buttons = await page.$$("#bone_name_panel button");
  expect("test 3: one select-the-whole-bone button", await Promise.all(buttons.map((button) => button.evaluate((element) => element.textContent))), ["select the whole bone"]);
  await buttons[0].click();
  await page.evaluate(() => window.debug_render_now());
  const selected = await page.evaluate(() => window.debug_selected_stroke_ids());
  expect(`test 3: "select the whole bone" selects the ${femur_ids.length} lines named Femur.l in the file`, [...selected].sort((a, b) => a - b), [...femur_ids].sort((a, b) => a - b));
  const unnamed_id = original.strokes.find((stroke) => stroke.converted_from_reference_bone === undefined).id;
  await page.evaluate((id) => { window.debug_select_stroke(id, null); window.debug_render_now(); }, unnamed_id);
  expect(`test 3: line ${unnamed_id} with no name`, await panel_text(page), "no bone name");

  // Test 4: "set bone" alone, femur line -> Tibia.l.
  const line_id = femur_ids[0];
  const stroke_name = (stroke_id) => page.evaluate((id) => {
    const stroke = window.tablet_document.strokes.find((each) => each.id === id);
    return { name: stroke.converted_from_reference_bone ?? null, is_set_to_no_bone: stroke.is_set_to_no_bone ?? false };
  }, stroke_id);
  const record = () => page.evaluate(() => window.tablet_document.bone_making_by_name ?? null);
  const both_by_hand = { "Femur.l": { made: "edited by hand", changed_on: today }, "Tibia.l": { made: "edited by hand", changed_on: today } };
  await select_line(page, line_id);
  expect("test 4: nothing unsaved before", await page.evaluate(() => window.tablet_has_unsaved_edits()), false);
  await set_bone(page, "Tibia.l");
  expect(`test 4: line ${line_id} set to Tibia.l`, await stroke_name(line_id), { name: "Tibia.l", is_set_to_no_bone: false });
  expect("test 4: a name-only change is unsaved", await page.evaluate(() => window.tablet_has_unsaved_edits()), true);
  expect("test 4: the record, before undo: the losing and the gaining bone edited by hand", await record(), both_by_hand);
  expect("test 4: the panel", await panel_text(page), `bone name: Tibia.l (edited by hand, ${today})`);
  expect("test 4: the select gave the keys back", await page.evaluate(() => document.activeElement?.tagName), "BODY");
  await press_undo(page);
  expect("test 4: ctrl+z (no reload) gives the femur name back", await stroke_name(line_id), { name: "Femur.l", is_set_to_no_bone: false });
  expect("test 4: ctrl+z takes the record back", await record(), null);
  await select_line(page, line_id);
  await set_bone(page, "Tibia.l");
  await wait_saved(page);
  expect("test 4: saved file: the line", file_stroke(line_id).converted_from_reference_bone, "Tibia.l");
  expect("test 4: saved file: the record", file_document().bone_making_by_name, both_by_hand);
  await page.reload({ waitUntil: "domcontentloaded" });
  await wait_loaded(page);
  expect("test 4: after reload: the line", await stroke_name(line_id), { name: "Tibia.l", is_set_to_no_bone: false });
  expect("test 4: after reload: the record", await record(), both_by_hand);

  // Test 5: a line drawn with the line tool from a femur point (named Femur.l by the automatic
  // naming) set to "no bone"; then its start detached (the line off the bone: its far end is its
  // own) and welded back onto the femur point: the move that names an unnamed line. The same on
  // a second such line made unnamed without the flag (a control: it must be named again).
  // A point of the femur alone (line 354 is a tibia line now, and so are its ends).
  const names_at = (vertex) => new Set(original.strokes.filter((stroke) => stroke.id !== line_id && (stroke.p0_vertex === vertex || stroke.p3_vertex === vertex)).map((stroke) => stroke.converted_from_reference_bone));
  const line_354 = original.strokes.find((stroke) => stroke.id === line_id);
  const femur_point = original.strokes.filter((stroke) => stroke.converted_from_reference_bone === "Femur.l").map((stroke) => stroke.p0_vertex)
    .find((vertex) => vertex !== line_354.p0_vertex && vertex !== line_354.p3_vertex && names_at(vertex).size === 1);
  const draw_line_from_femur_point = async (offset_y) => {
    const id_before = await page.evaluate(() => Math.max(...window.tablet_document.strokes.map((stroke) => stroke.id)));
    await page.keyboard.press("Escape");
    await page.evaluate((vertex) => window.debug_select_vertices(vertex), femur_point);
    console.log(`  selection before the line tool: ${JSON.stringify(await page.evaluate(() => window.debug_selection_text()))}`);
    await page.click("#line_button");
    const box = await (await page.$("canvas")).boundingBox();
    const x = box.x + box.width / 2 + 150;
    const y = box.y + box.height / 2 + offset_y;
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let step = 1; step <= 6; step++) await page.mouse.move(x + step * 10, y + step * 4);
    await page.mouse.up();
    await sleep(300);
    const line = await page.evaluate(() => { const stroke = window.tablet_document.strokes[window.tablet_document.strokes.length - 1]; return { id: stroke.id, p0: stroke.p0_vertex, p3: stroke.p3_vertex }; });
    console.log(`  drawn: line ${line.id} (last id before ${id_before}) from vertex ${line.p0} to ${line.p3}`);
    return line;
  };
  const off_and_back_on = async (line) => {
    await page.evaluate((each) => {
      window.debug_select_stroke(each.id, null);
      window.debug_select_vertices(each.p0);
      document.getElementById("detach_end_button").click();
    }, line);
    const ends_after_detach = await page.evaluate((id) => { const each = window.tablet_document.strokes.find((stroke) => stroke.id === id); return [each.p0_vertex, each.p3_vertex]; }, line.id);
    await page.evaluate((each, new_p0) => {
      window.debug_select_vertices(new_p0, each.p0);
      // The merge button (W) welds a selected pair of points (it replaced weld and join).
      document.getElementById("merge_button").click();
    }, line, ends_after_detach[0]);
    const ends_after_weld = await page.evaluate((id) => { const each = window.tablet_document.strokes.find((stroke) => stroke.id === id); return [each.p0_vertex, each.p3_vertex]; }, line.id);
    console.log(`  line ${line.id}: ends ${line.p0} ${line.p3} -> detached ${ends_after_detach.join(" ")} -> welded back ${ends_after_weld.join(" ")}`);
    return ends_after_detach[0] !== line.p0 && ends_after_weld[0] === line.p0;
  };
  const no_bone_line = await draw_line_from_femur_point(0);
  const control_line = await draw_line_from_femur_point(80);
  expect("test 5: the drawn lines start on the femur point and are named Femur.l", [no_bone_line.p0, control_line.p0, (await stroke_name(no_bone_line.id)).name, (await stroke_name(control_line.id)).name], [femur_point, femur_point, "Femur.l", "Femur.l"]);
  {
    await select_line(page, no_bone_line.id);
    await set_bone(page, "no bone");
    expect(`test 5: line ${no_bone_line.id} set to no bone`, await stroke_name(no_bone_line.id), { name: null, is_set_to_no_bone: true });
    expect("test 5: the panel", await panel_text(page), "no bone name");
    expect("test 5: off the bone and back on", await off_and_back_on(no_bone_line), true);
    expect(`test 5: line ${no_bone_line.id} after the later edits`, await stroke_name(no_bone_line.id), { name: null, is_set_to_no_bone: true });
    await page.evaluate((id) => { delete window.tablet_document.strokes.find((each) => each.id === id).converted_from_reference_bone; }, control_line.id);
    expect("test 5 control: off the bone and back on", await off_and_back_on(control_line), true);
    expect(`test 5 control: line ${control_line.id} without the flag is named again`, await stroke_name(control_line.id), { name: "Femur.l", is_set_to_no_bone: false });
    await wait_saved(page);
    await page.reload({ waitUntil: "domcontentloaded" });
    await wait_loaded(page);
    expect(`test 5: line ${no_bone_line.id} after reload`, await stroke_name(no_bone_line.id), { name: null, is_set_to_no_bone: true });
  }
  await page.close();

  // Test 9 (and the patch rule of "set bone"): a fresh copy; the lines of one femur patch set to
  // Tibia.l (the patch follows them), one other femur line set to no bone; saved; compared with
  // the original by id: only those names, the flag and the record changed.
  fs.copyFileSync(original_path, main_model_path);
  const fresh = await open_page("/draw/?page=skull-draw");
  const femur_patch = original.patches.find((patch) => patch.converted_from_reference_bone === "Femur.l" && patch.strokes.every((stroke_id) => original.strokes.find((stroke) => stroke.id === stroke_id).converted_from_reference_bone === "Femur.l"));
  // One line at a time: the patch follows on the last one, when all its lines carry Tibia.l.
  for (const stroke_id of femur_patch.strokes) {
    await select_line(fresh, stroke_id);
    await set_bone(fresh, "Tibia.l");
  }
  const no_bone_id = femur_ids.find((stroke_id) => !femur_patch.strokes.includes(stroke_id));
  await select_line(fresh, no_bone_id);
  await set_bone(fresh, "no bone");
  expect(`test 9: patch ${femur_patch.id} follows its lines to Tibia.l`, await fresh.evaluate((id) => window.tablet_document.patches.find((patch) => patch.id === id).converted_from_reference_bone, femur_patch.id), "Tibia.l");
  await wait_saved(fresh);
  await fresh.close();
  const saved = file_document();
  for (const kind of ["strokes", "patches", "vertices", "vertex_pins", "vertex_surface_pins", "smooth_knots"]) expect(`test 9: ${kind} count`, saved[kind].length, original[kind].length);
  const changed_fields = new Set();
  for (const kind of ["strokes", "patches", "vertices"]) {
    const original_by_id = new Map(original[kind].map((item) => [item.id, item]));
    for (const item of saved[kind]) {
      const before = original_by_id.get(item.id);
      if (before === undefined) { changed_fields.add(`${kind}: new id ${item.id}`); continue; }
      for (const key of new Set([...Object.keys(before), ...Object.keys(item)])) {
        if (JSON.stringify(before[key]) !== JSON.stringify(item[key])) changed_fields.add(`${kind}.${key}`);
      }
    }
  }
  for (const key of new Set([...Object.keys(original), ...Object.keys(saved)])) {
    if (["strokes", "patches", "vertices"].includes(key)) continue;
    if (JSON.stringify(original[key]) !== JSON.stringify(saved[key])) changed_fields.add(`document.${key}`);
  }
  expect("test 9: the fields that changed", [...changed_fields].sort(), ["document.bone_making_by_name", "patches.converted_from_reference_bone", "strokes.converted_from_reference_bone", "strokes.is_set_to_no_bone"]);
  expect("test 9: the saved record", saved.bone_making_by_name, both_by_hand);
} finally {
  await browser.close();
}
console.log(failures === 0 ? "ALL OK" : `${failures} FAILED`);
