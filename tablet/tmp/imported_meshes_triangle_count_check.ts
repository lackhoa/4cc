// Check of plan-bones-as-imported-meshes.md step 2, outside the browser: the meshes the
// skull-draw page loads (drawing_pages.ts) with and without a list of imported meshes.
// - Without a list, the layer meshes have the same triangles as before (no imported ones).
// - With a list, the imported bones go to their layer, both sides (a midline bone once),
//   and leave the reference bones: the triangle count of all meshes together stays the same.
// - The mirrored side of an imported bone is the mirror image of its stored side.
// fetch("/reference/<file>") is answered from ../data/reference-models/. Run from tablet/:
//   npx tsx tmp/imported_meshes_triangle_count_check.ts
import { readFileSync } from "node:fs";
import { ImportedMesh, Layer } from "../src/document";
import { find_drawing_page } from "../src/drawing_pages";
import { load_body_skeleton_obj_world, load_imported_meshes_of_layer_and_side } from "../src/drawing_page_meshes";
import { ReferenceMesh } from "../src/reference";

const REFERENCE_MODELS_DIRECTORY = `${import.meta.dirname}/../../data/reference-models`;
globalThis.fetch = (async (url: string) => {
  const file_name = url.slice("/reference/".length);
  const text = readFileSync(`${REFERENCE_MODELS_DIRECTORY}/${file_name}`, "utf8");
  return { ok: true, status: 200, text: async () => text } as Response;
}) as typeof fetch;

let failed_check_count = 0;
function check(is_ok: boolean, what: string): void {
  if (!is_ok) failed_check_count++;
  console.log(`${is_ok ? "ok  " : "FAIL"} ${what}`);
}

const page = find_drawing_page("skull-draw")!;
const PAGE_NAME = "imported-meshes-check";

type MeshesOfPage = { body: ReferenceMesh; layer_sides: Map<string, ReferenceMesh> };

async function load_meshes_of_page(imported_meshes: ImportedMesh[]): Promise<MeshesOfPage> {
  const body = (await page.load_body_mesh!(PAGE_NAME, imported_meshes))!;
  // Each layer's side as one mesh: its reference bones, then its imported bones (the page
  // loads the two apart).
  const layer_sides = new Map<string, ReferenceMesh>();
  for (const layer of ["skull", "arm", "leg"] as Layer[]) {
    for (const is_mirrored of [false, true]) {
      const loaders = page.layer_reference_meshes[layer];
      const load_reference_bones = is_mirrored ? loaders?.mirrored_side : loaders?.stored_side;
      const reference_bones = load_reference_bones ? await load_reference_bones(PAGE_NAME, imported_meshes) : null;
      // No landmark fits: the imported vertices stay where the file has them.
      const imported_bones = await load_imported_meshes_of_layer_and_side(PAGE_NAME, layer, is_mirrored, imported_meshes, []);
      const meshes = [reference_bones, imported_bones].filter((mesh) => mesh !== null);
      layer_sides.set(`${layer} ${is_mirrored ? "mirrored" : "stored"} side`, {
        triangle_positions: meshes.flatMap((mesh) => mesh.triangle_positions),
        triangle_normals: meshes.flatMap((mesh) => mesh.triangle_normals),
        triangle_colors: meshes.flatMap((mesh) => mesh.triangle_colors),
      });
    }
  }
  return { body, layer_sides };
}

function triangle_count(mesh: ReferenceMesh): number {
  return mesh.triangle_colors.length;
}

function describe_meshes(meshes: MeshesOfPage): string {
  const parts = [`trunk body ${triangle_count(meshes.body)}`];
  for (const [name, mesh] of meshes.layer_sides) parts.push(`${name} ${triangle_count(mesh)}`);
  return parts.join(", ");
}

function total_triangle_count(meshes: MeshesOfPage): number {
  let total = triangle_count(meshes.body);
  for (const mesh of meshes.layer_sides.values()) total += triangle_count(mesh);
  return total;
}

// Triangles of an object in the file, by name, counted from the obj's `o` and `f` lines.
function triangle_count_of_object_in_file(object_name: string): number {
  const lines = readFileSync(`${REFERENCE_MODELS_DIRECTORY}/z-anatomy-body-skeleton.obj`, "utf8").split("\n");
  let count = 0;
  let current_object_name = "";
  for (const line of lines) {
    if (line.startsWith("o ")) current_object_name = line.slice(2).trim();
    if (line.startsWith("f ") && current_object_name === object_name) count += line.trim().split(/\s+/).length - 3;
  }
  return count;
}

const without_list = await load_meshes_of_page([]);
console.log(`without a list: ${describe_meshes(without_list)}; total ${total_triangle_count(without_list)}`);
check(triangle_count(without_list.layer_sides.get("skull stored side")!) === 0, "without a list the skull layer has no imported bones (stored side)");
check(triangle_count(without_list.layer_sides.get("skull mirrored side")!) === 0, "without a list the skull layer has no imported bones (mirrored side)");

const imported_meshes_of_trial: ImportedMesh[] = ["Femur.l", "Tibia.l", "Humerus.l", "Fifth rib.l", "Hip bone.l", "Body of sternum"].map((object_name) => ({ reference_file: "z-anatomy-body-skeleton.obj", object_name }));
const with_list = await load_meshes_of_page(imported_meshes_of_trial);
console.log(`with a list:    ${describe_meshes(with_list)}; total ${total_triangle_count(with_list)}`);
check(total_triangle_count(with_list) === total_triangle_count(without_list), "the imported bones take the place of the reference bones: same total triangle count");

// The imported bones by layer: each side's mesh grows by nothing (a limb: the reference bone
// leaves, the imported one comes), the trunk body loses both sides of each listed trunk bone
// (and the sternum), which the skull layer now has.
const femur = triangle_count_of_object_in_file("Femur.l");
const tibia = triangle_count_of_object_in_file("Tibia.l");
const humerus = triangle_count_of_object_in_file("Humerus.l");
const fifth_rib = triangle_count_of_object_in_file("Fifth rib.l");
const hip_bone = triangle_count_of_object_in_file("Hip bone.l");
const sternum = triangle_count_of_object_in_file("Body of sternum");
console.log(`in the file: Femur.l ${femur}, Tibia.l ${tibia}, Humerus.l ${humerus}, Fifth rib.l ${fifth_rib}, Hip bone.l ${hip_bone}, Body of sternum ${sternum}`);
const expected_skull_stored_side = fifth_rib + hip_bone + sternum;
const expected_skull_mirrored_side = fifth_rib + hip_bone;
check(triangle_count(with_list.layer_sides.get("skull stored side")!) === expected_skull_stored_side, `skull layer stored side = Fifth rib.l + Hip bone.l + Body of sternum = ${expected_skull_stored_side}`);
check(triangle_count(with_list.layer_sides.get("skull mirrored side")!) === expected_skull_mirrored_side, `skull layer mirrored side = mirror of Fifth rib.l + Hip bone.l (the sternum has none) = ${expected_skull_mirrored_side}`);
check(triangle_count(without_list.body) - triangle_count(with_list.body) === 2 * (fifth_rib + hip_bone) + sternum, "the trunk body loses both sides of the rib and hip bone, and the sternum");
for (const layer of ["arm", "leg"] as Layer[]) {
  for (const side of ["stored side", "mirrored side"]) {
    const name = `${layer} ${side}`;
    const with_count = triangle_count(with_list.layer_sides.get(name)!);
    const without_count = triangle_count(without_list.layer_sides.get(name)!);
    // The file's .l and .r halves of a bone may differ in triangle count; then the side's
    // count changes by the difference. The check above (same total) covers both sides.
    console.log(`     ${name}: ${without_count} -> ${with_count}`);
  }
}

// The mirrored side's imported vertices are the stored side's with x negated: the skull
// layer's two meshes, rib and hip bone only, compared as sets of positions.
function position_key(x: number, y: number, z: number): string {
  return `${x.toFixed(6)},${y.toFixed(6)},${z.toFixed(6)}`;
}
const stored_side_positions = new Set(with_list.layer_sides.get("skull stored side")!.triangle_positions.map((p) => position_key(-p.x, p.y, p.z)));
const mirrored_side_positions = with_list.layer_sides.get("skull mirrored side")!.triangle_positions;
check(mirrored_side_positions.every((p) => stored_side_positions.has(position_key(p.x, p.y, p.z))), "every vertex of the mirrored side is a stored-side vertex with x negated");
check(mirrored_side_positions.every((p) => p.x < 0), `every vertex of the mirrored side is at x < 0 (${mirrored_side_positions.length} corners)`);
// The normals point out of the bone on both sides (the winding is turned with the mirror):
// each mirrored triangle has a stored-side triangle with its centre and its normal mirrored.
// With the winding left as it is, every mirrored normal would point into the bone.
function triangle_centre_and_normal_keys(mesh: ReferenceMesh, is_mirrored: boolean): string[] {
  const keys: string[] = [];
  let sign_of_x = 1;
  if (is_mirrored) sign_of_x = -1;
  for (let triangle = 0; triangle < mesh.triangle_normals.length; triangle++) {
    const a = mesh.triangle_positions[3 * triangle];
    const b = mesh.triangle_positions[3 * triangle + 1];
    const c = mesh.triangle_positions[3 * triangle + 2];
    const normal = mesh.triangle_normals[triangle];
    const centre_key = position_key(sign_of_x * (a.x + b.x + c.x) / 3, (a.y + b.y + c.y) / 3, (a.z + b.z + c.z) / 3);
    const normal_key = position_key(sign_of_x * normal.x, normal.y, normal.z);
    keys.push(`${centre_key} ${normal_key}`);
  }
  return keys;
}
const stored_side_triangle_keys = new Set(triangle_centre_and_normal_keys(with_list.layer_sides.get("skull stored side")!, /* is_mirrored */ false));
const mirrored_side_triangle_keys = triangle_centre_and_normal_keys(with_list.layer_sides.get("skull mirrored side")!, /* is_mirrored */ true);
const matching_triangle_count = mirrored_side_triangle_keys.filter((key) => stored_side_triangle_keys.has(key)).length;
check(matching_triangle_count === mirrored_side_triangle_keys.length, `each mirrored triangle's normal is its stored triangle's normal mirrored (${matching_triangle_count}/${mirrored_side_triangle_keys.length})`);

// The limb bones: a limb side's count stays the same (the `.l` and `.r` halves have as many
// triangles), so check what is drawn. The imported bones come last in each limb side's mesh:
// its tail is the listed objects' triangles as the file has them, on the mirrored side with
// x negated; without the list it is not.
const obj_world = (await load_body_skeleton_obj_world(PAGE_NAME))!;
function triangle_centre_keys_of_objects_in_file(object_names: string[], is_mirrored: boolean): string[] {
  let sign_of_x = 1;
  if (is_mirrored) sign_of_x = -1;
  const keys: string[] = [];
  obj_world.triangle_object_names.forEach((object_name, triangle) => {
    if (!object_names.includes(object_name)) return;
    const [a, b, c] = [0, 1, 2].map((corner) => obj_world.positions[obj_world.triangle_indices[3 * triangle + corner]]);
    keys.push(position_key(sign_of_x * (a.x + b.x + c.x) / 3, (a.y + b.y + c.y) / 3, (a.z + b.z + c.z) / 3));
  });
  return keys.sort();
}
function tail_triangle_centre_keys(mesh: ReferenceMesh, triangle_count_of_tail: number): string[] {
  const keys: string[] = [];
  for (let triangle = triangle_count(mesh) - triangle_count_of_tail; triangle < triangle_count(mesh); triangle++) {
    const a = mesh.triangle_positions[3 * triangle];
    const b = mesh.triangle_positions[3 * triangle + 1];
    const c = mesh.triangle_positions[3 * triangle + 2];
    keys.push(position_key((a.x + b.x + c.x) / 3, (a.y + b.y + c.y) / 3, (a.z + b.z + c.z) / 3));
  }
  return keys.sort();
}
const imported_bones_of_limb: Record<string, string[]> = { arm: ["Humerus.l"], leg: ["Femur.l", "Tibia.l"] };
for (const [layer, object_names] of Object.entries(imported_bones_of_limb)) {
  for (const is_mirrored of [false, true]) {
    let side = "stored side";
    if (is_mirrored) side = "mirrored side";
    const expected_keys = triangle_centre_keys_of_objects_in_file(object_names, is_mirrored);
    const tail_with_list = tail_triangle_centre_keys(with_list.layer_sides.get(`${layer} ${side}`)!, expected_keys.length);
    const tail_without_list = tail_triangle_centre_keys(without_list.layer_sides.get(`${layer} ${side}`)!, expected_keys.length);
    const what_is_drawn = is_mirrored ? `the mirror image of ${object_names.join(" + ")}` : object_names.join(" + ");
    check(JSON.stringify(tail_with_list) === JSON.stringify(expected_keys), `${layer} ${side} with the list ends in ${what_is_drawn} (${expected_keys.length} triangles)`);
    check(JSON.stringify(tail_without_list) !== JSON.stringify(expected_keys), `${layer} ${side} without the list does not`);
  }
}

console.log(failed_check_count === 0 ? "all checks passed" : `${failed_check_count} check(s) FAILED`);
process.exit(failed_check_count === 0 ? 0 : 1);
