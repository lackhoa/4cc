// Exploration: the head skin's signed volume per `o` region, and how its walls face.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse_obj_mesh_raw } from "../src/reference";

const here = path.dirname(fileURLToPath(import.meta.url));
for (const file_name of ["z-anatomy-head-skin_head.obj", "z-anatomy-body-skin.obj", "z-anatomy-head-skull.obj", "z-anatomy-head-mandible.obj"]) {
  const raw = parse_obj_mesh_raw(fs.readFileSync(path.join(here, "../../data/reference-models", file_name), "utf8"))!;
  const volume_by_object = new Map<string, number>();
  let total = 0;
  // Volume relative to the mesh's centre, so an open region's number does not hang on the origin.
  let center_x = 0, center_y = 0, center_z = 0;
  for (const p of raw.positions) { center_x += p.x; center_y += p.y; center_z += p.z; }
  center_x /= raw.positions.length; center_y /= raw.positions.length; center_z /= raw.positions.length;
  for (let t = 0; t < raw.triangle_indices.length / 3; t++) {
    const a = raw.positions[raw.triangle_indices[3 * t]], b = raw.positions[raw.triangle_indices[3 * t + 1]], c = raw.positions[raw.triangle_indices[3 * t + 2]];
    const a_x = a.x - center_x, a_y = a.y - center_y, a_z = a.z - center_z;
    const b_x = b.x - center_x, b_y = b.y - center_y, b_z = b.z - center_z;
    const c_x = c.x - center_x, c_y = c.y - center_y, c_z = c.z - center_z;
    const volume = (a_x * (b_y * c_z - b_z * c_y) - a_y * (b_x * c_z - b_z * c_x) + a_z * (b_x * c_y - b_y * c_x)) / 6;
    const name = raw.triangle_object_names[t];
    volume_by_object.set(name, (volume_by_object.get(name) ?? 0) + volume);
    total += volume;
  }
  const negative = [...volume_by_object.entries()].filter(([, volume]) => volume < 0);
  console.log(`${file_name}: total ${total.toFixed(0)} mm3, ${volume_by_object.size} regions, ${negative.length} negative`);
  if (file_name.includes("skin_head")) {
    for (const [name, volume] of [...volume_by_object.entries()].sort()) console.log(`  ${name}: ${volume.toFixed(0)}`);
  } else {
    for (const [name, volume] of negative.slice(0, 20)) console.log(`  negative: ${name}: ${volume.toFixed(0)}`);
  }
}
