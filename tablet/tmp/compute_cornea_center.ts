// Prints the cornea sphere's centre in eyeball-bone space for plan-head-eye-holes-and-cornea.md
// step 4: from the eyeball centre (vertex 204) along the eye's forward axis through the iris
// centre (mean of iris vertices 242-245), at eyeball radius + 2.5 mm - cornea radius, so the
// cornea stands 2.5 mm out of the eyeball. Run: npx tsx tmp/compute_cornea_center.ts
import { readFileSync } from "node:fs";

type Position = { x: number; y: number; z: number };
type FileVertex = { id: number; bone_id: string; position: Position };

const CORNEA_RADIUS = 0.0078;
const CORNEA_STANDS_OUT = 0.0025;
const IRIS_VERTEX_IDS = [242, 243, 244, 245];
const EYEBALL_CENTER_VERTEX_ID = 204;

const parsed = JSON.parse(readFileSync("documents/head-corrected.json", "utf8"));
const vertices: FileVertex[] = parsed.document.vertices;
const eyeball_sphere = parsed.document.spheres.find((sphere: { name?: string }) => sphere.name === "eyeball");
function position_of(vertex_id: number): Position {
  const vertex = vertices.find((candidate) => candidate.id === vertex_id);
  if (vertex === undefined) throw new Error(`no vertex ${vertex_id}`);
  if (vertex.bone_id !== "eyeball") throw new Error(`vertex ${vertex_id} is on ${vertex.bone_id}`);
  return vertex.position;
}
const eyeball_center = position_of(EYEBALL_CENTER_VERTEX_ID);
const iris_center = { x: 0, y: 0, z: 0 };
for (const vertex_id of IRIS_VERTEX_IDS) {
  const position = position_of(vertex_id);
  iris_center.x += position.x / IRIS_VERTEX_IDS.length;
  iris_center.y += position.y / IRIS_VERTEX_IDS.length;
  iris_center.z += position.z / IRIS_VERTEX_IDS.length;
}
const toward_iris = { x: iris_center.x - eyeball_center.x, y: iris_center.y - eyeball_center.y, z: iris_center.z - eyeball_center.z };
const iris_distance = Math.hypot(toward_iris.x, toward_iris.y, toward_iris.z);
const forward = { x: toward_iris.x / iris_distance, y: toward_iris.y / iris_distance, z: toward_iris.z / iris_distance };
const center_distance = eyeball_sphere.radius + CORNEA_STANDS_OUT - CORNEA_RADIUS;
const cornea_center = {
  x: eyeball_center.x + forward.x * center_distance,
  y: eyeball_center.y + forward.y * center_distance,
  z: eyeball_center.z + forward.z * center_distance,
};
const angle_from_plus_z_degrees = (Math.acos(forward.z) * 180) / Math.PI;
// Where the two spheres' surfaces meet: the circle's distance from the eye's axis.
const eyeball_radius = eyeball_sphere.radius;
const along_axis_of_meeting = (center_distance ** 2 + eyeball_radius ** 2 - CORNEA_RADIUS ** 2) / (2 * center_distance);
const meeting_circle_radius = Math.sqrt(eyeball_radius ** 2 - along_axis_of_meeting ** 2);
const iris_radius_mean = IRIS_VERTEX_IDS.map((vertex_id) => {
  const position = position_of(vertex_id);
  const offset = { x: position.x - iris_center.x, y: position.y - iris_center.y, z: position.z - iris_center.z };
  return Math.hypot(offset.x, offset.y, offset.z);
}).reduce((sum, value) => sum + value, 0) / IRIS_VERTEX_IDS.length;
console.log(JSON.stringify({
  eyeball_radius, iris_center, iris_distance_from_eyeball_center: iris_distance, forward, angle_from_plus_z_degrees,
  center_distance, cornea_center, meeting_circle_radius, iris_radius_mean,
}, null, 1));
