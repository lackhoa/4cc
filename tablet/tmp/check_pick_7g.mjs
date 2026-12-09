// Step 7g picker check: the pick with the kept grid projections (debug_pick_tap_target) and
// the pick projecting every grid as before (debug_pick_tap_target_projecting_every_grid)
// give the same target, at a grid of canvas positions plus positions on and beside vertices
// and lines, in three camera views; after a real vertex drag (between the move and its frame,
// and after the frame), after a camera move with no frame, with a line selected (its handles
// pickable), and after a canvas resize. Each kept pick is asked twice (the second reads what
// the first kept). Same frozen document and request blocking as profile_skull_edit_frames.mjs.
// Usage: node tmp/check_pick_7g.mjs [port]   (~1-2 min: run in the background)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "file:///C:/Users/vodan/AppData/Roaming/npm/node_modules/@mermaid-js/mermaid-cli/node_modules/puppeteer/lib/puppeteer/puppeteer.js";
import { PINNED_PAGE_VIEW_SETTINGS, PINNED_VIEW_STATE, profile_document_path } from "./profile_skull_pinned_view.mjs";

const tmp_directory = path.dirname(fileURLToPath(import.meta.url));
const port = process.argv[2] ?? "5174";
const document_path = profile_document_path(tmp_directory);
const frozen_document = fs.readFileSync(document_path);
const FROZEN_REVISION = "frozen-for-profiling";
const browser = await puppeteer.launch({
  executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true, protocolTimeout: 0,
  args: ["--use-angle=d3d11", "--ignore-gpu-blocklist", "--enable-gpu", "--window-size=1280,800"],
});
const blocked_requests = [];
let all_pass = true;
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() !== "GET") {
      blocked_requests.push(`${request.method()} ${url.pathname}`);
      request.abort();
      return;
    }
    if (url.pathname === "/api/documents/skull-zanatomy") {
      request.respond({ status: 200, headers: { "Content-Type": "application/json", "X-Revision": FROZEN_REVISION }, body: frozen_document });
      return;
    }
    if (url.pathname === "/api/documents") {
      request.respond({ status: 200, contentType: "application/json", body: JSON.stringify([{ name: "skull-zanatomy", mtime_ms: 0, revision: FROZEN_REVISION }]) });
      return;
    }
    if (url.pathname === "/api/page-view-settings/autodraw_skull_draw") {
      request.respond({ status: 200, contentType: "application/json", body: JSON.stringify(PINNED_PAGE_VIEW_SETTINGS) });
      return;
    }
    if (url.pathname === "/api/view-state/skull-draw") {
      request.respond({ status: 200, contentType: "application/json", body: JSON.stringify(PINNED_VIEW_STATE) });
      return;
    }
    request.continue();
  });
  page.on("console", (message) => {
    if (message.type() === "error") console.log(`page ${message.type()}:`, message.text());
  });
  page.on("dialog", (dialog) => dialog.dismiss());
  await page.goto(`http://localhost:${port}/draw/?page=skull-draw`, { waitUntil: "load" });
  await page.waitForFunction(() => window.tablet_document?.strokes?.length > 0 && typeof window.debug_pick_tap_target === "function", { timeout: 30000 });
  await new Promise((resolve) => setTimeout(resolve, 1500));

  // Installs window.check_pick_case(name): compares both picks at every test position now.
  await page.evaluate(async () => {
    const camera_module = await import("/src/camera.ts");
    const document_module = await import("/src/document.ts");
    const patch_module = await import("/src/patch.ts");
    const tablet_document = window.tablet_document;
    const camera = window.debug_camera;
    window.check_pick_case = (name) => {
      const canvas = document.querySelector("canvas");
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      const positions = [];
      for (let row = 0; row < 18; row++) {
        for (let column = 0; column < 24; column++) positions.push({ x: (column + 0.5) * width / 24, y: (row + 0.5) * height / 18 });
      }
      // On and beside vertices and lines (every n-th, so ~150 of each).
      const on_screen = (world) => {
        const screen = camera_module.camera_world_to_screen(camera, world, width, height);
        return screen !== null && screen.x >= 0 && screen.y >= 0 && screen.x <= width && screen.y <= height ? screen : null;
      };
      const vertex_step = Math.max(1, Math.floor(tablet_document.vertices.length / 150));
      for (let i = 0; i < tablet_document.vertices.length; i += vertex_step) {
        const screen = on_screen(document_module.vertex_position(tablet_document, tablet_document.vertices[i].id));
        if (screen === null) continue;
        positions.push(screen, { x: screen.x + 4, y: screen.y - 3 }, { x: screen.x - 9, y: screen.y + 7 });
      }
      const stroke_step = Math.max(1, Math.floor(tablet_document.strokes.length / 150));
      for (let i = 0; i < tablet_document.strokes.length; i += stroke_step) {
        const points = document_module.stroke_control_points(tablet_document.strokes[i], tablet_document);
        const at = (t) => {
          const s = 1 - t;
          const weight = [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t];
          const p = [points.p0, points.p1, points.p2, points.p3];
          return { x: p.reduce((sum, q, k) => sum + weight[k] * q.x, 0), y: p.reduce((sum, q, k) => sum + weight[k] * q.y, 0), z: p.reduce((sum, q, k) => sum + weight[k] * q.z, 0) };
        };
        for (const t of [0.3, 0.5]) {
          const screen = on_screen(at(t));
          if (screen === null) continue;
          positions.push(screen, { x: screen.x + 6, y: screen.y + 1 });
        }
      }
      // On fills: points of every few patches' surfaces (some behind others, or on the back).
      const patch_step = Math.max(1, Math.floor(tablet_document.patches.length / 120));
      for (let i = 0; i < tablet_document.patches.length; i += patch_step) {
        for (const [u, v] of [[0.5, 0.5], [0.2, 0.7]]) {
          const world = patch_module.patch_point(tablet_document.patches[i], tablet_document, u, v);
          const screen = world === null ? null : on_screen(world);
          if (screen !== null) positions.push(screen);
        }
      }
      const stats_before = window.debug_kept_projected_grid_stats();
      let differing = 0;
      const kinds = {};
      const examples = [];
      for (const screen of positions) {
        const kept_first = JSON.stringify(window.debug_pick_tap_target(screen));
        const kept_again = JSON.stringify(window.debug_pick_tap_target(screen));
        const every_grid = JSON.stringify(window.debug_pick_tap_target_projecting_every_grid(screen));
        const kind = JSON.parse(every_grid).kind;
        kinds[kind] = (kinds[kind] ?? 0) + 1;
        if (kept_first !== every_grid || kept_again !== every_grid) {
          differing++;
          if (examples.length < 3) examples.push({ screen, kept_first, kept_again, every_grid });
        }
      }
      const stats_after = window.debug_kept_projected_grid_stats();
      return {
        name, positions: positions.length, differing, kinds, examples,
        grids_kept: stats_after.kept - stats_before.kept, grids_projected: stats_after.projected - stats_before.projected,
      };
    };
  });

  const results = [];
  const run_case = async (name) => {
    const result = await page.evaluate((case_name) => window.check_pick_case(case_name), name);
    results.push(result);
    console.log(`${result.differing === 0 ? "same" : "DIFFERS"}  ${name}: ${result.positions} positions ${JSON.stringify(result.kinds)}, grids kept ${result.grids_kept} / projected ${result.grids_projected}`);
    for (const example of result.examples) console.log("   ", JSON.stringify(example));
    if (result.differing !== 0) all_pass = false;
  };
  const set_view = (yaw, pitch, distance_scale) => page.evaluate((yaw, pitch, distance_scale) => {
    const camera = window.debug_camera;
    camera.yaw = yaw;
    camera.pitch = pitch;
    camera.distance *= distance_scale;
    window.debug_request_camera_render();
    window.debug_render_now();
  }, yaw, pitch, distance_scale);

  await set_view(0.6, 0.15, 1);
  await run_case("view 1 (yaw 0.6, pitch 0.15)");
  await set_view(-1.2, 0.4, 0.8);
  await run_case("view 2 (yaw -1.2, pitch 0.4, closer)");
  await set_view(2.8, -0.3, 1.4);
  await run_case("view 3 (yaw 2.8, pitch -0.3, farther)");

  // A real vertex drag in view 1: a patch corner near the canvas center.
  await set_view(0.6, 0.15, 1 / (0.8 * 1.4));
  // Asked once in this view before the drag, so after it only the edited patches' new grids
  // are projected anew (grids projected > 0 but far below the grid count).
  await run_case("view 1 again, before the drag");
  const dragged = await page.evaluate(async () => {
    const camera_module = await import("/src/camera.ts");
    const document_module = await import("/src/document.ts");
    const tablet_document = window.tablet_document;
    const camera = window.debug_camera;
    const canvas = document.querySelector("canvas");
    const rectangle = canvas.getBoundingClientRect();
    const width = canvas.clientWidth, height = canvas.clientHeight;
    const pointer = (type, screen, buttons) => canvas.dispatchEvent(new PointerEvent(type, {
      pointerType: "mouse", pointerId: 1, isPrimary: true, bubbles: true, cancelable: true,
      buttons, button: type === "pointermove" ? -1 : 0, clientX: rectangle.left + screen.x, clientY: rectangle.top + screen.y,
    }));
    const patch_stroke_ids = new Set(tablet_document.patches.flatMap((patch) => patch.strokes));
    const pinned = new Set([...tablet_document.vertex_pins.map((pin) => pin.vertex), ...tablet_document.vertex_surface_pins.map((pin) => pin.vertex)]);
    const candidates = [];
    for (const stroke of tablet_document.strokes) {
      if (!patch_stroke_ids.has(stroke.id)) continue;
      for (const vertex of [stroke.p0_vertex, stroke.p3_vertex]) {
        if (pinned.has(vertex)) continue;
        const screen = camera_module.camera_world_to_screen(camera, document_module.vertex_position(tablet_document, vertex), width, height);
        if (screen !== null) candidates.push({ vertex, screen, distance: Math.hypot(screen.x - width / 2, screen.y - height / 2) });
      }
    }
    candidates.sort((a, b) => a.distance - b.distance || a.vertex - b.vertex);
    for (const candidate of candidates.slice(0, 20)) {
      pointer("pointerdown", candidate.screen, 1);
      pointer("pointerup", candidate.screen, 0);
      window.debug_render_now();
      const before = { ...document_module.vertex_position(tablet_document, candidate.vertex) };
      pointer("pointerdown", candidate.screen, 1);
      for (let i = 1; i <= 10; i++) {
        pointer("pointermove", { x: candidate.screen.x + 3 * i, y: candidate.screen.y + 2 * i }, 1);
        window.debug_render_now();
      }
      // One more move whose frame is not drawn yet: the check picks between the two.
      pointer("pointermove", { x: candidate.screen.x + 40, y: candidate.screen.y + 25 }, 1);
      const now = document_module.vertex_position(tablet_document, candidate.vertex);
      if (now.x !== before.x || now.y !== before.y || now.z !== before.z) return { vertex: candidate.vertex, screen: candidate.screen };
      pointer("pointerup", candidate.screen, 0);
    }
    return null;
  });
  console.log(`dragged vertex: ${JSON.stringify(dragged)}`);
  if (dragged === null) all_pass = false;
  await run_case("mid drag, after a move, before its frame");
  await page.evaluate(() => window.debug_render_now());
  await run_case("mid drag, after the frame");
  await page.evaluate((screen) => {
    const canvas = document.querySelector("canvas");
    const rectangle = canvas.getBoundingClientRect();
    canvas.dispatchEvent(new PointerEvent("pointerup", {
      pointerType: "mouse", pointerId: 1, isPrimary: true, bubbles: true, cancelable: true,
      buttons: 0, button: 0, clientX: rectangle.left + screen.x + 40, clientY: rectangle.top + screen.y + 25,
    }));
    window.debug_render_now();
  }, dragged?.screen ?? { x: 0, y: 0 });
  await run_case("after the drag (pen up, frame drawn)");

  // A camera move with no frame drawn since.
  await page.evaluate(() => {
    window.debug_camera.yaw += 0.05;
    window.debug_camera.pivot.x += 0.003;
  });
  await run_case("camera moved, no frame yet");

  // A line selected: its handles are picked first.
  await page.evaluate(() => {
    const tablet_document = window.tablet_document;
    const patch_stroke_ids = new Set(tablet_document.patches.flatMap((patch) => patch.strokes));
    const stroke = tablet_document.strokes.find((candidate) => patch_stroke_ids.has(candidate.id));
    window.debug_select_stroke(stroke.id, "p1");
    window.debug_render_now();
  });
  await run_case("a line selected");

  // A canvas resize. The frame drawn after it may already pick (the hovering pen) and so
  // project the grids before the case counts: the count around the whole resize shows it.
  const stats_before_resize = await page.evaluate(() => window.debug_kept_projected_grid_stats());
  await page.setViewport({ width: 1000, height: 700, deviceScaleFactor: 1 });
  await new Promise((resolve) => setTimeout(resolve, 500));
  await page.evaluate(() => {
    window.debug_request_camera_render();
    window.debug_render_now();
  });
  const size = await page.evaluate(() => [document.querySelector("canvas").clientWidth, document.querySelector("canvas").clientHeight]);
  await run_case(`canvas resized to ${size.join("x")}`);
  const stats_after_resize = await page.evaluate(() => window.debug_kept_projected_grid_stats());
  console.log(`  grids projected from just before the resize to the end of its case: ${stats_after_resize.projected - stats_before_resize.projected}`);

  const total_positions = results.reduce((sum, result) => sum + result.positions, 0);
  const total_patch = results.reduce((sum, result) => sum + (result.kinds.patch ?? 0), 0);
  const total_kept = results.reduce((sum, result) => sum + result.grids_kept, 0);
  console.log(`${total_positions} positions (${total_patch} picked a fill), grids kept ${total_kept}, blocked ${[...new Set(blocked_requests)].join(", ")}`);
  if (total_kept === 0) all_pass = false;
  console.log(all_pass ? "PICK CHECK: PASS" : "PICK CHECK: FAIL");
} finally {
  await browser.close();
}
