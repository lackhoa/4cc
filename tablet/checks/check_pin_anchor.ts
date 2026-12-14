// Node check: a handle drag keeps the points pinned on the line where they are (edit_mode.ts
// PinAnchor, Khoa 2026-12-14). Run from tablet/:
//   node_modules/.bin/esbuild checks/check_pin_anchor.ts --bundle --platform=node --format=esm --outfile=tmp/check_pin_anchor.mjs && node tmp/check_pin_anchor.mjs
// Works on skull-zanatomy in memory (read-only). For every line with a pin and two handles, a
// pen drag of p1 runs five frames out and five back, each followed by the page's pin pass.

import { readFileSync } from "node:fs";
import { OrbitCamera, camera_world_to_screen, default_camera } from "../src/camera";
import { TabletDocument, VertexId, bezier_point, empty_document, enforce_midline, pin_by_vertex, pins_on_stroke, stroke_by_id, stroke_control_points, vertex_position } from "../src/document";
import { begin_edit_state, edit_pen_move, edit_pen_up } from "../src/edit_mode";
import { update_pinned_vertex_positions } from "../src/patch";
import { apply_document_state } from "../src/persistence";
import { v3_length, v3_sub } from "../src/math";

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : `: ${detail}`}`);
}

function load(): TabletDocument {
  const doc = empty_document();
  if (!apply_document_state(readFileSync("documents/skull-zanatomy.json", "utf8"), doc, default_camera())) throw new Error("load failed");
  enforce_midline(doc);
  update_pinned_vertex_positions(doc);
  return doc;
}
const doc = load();
const canvas = { clientWidth: 800, clientHeight: 600 } as unknown as HTMLCanvasElement;

const hosts = [...new Set(doc.vertex_pins.map((pin) => pin.host_stroke))]
  .filter((id) => stroke_by_id(doc, id).has_one_handle !== true && stroke_by_id(doc, id).on_surface !== true);
console.log(`${hosts.length} lines with pins and two handles`);

let worst_kept = 0; // the farthest a pinned point moved at the far end of the drag, over the chord
let worst_fixed_t = 0; // the same with the old rule (t kept)
let lines_where_fixed_t_was_better = 0;
let order_broken = 0;
let worst_return = 0; // the largest |t - start t| after the drag came back
let tried = 0;
for (const host_id of hosts) {
  const host = stroke_by_id(doc, host_id);
  const start_points = stroke_control_points(host, doc);
  const chord = v3_length(v3_sub(start_points.p3, start_points.p0));
  if (chord < 1e-6) continue;
  const camera: OrbitCamera = { ...default_camera(), pivot: start_points.p1, distance: chord * 3 };
  const handle_screen = camera_world_to_screen(camera, start_points.p1, canvas.clientWidth, canvas.clientHeight);
  if (handle_screen === null) continue;
  const pins = pins_on_stroke(doc, host_id).map((pin) => ({ vertex: pin.vertex as VertexId, t: pin.t, position: vertex_position(doc, pin.vertex) }));
  const state = begin_edit_state(host_id);
  state.dragging = "p1";
  state.last_screen = handle_screen;
  const frames = [1, 2, 3, 4, 5, 4, 3, 2, 1, 0].map((k) => ({ x: handle_screen.x + k * 30, y: handle_screen.y - k * 20 }));
  let far_points = null;
  for (const [index, screen] of frames.entries()) {
    edit_pen_move(state, doc, camera, screen, canvas, "plane", false, null);
    update_pinned_vertex_positions(doc);
    if (index === 4) {
      far_points = stroke_control_points(stroke_by_id(doc, host_id), doc);
      let kept = 0;
      let fixed_t = 0;
      for (const pin of pins) {
        kept = Math.max(kept, v3_length(v3_sub(vertex_position(doc, pin.vertex), pin.position)) / chord);
        fixed_t = Math.max(fixed_t, v3_length(v3_sub(bezier_point(far_points, pin.t), pin.position)) / chord);
      }
      worst_kept = Math.max(worst_kept, kept);
      worst_fixed_t = Math.max(worst_fixed_t, fixed_t);
      // 1e-5 chords: the t search's rounding, seen on lines the drag hardly changes
      if (kept > fixed_t + 1e-5) lines_where_fixed_t_was_better++;
      const ts = pins_on_stroke(doc, host_id).map((pin) => pin.t);
      const start_order = [...pins].sort((a, b) => a.t - b.t).map((pin) => pin.vertex);
      const now_order = [...pins].sort((a, b) => pin_by_vertex(doc, a.vertex)!.t - pin_by_vertex(doc, b.vertex)!.t).map((pin) => pin.vertex);
      if (start_order.join() !== now_order.join() || ts.some((t) => t <= 0 || t >= 1)) order_broken++;
    }
  }
  edit_pen_up(state);
  const back = stroke_control_points(stroke_by_id(doc, host_id), doc);
  const handle_back = v3_length(v3_sub(back.p1, start_points.p1)) / chord;
  if (far_points !== null && handle_back < 1e-6) {
    tried++;
    for (const pin of pins) worst_return = Math.max(worst_return, Math.abs(pin_by_vertex(doc, pin.vertex)!.t - pin.t));
  }
}
console.log(`at the far end: pinned points moved at most ${worst_kept.toFixed(4)} chords (kept t would give ${worst_fixed_t.toFixed(4)})`);
check("a pinned point never moves more than with t kept", lines_where_fixed_t_was_better === 0, `${lines_where_fixed_t_was_better} lines`);
check("pins keep their order and stay off the ends", order_broken === 0, `${order_broken} lines`);
check("out and back gives each pin its start t", tried > 0 && worst_return < 1e-4, `${tried} lines came back, worst |dt| ${worst_return.toExponential(2)}`);
console.log(failures === 0 ? "all checks pass" : `${failures} check(s) FAIL`);
process.exit(failures === 0 ? 0 : 1);
