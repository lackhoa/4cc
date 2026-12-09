// Drag frame time on the full body (plan-which-bone-each-drawn-piece-belongs-to.md, test 8):
// the main model page (/draw/?page=skull-draw), measured the same way before and after the
// bone panel.
//   A: a real mouse drag with the line tool ("l"), DRAG_MOVES moves, a frame forced after
//      each move (debug_render_now); per move the wall time of move + frame, and the
//      page's own request.total + frame.total (debug_frame_timings).
//   B: a femur line selected (the bone panel shows), then REQUEST_LOOPS times
//      request_render + render_now: the per-frame cost with a selection.
// The drawn line is undone at the end (ctrl+z), and the autosave may write the document:
// run on a test copy only.
// Usage: node tmp/bone_names_drag_timing.mjs <port>
import puppeteer from "file:///C:/Users/vodan/AppData/Roaming/npm/node_modules/@mermaid-js/mermaid-cli/node_modules/puppeteer/lib/puppeteer/puppeteer.js";

const DRAG_MOVES = 40;
const REQUEST_LOOPS = 40;
const [port] = process.argv.slice(2);
if (port === undefined) throw new Error("usage: <port>");
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

const browser = await puppeteer.launch({ headless: true, args: ["--window-size=1200,900"] });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 900 });
  page.on("console", (message) => { if (message.type() === "error") console.log(`  page error: ${message.text()}`); });
  page.on("dialog", async (dialog) => { console.log(`  dialog: ${dialog.message()}`); await dialog.dismiss(); });
  await page.goto(`http://localhost:${port}/draw/?page=skull-draw`, { waitUntil: "domcontentloaded", timeout: 0 });
  await page.waitForFunction(() => typeof window.tablet_has_unsaved_edits === "function" && document.getElementById("save_status")?.textContent === "saved", { timeout: 60000, polling: 200 });
  await sleep(1500);
  const timings = () => page.evaluate(() => window.debug_frame_timings());

  // A: the line tool drag.
  await page.keyboard.press("l");
  const box = await (await page.$("canvas")).boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x - 150, y - 50);
  await page.mouse.down();
  await page.evaluate(() => window.debug_reset_frame_timings());
  const move_ms = [];
  for (let step = 1; step <= DRAG_MOVES; step++) {
    const started = Date.now();
    await page.mouse.move(x - 150 + step * 7, y - 50 + step * 3);
    await page.evaluate(() => window.debug_render_now());
    move_ms.push(Date.now() - started);
  }
  const drag_timings = await timings();
  await page.mouse.up();
  await sleep(500);
  const drag_parts = drag_timings.milliseconds_by_part;
  console.log(`A line tool drag, ${DRAG_MOVES} moves: wall per move median ${median(move_ms)} ms, max ${Math.max(...move_ms)} ms; frames ${drag_timings.frame_count}, full requests ${drag_timings.full_request_count}`);
  console.log(`  frame.total per frame ${(drag_parts["frame.total"] / drag_timings.frame_count).toFixed(1)} ms, request.total per request ${((drag_parts["request.total"] ?? 0) / Math.max(1, drag_timings.full_request_count)).toFixed(1)} ms, request.refresh_panels per request ${((drag_parts["request.refresh_panels"] ?? 0) / Math.max(1, drag_timings.full_request_count)).toFixed(2)} ms`);
  await page.keyboard.down("Control");
  await page.keyboard.press("z");
  await page.keyboard.up("Control");
  await sleep(500);

  // B: a femur line selected, request + frame in a loop.
  const femur_stroke_id = await page.evaluate(() => window.tablet_document.strokes.find((stroke) => stroke.converted_from_reference_bone === "Femur.l").id);
  await page.evaluate((stroke_id) => window.debug_select_stroke(stroke_id), femur_stroke_id);
  await page.evaluate(() => window.debug_render_now());
  await page.evaluate(() => window.debug_reset_frame_timings());
  const loop_ms = await page.evaluate((loops) => {
    const started = performance.now();
    for (let loop = 0; loop < loops; loop++) {
      window.debug_request_render();
      window.debug_render_now();
    }
    return (performance.now() - started) / loops;
  }, REQUEST_LOOPS);
  const loop_timings = await timings();
  const loop_parts = loop_timings.milliseconds_by_part;
  console.log(`B femur line ${femur_stroke_id} selected, ${REQUEST_LOOPS} request + frame: ${loop_ms.toFixed(1)} ms each; request.total ${(loop_parts["request.total"] / loop_timings.full_request_count).toFixed(1)} ms, request.refresh_panels ${(loop_parts["request.refresh_panels"] / loop_timings.full_request_count).toFixed(2)} ms, frame.total ${(loop_parts["frame.total"] / loop_timings.frame_count).toFixed(1)} ms`);
} finally {
  await browser.close();
}
