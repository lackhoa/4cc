// Reference meshes the drawing pages (src/drawing_pages.ts) put behind the drawing, in
// the skull's Frankfurt frame (mm * WORLD_PER_MM, same as the skull-* pages). Each takes
// the page name, which only labels the console errors of a missing mesh.
import { FrankfurtFrame, RawObjMesh, ReferenceMesh, TriangleRange, fetch_reference_text, frankfurt_coordinates, measuring_copy_name, parse_obj_mesh_raw, reference_mesh_facing_out, reference_mesh_from_positions, reference_mesh_with_untrusted_inside_sign } from "./reference";
import { MANDIBLE_NAME, SKULL_NAME, Skull, WORLD_PER_MM, load_eyeball, load_mandible, load_skull, load_teeth_upper } from "./reference_skull_view";
import { V3, v3, v3_scale } from "./math";
import { ImportedMesh, LandmarkFit, Layer } from "./document";
import { ThinPlateWarp, imported_mesh_vertex_placement_of_landmark_fits, thin_plate_warps_of_landmark_fits } from "./landmark_fit";
import { is_arm_skin_region_name, is_leg_skin_region_name } from "./limb_skin_region_names";

export { load_skin_reference_mesh } from "./skin_reference_mesh";

// The body below the head (plan-body-reference-model.md): every bone below the skull, and
// the skin regions the head skin file does not have. Same frame and unit as the head files
// (data/reference-models/README.md), so they take the head's transform as they are.
const BODY_SKELETON_NAME = "z-anatomy-body-skeleton";
const BODY_SKIN_NAME = "z-anatomy-body-skin";

function reference_mesh_from_skull_frame_mesh(mesh: Skull): ReferenceMesh {
  return reference_mesh_from_positions(mesh.positions.map((p) => v3_scale(p, WORLD_PER_MM)), mesh.triangle_indices);
}

// The meshes' triangles in order; each mesh's triangle ranges with an untrusted inside sign,
// and its ranges facing out, move along with its triangles. Measuring copies are not
// concatenated here (the caller builds the measuring mesh of the whole).
function concatenate_reference_meshes(meshes: ReferenceMesh[]): ReferenceMesh {
  const triangle_ranges_with_untrusted_inside_sign: TriangleRange[] = [];
  const triangle_ranges_facing_out: TriangleRange[] = [];
  let first_triangle_of_mesh = 0;
  for (const mesh of meshes) {
    for (const range of mesh.triangle_ranges_with_untrusted_inside_sign ?? []) {
      triangle_ranges_with_untrusted_inside_sign.push({ first_triangle: first_triangle_of_mesh + range.first_triangle, triangle_count: range.triangle_count });
    }
    for (const range of mesh.triangle_ranges_facing_out ?? []) {
      triangle_ranges_facing_out.push({ first_triangle: first_triangle_of_mesh + range.first_triangle, triangle_count: range.triangle_count });
    }
    first_triangle_of_mesh += mesh.triangle_colors.length;
  }
  return {
    triangle_positions: meshes.flatMap((mesh) => mesh.triangle_positions),
    triangle_normals: meshes.flatMap((mesh) => mesh.triangle_normals),
    triangle_colors: meshes.flatMap((mesh) => mesh.triangle_colors),
    triangle_ranges_with_untrusted_inside_sign,
    triangle_ranges_facing_out,
  };
}

// A mesh's measuring copy (ReferenceMesh measuring_mesh) in the skull's Frankfurt frame,
// marked as facing out; null when it is missing or unreadable.
async function load_measuring_copy_in_skull_frame(page_name: string, mesh_name: string, frame: FrankfurtFrame): Promise<ReferenceMesh | null> {
  const copy_name = measuring_copy_name(mesh_name);
  const obj_text = await fetch_reference_text(`/reference/${copy_name}.obj`);
  const raw = obj_text === null ? null : parse_obj_mesh_raw(obj_text);
  if (raw === null) {
    console.error(`${page_name}: ${copy_name} mesh missing or unreadable; measured against ${mesh_name} itself (its difference shading stays plain)`);
    return null;
  }
  const positions_world = raw.positions.map((p) => v3_scale(frankfurt_coordinates(frame, p), WORLD_PER_MM));
  return reference_mesh_facing_out(reference_mesh_from_positions(positions_world, raw.triangle_indices));
}

// Arm and leg bones by name (ARM_BONE_NAMES, LEG_BONE_NAMES): in limb_bone_names.ts, which the
// dev server uses too.
import { is_arm_bone_name, is_leg_bone_name } from "./limb_bone_names";
export { is_arm_bone_name, is_leg_bone_name };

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

// The limb bones come in two meshes, one per side, so the sketchpad can hide the mirrored
// side's (its "mirror" switch). In the skull's Frankfurt frame the `.l` objects lie at +x,
// the side a mirrored document stores (checked 2026-12-03: every `.l` object of the file has
// its mean x > 0, every `.r` one its mean x < 0; the stored side of `z-anatomy-man` is +x,
// where its vertex `porion_r` is, so the bone file and the landmarks name the sides the other
// way round). Stored side = `.l`, mirrored side = `.r`.
export const STORED_SIDE_OBJECT_SUFFIX = ".l";
export const MIRRORED_SIDE_OBJECT_SUFFIX = ".r";

// A trunk bone: every bone below the skull except the arms (is_arm_bone_name) and the legs
// (is_leg_bone_name); the clavicle and the hip bone are in here.
export function is_trunk_bone_name(object_name: string): boolean {
  if (is_arm_bone_name(object_name)) return false;
  return !is_leg_bone_name(object_name);
}

// Imported meshes (ImportedMesh in document.ts, plan-bones-as-imported-meshes.md): the bones
// of the document's list are part of the drawing, on their body part's layer
// (load_imported_meshes_of_layer_and_side), and are left out of the reference bones, both
// sides. The list's `reference_file` for these bones:
const BODY_SKELETON_FILE_NAME = `${BODY_SKELETON_NAME}.obj`;

// Where an imported mesh's vertex is drawn, from where the reference file has it (world
// units, the skull's Frankfurt frame, as load_body_obj_in_skull_frame gives it). This is
// the one place that makes an imported mesh's positions: the document's landmark fits move
// it (imported_mesh_vertex_placement_of_landmark_fits). The mirrored side is the mirror
// image of the placed stored side. The triangle normals are worked out again from the
// placed positions (reference_mesh_from_positions), so a warped bone is lit as it lies.
type ImportedMeshVertexPlacement = (position_in_reference_file: V3) => V3;

// What the last document asked for has worked out, kept for its next loads (trunk, arms, legs,
// each side): each landmark fit's warp, solved once, and where each bone's vertices are placed
// (by object name, then by index in the file), so the mirrored side reuses the stored side's.
type RememberedLandmarkFits = {
  landmark_fits: readonly LandmarkFit[];
  landmark_fits_json: string;
  warps: ThinPlateWarp[];
  placed_positions_by_bone: Map<string, Map<number, V3>>;
};
let last_landmark_fits: RememberedLandmarkFits | null = null;

// NOTE: compared as text, not by reference: a page may change a fit in place. The text is long
// (217 kB on character-1), so ask once per load, not once per bone.
function remembered_landmark_fits(landmark_fits: readonly LandmarkFit[]): RememberedLandmarkFits {
  const landmark_fits_json = JSON.stringify(landmark_fits);
  if (last_landmark_fits === null || last_landmark_fits.landmark_fits_json !== landmark_fits_json) {
    last_landmark_fits = { landmark_fits, landmark_fits_json, warps: thin_plate_warps_of_landmark_fits(landmark_fits), placed_positions_by_bone: new Map() };
  }
  return last_landmark_fits;
}

// Whether a landmark fit moves a bone: the bone's name decides before its layer does.
function landmark_fit_moves_imported_mesh(landmark_fit: LandmarkFit, layer: Layer, object_name: string): boolean {
  if (landmark_fit.imported_mesh_names_left_out?.includes(object_name)) return false;
  if (landmark_fit.imported_mesh_names_added?.includes(object_name)) return true;
  return landmark_fit.imported_mesh_layers === undefined || landmark_fit.imported_mesh_layers.includes(layer);
}

// The placement of one bone of a layer (`object_name` is the stored side's): by the landmark
// fits that move it, in their order, with their turns of this bone.
export function imported_mesh_vertex_placement_of_bone(landmark_fits: readonly LandmarkFit[], layer: Layer, object_name: string): ImportedMeshVertexPlacement {
  return vertex_placement_of_bone(remembered_landmark_fits(landmark_fits), layer, object_name);
}

function vertex_placement_of_bone(remembered: RememberedLandmarkFits, layer: Layer, object_name: string): ImportedMeshVertexPlacement {
  const moving_fits: LandmarkFit[] = [];
  const moving_warps: ThinPlateWarp[] = [];
  remembered.landmark_fits.forEach((landmark_fit, place) => {
    if (!landmark_fit_moves_imported_mesh(landmark_fit, layer, object_name)) return;
    moving_fits.push(landmark_fit);
    moving_warps.push(remembered.warps[place]);
  });
  return imported_mesh_vertex_placement_of_landmark_fits(moving_fits, moving_warps, object_name);
}

// The other side's object of a stored-side object ("Femur.l" -> "Femur.r"); null for a
// midline object (no side suffix), which has no other side.
function mirrored_side_object_name(object_name: string): string | null {
  if (!object_name.endsWith(STORED_SIDE_OBJECT_SUFFIX)) return null;
  return object_name.slice(0, -STORED_SIDE_OBJECT_SUFFIX.length) + MIRRORED_SIDE_OBJECT_SUFFIX;
}

// The document's imported meshes that are body-skeleton objects, by object name, and the
// objects the reference bones leave out for them: each listed object and its other side.
type BodySkeletonImportedObjects = {
  imported_object_names: Set<string>;
  object_names_left_out_of_reference_bones: Set<string>;
};

// A pointer that names another file, an object the file does not have, or a mirrored-side
// object (only the stored side is listed) is reported on the console and not drawn; its
// bone stays a reference bone.
function body_skeleton_imported_objects(page_name: string, obj_world: RawObjMesh, imported_meshes: readonly ImportedMesh[]): BodySkeletonImportedObjects {
  const object_names_of_file = new Set(obj_world.triangle_object_names);
  const imported_objects: BodySkeletonImportedObjects = { imported_object_names: new Set(), object_names_left_out_of_reference_bones: new Set() };
  for (const imported_mesh of imported_meshes) {
    const object_name = imported_mesh.object_name;
    if (imported_mesh.reference_file !== BODY_SKELETON_FILE_NAME) {
      console.error(`${page_name}: imported mesh "${object_name}" is in "${imported_mesh.reference_file}"; only ${BODY_SKELETON_FILE_NAME} is drawn, left out`);
      continue;
    }
    if (!object_names_of_file.has(object_name)) {
      console.error(`${page_name}: imported mesh "${object_name}": ${BODY_SKELETON_FILE_NAME} has no such object, left out`);
      continue;
    }
    if (object_name.endsWith(MIRRORED_SIDE_OBJECT_SUFFIX)) {
      console.error(`${page_name}: imported mesh "${object_name}" is a mirrored-side object; the list names the stored side ("${STORED_SIDE_OBJECT_SUFFIX}"), left out`);
      continue;
    }
    imported_objects.imported_object_names.add(object_name);
    imported_objects.object_names_left_out_of_reference_bones.add(object_name);
    const other_side_object_name = mirrored_side_object_name(object_name);
    if (other_side_object_name !== null) imported_objects.object_names_left_out_of_reference_bones.add(other_side_object_name);
  }
  return imported_objects;
}

// The triangles of the objects of `place_vertex_by_object_name`, as imported meshes of one side, one
// mesh: on the stored side each vertex where its object's placement puts it; on the mirrored side
// the mirror image across x = 0 of that (a midline object has none). Each vertex of the
// file is placed once, shared by its triangles.
function imported_meshes_of_side(obj_world: RawObjMesh, place_vertex_by_object_name: ReadonlyMap<string, ImportedMeshVertexPlacement>, placed_positions_by_bone: Map<string, Map<number, V3>>, is_mirrored_side: boolean): ReferenceMesh {
  const positions: V3[] = [];
  const position_index_by_file_index = new Map<number, number>();
  function position_index_of(file_index: number, object_name: string, place_vertex: ImportedMeshVertexPlacement): number {
    const known_position_index = position_index_by_file_index.get(file_index);
    if (known_position_index !== undefined) return known_position_index;
    let placed_positions = placed_positions_by_bone.get(object_name);
    if (placed_positions === undefined) {
      placed_positions = new Map();
      placed_positions_by_bone.set(object_name, placed_positions);
    }
    let placed_position = placed_positions.get(file_index);
    if (placed_position === undefined) {
      placed_position = place_vertex(obj_world.positions[file_index]);
      placed_positions.set(file_index, placed_position);
    }
    if (is_mirrored_side) positions.push(v3(-placed_position.x, placed_position.y, placed_position.z));
    else positions.push(placed_position);
    position_index_by_file_index.set(file_index, positions.length - 1);
    return positions.length - 1;
  }
  const triangle_indices: number[] = [];
  const triangle_bone_names: string[] = [];
  obj_world.triangle_object_names.forEach((object_name, triangle) => {
    const place_vertex = place_vertex_by_object_name.get(object_name);
    if (place_vertex === undefined) return;
    const corner_a = position_index_of(obj_world.triangle_indices[3 * triangle], object_name, place_vertex);
    const corner_b = position_index_of(obj_world.triangle_indices[3 * triangle + 1], object_name, place_vertex);
    const corner_c = position_index_of(obj_world.triangle_indices[3 * triangle + 2], object_name, place_vertex);
    // NOTE: a mirror image turns the corners' order around; swapping two corners keeps the
    // triangle's normal pointing out of the bone.
    if (is_mirrored_side) triangle_indices.push(corner_a, corner_c, corner_b);
    else triangle_indices.push(corner_a, corner_b, corner_c);
    triangle_bone_names.push(object_name);
  });
  return { ...reference_mesh_from_positions(positions, triangle_indices), triangle_bone_names };
}

// The names of `object_names` that pass `keeps_object_name` and, on the mirrored side, have
// a mirror image (not on the midline).
function imported_object_names_of_side(object_names: ReadonlySet<string>, keeps_object_name: (object_name: string) => boolean, is_mirrored_side: boolean): Set<string> {
  const kept_object_names = new Set<string>();
  for (const object_name of object_names) {
    if (!keeps_object_name(object_name)) continue;
    if (is_mirrored_side && mirrored_side_object_name(object_name) === null) continue;
    kept_object_names.add(object_name);
  }
  return kept_object_names;
}

// The trunk's reference bones, both sides: every trunk bone (is_trunk_bone_name) but the
// document's imported meshes and their other sides.
export async function load_body_skeleton_trunk_mesh(page_name: string, imported_meshes: readonly ImportedMesh[]): Promise<ReferenceMesh | null> {
  const obj_world = await load_body_skeleton_obj_world(page_name);
  if (obj_world === null) return null;
  const imported_objects = body_skeleton_imported_objects(page_name, obj_world, imported_meshes);
  return reference_mesh_of_objects(obj_world, (object_name) => is_trunk_bone_name(object_name) && !imported_objects.object_names_left_out_of_reference_bones.has(object_name));
}

// The body skeleton's bones that belong to a layer, by object name; null = it has none.
function body_skeleton_bone_names_of_layer(layer: Layer): ((object_name: string) => boolean) | null {
  if (layer === "skull") return is_trunk_bone_name;
  if (layer === "arm") return is_arm_bone_name;
  if (layer === "leg") return is_leg_bone_name;
  return null;
}

// The document's imported meshes of one layer on one side, as one mesh, moved by the
// document's landmark fits; null = the layer has none. A midline bone is on the stored side.
export async function load_imported_meshes_of_layer_and_side(page_name: string, layer: Layer, is_mirrored_side: boolean, imported_meshes: readonly ImportedMesh[], landmark_fits: readonly LandmarkFit[]): Promise<ReferenceMesh | null> {
  // NOTE: the bone file is large; a document without imported meshes must not fetch it.
  if (imported_meshes.length === 0) return null;
  const is_bone_name_of_layer = body_skeleton_bone_names_of_layer(layer);
  if (is_bone_name_of_layer === null) return null;
  const obj_world = await load_body_skeleton_obj_world(page_name);
  if (obj_world === null) return null;
  const imported_objects = body_skeleton_imported_objects(page_name, obj_world, imported_meshes);
  const object_names = imported_object_names_of_side(imported_objects.imported_object_names, is_bone_name_of_layer, is_mirrored_side);
  if (object_names.size === 0) return null;
  const place_vertex_by_object_name = new Map<string, ImportedMeshVertexPlacement>();
  const remembered = remembered_landmark_fits(landmark_fits);
  for (const object_name of object_names) place_vertex_by_object_name.set(object_name, vertex_placement_of_bone(remembered, layer, object_name));
  return imported_meshes_of_side(obj_world, place_vertex_by_object_name, remembered.placed_positions_by_bone, is_mirrored_side);
}

// The reference bones of one limb on one side, as one mesh: those that pass
// `is_limb_bone_name` and end in the side's suffix, but the document's imported meshes and
// their other sides.
// `limb_name` and `limb_bone_names_name` only label the console error.
async function load_body_skeleton_limb_mesh_of_side(page_name: string, imported_meshes: readonly ImportedMesh[], is_limb_bone_name: (object_name: string) => boolean, is_mirrored_side: boolean, limb_name: string, limb_bone_names_name: string): Promise<ReferenceMesh | null> {
  const obj_world = await load_body_skeleton_obj_world(page_name);
  if (obj_world === null) return null;
  let side_suffix = STORED_SIDE_OBJECT_SUFFIX;
  if (is_mirrored_side) side_suffix = MIRRORED_SIDE_OBJECT_SUFFIX;
  const is_limb_bone_of_side = (object_name: string): boolean => is_limb_bone_name(object_name) && object_name.endsWith(side_suffix);
  if (!obj_world.triangle_object_names.some(is_limb_bone_of_side)) console.error(`${page_name}: ${BODY_SKELETON_NAME} has no ${limb_name} bones ending in "${side_suffix}" (${limb_bone_names_name} matched no object name)`);
  const imported_objects = body_skeleton_imported_objects(page_name, obj_world, imported_meshes);
  return reference_mesh_of_objects(obj_world, (object_name) => is_limb_bone_of_side(object_name) && !imported_objects.object_names_left_out_of_reference_bones.has(object_name));
}

// The arm bones of the body skeleton on the stored side: scapula to hand (is_arm_bone_name).
export function load_body_skeleton_arms_mesh_of_stored_side(page_name: string, imported_meshes: readonly ImportedMesh[]): Promise<ReferenceMesh | null> {
  return load_body_skeleton_limb_mesh_of_side(page_name, imported_meshes, is_arm_bone_name, /* is_mirrored_side */ false, "arm", "ARM_BONE_NAMES");
}

// The arm bones of the body skeleton on the mirrored side.
export function load_body_skeleton_arms_mesh_of_mirrored_side(page_name: string, imported_meshes: readonly ImportedMesh[]): Promise<ReferenceMesh | null> {
  return load_body_skeleton_limb_mesh_of_side(page_name, imported_meshes, is_arm_bone_name, /* is_mirrored_side */ true, "arm", "ARM_BONE_NAMES");
}

// The leg bones of the body skeleton on the stored side: femur to foot (is_leg_bone_name).
export function load_body_skeleton_legs_mesh_of_stored_side(page_name: string, imported_meshes: readonly ImportedMesh[]): Promise<ReferenceMesh | null> {
  return load_body_skeleton_limb_mesh_of_side(page_name, imported_meshes, is_leg_bone_name, /* is_mirrored_side */ false, "leg", "LEG_BONE_NAMES");
}

// The leg bones of the body skeleton on the mirrored side.
export function load_body_skeleton_legs_mesh_of_mirrored_side(page_name: string, imported_meshes: readonly ImportedMesh[]): Promise<ReferenceMesh | null> {
  return load_body_skeleton_limb_mesh_of_side(page_name, imported_meshes, is_leg_bone_name, /* is_mirrored_side */ true, "leg", "LEG_BONE_NAMES");
}

// The skin below the head in three parts, both sides in each part, split by skin region
// name (limb_skin_region_names.ts).
export type BodySkinParts = { trunk: ReferenceMesh; arms: ReferenceMesh; legs: ReferenceMesh };

// The body skin is fetched, parsed and split once for all of its loaders below; the first
// caller's page name labels its console messages.
let body_skin_parts_promise: Promise<BodySkinParts | null> | null = null;

function load_body_skin_parts(page_name: string): Promise<BodySkinParts | null> {
  if (body_skin_parts_promise === null) body_skin_parts_promise = load_and_split_body_skin(page_name);
  return body_skin_parts_promise;
}

async function load_and_split_body_skin(page_name: string): Promise<BodySkinParts | null> {
  const obj_world = await load_body_obj_in_skull_frame(page_name, BODY_SKIN_NAME);
  if (obj_world === null) return null;
  const is_trunk_skin_region_name = (object_name: string): boolean => !is_arm_skin_region_name(object_name) && !is_leg_skin_region_name(object_name);
  const trunk = reference_mesh_of_objects(obj_world, is_trunk_skin_region_name);
  // NOTE: the trunk is drawn alone but measured against as the whole body skin. Cutting the
  // measured mesh too would leave holes at the shoulders and hips, where the search grid
  // could take the inside for the outside.
  const whole_body_skin = reference_mesh_from_positions(obj_world.positions, obj_world.triangle_indices);
  return {
    trunk: { ...trunk, measuring_mesh: whole_body_skin },
    arms: reference_mesh_of_objects(obj_world, is_arm_skin_region_name),
    legs: reference_mesh_of_objects(obj_world, is_leg_skin_region_name),
  };
}

// The trunk skin; its measuring mesh is the whole body skin, arms and legs included.
export async function load_body_skin_trunk_mesh(page_name: string): Promise<ReferenceMesh | null> {
  const body_skin_parts = await load_body_skin_parts(page_name);
  if (body_skin_parts === null) return null;
  return body_skin_parts.trunk;
}

export async function load_body_skin_arms_mesh(page_name: string): Promise<ReferenceMesh | null> {
  const body_skin_parts = await load_body_skin_parts(page_name);
  if (body_skin_parts === null) return null;
  return body_skin_parts.arms;
}

export async function load_body_skin_legs_mesh(page_name: string): Promise<ReferenceMesh | null> {
  const body_skin_parts = await load_body_skin_parts(page_name);
  if (body_skin_parts === null) return null;
  return body_skin_parts.legs;
}

// Skull + mandible + upper teeth (the skull mesh stops at the alveolar edge, and the
// mandible's own teeth come with it). A missing extra mesh is just left out.
// The skull and the mandible (its lower teeth with it) have inner walls: their triangles are
// marked as having an untrusted inside sign (ReferenceMesh, plan-difference-shading.md Q7 A);
// the upper teeth are not.
// Difference shading measures against the measuring mesh (plan step 8): the skull's and the
// mandible's measuring copies (outer wall only) and the upper teeth as they are. A copy
// that did not load is replaced there by its mesh, untrusted as above.
export async function load_skull_mandible_teeth_mesh(page_name: string): Promise<ReferenceMesh | null> {
  const skull = await load_skull(page_name);
  if (skull === null) return null;
  const [mandible, teeth_upper, skull_copy, mandible_copy] = await Promise.all([
    load_mandible(page_name, skull.frame),
    load_teeth_upper(page_name, skull.frame),
    load_measuring_copy_in_skull_frame(page_name, SKULL_NAME, skull.frame),
    load_measuring_copy_in_skull_frame(page_name, MANDIBLE_NAME, skull.frame),
  ]);
  const meshes_with_inside_sign_trust = [
    { mesh: skull, has_untrusted_inside_sign: true, measuring_copy: skull_copy },
    { mesh: mandible, has_untrusted_inside_sign: true, measuring_copy: mandible_copy },
    { mesh: teeth_upper, has_untrusted_inside_sign: false, measuring_copy: null },
  ];
  const meshes: ReferenceMesh[] = [];
  const measuring_meshes: ReferenceMesh[] = [];
  for (const { mesh, has_untrusted_inside_sign, measuring_copy } of meshes_with_inside_sign_trust) {
    if (mesh === null) continue;
    let reference_mesh = reference_mesh_from_skull_frame_mesh(mesh);
    if (has_untrusted_inside_sign) reference_mesh = reference_mesh_with_untrusted_inside_sign(reference_mesh);
    meshes.push(reference_mesh);
    measuring_meshes.push(measuring_copy ?? reference_mesh);
  }
  const skull_mandible_teeth = concatenate_reference_meshes(meshes);
  if (skull_copy === null && mandible_copy === null) return skull_mandible_teeth;
  return { ...skull_mandible_teeth, measuring_mesh: concatenate_reference_meshes(measuring_meshes) };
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
