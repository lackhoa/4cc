// Check (not a change) for plan-eye-inner-corner-caruncle.md step 3: on head-corrected as
// written by add_inner_corner_patch.ts, at blink weights 0, 0.25, 0.5, 0.75 and 1, the
// vertices pinned on the lids (A on 117, B on 118) sit on their lids as drawn blinked, and
// the corner patch's grid is finite and has A and B among its corners. In memory only.
// Usage (from tablet/): npx tsx tmp/eye_inner_corner/check_corner_patch_follows_blink.ts
import { readFileSync } from "node:fs";
import { default_camera } from "../../src/camera";
import { bezier_point, empty_document, set_blink_weight, stroke_by_id, stroke_control_points, vertex_position } from "../../src/document";
import { V3, v3_length, v3_sub } from "../../src/math";
import { patch_surface_grid, update_pinned_vertex_positions } from "../../src/patch";
import { apply_document_state } from "../../src/persistence";

const CORNER_STROKE_IDS = [117, 118];
const tablet_document = empty_document();
if (!apply_document_state(readFileSync("documents/head-corrected.json", "utf8"), tablet_document, default_camera())) throw new Error("cannot load");
const corner_patch = tablet_document.patches.find((patch) => patch.strokes.length === 3 && CORNER_STROKE_IDS.every((id) => patch.strokes.includes(id)));
if (corner_patch === undefined) throw new Error("no corner patch");
const corner_pins = tablet_document.vertex_pins.filter((pin) => CORNER_STROKE_IDS.includes(pin.host_stroke) && pin.t < 0.2);
const mm = (point: V3): string => `(${[point.x, point.y, point.z].map((value) => (value * 1000).toFixed(2)).join(", ")})`;
let failure_count = 0;
for (const blink_weight of [0, 0.25, 0.5, 0.75, 1]) {
  set_blink_weight(tablet_document, blink_weight);
  update_pinned_vertex_positions(tablet_document);
  const grid = patch_surface_grid(corner_patch, tablet_document);
  const grid_points = grid === null ? [] : grid.positions.flat();
  const grid_is_finite = grid !== null && grid_points.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z));
  const parts = [`blink ${blink_weight}: grid ${grid_is_finite ? "finite" : "NOT FINITE"}`];
  if (!grid_is_finite) failure_count++;
  for (const pin of corner_pins) {
    const position = vertex_position(tablet_document, pin.vertex);
    const on_lid = bezier_point(stroke_control_points(stroke_by_id(tablet_document, pin.host_stroke), tablet_document), pin.t);
    const off_lid = v3_length(v3_sub(position, on_lid)) * 1000;
    const is_grid_corner = grid_points.some((point) => v3_length(v3_sub(point, position)) < 1e-7);
    if (off_lid > 1e-3 || !is_grid_corner) failure_count++;
    parts.push(`vertex ${pin.vertex} at ${mm(position)} mm, ${off_lid.toExponential(1)} mm off lid ${pin.host_stroke}, ${is_grid_corner ? "a grid corner" : "NOT a grid corner"}`);
  }
  const [first, second] = corner_pins.map((pin) => vertex_position(tablet_document, pin.vertex));
  parts.push(`A-B ${(v3_length(v3_sub(first, second)) * 1000).toFixed(2)} mm`);
  console.log(parts.join("; "));
}
console.log(failure_count === 0 ? "all ok" : `${failure_count} failures`);
process.exit(failure_count === 0 ? 0 : 1);
