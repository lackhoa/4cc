// Probe (not a change): world points of the lid strokes 117 (upper) and 118 (lower) near the
// inner corner of head-corrected, with their distance to the eyeball surface and their
// distance from the eyeball axis in the front view (x, y only).
// Usage (from tablet/): npx tsx tmp/eye_inner_corner/probe_lid_points.ts
import { readFileSync } from "node:fs";
import { OrbitCamera } from "../../src/camera";
import { EYEBALL_BONE_ID, bezier_point, empty_document, enforce_midline, sphere_is_on_bone, stroke_by_id, stroke_drawn_control_points_of_side } from "../../src/document";
import { v3_length, v3_sub } from "../../src/math";
import { update_pinned_vertex_positions } from "../../src/patch";
import { apply_document_state } from "../../src/persistence";
import { sphere_drawn_sides } from "../../src/sphere";

const tablet_document = empty_document();
const camera: OrbitCamera = { pivot: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, distance: 0.8 };
if (!apply_document_state(readFileSync("documents/head-corrected.json", "utf8"), tablet_document, camera)) throw new Error("cannot load");
enforce_midline(tablet_document);
update_pinned_vertex_positions(tablet_document);
const eyeball = tablet_document.spheres.find((sphere) => sphere.transparent !== true && sphere_is_on_bone(sphere, tablet_document, EYEBALL_BONE_ID))!;
const center = sphere_drawn_sides(eyeball, tablet_document, false).find((side) => !side.is_mirrored_side)!.center;
console.log(`center ${JSON.stringify(center)} radius ${eyeball.radius}`);
for (const stroke_id of [117, 118]) {
  const control_points = stroke_drawn_control_points_of_side(stroke_by_id(tablet_document, stroke_id), tablet_document, false);
  for (let i = 0; i <= 20; i++) {
    const t = i / 40;
    const point = bezier_point(control_points, t);
    const surface_distance = (v3_length(v3_sub(point, center)) - eyeball.radius) * 1000;
    const axis_distance = Math.hypot(point.x - center.x, point.y - center.y) * 1000;
    const mm = (value: number) => (value * 1000).toFixed(2);
    console.log(`stroke ${stroke_id} t ${t.toFixed(3)}: (${mm(point.x)}, ${mm(point.y)}, ${mm(point.z)}) mm, surface ${surface_distance.toFixed(2)}, front-view radius ${axis_distance.toFixed(2)}`);
  }
}
