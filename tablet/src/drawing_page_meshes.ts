// Reference meshes the drawing pages (src/drawing_pages.ts) put behind the drawing, in
// the skull's Frankfurt frame (mm * WORLD_PER_MM, same as the skull-* pages). Each takes
// the page name, which only labels the console errors of a missing mesh.
import { RawObjMesh, ReferenceMesh, fetch_reference_text, frankfurt_coordinates, parse_obj_mesh_raw, reference_mesh_from_positions } from "./reference";
import { Skull, WORLD_PER_MM, load_eyeball, load_mandible, load_skull, load_teeth_upper } from "./reference_skull_view";
import { v3_scale } from "./math";

export { load_skin_reference_mesh } from "./skin_reference_mesh";

// The body below the head (plan-body-reference-model.md): every bone below the skull, and
// the skin regions the head skin file does not have. Same frame and unit as the head files
// (data/reference-models/README.md), so they take the head's transform as they are.
const BODY_SKELETON_NAME = "z-anatomy-body-skeleton";
const BODY_SKIN_NAME = "z-anatomy-body-skin";

function reference_mesh_from_skull_frame_mesh(mesh: Skull): ReferenceMesh {
  return reference_mesh_from_positions(mesh.positions.map((p) => v3_scale(p, WORLD_PER_MM)), mesh.triangle_indices);
}

function concatenate_reference_meshes(meshes: ReferenceMesh[]): ReferenceMesh {
  return {
    triangle_positions: meshes.flatMap((mesh) => mesh.triangle_positions),
    triangle_normals: meshes.flatMap((mesh) => mesh.triangle_normals),
    triangle_colors: meshes.flatMap((mesh) => mesh.triangle_colors),
  };
}

// The bones of the arms in the body skeleton, by .obj object name with its `.l` / `.r` side
// suffix removed (each side has its own mesh, by the suffix: STORED_SIDE_OBJECT_SUFFIX): the shoulder blade, the arm and forearm bones,
// and the eight carpals. The metacarpals and the hand phalanges are matched by substring in
// is_arm_bone_name. The clavicle is not an arm bone here: it stays with the trunk.
const ARM_BONE_NAMES = new Set([
  "Scapula",
  "Humerus",
  "Radius",
  "Ulna",
  "Scaphoid bone",
  "Lunate bone",
  "Triquetrum bone",
  "Pisiform bone",
  "Trapezium bone",
  "Trapezoid bone",
  "Capitate bone",
  "Hamate bone",
]);

// An arm bone: in ARM_BONE_NAMES, a metacarpal ("First metacarpal bone" ...), or a phalanx
// "... finger of hand" (the foot's bones say "metatarsal" / "of foot").
export function is_arm_bone_name(object_name: string): boolean {
  const name_without_side = object_name.replace(/\.[lr]$/, "");
  if (ARM_BONE_NAMES.has(name_without_side)) return true;
  if (name_without_side.includes("metacarpal")) return true;
  return name_without_side.endsWith("of hand");
}

// The bones of the legs in the body skeleton, by .obj object name with its `.l` / `.r` side
// suffix removed (each side has its own mesh, by the suffix: STORED_SIDE_OBJECT_SUFFIX): the thigh and leg bones, and the tarsals. The
// metatarsals and the foot phalanges are matched by substring in is_leg_bone_name. The hip
// bone is not a leg bone here: it stays with the trunk, as the pelvis.
const LEG_BONE_NAMES = new Set([
  "Femur",
  "Patella",
  "Tibia",
  "Fibula",
  "Calcaneus",
  "Talus",
  "Cuboid bone",
  "Navicular bone",
  "Medial cuneiform bone",
  "Intermediate cuneiform bone",
  "Lateral cuneiform bone",
  "Sesamoid bones of foot",
]);

// A leg bone: in LEG_BONE_NAMES, a metatarsal ("First metatarsal bone" ...), or a phalanx
// "... of foot".
export function is_leg_bone_name(object_name: string): boolean {
  const name_without_side = object_name.replace(/\.[lr]$/, "");
  if (LEG_BONE_NAMES.has(name_without_side)) return true;
  if (name_without_side.includes("metatarsal")) return true;
  return name_without_side.endsWith("of foot");
}

// A body .obj in the skull's Frankfurt frame, world units: the same transform as the head
// skin (load_skin_reference_mesh). The skull is loaded for its frame only. The positions
// of the returned mesh are in world units.
async function load_body_obj_in_skull_frame(page_name: string, mesh_name: string): Promise<RawObjMesh | null> {
  const [skull, obj_text] = await Promise.all([load_skull(page_name), fetch_reference_text(`/reference/${mesh_name}.obj`)]);
  if (skull === null || obj_text === null) return null;
  const raw = parse_obj_mesh_raw(obj_text);
  if (raw === null) {
    console.error(`${page_name}: ${mesh_name} mesh unreadable`);
    return null;
  }
  const positions_world = raw.positions.map((p) => v3_scale(frankfurt_coordinates(skull.frame, p), WORLD_PER_MM));
  console.log(`${page_name}: loaded ${mesh_name}, ${raw.triangle_indices.length / 3} triangles`);
  return { positions: positions_world, triangle_indices: raw.triangle_indices, triangle_object_names: raw.triangle_object_names };
}

// The triangles of `obj_world` (positions in world units) whose object name passes
// `keeps_object_name`. Every triangle is REFERENCE_COLOR.
function reference_mesh_of_objects(obj_world: RawObjMesh, keeps_object_name: (object_name: string) => boolean): ReferenceMesh {
  const triangle_indices: number[] = [];
  obj_world.triangle_object_names.forEach((object_name, triangle) => {
    if (!keeps_object_name(object_name)) return;
    triangle_indices.push(obj_world.triangle_indices[3 * triangle], obj_world.triangle_indices[3 * triangle + 1], obj_world.triangle_indices[3 * triangle + 2]);
  });
  return reference_mesh_from_positions(obj_world.positions, triangle_indices);
}

// The body skeleton is fetched and parsed once for all of its loaders below; the first
// caller's page name labels its console messages.
let body_skeleton_obj_world_promise: Promise<RawObjMesh | null> | null = null;

export function load_body_skeleton_obj_world(page_name: string): Promise<RawObjMesh | null> {
  if (body_skeleton_obj_world_promise === null) body_skeleton_obj_world_promise = load_body_obj_in_skull_frame(page_name, BODY_SKELETON_NAME);
  return body_skeleton_obj_world_promise;
}

// The trunk: every bone below the skull except the arms (is_arm_bone_name) and the legs
// (is_leg_bone_name); the clavicle and the hip bone are in here.
export async function load_body_skeleton_trunk_mesh(page_name: string): Promise<ReferenceMesh | null> {
  const obj_world = await load_body_skeleton_obj_world(page_name);
  if (obj_world === null) return null;
  return reference_mesh_of_objects(obj_world, (object_name) => {
    if (is_arm_bone_name(object_name)) return false;
    return !is_leg_bone_name(object_name);
  });
}

// The limb bones come in two meshes, one per side, so the sketchpad can hide the mirrored
// side's (its "mirror" switch). In the skull's Frankfurt frame the `.l` objects lie at +x,
// the side a mirrored document stores (checked 2026-12-03: every `.l` object of the file has
// its mean x > 0, every `.r` one its mean x < 0; the stored side of `skull-zanatomy` is +x,
// where its vertex `porion_r` is, so the bone file and the landmarks name the sides the other
// way round). Stored side = `.l`, mirrored side = `.r`.
export const STORED_SIDE_OBJECT_SUFFIX = ".l";
export const MIRRORED_SIDE_OBJECT_SUFFIX = ".r";

// The bones of one limb on one side: the objects that pass `is_limb_bone_name` and end in
// `side_suffix`. `limb_name` and `limb_bone_names_name` only label the console error.
async function load_body_skeleton_limb_mesh_of_side(page_name: string, is_limb_bone_name: (object_name: string) => boolean, side_suffix: string, limb_name: string, limb_bone_names_name: string): Promise<ReferenceMesh | null> {
  const obj_world = await load_body_skeleton_obj_world(page_name);
  if (obj_world === null) return null;
  const mesh = reference_mesh_of_objects(obj_world, (object_name) => is_limb_bone_name(object_name) && object_name.endsWith(side_suffix));
  if (mesh.triangle_colors.length === 0) console.error(`${page_name}: ${BODY_SKELETON_NAME} has no ${limb_name} bones ending in "${side_suffix}" (${limb_bone_names_name} matched no object name)`);
  return mesh;
}

// The arm bones of the body skeleton on the stored side: scapula to hand (is_arm_bone_name).
export function load_body_skeleton_arms_mesh_of_stored_side(page_name: string): Promise<ReferenceMesh | null> {
  return load_body_skeleton_limb_mesh_of_side(page_name, is_arm_bone_name, STORED_SIDE_OBJECT_SUFFIX, "arm", "ARM_BONE_NAMES");
}

// The arm bones of the body skeleton on the mirrored side.
export function load_body_skeleton_arms_mesh_of_mirrored_side(page_name: string): Promise<ReferenceMesh | null> {
  return load_body_skeleton_limb_mesh_of_side(page_name, is_arm_bone_name, MIRRORED_SIDE_OBJECT_SUFFIX, "arm", "ARM_BONE_NAMES");
}

// The leg bones of the body skeleton on the stored side: femur to foot (is_leg_bone_name).
export function load_body_skeleton_legs_mesh_of_stored_side(page_name: string): Promise<ReferenceMesh | null> {
  return load_body_skeleton_limb_mesh_of_side(page_name, is_leg_bone_name, STORED_SIDE_OBJECT_SUFFIX, "leg", "LEG_BONE_NAMES");
}

// The leg bones of the body skeleton on the mirrored side.
export function load_body_skeleton_legs_mesh_of_mirrored_side(page_name: string): Promise<ReferenceMesh | null> {
  return load_body_skeleton_limb_mesh_of_side(page_name, is_leg_bone_name, MIRRORED_SIDE_OBJECT_SUFFIX, "leg", "LEG_BONE_NAMES");
}

export async function load_body_skin_mesh(page_name: string): Promise<ReferenceMesh | null> {
  const obj_world = await load_body_obj_in_skull_frame(page_name, BODY_SKIN_NAME);
  if (obj_world === null) return null;
  return reference_mesh_from_positions(obj_world.positions, obj_world.triangle_indices);
}

// Skull + mandible + upper teeth (the skull mesh stops at the alveolar edge, and the
// mandible's own teeth come with it). A missing extra mesh is just left out.
export async function load_skull_mandible_teeth_mesh(page_name: string): Promise<ReferenceMesh | null> {
  const skull = await load_skull(page_name);
  if (skull === null) return null;
  const [mandible, teeth_upper] = await Promise.all([load_mandible(page_name, skull.frame), load_teeth_upper(page_name, skull.frame)]);
  const meshes = [skull, mandible, teeth_upper]
    .filter((mesh): mesh is Skull => mesh !== null)
    .map(reference_mesh_from_skull_frame_mesh);
  return concatenate_reference_meshes(meshes);
}

// The eyeball mesh has no landmarks of its own: the skull is loaded for
// its Frankfurt frame only (the frame every document vertex was drawn in).
export async function load_eyeball_mesh_in_skull_frame(page_name: string): Promise<ReferenceMesh | null> {
  const skull = await load_skull(page_name);
  if (skull === null) return null;
  const eyeball = await load_eyeball(page_name, skull.frame);
  if (eyeball === null) return null;
  return reference_mesh_from_skull_frame_mesh(eyeball);
}
