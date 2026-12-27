// Reference model (plan-skull-reference.md): an OBJ mesh fetched from the dev
// server, shown dimmed as a drawing reference. Purely visual — nothing snaps
// to it. Parsing handles only v/f/o lines (positions, faces fan-triangulated, object
// names); normals/uvs/materials are ignored.

import { OrbitCamera, camera_basis } from "./camera";
import { V3, v3, v3_cross, v3_dot, v3_length, v3_lerp, v3_normalize, v3_sub } from "./math";
import { Rgb, VertexSink, push_vertex } from "./vertex_sink";

export const REFERENCE_AMBIENT = 0.2; // dimmer than surfaces (LOFT_AMBIENT 0.35)
export const REFERENCE_COLOR: Rgb = { r: 0.5, g: 0.48, b: 0.46 };
const REFERENCE_HEIGHT_WORLD_UNITS = 0.2; // meters

// Flat per-triangle storage: positions has 3 entries per triangle, normals and colors 1.
// `triangle_ranges_with_untrusted_inside_sign`: the triangles of the source meshes whose
// surface difference cannot be trusted below the surface, because the mesh has inner walls
// (the head skin's closed slabs, the skull, the mandible; plan-difference-shading.md Q7 A).
// A point whose nearest point of the reference is on one of them keeps the patch's plain
// colour (difference_shading.ts). Absent or empty = every triangle is trusted. Kept per
// triangle range so it survives concatenation with trusted meshes (the upper teeth).
// Since step 8 of the plan the head skin, skull and mandible come with a measuring copy
// (`measuring_mesh`), and the untrusted ranges count only when the copy did not load.
// `triangle_ranges_facing_out`: triangles already wound to face out, which the search grid
// must not turn round (mesh_search_grid.ts): the measuring copies are open sheets, which the
// winding fix there (closed pieces by volume, open ones by ray votes) cannot read.
// `measuring_mesh`: what difference shading measures against in place of this mesh: a copy
// with the inner walls taken out (data/reference-models/*.measuring.obj, made by
// tablet/tmp/make_head_measuring_copies.ts), or, for a mesh that is part of a bigger one,
// the whole one (the trunk skin); the page still draws this mesh. One object per
// load, so the search grid cache (keyed by the mesh) builds its grid once.
// `triangle_bone_names`: one per triangle, the body-skeleton object it is of, by its stored side's
// name ("Radius.l") on both sides; only on the document's imported meshes.
export type ReferenceMesh = {
  triangle_positions: V3[];
  triangle_normals: V3[];
  triangle_colors: Rgb[];
  triangle_ranges_with_untrusted_inside_sign?: TriangleRange[];
  triangle_ranges_facing_out?: TriangleRange[];
  measuring_mesh?: ReferenceMesh;
  triangle_bone_names?: string[];
};

// Triangles first_triangle .. first_triangle + triangle_count - 1 of a mesh.
export type TriangleRange = { first_triangle: number; triangle_count: number };

// The mesh with all of its triangles marked as having an untrusted inside sign (see
// ReferenceMesh); the mesh itself is not changed.
export function reference_mesh_with_untrusted_inside_sign(mesh: ReferenceMesh): ReferenceMesh {
  return { ...mesh, triangle_ranges_with_untrusted_inside_sign: [{ first_triangle: 0, triangle_count: mesh.triangle_colors.length }] };
}

// The mesh with all of its triangles marked as already facing out (see ReferenceMesh).
export function reference_mesh_facing_out(mesh: ReferenceMesh): ReferenceMesh {
  return { ...mesh, triangle_ranges_facing_out: [{ first_triangle: 0, triangle_count: mesh.triangle_colors.length }] };
}

// The name of a mesh's measuring copy in data/reference-models/ (see ReferenceMesh).
export function measuring_copy_name(mesh_name: string): string {
  return `${mesh_name}.measuring`;
}

// The OBJ as stored: unique vertices in the file's own units (mm for the Z-Anatomy
// set), triangle corners as 0-based vertex indices, 3 per triangle. This is what the
// construction pages fit shapes to (plan-skull-construction-docs.md).
// `triangle_object_names`: one per triangle, the name on the `o` line its face came under
// ("" before the first `o` line).
export type RawObjMesh = { positions: V3[]; triangle_indices: number[]; triangle_object_names: string[] };

// Returns null when the text yields no triangles (e.g. an error page served
// instead of an OBJ).
export function parse_obj_mesh_raw(obj_text: string): RawObjMesh | null {
  const positions: V3[] = [];
  const triangle_indices: number[] = [];
  const triangle_object_names: string[] = [];
  let object_name = "";
  for (const line of obj_text.split("\n")) {
    const parts = line.trim().split(/\s+/);
    if (parts[0] === "v") {
      positions.push(v3(parseFloat(parts[1]), parseFloat(parts[2]), parseFloat(parts[3])));
    } else if (parts[0] === "o") {
      object_name = parts.slice(1).join(" "); // names may hold spaces: "Oral region.l"
    } else if (parts[0] === "f") {
      // "f 5/1/2 6/2/2 ..." — vertex index is the part before the first slash, 1-based.
      const corner_indices = parts.slice(1).map((part) => parseInt(part.split("/")[0], 10) - 1);
      for (let i = 2; i < corner_indices.length; i++) { // fan-triangulate quads/ngons
        triangle_indices.push(corner_indices[0], corner_indices[i - 1], corner_indices[i]);
        triangle_object_names.push(object_name);
      }
    }
  }
  if (triangle_indices.length === 0) {
    console.error("OBJ parse produced no triangles");
    return null;
  }
  return { positions, triangle_indices, triangle_object_names };
}

export function parse_obj_mesh(obj_text: string): ReferenceMesh | null {
  const raw = parse_obj_mesh_raw(obj_text);
  if (raw === null) return null;
  const triangle_positions = raw.triangle_indices.map((index) => raw.positions[index]);
  const mesh: ReferenceMesh = { triangle_positions, triangle_normals: [], triangle_colors: raw.triangle_object_names.map(() => REFERENCE_COLOR) };
  normalize_reference_mesh(mesh);
  compute_triangle_normals(mesh);
  return mesh;
}

// Center on the origin horizontally, base on the grid plane, height scaled to
// REFERENCE_HEIGHT_WORLD_UNITS — so any model lands orbit-ready with no gizmo.
function normalize_reference_mesh(mesh: ReferenceMesh): void {
  const first = mesh.triangle_positions[0];
  const min = v3(first.x, first.y, first.z);
  const max = v3(first.x, first.y, first.z);
  for (const position of mesh.triangle_positions) {
    min.x = Math.min(min.x, position.x); max.x = Math.max(max.x, position.x);
    min.y = Math.min(min.y, position.y); max.y = Math.max(max.y, position.y);
    min.z = Math.min(min.z, position.z); max.z = Math.max(max.z, position.z);
  }
  const scale = REFERENCE_HEIGHT_WORLD_UNITS / (max.y - min.y);
  const center_x = (min.x + max.x) / 2;
  const center_z = (min.z + max.z) / 2;
  // Positions are shared between triangles (same V3 objects) — dedupe so each
  // is transformed exactly once.
  for (const position of new Set(mesh.triangle_positions)) {
    position.x = (position.x - center_x) * scale;
    position.y = (position.y - min.y) * scale;
    position.z = (position.z - center_z) * scale;
  }
}

// A reference mesh from positions already in world units (no normalization), e.g. the
// Z-Anatomy skull in Frankfurt-frame mm * WORLD_PER_MM. Several meshes (skull + mandible)
// concatenate by calling this once each and joining the arrays.
// `triangle_colors`: one per triangle; null = every triangle is REFERENCE_COLOR.
export function reference_mesh_from_positions(positions_world: V3[], triangle_indices: number[], triangle_colors: Rgb[] | null = null): ReferenceMesh {
  const mesh: ReferenceMesh = {
    triangle_positions: triangle_indices.map((index) => positions_world[index]),
    triangle_normals: [],
    triangle_colors: triangle_colors !== null ? triangle_colors : Array.from({ length: triangle_indices.length / 3 }, () => REFERENCE_COLOR),
  };
  compute_triangle_normals(mesh);
  return mesh;
}

function compute_triangle_normals(mesh: ReferenceMesh): void {
  for (let i = 0; i < mesh.triangle_positions.length; i += 3) {
    const edge_ab = v3_sub(mesh.triangle_positions[i + 1], mesh.triangle_positions[i]);
    const edge_ac = v3_sub(mesh.triangle_positions[i + 2], mesh.triangle_positions[i]);
    const cross = v3_cross(edge_ab, edge_ac);
    mesh.triangle_normals.push(v3_length(cross) > 1e-12 ? v3_normalize(cross) : v3(0, 1, 0));
  }
}

// Text of one file under /reference/ (an .obj or a .landmarks.txt); null on any failure.
export async function fetch_reference_text(url: string): Promise<string | null> {
  try {
    const response = await fetch(url);
    if (!response.ok) {
      console.error(`reference fetch failed: ${url} -> ${response.status}`);
      return null;
    }
    return await response.text();
  } catch (error) {
    console.error(`reference fetch failed: ${url}`, error);
    return null;
  }
}

export async function fetch_reference_mesh(url: string): Promise<ReferenceMesh | null> {
  const text = await fetch_reference_text(url);
  return text === null ? null : parse_obj_mesh(text);
}

// Landmarks (game_reference_landmarks.cpp): labeled points in the mesh's own coordinates,
// stored beside the .obj as `<mesh>.landmarks.txt`, written by the desktop app as
//   landmarks = [ {name = "porion_l", p = {-51.3, 4.6, -19.0}}, ... ]
export type Landmark = { name: string; p: V3 };

export function parse_landmarks_file(text: string): Landmark[] {
  const landmarks: Landmark[] = [];
  const entry = /\{\s*name\s*=\s*"([^"]*)"\s*,\s*p\s*=\s*\{\s*([^,}]+),\s*([^,}]+),\s*([^,}]+)\}\s*\}/g;
  for (const match of text.matchAll(entry)) {
    landmarks.push({ name: match[1], p: v3(parseFloat(match[2]), parseFloat(match[3]), parseFloat(match[4])) });
  }
  return landmarks;
}

export function find_landmark(landmarks: Landmark[], name: string): V3 | null {
  const landmark = landmarks.find((candidate) => candidate.name === name);
  return landmark === undefined ? null : landmark.p;
}

// The Frankfurt frame (reference_frankfurt_frame in C++): origin at the porion middle,
// side = porion_l -> porion_r, up = normal of the plane through the porions and the
// orbitale, front = side x up. Unit axes in mesh coordinates.
export type FrankfurtFrame = { porion_middle: V3; side: V3; up: V3; front: V3 };

// null when a landmark is missing or the three are (nearly) collinear.
export function frankfurt_frame_from_landmarks(landmarks: Landmark[]): FrankfurtFrame | null {
  const porion_l = find_landmark(landmarks, "porion_l");
  const porion_r = find_landmark(landmarks, "porion_r");
  const orbitale = find_landmark(landmarks, "orbitale");
  if (porion_l === null || porion_r === null || orbitale === null) return null;
  const porion_middle = v3_lerp(porion_l, porion_r, 0.5);
  const side_unnormalized = v3_sub(porion_r, porion_l);
  const up_unnormalized = v3_cross(v3_sub(orbitale, porion_middle), side_unnormalized);
  if (v3_length(side_unnormalized) < 0.5 || v3_length(up_unnormalized) < 0.5) return null;
  const side = v3_normalize(side_unnormalized);
  const up = v3_normalize(up_unnormalized);
  return { porion_middle, side, up, front: v3_cross(side, up) };
}

// Mesh point -> (side, up, front) coordinates in mm from the porion middle.
export function frankfurt_coordinates(frame: FrankfurtFrame, point: V3): V3 {
  const q = v3_sub(point, frame.porion_middle);
  return v3(v3_dot(q, frame.side), v3_dot(q, frame.up), v3_dot(q, frame.front));
}

// Inverse of frankfurt_coordinates.
export function frankfurt_to_mesh(frame: FrankfurtFrame, coordinates: V3): V3 {
  return v3(
    frame.porion_middle.x + coordinates.x * frame.side.x + coordinates.y * frame.up.x + coordinates.z * frame.front.x,
    frame.porion_middle.y + coordinates.x * frame.side.y + coordinates.y * frame.up.y + coordinates.z * frame.front.y,
    frame.porion_middle.z + coordinates.x * frame.side.z + coordinates.y * frame.up.z + coordinates.z * frame.front.z,
  );
}

// The reference model's static vertex layout (render.ts ReferenceModel, plan-body-reference-model.md
// step 2): position, the triangle's unit normal, base color, unshaded. The headlight of
// append_reference_mesh is applied in the vertex shader, so this array is built only when
// the set of meshes shown changes, not per frame.
export const FLOATS_PER_REFERENCE_VERTEX = 9;

export function reference_vertices_from_meshes(meshes: ReferenceMesh[]): Float32Array {
  let triangle_count = 0;
  for (const mesh of meshes) triangle_count += mesh.triangle_normals.length;
  const vertices = new Float32Array(triangle_count * 3 * FLOATS_PER_REFERENCE_VERTEX);
  let at = 0;
  for (const mesh of meshes) {
    for (let triangle = 0; triangle < mesh.triangle_normals.length; triangle++) {
      const normal = mesh.triangle_normals[triangle];
      const color = mesh.triangle_colors[triangle];
      for (let corner = 0; corner < 3; corner++) {
        const position = mesh.triangle_positions[triangle * 3 + corner];
        vertices[at++] = position.x;
        vertices[at++] = position.y;
        vertices[at++] = position.z;
        vertices[at++] = normal.x;
        vertices[at++] = normal.y;
        vertices[at++] = normal.z;
        vertices[at++] = color.r;
        vertices[at++] = color.g;
        vertices[at++] = color.b;
      }
    }
  }
  return vertices;
}

// Flat-shaded headlight, same scheme as surfaces but dimmer (two-sided).
// The sketchpad's reference is shaded on the GPU instead (render.ts REFERENCE_VERTEX_SHADER,
// the same formula); head_meshes.ts still shades its meshes here.
export function append_reference_mesh(mesh: ReferenceMesh, camera: OrbitCamera, out: VertexSink): void {
  const camera_forward = camera_basis(camera).forward;
  for (let triangle = 0; triangle < mesh.triangle_normals.length; triangle++) {
    const normal = mesh.triangle_normals[triangle];
    const brightness = REFERENCE_AMBIENT
      + (1 - REFERENCE_AMBIENT) * Math.abs(v3_dot(normal, camera_forward));
    const color = mesh.triangle_colors[triangle];
    const r = color.r * brightness;
    const g = color.g * brightness;
    const b = color.b * brightness;
    for (let corner = 0; corner < 3; corner++) {
      const position = mesh.triangle_positions[triangle * 3 + corner];
      push_vertex(out, position, { r, g, b });
    }
  }
}
