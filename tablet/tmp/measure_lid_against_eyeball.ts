// How far the lid strokes 117 and 118 lie from the eyeball sphere's surface (negative:
// the lid edge lies inside the eyeball, so the eyeball stands out past the lid there).
// Usage (from tablet/): npx tsx tmp/measure_lid_against_eyeball.ts [document name]
import { readFileSync } from "node:fs";
import { OrbitCamera } from "../src/camera";
import { EYEBALL_BONE_ID, bezier_point, empty_document, enforce_midline, sphere_is_on_bone, stroke_by_id, stroke_drawn_control_points_of_side } from "../src/document";
import { v3_length, v3_sub } from "../src/math";
import { update_pinned_vertex_positions } from "../src/patch";
import { apply_document_state } from "../src/persistence";
import { sphere_drawn_sides } from "../src/sphere";

const document_name = process.argv[2] ?? "head-corrected";
const tablet_document = empty_document();
const camera: OrbitCamera = { pivot: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, distance: 0.8 };
if (!apply_document_state(readFileSync(`documents/${document_name}.json`, "utf8"), tablet_document, camera)) throw new Error(`cannot load ${document_name}`);
enforce_midline(tablet_document);
update_pinned_vertex_positions(tablet_document);
const eyeball = tablet_document.spheres.find((sphere) => sphere.transparent !== true && sphere_is_on_bone(sphere, tablet_document, EYEBALL_BONE_ID))!;
const stored_side = sphere_drawn_sides(eyeball, tablet_document, false).find((side) => !side.is_mirrored_side)!;
console.log(`eyeball radius ${(eyeball.radius * 1000).toFixed(2)} mm`);
for (const stroke_id of [117, 118]) {
  const control_points = stroke_drawn_control_points_of_side(stroke_by_id(tablet_document, stroke_id), tablet_document, false);
  const rows: string[] = [];
  for (let i = 0; i <= 10; i++) {
    const point = bezier_point(control_points, i / 10);
    rows.push(`t ${(i / 10).toFixed(1)}: ${((v3_length(v3_sub(point, stored_side.center)) - eyeball.radius) * 1000).toFixed(2)}`);
  }
  console.log(`stroke ${stroke_id}, mm from the eyeball surface: ${rows.join(", ")}`);
}
