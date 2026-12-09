// Step 7g button check: every toolbar button's state (hidden, disabled, title, the lock
// reason and its "asks first" mark, text) in a run of selections, recorded so the code
// before and after the change can be compared. Same frozen document and request blocking
// as profile_skull_edit_frames.mjs: nothing is ever saved.
// States: nothing selected; vertices (patch corners, free, pinned), each alone; lines, each
// alone and with a vertex; a real vertex drag (pen down, every move, pen up) of a patch
// corner and of a free vertex; a line handle drag; after each drag.
// Also times panels.buttons at pen down, per move and at pen up (not compared).
// Usage: node tmp/check_buttons_7g.mjs <label> [port]
//        node tmp/check_buttons_7g.mjs --compare <label_a> <label_b>
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "file:///C:/Users/vodan/AppData/Roaming/npm/node_modules/@mermaid-js/mermaid-cli/node_modules/puppeteer/lib/puppeteer/puppeteer.js";
import { PINNED_PAGE_VIEW_SETTINGS, PINNED_VIEW_STATE, profile_document_path } from "./profile_skull_pinned_view.mjs";

const tmp_directory = path.dirname(fileURLToPath(import.meta.url));
const output_path_of = (label) => path.join(tmp_directory, `buttons_7g.${label}.json`);

if (process.argv[2] === "--compare") {
  const a = JSON.parse(fs.readFileSync(output_path_of(process.argv[3]), "utf8"));
  const b = JSON.parse(fs.readFileSync(output_path_of(process.argv[4]), "utf8"));
  let differing = 0;
  const count = Math.max(a.states.length, b.states.length);
  for (let i = 0; i < count; i++) {
    const sa = JSON.stringify(a.states[i]);
    const sb = JSON.stringify(b.states[i]);
    if (sa !== sb) {
      differing++;
      if (differing <= 5) console.log(`differs at ${i}:\n  ${sa}\n  ${sb}`);
    }
  }
  const with_lock_reason = a.states.filter((state) => state.buttons.some((button) => button.lock_reason !== null)).length;
  console.log(`states ${a.states.length} vs ${b.states.length}, differing ${differing}, states with a lock reason ${with_lock_reason}`);
  console.log(differing === 0 && a.states.length === b.states.length ? "BUTTON CHECK: PASS" : "BUTTON CHECK: FAIL");
  process.exit(0);
}

const label = process.argv[2] ?? "run";
const port = process.argv[3] ?? "5174";
const document_path = profile_document_path(tmp_directory);
const frozen_document = fs.readFileSync(document_path);
const FROZEN_REVISION = "frozen-for-profiling";
const browser = await puppeteer.launch({
  executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true, protocolTimeout: 0,
  args: ["--use-angle=d3d11", "--ignore-gpu-blocklist", "--enable-gpu", "--window-size=1280,800"],
});
const blocked_requests = [];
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
  // A locked del asks first (window.confirm); nothing here clicks it, but never block on one.
  page.on("dialog", (dialog) => dialog.dismiss());
  await page.goto(`http://localhost:${port}/draw/?page=skull-draw`, { waitUntil: "load" });
  await page.waitForFunction(() => window.tablet_document?.strokes?.length > 0 && typeof window.debug_frame_timings === "function", { timeout: 30000 });
  await new Promise((resolve) => setTimeout(resolve, 1500));

  const result = await page.evaluate(async () => {
    const camera_module = await import("/src/camera.ts");
    const document_module = await import("/src/document.ts");
    const tablet_document = window.tablet_document;
    const camera = window.debug_camera;
    camera.yaw = 0.6;
    camera.pitch = 0.15;
    const canvas = document.querySelector("canvas");
    const rectangle = canvas.getBoundingClientRect();
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const center = { x: width / 2, y: height / 2 };
    const pointer = (type, screen, buttons) => {
      canvas.dispatchEvent(new PointerEvent(type, {
        pointerType: "mouse", pointerId: 1, isPrimary: true, bubbles: true, cancelable: true,
        buttons, button: type === "pointermove" ? -1 : 0,
        clientX: rectangle.left + screen.x, clientY: rectangle.top + screen.y,
      }));
    };
    const button_states = () => [...document.querySelectorAll("button")].map((button) => ({
      id: button.id, text: button.textContent, hidden: button.hidden, disabled: button.disabled, title: button.title,
      lock_reason: button.dataset.lockReason ?? null, asks_first: button.dataset.lockAsksFirst !== undefined,
    }));
    const states = [];
    const record = (what) => states.push({ what, buttons: button_states() });
    const timings = {}; // by drag name, of the drag that moved its vertex
    // panels.buttons and its parts (buttons.*, where the code has them).
    const buttons_milliseconds = () => Object.fromEntries(Object.entries(window.debug_frame_timings().milliseconds_by_part)
      .filter(([part]) => part === "panels.buttons" || part.startsWith("buttons.")));
    const clear = () => {
      window.debug_select_vertices(null, null);
      // Clear the line selection the way a tap on nothing does: select then drop through the hook.
      window.debug_select_stroke(tablet_document.strokes[0].id);
      pointer("pointerdown", { x: 3, y: 3 }, 1);
      pointer("pointerup", { x: 3, y: 3 }, 0);
      window.debug_render_now();
    };

    window.debug_request_render();
    window.debug_render_now();
    record("nothing selected at load");

    // Vertices: patch corners, free ends, pinned, landmarks; the first few of each kind.
    const pinned = new Set([...tablet_document.vertex_pins.map((pin) => pin.vertex), ...tablet_document.vertex_surface_pins.map((pin) => pin.vertex)]);
    const patch_stroke_ids = new Set(tablet_document.patches.flatMap((patch) => patch.strokes));
    const ends_of_patch_strokes = [];
    const ends_of_other_strokes = [];
    for (const stroke of tablet_document.strokes) {
      const target = patch_stroke_ids.has(stroke.id) ? ends_of_patch_strokes : ends_of_other_strokes;
      target.push(stroke.p0_vertex, stroke.p3_vertex);
    }
    const pick_spread = (list, count) => {
      const unique = [...new Set(list)];
      const picked = [];
      for (let i = 0; i < count && unique.length > 0; i++) picked.push(unique[Math.floor((i * unique.length) / count)]);
      return [...new Set(picked)];
    };
    const vertices = [
      ...pick_spread(ends_of_patch_strokes, 40), ...pick_spread(ends_of_other_strokes, 15), ...pick_spread([...pinned], 15),
      ...pick_spread(tablet_document.vertices.filter((vertex) => vertex.name !== undefined).map((vertex) => vertex.id), 5),
    ];
    // panels.buttons of one render request with the selection as it is (after it is recorded).
    const refresh_timing = () => {
      window.debug_reset_frame_timings();
      window.debug_request_render();
      return buttons_milliseconds()["panels.buttons"] ?? 0;
    };
    timings.selected_pinned_vertex = [];
    timings.selected_vertex = [];
    timings.selected_line = [];
    for (const vertex of vertices) {
      window.debug_select_vertices(vertex, null);
      record(`vertex ${vertex}`);
      (pinned.has(vertex) ? timings.selected_pinned_vertex : timings.selected_vertex).push(refresh_timing());
    }
    window.debug_select_vertices(null, null);
    // Lines, alone and with a vertex.
    const strokes = [...pick_spread(tablet_document.strokes.filter((stroke) => patch_stroke_ids.has(stroke.id)).map((stroke) => stroke.id), 30),
      ...pick_spread(tablet_document.strokes.filter((stroke) => !patch_stroke_ids.has(stroke.id)).map((stroke) => stroke.id), 10)];
    for (const stroke_id of strokes) {
      window.debug_select_stroke(stroke_id);
      record(`line ${stroke_id}`);
      timings.selected_line.push(refresh_timing());
      const stroke = tablet_document.strokes.find((candidate) => candidate.id === stroke_id);
      window.debug_select_vertices(stroke.p0_vertex, null);
      record(`line ${stroke_id} + its vertex ${stroke.p0_vertex}`);
    }
    clear();
    record("nothing selected after clear");

    // Vertex drags through real pointer events: a patch corner and a free vertex nearest the center.
    const candidates_of = (wants_patch) => {
      const candidates = [];
      for (const stroke of tablet_document.strokes) {
        if (patch_stroke_ids.has(stroke.id) !== wants_patch) continue;
        for (const vertex of [stroke.p0_vertex, stroke.p3_vertex]) {
          if (pinned.has(vertex)) continue;
          const screen = camera_module.camera_world_to_screen(camera, document_module.vertex_position(tablet_document, vertex), width, height);
          if (screen === null) continue;
          candidates.push({ vertex, screen, distance: Math.hypot(screen.x - center.x, screen.y - center.y) });
        }
      }
      candidates.sort((a, b) => a.distance - b.distance || a.vertex - b.vertex);
      return candidates.slice(0, 20);
    };
    const drag_vertex = (wants_patch, name) => {
      for (const candidate of candidates_of(wants_patch)) {
        clear();
        pointer("pointerdown", candidate.screen, 1);
        pointer("pointerup", candidate.screen, 0);
        window.debug_render_now();
        const before = document_module.vertex_position(tablet_document, candidate.vertex);
        record(`${name}: selected by tap (${candidate.vertex})`);
        const attempt = { pen_down: 0, move: [], pen_up: 0 };
        window.debug_reset_frame_timings();
        pointer("pointerdown", candidate.screen, 1);
        attempt.pen_down = buttons_milliseconds();
        record(`${name}: pen down`);
        let moved = false;
        for (let i = 1; i <= 30; i++) {
          const offset = i <= 15 ? 5 + i : 35 - i;
          window.debug_reset_frame_timings();
          pointer("pointermove", { x: candidate.screen.x + offset, y: candidate.screen.y + offset / 2 }, 1);
          attempt.move.push(buttons_milliseconds());
          record(`${name}: move ${i}`);
          if (i % 5 === 0) window.debug_render_now();
          const now = document_module.vertex_position(tablet_document, candidate.vertex);
          if (now.x !== before.x || now.y !== before.y || now.z !== before.z) moved = true;
        }
        window.debug_reset_frame_timings();
        pointer("pointerup", { x: candidate.screen.x + 5, y: candidate.screen.y + 2.5 }, 0);
        attempt.pen_up = buttons_milliseconds();
        record(`${name}: pen up`);
        window.debug_render_now();
        record(`${name}: after drag frame`);
        if (moved) {
          timings[name] = attempt;
          return candidate.vertex;
        }
      }
      return null;
    };
    const corner_vertex = drag_vertex(true, "corner drag");
    const free_vertex = drag_vertex(false, "free drag");
    // A line's handle drag: select the line through the hook, grab its p1 handle where it is drawn.
    clear();
    const handle_stroke = tablet_document.strokes.find((stroke) => patch_stroke_ids.has(stroke.id) && stroke.id === strokes[0]);
    let handle_dragged = false;
    if (handle_stroke !== undefined) {
      window.debug_select_stroke(handle_stroke.id, "p1");
      window.debug_render_now();
      const points = document_module.stroke_control_points(handle_stroke, tablet_document);
      const screen = camera_module.camera_world_to_screen(camera, points.p1, width, height);
      if (screen !== null) {
        pointer("pointerdown", screen, 1);
        record("handle drag: pen down");
        for (let i = 1; i <= 15; i++) {
          pointer("pointermove", { x: screen.x + 5 + i, y: screen.y + i / 2 }, 1);
          record(`handle drag: move ${i}`);
        }
        pointer("pointerup", { x: screen.x + 20, y: screen.y + 7.5 }, 0);
        record("handle drag: pen up");
        window.debug_render_now();
        record("handle drag: after drag frame");
        handle_dragged = true;
      }
    }
    clear();
    record("nothing selected at end");
    return { corner_vertex, free_vertex, handle_dragged, states, timings };
  });
  const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  fs.writeFileSync(output_path_of(label), JSON.stringify({ label, document_path, blocked_requests: [...new Set(blocked_requests)], ...result }, null, 2));
  const with_lock_reason = result.states.filter((state) => state.buttons.some((button) => button.lock_reason !== null)).length;
  console.log(`${label}: ${result.states.length} states (${with_lock_reason} with a lock reason), corner drag ${result.corner_vertex}, free drag ${result.free_vertex}, handle drag ${result.handle_dragged}, blocked ${[...new Set(blocked_requests)].join(", ")}`);
  for (const [name, t] of Object.entries(result.timings)) {
    if (Array.isArray(t)) {
      console.log(`${name}: panels.buttons per render request median ${median(t).toFixed(2)} ms, max ${Math.max(...t).toFixed(2)} (n=${t.length})`);
      continue;
    }
    console.log(`${name} (ms)\tpen down\tmove median (n=${t.move.length})\tpen up`);
    const parts = [...new Set([...Object.keys(t.pen_down), ...t.move.flatMap((move) => Object.keys(move)), ...Object.keys(t.pen_up)])].sort();
    for (const part of parts) {
      console.log(`  ${part}\t${(t.pen_down[part] ?? 0).toFixed(2)}\t${median(t.move.map((move) => move[part] ?? 0)).toFixed(2)}\t${(t.pen_up[part] ?? 0).toFixed(2)}`);
    }
  }
} finally {
  await browser.close();
}
