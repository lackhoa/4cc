// Puts a sphere on the eyeball bone: moves its center vertex onto the `eyeball` bone, its
// position rewritten in that bone's space so its world position stays where it is. The
// eyeball lines lose their depth head start against every surface not on the eyeball bone
// (render.ts draw_eyeball_lines), and a sphere is on the bone its center vertex is on, so an
// eyeball sphere centred on a skull vertex would hide its own iris.
// The file is edited as JSON, not loaded and saved through the app, so the diff is the
// vertex's bone and position. Refuses when the center vertex is also a stroke end or pinned
// (moving it to another bone would carry those along), when the document has no eyeball
// bone, or when the file is not in the serializer's own formatting (serialize_document_state:
// JSON.stringify(..., null, 1)). Re-running is a no-op.
//   npx tsx tmp/put_sphere_on_eyeball_bone.ts <document path> <sphere id>
// Node-only (no dev server).
import fs from "node:fs";
import { default_camera } from "../src/camera";
import { EYEBALL_BONE_ID, TabletDocument, empty_document, sphere_is_on_bone, vertex_by_id, vertex_world_position, world_from_bone } from "../src/document";
import { mat4_invert, mat4_transform_point, V3 } from "../src/math";
import { apply_document_state } from "../src/persistence";

type VertexInFile = { id: number; bone_id: string; position: V3 };
type StrokeInFile = { p0_vertex: number; p3_vertex: number };
type SphereInFile = { id: number; center_vertex: number };
type DocumentFile = {
  document: {
    bones: { id: string }[];
    vertices: VertexInFile[];
    strokes: StrokeInFile[];
    vertex_pins: { vertex: number }[];
    vertex_surface_pins: { vertex: number }[];
    spheres: SphereInFile[];
  };
};

// The largest world distance the center may move by, from the float arithmetic alone.
const LARGEST_WORLD_MOVE = 1e-6;

function refuse(reason: string): never {
  console.error(`refused: ${reason}; the file is not changed`);
  process.exit(1);
}

function distance(a: V3, b: V3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function loaded_document_of(text: string): TabletDocument {
  const loaded_document: TabletDocument = empty_document();
  apply_document_state(text, loaded_document, default_camera());
  return loaded_document;
}

const document_path = process.argv[2];
const sphere_id_argument = process.argv[3];
if (document_path === undefined || sphere_id_argument === undefined) {
  console.error("usage: npx tsx tmp/put_sphere_on_eyeball_bone.ts <document path> <sphere id>");
  process.exit(2);
}
const sphere_id = Number(sphere_id_argument);
const original_text = fs.readFileSync(document_path, "utf8");
const file = JSON.parse(original_text) as DocumentFile;
if (JSON.stringify(file, null, 1) !== original_text) refuse("the file is not in JSON.stringify(..., null, 1) formatting");
const file_document = file.document;

if (!file_document.bones.some((bone) => bone.id === EYEBALL_BONE_ID)) refuse(`no bone "${EYEBALL_BONE_ID}"`);
const sphere = (file_document.spheres ?? []).find((candidate) => candidate.id === sphere_id);
if (sphere === undefined) refuse(`no sphere ${sphere_id}`);
const center_vertex_id = sphere.center_vertex;
const center = file_document.vertices.find((vertex) => vertex.id === center_vertex_id);
if (center === undefined) refuse(`no vertex ${center_vertex_id}`);
if (center.bone_id === EYEBALL_BONE_ID) {
  console.log(`sphere ${sphere_id}'s center vertex ${center_vertex_id} is already on the ${EYEBALL_BONE_ID} bone; nothing written`);
  process.exit(0);
}
const is_stroke_end = file_document.strokes.some((stroke) => stroke.p0_vertex === center_vertex_id || stroke.p3_vertex === center_vertex_id);
if (is_stroke_end) refuse(`vertex ${center_vertex_id} is also a stroke end`);
const is_pinned = file_document.vertex_pins.some((pin) => pin.vertex === center_vertex_id)
  || file_document.vertex_surface_pins.some((pin) => pin.vertex === center_vertex_id);
if (is_pinned) refuse(`vertex ${center_vertex_id} is pinned`);

const original_document = loaded_document_of(original_text);
const world_center = vertex_world_position(original_document, vertex_by_id(original_document, center_vertex_id));
const eyeball_from_world = mat4_invert(world_from_bone(original_document, EYEBALL_BONE_ID));
center.bone_id = EYEBALL_BONE_ID;
center.position = mat4_transform_point(eyeball_from_world, world_center);
const new_text = JSON.stringify(file, null, 1);

// Loaded the way the sketchpad loads a file: the sphere is on the eyeball bone and its
// center is where it was.
const new_document = loaded_document_of(new_text);
const new_sphere = new_document.spheres.find((candidate) => candidate.id === sphere_id)!;
if (!sphere_is_on_bone(new_sphere, new_document, EYEBALL_BONE_ID)) refuse("the loaded document does not put the sphere on the eyeball bone");
const new_world_center = vertex_world_position(new_document, vertex_by_id(new_document, center_vertex_id));
const world_move = distance(world_center, new_world_center);
console.log(`center vertex ${center_vertex_id}: world position moved by ${world_move.toExponential(2)}`);
if (world_move > LARGEST_WORLD_MOVE) refuse(`the center moved by ${world_move} in world space`);

// The lines that differ, as a line diff with one changed run would show them.
const original_lines = original_text.split("\n");
const new_lines = new_text.split("\n");
let first_differing_line = 0;
while (original_lines[first_differing_line] === new_lines[first_differing_line]) first_differing_line += 1;
let lines_matching_at_end = 0;
while (
  original_lines[original_lines.length - 1 - lines_matching_at_end] === new_lines[new_lines.length - 1 - lines_matching_at_end]
) {
  lines_matching_at_end += 1;
}
const removed_lines = original_lines.slice(first_differing_line, original_lines.length - lines_matching_at_end);
const added_lines = new_lines.slice(first_differing_line, new_lines.length - lines_matching_at_end);
for (const line of removed_lines) console.log(`- ${line}`);
for (const line of added_lines) console.log(`+ ${line}`);

fs.writeFileSync(document_path, new_text);
console.log(`wrote ${document_path}: sphere ${sphere_id}'s center vertex ${center_vertex_id} is on the ${EYEBALL_BONE_ID} bone`);
