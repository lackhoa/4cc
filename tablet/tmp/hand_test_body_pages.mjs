// Hand test of the pages fit-body-to-figure-drawing and try-body-fit in a real browser
// (puppeteer, real mouse drags, the saves really POSTed) against a running dev server of this
// checkout, at a normal window height (1500 x 950). Prints one "ok"/"FAIL" line per check and
// writes pictures. It changes fit-landmarks/figure-drawing-body.json and the template document;
// it puts both back byte for byte at the end (also when a check fails).
// Only with an untracked test template (default tmp-body-landmarks-with-points), never the main model.
// Usage (from tablet/):
//   node tmp/hand_test_body_pages.mjs <port> <picture directory> [<template>]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const [port, picture_directory, template_name = "tmp-body-landmarks-with-points"] = process.argv.slice(2);
if (picture_directory === undefined) throw new Error("usage: node tmp/hand_test_body_pages.mjs <port> <picture directory> [<template>]");
if (template_name === "skull-zanatomy") throw new Error("refusing to move points of the main model");
const tablet_directory = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const marks_path = path.join(tablet_directory, "fit-landmarks", "figure-drawing-body.json");
const template_path = path.join(tablet_directory, "documents", `${template_name}.json`);
const marks_bytes_before = fs.readFileSync(marks_path);
const template_bytes_before = fs.readFileSync(template_path);
fs.mkdirSync(picture_directory, { recursive: true });

const puppeteer_module_path = "C:/Users/vodan/AppData/Roaming/npm/node_modules/@mermaid-js/mermaid-cli/node_modules/puppeteer/lib/puppeteer/puppeteer.js";
const { default: puppeteer } = await import(pathToFileURL(puppeteer_module_path).href);

let failures = 0;
function check(is_true, message) {
  console.log(`${is_true ? "ok  " : "FAIL"} ${message}`);
  if (!is_true) failures += 1;
}

// Every path whose value differs between `a` and `b`, as "a.b.c" texts.
function differing_paths(a, b, at = "") {
  if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) return Object.is(a, b) ? [] : [at];
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].flatMap((key) => differing_paths(a[key], b[key], at === "" ? key : `${at}.${key}`));
}

const read_marks = () => JSON.parse(fs.readFileSync(marks_path, "utf8"));
const read_template = () => JSON.parse(fs.readFileSync(template_path, "utf8"));
const body_mark_named = (file, name) => file.body_marks.find((mark) => mark.name === name);
const vertex_named = (file, name) => file.document.vertices.find((vertex) => vertex.name === name);
const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

// The drawing's regions, as pages/fit-body-to-figure-drawing/main.ts has them.
const FRONT_REGION = { left: 1150, top: 60, width: 650, height: 1590 };
const SIDE_REGION = { left: 1900, top: 60, width: 479, height: 1590 };
// The model pane's fitted view (model_points_pane.ts).
const MODEL_FITTED_CENTRE = { x: 0, y: -0.72, z: 0.11 };
const MODEL_FITTED_HEIGHT = 1.9;

const browser = await puppeteer.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: "new", args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1500, height: 950, deviceScaleFactor: 1 });
  const console_errors = [];
  page.on("console", (message) => { if (message.type() === "error") console_errors.push(message.text()); });
  page.on("pageerror", (error) => console_errors.push(String(error)));
  // Every text drawn on a 2D canvas, with the id of the canvas or of the nearest element above
  // it that has one, so a check can say which names a view drew. Cleared by the checks before
  // the redraw they look at.
  await page.evaluateOnNewDocument(() => {
    window.drawn_texts = [];
    const fill_text = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, ...rest) {
      window.drawn_texts.push({ view: this.canvas.closest("[id]")?.id ?? "?", text: String(text) });
      return fill_text.call(this, text, ...rest);
    };
  });
  const clear_drawn_texts = () => page.evaluate(() => { window.drawn_texts = []; });
  // The distinct texts drawn in a view since the last clear.
  const texts_drawn_in = (view_id) => page.evaluate((view_id) => [...new Set(window.drawn_texts.filter((entry) => entry.view === view_id).map((entry) => entry.text))], view_id);
  const marks_url = `http://localhost:${port}/pages/fit-body-to-figure-drawing/?template=${template_name}`;

  async function open_marks_page() {
    await page.goto(marks_url, { waitUntil: "networkidle0" });
    await page.waitForFunction(() => !document.getElementById("fit_status").textContent.includes("loading") && document.querySelectorAll("#mark_table tbody tr").length > 0, { timeout: 20000 });
    await page.waitForFunction(() => document.getElementById("fit_status").textContent.includes("model"), { timeout: 20000 }).catch(() => {});
    await wait(500);
  }

  // The page point (viewport CSS pixels) of a drawing pixel in a plate view, fitted.
  async function page_point_of_image_pixel(view_id, region, image_pixel) {
    const rectangle = await page.$eval(`#${view_id}`, (element) => { const r = element.getBoundingClientRect(); return { left: r.left, top: r.top, width: element.clientWidth, height: element.clientHeight }; });
    const scale = Math.min(rectangle.width / region.width, rectangle.height / region.height);
    const origin_x = region.left - (rectangle.width / scale - region.width) / 2;
    const origin_y = region.top - (rectangle.height / scale - region.height) / 2;
    return { x: rectangle.left + (image_pixel.x - origin_x) * scale, y: rectangle.top + (image_pixel.y - origin_y) * scale };
  }

  // The page point of a model point in the model pane's straight view ("front" or "side", as
  // its Front and Side buttons set it: orthographic, MODEL_FITTED_HEIGHT over the pane's
  // height). Front: screen right is +x; side (from the figure's left): screen right is -z.
  async function page_point_of_model_point(view, position) {
    return await page.$eval("#model_view", (element, view, position, centre, height_world) => {
      const r = element.getBoundingClientRect();
      const world_units_per_pixel = height_world / element.clientHeight;
      const y = r.top + element.clientHeight / 2 - (position.y - centre.y) / world_units_per_pixel;
      if (view === "front") return { x: r.left + element.clientWidth / 2 + (position.x - centre.x) / world_units_per_pixel, y };
      return { x: r.left + element.clientWidth / 2 - (position.z - centre.z) / world_units_per_pixel, y };
    }, view, position, MODEL_FITTED_CENTRE, MODEL_FITTED_HEIGHT);
  }
  const model_pane_picture = async () => (await (await page.$("#model_view")).screenshot({ encoding: "base64" }));

  async function drag(from, to, { steps = 12, before_release = null } = {}) {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps });
    if (before_release !== null) await before_release();
    await page.mouse.up();
  }

  const marks_save = () => page.waitForResponse((response) => response.url().includes("/api/fit-landmarks/") && response.request().method() === "POST", { timeout: 10000 });
  const model_save = () => page.waitForResponse((response) => response.url().includes("/api/document-named-vertex") && response.request().method() === "POST", { timeout: 10000 });
  const selected_name = () => page.$eval("#selected_mark_name", (element) => element.textContent);
  const table_row = (name) => page.$$eval("#mark_table tbody tr", (rows, name) => {
    const row = rows.find((r) => r.cells[0].textContent === name);
    return row === undefined ? null : [...row.cells].map((cell) => cell.querySelector("select")?.value ?? cell.textContent);
  }, name);

  // ---- the marks page at 1500 x 950
  await open_marks_page();
  const layout = await page.evaluate(() => ({
    scroll_height: document.documentElement.scrollHeight,
    views: ["figure_front_view", "figure_side_view", "model_view"].map((id) => { const r = document.getElementById(id).getBoundingClientRect(); return `${id} ${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`; }),
    warning_frame: [...document.body.querySelectorAll("*")].filter((element) => getComputedStyle(element).position === "fixed").map((element) => `${element.tagName} ${element.className} ${element.textContent.slice(0, 40)}`),
  }));
  console.log(`layout: ${layout.views.join("; ")}; page height ${layout.scroll_height}`);
  console.log(`fixed elements (the red line's candidates): ${JSON.stringify(layout.warning_frame)}`);
  const status_at_load = await page.$eval("#fit_status", (element) => element.textContent);
  console.log(`status at load: ${status_at_load}`);
  await page.screenshot({ path: path.join(picture_directory, "figure-marks.model-points.page.png") });

  // 1. a body mark dragged in the front view (knee, the picture's right mark)
  let marks_before = read_marks();
  let knee = body_mark_named(marks_before, "knee");
  let from = await page_point_of_image_pixel("figure_front_view", FRONT_REGION, { x: marks_before.frame_marks.front_midline_column_pixels + knee.front_half_width_pixels, y: knee.row_pixels });
  let saved = marks_save();
  await drag(from, { x: from.x + 6, y: from.y + 8 });
  check((await saved).ok(), "front drag of knee: save POST answered ok");
  await wait(300);
  check((await selected_name()) === "knee", `front drag selected ${await selected_name()}`);
  let marks_after = read_marks();
  let paths = differing_paths(marks_before, marks_after);
  check(paths.length >= 1 && paths.every((p) => /^body_marks\.\d+\.(front_half_width_pixels|row_pixels)$/.test(p)) && paths.every((p) => marks_before.body_marks[Number(p.split(".")[1])].name === "knee"), `front drag changed only knee's ${paths.join(", ")}: half width ${knee.front_half_width_pixels} -> ${body_mark_named(marks_after, "knee").front_half_width_pixels}, row ${knee.row_pixels} -> ${body_mark_named(marks_after, "knee").row_pixels}`);
  const marks_after_front_drag = marks_after;

  // 2. the same mark dragged in the side view
  knee = body_mark_named(marks_after, "knee");
  const side_row_offset = marks_after.frame_marks.side_chin_row_pixels - marks_after.frame_marks.front_chin_row_pixels;
  from = await page_point_of_image_pixel("figure_side_view", SIDE_REGION, { x: knee.side_column_pixels, y: knee.row_pixels + side_row_offset });
  saved = marks_save();
  await drag(from, { x: from.x - 7, y: from.y - 3 });
  check((await saved).ok(), "side drag of knee: save POST answered ok");
  await wait(300);
  const marks_after_side_drag = read_marks();
  paths = differing_paths(marks_after_front_drag, marks_after_side_drag);
  check(paths.length >= 1 && paths.every((p) => /^body_marks\.\d+\.(side_column_pixels|row_pixels)$/.test(p)), `side drag changed ${paths.join(", ")}: side column ${knee.side_column_pixels} -> ${body_mark_named(marks_after_side_drag, "knee").side_column_pixels}`);

  // 3. undo the side drag: the file is as after the front drag
  saved = marks_save();
  await page.click("#undo_mark_edit_button");
  check((await saved).ok(), "undo: save POST answered ok");
  await wait(300);
  check(differing_paths(marks_after_front_drag, read_marks()).length === 0, "undo put the file back to how it was after the front drag");

  // 4. reload: the front drag's change comes back
  await open_marks_page();
  const knee_row = await table_row("knee");
  const knee_saved = body_mark_named(marks_after_front_drag, "knee");
  check(knee_row !== null && knee_row[1] === String(knee_saved.front_half_width_pixels) && knee_row[2] === String(knee_saved.row_pixels), `after reload the table has knee ${JSON.stringify(knee_row?.slice(0, 4))}`);
  check(await page.$eval("#undo_mark_edit_button", (button) => button.disabled), "after reload undo is disabled (nothing to undo)");

  // 5. "read from" choice. The knee selected (a click on its table row), so its name is drawn
  // next to its mark in each view that draws the mark: "side only" draws it in the side view
  // only, "front only" in the front view only; the pixel numbers stay as they are.
  await page.$$eval("#mark_table tbody tr", (rows) => rows.find((r) => r.cells[0].textContent === "knee").cells[0].click());
  await wait(300);
  check((await selected_name()) === "knee", `a click on the knee's table row selected ${await selected_name()}`);
  // The texts each drawing view draws now: a click on the knee's table row (it is selected
  // already) redraws everything, the texts are taken from that draw alone.
  // NOTE: an edit redraws once before it changes the file (remember_for_undo): texts taken
  // across an edit mix the old state and the new.
  const texts_of_a_fresh_draw = async () => {
    await clear_drawn_texts();
    await page.$$eval("#mark_table tbody tr", (rows) => rows.find((r) => r.cells[0].textContent === "knee").cells[0].click());
    await wait(300);
    return { front: await texts_drawn_in("figure_front_view"), side: await texts_drawn_in("figure_side_view") };
  };
  const choose_read_from = async (read_from) => {
    const save_answer = marks_save();
    await page.$$eval("#mark_table tbody tr", (rows, read_from) => {
      const select = rows.find((r) => r.cells[0].textContent === "knee").querySelector("select");
      select.value = read_from;
      select.dispatchEvent(new Event("change"));
    }, read_from);
    check((await save_answer).ok(), `read from "${read_from}": save POST answered ok`);
    await wait(300);
  };
  const marks_before_read_from = read_marks();
  await choose_read_from("side only");
  const knee_read_from = body_mark_named(read_marks(), "knee");
  check(knee_read_from.read_from_front === false && knee_read_from.read_from_side === true, `read from "side only": file has front ${knee_read_from.read_from_front}, side ${knee_read_from.read_from_side}`);
  let { front: front_texts, side: side_texts } = await texts_of_a_fresh_draw();
  check(!front_texts.includes("knee") && side_texts.includes("knee"), `"side only" knee: front view drew ${JSON.stringify(front_texts)}, side view drew ${JSON.stringify(side_texts)}`);
  // Only the selected landmark's name is drawn (and the midline handle's word).
  check(side_texts.every((text) => text === "knee" || text === "midline") && front_texts.every((text) => text === "knee" || text === "midline"), "only the selected landmark's name is drawn in the two views");
  check((await table_row("knee"))[1] === "from the man", `"side only" knee's half width cell says "${(await table_row("knee"))[1]}"`);
  await page.screenshot({ path: path.join(picture_directory, "figure-marks.model-points.read-from-side-only.png") });
  await choose_read_from("front only");
  ({ front: front_texts, side: side_texts } = await texts_of_a_fresh_draw());
  check(front_texts.includes("knee") && !side_texts.includes("knee"), `"front only" knee: front view drew ${JSON.stringify(front_texts)}, side view drew ${JSON.stringify(side_texts)}`);
  check((await table_row("knee"))[3] === "from the man", `"front only" knee's side column cell says "${(await table_row("knee"))[3]}"`);
  await page.screenshot({ path: path.join(picture_directory, "figure-marks.model-points.read-from-front-only.png") });
  await choose_read_from("both views");
  ({ front: front_texts, side: side_texts } = await texts_of_a_fresh_draw());
  check(front_texts.includes("knee") && side_texts.includes("knee"), `"both views" knee: front view drew ${JSON.stringify(front_texts)}, side view drew ${JSON.stringify(side_texts)}`);
  paths = differing_paths(marks_before_read_from, read_marks());
  check(paths.length === 0, `"side only", "front only", then "both views": the file is as before (${paths.join(", ")})`);
  check(!(await page.$("#landmark_names_visible")), "the marks page has no names checkbox");

  // 5b. remove the knee, add it back, undo both
  const marks_before_remove = read_marks();
  saved = marks_save();
  await page.click("#remove_mark_button");
  check((await saved).ok(), "remove: save POST answered ok");
  await wait(300);
  paths = differing_paths(marks_before_remove, read_marks());
  check(paths.length === 1 && /^body_marks\.\d+\.is_removed$/.test(paths[0]) && body_mark_named(read_marks(), "knee").is_removed === true, `remove changed ${paths.join(", ")}`);
  ({ front: front_texts, side: side_texts } = await texts_of_a_fresh_draw());
  check(!front_texts.includes("knee") && !side_texts.includes("knee"), `removed knee: front view drew ${JSON.stringify(front_texts)}, side view drew ${JSON.stringify(side_texts)}`);
  const knee_row_classes = await page.$$eval("#mark_table tbody tr", (rows) => rows.find((r) => r.cells[0].textContent === "knee").className);
  check(knee_row_classes.includes("removed") && (await table_row("knee"))[1] === "removed", `removed knee's row: class "${knee_row_classes}", cells ${JSON.stringify(await table_row("knee"))}`);
  check(await page.$eval("#remove_mark_button", (button) => button.disabled), "remove is disabled while the selected mark is removed");
  await page.screenshot({ path: path.join(picture_directory, "figure-marks.knee-removed.png") });
  saved = marks_save();
  await page.$$eval("#mark_table tbody tr", (rows) => rows.find((r) => r.cells[0].textContent === "knee").querySelector(".add_back_button").click());
  check((await saved).ok(), "add back: save POST answered ok");
  await wait(300);
  const knee_added_back = body_mark_named(read_marks(), "knee");
  check(knee_added_back.is_removed === undefined && (await table_row("knee"))[1] === String(knee_added_back.front_half_width_pixels), `added back knee: is_removed ${knee_added_back.is_removed}, half width ${knee_added_back.front_half_width_pixels}, row ${knee_added_back.row_pixels}, side column ${knee_added_back.side_column_pixels}`);
  await page.screenshot({ path: path.join(picture_directory, "figure-marks.knee-added-back.png") });
  saved = marks_save();
  await page.click("#undo_mark_edit_button");
  await saved;
  await wait(300);
  check(body_mark_named(read_marks(), "knee").is_removed === true, "undo of add back: the knee is removed again");
  saved = marks_save();
  await page.click("#undo_mark_edit_button");
  await saved;
  await wait(300);
  check(differing_paths(marks_before_remove, read_marks()).length === 0, "undo of remove: the file is as before the remove");

  // 6. reset, then undo the reset
  const marks_before_reset = read_marks();
  saved = marks_save();
  await page.click("#reset_marks_button");
  check((await saved).ok(), "reset: save POST answered ok");
  await wait(300);
  paths = differing_paths(marks_before_reset, read_marks());
  check(paths.length > 0, `reset changed ${paths.length} values (${paths.slice(0, 4).join(", ")}…)`);
  saved = marks_save();
  await page.click("#undo_mark_edit_button");
  await saved;
  await wait(300);
  check(differing_paths(marks_before_reset, read_marks()).length === 0, "undo of reset put the file back");

  // 7. a frame mark (front chin bottom) dragged down
  marks_before = read_marks();
  from = await page_point_of_image_pixel("figure_front_view", FRONT_REGION, { x: marks_before.frame_marks.front_midline_column_pixels, y: marks_before.frame_marks.front_chin_row_pixels });
  saved = marks_save();
  await drag(from, { x: from.x, y: from.y + 5 });
  await saved;
  await wait(300);
  paths = differing_paths(marks_before, read_marks());
  check(await selected_name() === "front chin bottom" && paths.length === 1 && paths[0] === "frame_marks.front_chin_row_pixels", `frame mark drag (selected ${await selected_name()}): changed ${paths.join(", ")} ${marks_before.frame_marks.front_chin_row_pixels} -> ${read_marks().frame_marks.front_chin_row_pixels}`);

  // 8. the midline handle (top edge of the front view, MIDLINE_HANDLE_CENTER_Y_PIXELS = 12)
  marks_before = read_marks();
  const midline_at_top = await page_point_of_image_pixel("figure_front_view", FRONT_REGION, { x: marks_before.frame_marks.front_midline_column_pixels, y: 0 });
  const front_view_top = await page.$eval("#figure_front_view", (element) => element.getBoundingClientRect().top);
  from = { x: midline_at_top.x, y: front_view_top + 12 };
  saved = marks_save();
  await drag(from, { x: from.x + 4, y: from.y });
  await saved;
  await wait(300);
  paths = differing_paths(marks_before, read_marks());
  check(paths.length === 1 && paths[0] === "frame_marks.front_midline_column_pixels", `midline handle drag: changed ${paths.join(", ")} ${marks_before.frame_marks.front_midline_column_pixels} -> ${read_marks().frame_marks.front_midline_column_pixels}`);

  // 9. the model pane. A drag that starts on a point not selected turns the model and moves
  // no point; a tap selects the knee; the knee dragged in the front view, then in the side
  // view; a picture mid-drag.
  let template_before = read_template();
  let knee_vertex = vertex_named(template_before, "knee");
  await page.click("#model_front_button");
  await wait(300);
  await page.screenshot({ path: path.join(picture_directory, "figure-marks.model-points.front.png") });
  // The selection is the drawing's too (the knee was selected by the drags above): select
  // the navel first, by a tap on it, so the knee is not selected.
  const navel_point_in_front_view = await page_point_of_model_point("front", vertex_named(template_before, "navel_height").position);
  await page.mouse.click(navel_point_in_front_view.x, navel_point_in_front_view.y);
  await wait(300);
  check((await selected_name()) === "navel_height", `a tap on the model's navel_height selected the drawing's ${await selected_name()}`);
  // NOTE: a picture of the pane scrolls it into view: page points are taken after it.
  const pane_before_turn = await model_pane_picture();
  from = await page_point_of_model_point("front", knee_vertex.position);
  console.log(`model knee in the front view at ${JSON.stringify(from)}`);
  await drag(from, { x: from.x + 60, y: from.y + 10 });
  await wait(500);
  check((await model_pane_picture()) !== pane_before_turn, "a drag from the knee while it is not selected turned the model: the pane's picture changed");
  check(differing_paths(template_before, read_template()).length === 0, "that drag moved no point: the template is unchanged");
  await page.screenshot({ path: path.join(picture_directory, "figure-marks.model-points.turned.png") });
  await page.click("#model_side_button");
  await wait(300);
  await page.screenshot({ path: path.join(picture_directory, "figure-marks.model-points.side.png") });
  await page.click("#model_front_button");
  await wait(300);
  check((await model_pane_picture()) === pane_before_turn, "Front puts the camera back: the pane's picture is as before the turn");
  from = await page_point_of_model_point("front", knee_vertex.position);
  await page.mouse.click(from.x, from.y);
  await wait(300);
  check((await selected_name()) === "knee", `a tap on the model's knee selected the drawing's ${await selected_name()}`);
  saved = model_save();
  await drag(from, { x: from.x + 5, y: from.y + 6 }, { before_release: () => page.screenshot({ path: path.join(picture_directory, "figure-marks.model-points.dragging-knee.png") }) });
  let answer = await saved;
  check(answer.ok(), `model front drag: POST answered ${answer.status()} ${await answer.text()}`);
  await wait(300);
  let template_after = read_template();
  paths = differing_paths(template_before, template_after);
  const knee_vertex_index = template_before.document.vertices.findIndex((vertex) => vertex.name === "knee");
  check(paths.length >= 1 && paths.every((p) => p.startsWith(`document.vertices.${knee_vertex_index}.position.`)) && !paths.some((p) => p.endsWith(".z")), `model front drag changed only knee's ${paths.join(", ")}; now ${JSON.stringify(vertex_named(template_after, "knee").position)}`);
  check((await selected_name()) === "knee", `after the model drag the drawing's ${await selected_name()} is still selected`);
  await page.screenshot({ path: path.join(picture_directory, "figure-marks.model-points.knee-moved.png") });
  const template_after_front = template_after;

  knee_vertex = vertex_named(template_after, "knee");
  await page.click("#model_side_button");
  await wait(300);
  from = await page_point_of_model_point("side", knee_vertex.position);
  console.log(`model knee in the side view at ${JSON.stringify(from)}`);
  saved = model_save();
  await drag(from, { x: from.x + 6, y: from.y });
  answer = await saved;
  check(answer.ok(), `model side drag: POST answered ${answer.status()}`);
  await wait(300);
  paths = differing_paths(template_after_front, read_template());
  check(paths.length >= 1 && paths.every((p) => p === `document.vertices.${knee_vertex_index}.position.z`), `model side drag changed only knee's ${paths.join(", ")}: z ${knee_vertex.position.z} -> ${vertex_named(read_template(), "knee").position.z} (screen right is the back: z goes down)`);
  await page.screenshot({ path: path.join(picture_directory, "figure-marks.model-points.knee-moved-in-side-view.png") });
  saved = model_save();
  await page.click("#undo_mark_edit_button");
  await saved;
  await wait(300);
  check(differing_paths(template_after_front, read_template()).length === 0, "undo of the model side drag put the point back");
  // A midline model point dragged sideways in the front view keeps x = 0.
  await page.click("#model_front_button");
  await wait(300);
  const navel = vertex_named(read_template(), "navel_height");
  from = await page_point_of_model_point("front", navel.position);
  await page.mouse.click(from.x, from.y);
  await wait(300);
  check((await selected_name()) === "navel_height", `a tap on the model's navel_height selected the drawing's ${await selected_name()}`);
  saved = model_save();
  await drag(from, { x: from.x + 15, y: from.y + 4 });
  await saved;
  await wait(300);
  check(vertex_named(read_template(), "navel_height").position.x === 0, `midline model point navel_height dragged sideways: x stays ${vertex_named(read_template(), "navel_height").position.x}`);
  saved = model_save();
  await page.click("#undo_mark_edit_button");
  await saved;
  await wait(300);
  saved = model_save();
  await page.click("#undo_mark_edit_button");
  await saved;
  await wait(300);
  check(differing_paths(template_before, read_template()).length === 0, "undoing the model moves put the template's points back as they were");
  // The undo stack holds marks steps under the model steps: undo them all.

  // 10. "show how the marks were turned": it plays, the turned marks stay, it saves nothing;
  // pressing it again hides them; a mark drag ends the display.
  const turned_marks_state = () => page.$eval("#turned_marks_button", (button) => button.dataset.state);
  const view_picture = async (view_id) => (await (await page.$(`#${view_id}`)).screenshot({ encoding: "base64" }));
  check((await page.$("#turned_marks_button")) !== null, `the marks page has the button "${await page.$eval("#turned_marks_button", (button) => button.textContent)}"`);
  const front_picture_before_turned = await view_picture("figure_front_view");
  let marks_posts_while_turned = 0;
  const count_marks_posts = (request) => {
    if (request.url().includes("/api/fit-landmarks/") && request.method() === "POST") marks_posts_while_turned += 1;
  };
  page.on("request", count_marks_posts);
  // NOTE: the file's bytes right around the press: the checks above rewrote it legitimately.
  const marks_bytes_before_turned = fs.readFileSync(marks_path);
  const pressed_at = Date.now();
  await page.click("#turned_marks_button");
  await wait(300);
  check((await turned_marks_state()) === "turning", `after the press the button's state is "${await turned_marks_state()}", text "${await page.$eval("#turned_marks_button", (button) => button.textContent)}"`);
  await wait(900);
  await page.screenshot({ path: path.join(picture_directory, "figure-marks.turning-midway.page.png") });
  await page.waitForFunction(() => document.getElementById("turned_marks_button").dataset.state === "turned", { timeout: 10000 });
  console.log(`the turn played for about ${Date.now() - pressed_at} ms (from the press to the state "turned")`);
  await wait(500);
  check((await turned_marks_state()) === "turned", "the turned marks stay shown after the animation");
  check(fs.readFileSync(marks_path).equals(marks_bytes_before_turned) && marks_posts_while_turned === 0, `the marks file is byte for byte as before the press; ${marks_posts_while_turned} marks saves while shown`);
  const status_while_turned = await page.$eval("#fit_status", (element) => element.textContent);
  console.log(`status while the turned marks are shown: ${status_while_turned}`);
  const front_picture_turned = await view_picture("figure_front_view");
  check(front_picture_turned !== front_picture_before_turned, "the front view's picture changed with the turned marks");
  await (await page.$("#figure_front_view")).screenshot({ path: path.join(picture_directory, "figure-marks.turned.front.png") });
  await (await page.$("#figure_side_view")).screenshot({ path: path.join(picture_directory, "figure-marks.turned.side.png") });
  await page.screenshot({ path: path.join(picture_directory, "figure-marks.turned.page.png") });
  // pressed again: hidden
  await page.click("#turned_marks_button");
  await wait(300);
  check((await turned_marks_state()) === "off", `pressed again: state "${await turned_marks_state()}"`);
  check((await view_picture("figure_front_view")) === front_picture_before_turned, "pressed again: the front view's picture is as before the first press");
  page.off("request", count_marks_posts);
  check(fs.readFileSync(marks_path).equals(marks_bytes_before_turned), "after hiding the turned marks the marks file is still byte for byte as before");
  // shown again, then a mark dragged (the knee in the front view): the display ends
  await page.click("#turned_marks_button");
  await page.waitForFunction(() => document.getElementById("turned_marks_button").dataset.state === "turned", { timeout: 10000 });
  marks_before = read_marks();
  knee = body_mark_named(marks_before, "knee");
  from = await page_point_of_image_pixel("figure_front_view", FRONT_REGION, { x: marks_before.frame_marks.front_midline_column_pixels + knee.front_half_width_pixels, y: knee.row_pixels });
  saved = marks_save();
  await drag(from, { x: from.x + 4, y: from.y + 4 });
  check((await saved).ok(), "a knee drag while the turned marks are shown: save POST answered ok");
  await wait(300);
  check((await turned_marks_state()) === "off", `the mark drag ended the display: state "${await turned_marks_state()}", text "${await page.$eval("#turned_marks_button", (button) => button.textContent)}"`);
  await (await page.$("#figure_front_view")).screenshot({ path: path.join(picture_directory, "figure-marks.turned-then-knee-dragged.front.png") });

  console.log(`status after the marks page: ${await page.$eval("#fit_status", (element) => element.textContent)}`);
  check(console_errors.length === 0, `no console errors on the marks page ${JSON.stringify(console_errors)}`);
  console_errors.length = 0;

  // ---- the two head pages: no names checkbox; with nothing selected no landmark name is drawn
  const fit_landmarks_directory = path.join(tablet_directory, "fit-landmarks");
  const all_landmark_names = new Set(fs.readdirSync(fit_landmarks_directory).filter((file_name) => file_name.endsWith(".json")).flatMap((file_name) => {
    const file = JSON.parse(fs.readFileSync(path.join(fit_landmarks_directory, file_name), "utf8"));
    return [...(file.landmarks ?? []), ...(file.body_marks ?? [])].map((landmark) => landmark.name);
  }));
  for (const head_page of ["fit-head-to-loomis-girl", "fit-head-to-native-head"]) {
    await page.goto(`http://localhost:${port}/pages/${head_page}/`, { waitUntil: "networkidle0" });
    await wait(2000);
    const names_drawn = await page.evaluate(() => [...new Set(window.drawn_texts.map((entry) => `${entry.view}: ${entry.text}`))]);
    const landmark_names_drawn = names_drawn.filter((entry) => all_landmark_names.has(entry.slice(entry.indexOf(": ") + 2)));
    check(!(await page.$("#landmark_names_visible")), `${head_page} has no names checkbox`);
    check(landmark_names_drawn.length === 0, `${head_page} with nothing selected drew no landmark name (${names_drawn.length} distinct texts: ${JSON.stringify(names_drawn.slice(0, 8))})`);
    await page.screenshot({ path: path.join(picture_directory, `${head_page}.no-names.png`) });
    check(console_errors.length === 0, `no console errors on ${head_page} ${JSON.stringify(console_errors)}`);
    console_errors.length = 0;
  }

  // ---- the trial page, after a mark changed (the marks file still has the test's edits)
  fs.writeFileSync(marks_path, marks_bytes_before);
  await page.setViewport({ width: 1400, height: 950, deviceScaleFactor: 1 });
  await page.goto(`http://localhost:${port}/pages/try-body-fit/?template=${template_name}`, { waitUntil: "networkidle0" });
  await page.waitForFunction(() => document.getElementById("numbers_text").textContent.length > 0, { timeout: 30000 });
  await wait(500);
  // The numbers: the lines and the limb-bone table (a knee move changes the femur and tibia rows).
  const numbers_text = () => page.evaluate(() => document.getElementById("numbers_text").textContent + " | " + document.getElementById("limb_bone_table").textContent);
  const numbers_at_load = await numbers_text();
  // NOTE: a screenshot of the view, not canvas.toDataURL(): a WebGL canvas without
  // preserveDrawingBuffer reads back blank once presented, so every toDataURL is alike.
  const canvas_hash = async () => (await (await page.$("#body_box")).screenshot({ encoding: "base64" }));
  const picture_at_load = await canvas_hash();
  // a mark changed on disk (knee row + 30), then "fit again"
  const moved_marks = read_marks();
  body_mark_named(moved_marks, "knee").row_pixels += 30;
  fs.writeFileSync(marks_path, JSON.stringify(moved_marks, null, 1));
  await page.click("#fit_again_button");
  await page.waitForFunction(() => document.getElementById("fit_status").textContent !== "fitting…", { timeout: 20000 });
  await wait(1000);
  const numbers_after_fit_again = await numbers_text();
  const picture_after_fit_again = await canvas_hash();
  check(picture_after_fit_again !== picture_at_load, "fit again after the knee mark moved 30 rows: the picture changed");
  check(numbers_after_fit_again !== numbers_at_load, "fit again after the knee mark moved 30 rows: the numbers changed");
  await page.screenshot({ path: path.join(picture_directory, "try-body-fit.knee-moved-fit-again.png") });
  fs.writeFileSync(marks_path, marks_bytes_before);
  await page.click("#fit_again_button");
  await page.waitForFunction(() => document.getElementById("fit_status").textContent !== "fitting…", { timeout: 20000 });
  await wait(1000);
  check((await numbers_text()) === numbers_at_load, "fit again with the mark put back: the numbers are as at load");
  // the elbow removed on disk, then "fit again": the fit runs without it and says so
  const elbow_removed_marks = read_marks();
  body_mark_named(elbow_removed_marks, "elbow").is_removed = true;
  fs.writeFileSync(marks_path, JSON.stringify(elbow_removed_marks, null, 1));
  await page.click("#fit_again_button");
  await page.waitForFunction(() => document.getElementById("fit_status").textContent !== "fitting…", { timeout: 20000 });
  await wait(1000);
  const numbers_elbow_removed = await numbers_text();
  const landmarks_line = numbers_elbow_removed.match(/\d+ landmarks \([^)]*\)/)?.[0];
  check(numbers_elbow_removed.includes("removed: elbow") && numbers_elbow_removed !== numbers_at_load, `fit again with the elbow removed: "${landmarks_line}"; the numbers changed`);
  await page.screenshot({ path: path.join(picture_directory, "try-body-fit.elbow-removed.png") });
  fs.writeFileSync(marks_path, marks_bytes_before);
  await page.click("#fit_again_button");
  await page.waitForFunction(() => document.getElementById("fit_status").textContent !== "fitting…", { timeout: 20000 });
  await wait(1000);
  // the fit always runs in the man's pose: no legs switch, and no word of one
  check((await page.$("#leg_pose_select")) === null && (await page.$$("select")).length === 0, `the trial page has no legs switch (${(await page.$$("select")).length} select elements)`);
  // turning the view by dragging
  const box = await page.$eval("#body_overlay_canvas", (canvas) => { const r = canvas.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  const picture_before_turn = await canvas_hash();
  await drag(box, { x: box.x + 160, y: box.y + 20 }, { steps: 20 });
  await wait(500);
  check((await canvas_hash()) !== picture_before_turn, "a drag on the view turned it: the picture changed");
  await page.screenshot({ path: path.join(picture_directory, "try-body-fit.turned-by-drag.png") });
  // the unwarped checkbox
  const picture_before_unwarped = await canvas_hash();
  await page.click("#unwarped_visible");
  await wait(500);
  check((await canvas_hash()) !== picture_before_unwarped, "the unwarped checkbox: the picture changed");
  await page.screenshot({ path: path.join(picture_directory, "try-body-fit.unwarped-shown.png") });
  // the hand, close: front view, zoomed to the right hand (picture only)
  await page.click("#front_view_button");
  await page.click("#unwarped_visible");
  await wait(500);
  await page.screenshot({ path: path.join(picture_directory, "try-body-fit.front-for-the-hand.png") });
  check(console_errors.length === 0, `no console errors on the trial page ${JSON.stringify(console_errors)}`);
} catch (error) {
  console.log(`FAIL the test stopped: ${error?.stack ?? error}`);
  failures += 1;
} finally {
  // The files first: closing the browser can throw (a locked profile file on Windows).
  fs.writeFileSync(marks_path, marks_bytes_before);
  fs.writeFileSync(template_path, template_bytes_before);
  console.log("put the marks file and the template document back as they were");
  await browser.close().catch((error) => console.log(`closing the browser failed: ${error}`));
}
console.log(failures === 0 ? "all checks passed" : `${failures} checks FAILED`);
process.exitCode = failures === 0 ? 0 : 1;
