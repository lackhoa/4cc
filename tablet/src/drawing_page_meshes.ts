// Reference meshes the drawing pages (src/drawing_pages.ts) put behind the drawing, in
// the skull's Frankfurt frame (mm * WORLD_PER_MM, same as the skull-* pages). Each takes
// the page name, which only labels the console errors of a missing mesh.
import { ReferenceMesh, fetch_reference_text, frankfurt_coordinates, parse_obj_mesh_raw, reference_mesh_from_positions } from "./reference";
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

// A body .obj in the skull's Frankfurt frame, world units: the same transform as the head
// skin (load_skin_reference_mesh). The skull is loaded for its frame only. Every triangle
// is REFERENCE_COLOR.
async function load_body_mesh_in_skull_frame(page_name: string, mesh_name: string): Promise<ReferenceMesh | null> {
  const [skull, obj_text] = await Promise.all([load_skull(page_name), fetch_reference_text(`/reference/${mesh_name}.obj`)]);
  if (skull === null || obj_text === null) return null;
  const raw = parse_obj_mesh_raw(obj_text);
  if (raw === null) {
    console.error(`${page_name}: ${mesh_name} mesh unreadable`);
    return null;
  }
  const positions_world = raw.positions.map((p) => v3_scale(frankfurt_coordinates(skull.frame, p), WORLD_PER_MM));
  const mesh = reference_mesh_from_positions(positions_world, raw.triangle_indices);
  console.log(`${page_name}: loaded ${mesh_name}, ${raw.triangle_indices.length / 3} triangles`);
  return mesh;
}

export async function load_body_skeleton_mesh(page_name: string): Promise<ReferenceMesh | null> {
  return load_body_mesh_in_skull_frame(page_name, BODY_SKELETON_NAME);
}

export async function load_body_skin_mesh(page_name: string): Promise<ReferenceMesh | null> {
  return load_body_mesh_in_skull_frame(page_name, BODY_SKIN_NAME);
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
