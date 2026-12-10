// A search grid over a reference mesh (plan-difference-shading.md step 1): the nearest point
// of the mesh to a point without walking all its triangles (mesh_projection.ts
// nearest_point_on_mesh does that walk, and gives the same answers). Built once per mesh
// when the mesh loads; the difference shading (difference_shading.ts) asks it for every
// grid point of a patch.
//
// The mesh's bounding box is cut into equal cubic cells; each cell lists the triangles
// whose bounding box overlaps it. A query visits the cells in growing shells around the
// cell of the point (the cube of cells at Chebyshev distance r, r = 0, 1, ...) and stops
// once no cell left unvisited can hold a nearer triangle: every triangle not yet tested
// lies outside the box of cells visited so far.
//
// It also knows the outside of the mesh at the nearest point, for the sign of the surface
// difference: the angle-weighted pseudonormal of the feature the nearest point lies on
// (Baerentzen and Aanaes, "Signed distance computation using the angle weighted
// pseudonormal", 2005): the face normal inside a triangle, the sum of the face normals of
// the triangles that share an edge on an edge, and the sum of the face normals weighted by
// the corner angle at a vertex. Unlike the normal of whichever triangle won, it gives the
// right side at a sharp edge or corner too, on a mesh wound the same way throughout. The
// reference files are not (one side of the head-scan meshes is wound inside-out): the grid
// turns the inward-facing pieces round first (mesh_outward_winding.ts).
import { V3, v3 } from "./math";
import type { ReferenceMesh, TriangleRange } from "./reference";
import { inward_facing_triangles } from "./mesh_outward_winding";
import { outer_wall_of_triangles } from "./mesh_outer_wall";
import { build_triangle_cells } from "./triangle_cells";

// The part of a triangle a nearest point lies on.
export type TriangleFeature = "face" | "vertex_a" | "vertex_b" | "vertex_c" | "edge_ab" | "edge_bc" | "edge_ca";

export type MeshSearchGrid = {
  triangle_count: number;
  // How many triangles faced inward and were turned round (b and c swapped).
  turned_triangle_count: number;
  // 9 numbers per triangle: corners a, b, c in the mesh's corner order, but b and c swapped
  // on a triangle that was turned round.
  corners: Float64Array;
  // 3 numbers per triangle: the unit normal cross(b - a, c - a), zero for a degenerate one.
  face_normals: Float64Array;
  // 9 numbers per triangle: the pseudonormals of its edges ab, bc, ca (not unit).
  edge_pseudonormals: Float64Array;
  // 9 numbers per triangle: the pseudonormals of its corners a, b, c (not unit).
  vertex_pseudonormals: Float64Array;
  // The cells: cell (i, j, k) spans origin + [i, i + 1) * cell_size on x, and so on.
  origin_x: number;
  origin_y: number;
  origin_z: number;
  cell_size: number;
  cells_x: number;
  cells_y: number;
  cells_z: number;
  // The triangles of cell c are cell_triangles[cell_starts[c] .. cell_starts[c + 1]);
  // c = i + cells_x * (j + cells_y * k).
  cell_starts: Int32Array;
  cell_triangles: Int32Array;
  // A query marks each triangle it tested with its own stamp, so a triangle listed in
  // several cells is tested once.
  triangle_stamps: Uint32Array;
  stamp: number;
};

export type MeshNearestPoint = { point: V3; triangle: number; distance: number; feature: TriangleFeature };

export function build_mesh_search_grid(mesh: ReferenceMesh): MeshSearchGrid {
  return build_mesh_search_grid_of_corners(corners_of_mesh(mesh), mesh.triangle_ranges_facing_out ?? []);
}

// The mesh's triangle corners as 9 numbers per triangle, a new array: what
// build_mesh_search_grid_of_corners takes, and what the difference shading hands its worker
// (difference_shading_worker.ts), which cannot take the V3 objects cheaply.
export function corners_of_mesh(mesh: ReferenceMesh): Float64Array {
  const corners = new Float64Array(mesh.triangle_positions.length * 3);
  mesh.triangle_positions.forEach((position, corner) => {
    corners[corner * 3] = position.x;
    corners[corner * 3 + 1] = position.y;
    corners[corner * 3 + 2] = position.z;
  });
  return corners;
}

// build_mesh_search_grid from the corners (corners_of_mesh), which the grid keeps and
// changes: pass a copy if the caller still needs them.
export function build_mesh_search_grid_of_corners(corners: Float64Array, triangle_ranges_facing_out: TriangleRange[]): MeshSearchGrid {
  const triangle_count = corners.length / 9;
  // The grid keeps its own copy of the corners, with the pieces that face inward turned
  // round (mesh_outward_winding.ts); the drawn mesh is not changed.
  const vertex_of_corner = welded_vertex_of_corner(corners, triangle_count);
  const is_inward = inward_facing_triangles(corners, vertex_of_corner, triangle_count);
  // Triangles already wound to face out (a measuring copy, ReferenceMesh) stay as they are:
  // a copy is an open sheet, whose pieces the winding fix can only guess by ray votes.
  for (const range of triangle_ranges_facing_out) {
    for (let triangle = range.first_triangle; triangle < range.first_triangle + range.triangle_count; triangle++) is_inward[triangle] = false;
  }
  let turned_triangle_count = 0;
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    if (!is_inward[triangle]) continue;
    turn_triangle_round(corners, vertex_of_corner, triangle);
    turned_triangle_count++;
  }
  return search_grid_of_wound_corners(corners, vertex_of_corner, triangle_count, turned_triangle_count);
}

// EXPERIMENT (plan-difference-shading.md, outer wall step; not used by the app): a search
// grid over the outer wall only. The winding comes from what each face sees out
// (mesh_outer_wall.ts) instead of mesh_outward_winding.ts, and the inner-wall triangles are
// left out. `world_per_mm`: the mesh's units, 1 for mm, WORLD_PER_MM for the app's metres.
export type OuterWallSearchGrid = { grid: MeshSearchGrid; dropped_triangle_count: number };
export function build_outer_wall_search_grid(mesh: ReferenceMesh, world_per_mm: number): OuterWallSearchGrid {
  const triangle_count = mesh.triangle_positions.length / 3;
  const corners = new Float64Array(triangle_count * 9);
  mesh.triangle_positions.forEach((position, corner) => {
    corners[corner * 3] = position.x;
    corners[corner * 3 + 1] = position.y;
    corners[corner * 3 + 2] = position.z;
  });
  const vertex_of_corner = welded_vertex_of_corner(corners, triangle_count);
  const outer_wall = outer_wall_of_triangles(corners, vertex_of_corner, triangle_count, world_per_mm);
  const kept_count = triangle_count - outer_wall.dropped_triangle_count;
  const kept_corners = new Float64Array(kept_count * 9);
  const kept_vertex_of_corner = new Int32Array(kept_count * 3);
  let kept = 0;
  let turned_triangle_count = 0;
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    if (outer_wall.is_dropped[triangle] === 1) continue;
    kept_corners.set(corners.subarray(triangle * 9, triangle * 9 + 9), kept * 9);
    kept_vertex_of_corner.set(vertex_of_corner.subarray(triangle * 3, triangle * 3 + 3), kept * 3);
    if (outer_wall.is_turned[triangle] === 1) {
      turn_triangle_round(kept_corners, kept_vertex_of_corner, kept);
      turned_triangle_count++;
    }
    kept++;
  }
  const grid = search_grid_of_wound_corners(kept_corners, kept_vertex_of_corner, kept_count, turned_triangle_count);
  return { grid, dropped_triangle_count: outer_wall.dropped_triangle_count };
}

// The grid over corners already wound to face out.
function search_grid_of_wound_corners(corners: Float64Array, vertex_of_corner: Int32Array, triangle_count: number, turned_triangle_count: number): MeshSearchGrid {
  const face_normals = triangle_face_normals(corners, triangle_count);
  const pseudonormals = triangle_pseudonormals(corners, vertex_of_corner, face_normals, triangle_count);
  // Each triangle goes into every cell its bounding box overlaps (triangle_cells.ts).
  const cells = build_triangle_cells(corners, triangle_count);
  return {
    triangle_count,
    turned_triangle_count,
    corners,
    face_normals,
    edge_pseudonormals: pseudonormals.edge_pseudonormals,
    vertex_pseudonormals: pseudonormals.vertex_pseudonormals,
    origin_x: cells.origin_x,
    origin_y: cells.origin_y,
    origin_z: cells.origin_z,
    cell_size: cells.cell_size,
    cells_x: cells.cells_x,
    cells_y: cells.cells_y,
    cells_z: cells.cells_z,
    cell_starts: cells.cell_starts,
    cell_triangles: cells.cell_triangles,
    triangle_stamps: new Uint32Array(triangle_count),
    stamp: 0,
  };
}

function triangle_face_normals(corners: Float64Array, triangle_count: number): Float64Array {
  const face_normals = new Float64Array(triangle_count * 3);
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    const at = triangle * 9;
    const ab_x = corners[at + 3] - corners[at], ab_y = corners[at + 4] - corners[at + 1], ab_z = corners[at + 5] - corners[at + 2];
    const ac_x = corners[at + 6] - corners[at], ac_y = corners[at + 7] - corners[at + 1], ac_z = corners[at + 8] - corners[at + 2];
    const normal_x = ab_y * ac_z - ab_z * ac_y;
    const normal_y = ab_z * ac_x - ab_x * ac_z;
    const normal_z = ab_x * ac_y - ab_y * ac_x;
    const length = Math.sqrt(normal_x * normal_x + normal_y * normal_y + normal_z * normal_z);
    if (length < 1e-300) continue; // degenerate: zero normal, no say in any pseudonormal
    face_normals[triangle * 3] = normal_x / length;
    face_normals[triangle * 3 + 1] = normal_y / length;
    face_normals[triangle * 3 + 2] = normal_z / length;
  }
  return face_normals;
}

// Swap corners b and c of the triangle, in the corners and in vertex_of_corner.
function turn_triangle_round(corners: Float64Array, vertex_of_corner: Int32Array, triangle: number): void {
  const at = triangle * 9;
  for (let axis = 0; axis < 3; axis++) {
    const b_value = corners[at + 3 + axis];
    corners[at + 3 + axis] = corners[at + 6 + axis];
    corners[at + 6 + axis] = b_value;
  }
  const b_vertex = vertex_of_corner[triangle * 3 + 1];
  vertex_of_corner[triangle * 3 + 1] = vertex_of_corner[triangle * 3 + 2];
  vertex_of_corner[triangle * 3 + 2] = b_vertex;
}

// The welded mesh: corners at exactly the same coordinates are one vertex (the files repeat
// a vertex at a seam between their objects). An edge's pseudonormal sums the face normals of
// every triangle that has the edge; a vertex's sums them weighted by the angle at the corner.
function triangle_pseudonormals(corners: Float64Array, vertex_of_corner: Int32Array, face_normals: Float64Array, triangle_count: number): { edge_pseudonormals: Float64Array; vertex_pseudonormals: Float64Array } {
  let vertex_count = 0;
  for (const vertex of vertex_of_corner) vertex_count = Math.max(vertex_count, vertex + 1);
  const vertex_sums = new Float64Array(vertex_count * 3);
  const edge_sums = new Map<number, number[]>();
  const edge_key = (vertex_u: number, vertex_v: number): number => Math.min(vertex_u, vertex_v) * vertex_count + Math.max(vertex_u, vertex_v);
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    const normal_x = face_normals[triangle * 3], normal_y = face_normals[triangle * 3 + 1], normal_z = face_normals[triangle * 3 + 2];
    for (let corner = 0; corner < 3; corner++) {
      const vertex = vertex_of_corner[triangle * 3 + corner];
      const angle = corner_angle(corners, triangle, corner);
      vertex_sums[vertex * 3] += angle * normal_x;
      vertex_sums[vertex * 3 + 1] += angle * normal_y;
      vertex_sums[vertex * 3 + 2] += angle * normal_z;
      const next_vertex = vertex_of_corner[triangle * 3 + (corner + 1) % 3];
      const key = edge_key(vertex, next_vertex);
      let sum = edge_sums.get(key);
      if (sum === undefined) {
        sum = [0, 0, 0];
        edge_sums.set(key, sum);
      }
      sum[0] += normal_x;
      sum[1] += normal_y;
      sum[2] += normal_z;
    }
  }
  const edge_pseudonormals = new Float64Array(triangle_count * 9);
  const vertex_pseudonormals = new Float64Array(triangle_count * 9);
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    for (let corner = 0; corner < 3; corner++) {
      const vertex = vertex_of_corner[triangle * 3 + corner];
      const next_vertex = vertex_of_corner[triangle * 3 + (corner + 1) % 3];
      const edge_sum = edge_sums.get(edge_key(vertex, next_vertex))!;
      edge_pseudonormals.set(edge_sum, triangle * 9 + corner * 3);
      vertex_pseudonormals.set(vertex_sums.subarray(vertex * 3, vertex * 3 + 3), triangle * 9 + corner * 3);
    }
  }
  return { edge_pseudonormals, vertex_pseudonormals };
}

export function welded_vertex_of_corner(corners: Float64Array, triangle_count: number): Int32Array {
  const vertex_by_coordinates = new Map<string, number>();
  const vertex_of_corner = new Int32Array(triangle_count * 3);
  for (let corner = 0; corner < triangle_count * 3; corner++) {
    const key = `${corners[corner * 3]},${corners[corner * 3 + 1]},${corners[corner * 3 + 2]}`;
    let vertex = vertex_by_coordinates.get(key);
    if (vertex === undefined) {
      vertex = vertex_by_coordinates.size;
      vertex_by_coordinates.set(key, vertex);
    }
    vertex_of_corner[corner] = vertex;
  }
  return vertex_of_corner;
}

// The angle of the triangle at its corner `corner` (0 = a, 1 = b, 2 = c), 0 when degenerate.
function corner_angle(corners: Float64Array, triangle: number, corner: number): number {
  const at = triangle * 9 + corner * 3;
  const next = triangle * 9 + ((corner + 1) % 3) * 3;
  const previous = triangle * 9 + ((corner + 2) % 3) * 3;
  const u_x = corners[next] - corners[at], u_y = corners[next + 1] - corners[at + 1], u_z = corners[next + 2] - corners[at + 2];
  const w_x = corners[previous] - corners[at], w_y = corners[previous + 1] - corners[at + 1], w_z = corners[previous + 2] - corners[at + 2];
  const u_length = Math.sqrt(u_x * u_x + u_y * u_y + u_z * u_z);
  const w_length = Math.sqrt(w_x * w_x + w_y * w_y + w_z * w_z);
  if (u_length < 1e-300 || w_length < 1e-300) return 0;
  const cosine = (u_x * w_x + u_y * w_y + u_z * w_z) / (u_length * w_length);
  return Math.acos(Math.min(1, Math.max(-1, cosine)));
}

// The closest point of triangle `triangle` to (p_x, p_y, p_z) (Ericson, Real-Time Collision
// Detection 5.1.5, as mesh_projection.ts nearest_point_on_triangle, in plain numbers so a
// query makes no objects per triangle). Writes x, y, z and the feature's index in
// TRIANGLE_FEATURES into `out`.
const TRIANGLE_FEATURES: TriangleFeature[] = ["face", "vertex_a", "vertex_b", "vertex_c", "edge_ab", "edge_bc", "edge_ca"];

function closest_point_on_triangle(corners: Float64Array, triangle: number, p_x: number, p_y: number, p_z: number, out: Float64Array): void {
  const at = triangle * 9;
  const a_x = corners[at], a_y = corners[at + 1], a_z = corners[at + 2];
  const b_x = corners[at + 3], b_y = corners[at + 4], b_z = corners[at + 5];
  const c_x = corners[at + 6], c_y = corners[at + 7], c_z = corners[at + 8];
  const ab_x = b_x - a_x, ab_y = b_y - a_y, ab_z = b_z - a_z;
  const ac_x = c_x - a_x, ac_y = c_y - a_y, ac_z = c_z - a_z;
  const ap_x = p_x - a_x, ap_y = p_y - a_y, ap_z = p_z - a_z;
  const d1 = ab_x * ap_x + ab_y * ap_y + ab_z * ap_z;
  const d2 = ac_x * ap_x + ac_y * ap_y + ac_z * ap_z;
  if (d1 <= 0 && d2 <= 0) {
    out[0] = a_x; out[1] = a_y; out[2] = a_z; out[3] = 1;
    return;
  }
  const bp_x = p_x - b_x, bp_y = p_y - b_y, bp_z = p_z - b_z;
  const d3 = ab_x * bp_x + ab_y * bp_y + ab_z * bp_z;
  const d4 = ac_x * bp_x + ac_y * bp_y + ac_z * bp_z;
  if (d3 >= 0 && d4 <= d3) {
    out[0] = b_x; out[1] = b_y; out[2] = b_z; out[3] = 2;
    return;
  }
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const t = d1 / (d1 - d3);
    out[0] = a_x + ab_x * t; out[1] = a_y + ab_y * t; out[2] = a_z + ab_z * t; out[3] = 4;
    return;
  }
  const cp_x = p_x - c_x, cp_y = p_y - c_y, cp_z = p_z - c_z;
  const d5 = ab_x * cp_x + ab_y * cp_y + ab_z * cp_z;
  const d6 = ac_x * cp_x + ac_y * cp_y + ac_z * cp_z;
  if (d6 >= 0 && d5 <= d6) {
    out[0] = c_x; out[1] = c_y; out[2] = c_z; out[3] = 3;
    return;
  }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const t = d2 / (d2 - d6);
    out[0] = a_x + ac_x * t; out[1] = a_y + ac_y * t; out[2] = a_z + ac_z * t; out[3] = 6;
    return;
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const t = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    out[0] = b_x + (c_x - b_x) * t; out[1] = b_y + (c_y - b_y) * t; out[2] = b_z + (c_z - b_z) * t; out[3] = 5;
    return;
  }
  const denominator = 1 / (va + vb + vc);
  const v = vb * denominator;
  const w = vc * denominator;
  out[0] = a_x + ab_x * v + ac_x * w;
  out[1] = a_y + ab_y * v + ac_y * w;
  out[2] = a_z + ab_z * v + ac_z * w;
  out[3] = 0;
}

const closest_point_scratch = new Float64Array(4);

// The point of the mesh nearest to `point`. The mesh has at least one triangle.
export function nearest_point_on_mesh_search_grid(grid: MeshSearchGrid, point: V3): MeshNearestPoint {
  return nearest_point_on_mesh_search_grid_within(grid, point, Infinity)!;
}

// nearest_point_on_mesh_search_grid, but only looking as far as `distance_limit`: null when
// no point of the mesh is nearer than that. A point far from the mesh then costs a few
// rings of cells, not a walk out to the mesh.
export function nearest_point_on_mesh_search_grid_within(grid: MeshSearchGrid, point: V3, distance_limit: number): MeshNearestPoint | null {
  const p_x = point.x, p_y = point.y, p_z = point.z;
  const cell_size = grid.cell_size;
  const cell_of = (value: number, origin: number, cell_count: number): number => Math.min(cell_count - 1, Math.max(0, Math.floor((value - origin) / cell_size)));
  const center_i = cell_of(p_x, grid.origin_x, grid.cells_x);
  const center_j = cell_of(p_y, grid.origin_y, grid.cells_y);
  const center_k = cell_of(p_z, grid.origin_z, grid.cells_z);
  grid.stamp++;
  if (grid.stamp === 0xffffffff) {
    grid.triangle_stamps.fill(0);
    grid.stamp = 1;
  }
  const stamp = grid.stamp;
  // A triangle is taken only when nearer than the best so far, which starts at the limit.
  const distance_limit_squared = distance_limit * distance_limit;
  let best_distance_squared = distance_limit_squared;
  let best_triangle = -1;
  let best_x = 0, best_y = 0, best_z = 0, best_feature = 0;
  const test_cell = (i: number, j: number, k: number): void => {
    const cell = i + grid.cells_x * (j + grid.cells_y * k);
    const end = grid.cell_starts[cell + 1];
    for (let at = grid.cell_starts[cell]; at < end; at++) {
      const triangle = grid.cell_triangles[at];
      if (grid.triangle_stamps[triangle] === stamp) continue;
      grid.triangle_stamps[triangle] = stamp;
      closest_point_on_triangle(grid.corners, triangle, p_x, p_y, p_z, closest_point_scratch);
      const d_x = closest_point_scratch[0] - p_x, d_y = closest_point_scratch[1] - p_y, d_z = closest_point_scratch[2] - p_z;
      const distance_squared = d_x * d_x + d_y * d_y + d_z * d_z;
      if (distance_squared < best_distance_squared) {
        best_distance_squared = distance_squared;
        best_triangle = triangle;
        best_x = closest_point_scratch[0]; best_y = closest_point_scratch[1]; best_z = closest_point_scratch[2];
        best_feature = closest_point_scratch[3];
      }
    }
  };
  const largest_ring = Math.max(grid.cells_x, grid.cells_y, grid.cells_z);
  for (let ring = 0; ring <= largest_ring; ring++) {
    const low_i = Math.max(0, center_i - ring), high_i = Math.min(grid.cells_x - 1, center_i + ring);
    const low_j = Math.max(0, center_j - ring), high_j = Math.min(grid.cells_y - 1, center_j + ring);
    const low_k = Math.max(0, center_k - ring), high_k = Math.min(grid.cells_z - 1, center_k + ring);
    // The cells of this ring: those of the box at Chebyshev distance exactly `ring`.
    for (let i = low_i; i <= high_i; i++) {
      const is_on_i_face = i === center_i - ring || i === center_i + ring;
      for (let j = low_j; j <= high_j; j++) {
        const is_on_j_face = j === center_j - ring || j === center_j + ring;
        if (is_on_i_face || is_on_j_face) {
          for (let k = low_k; k <= high_k; k++) test_cell(i, j, k);
          continue;
        }
        if (center_k - ring >= 0) test_cell(i, j, center_k - ring);
        if (ring > 0 && center_k + ring < grid.cells_z) test_cell(i, j, center_k + ring);
      }
    }
    // Every triangle not tested yet lies wholly in cells outside the box visited so far:
    // in one of the slabs of the grid beyond a face of that box. None is nearer than the
    // nearest such slab.
    const box_low_x = grid.origin_x + low_i * cell_size, box_high_x = grid.origin_x + (high_i + 1) * cell_size;
    const box_low_y = grid.origin_y + low_j * cell_size, box_high_y = grid.origin_y + (high_j + 1) * cell_size;
    const box_low_z = grid.origin_z + low_k * cell_size, box_high_z = grid.origin_z + (high_k + 1) * cell_size;
    const grid_high_x = grid.origin_x + grid.cells_x * cell_size;
    const grid_high_y = grid.origin_y + grid.cells_y * cell_size;
    const grid_high_z = grid.origin_z + grid.cells_z * cell_size;
    // How far the point is from the grid on each axis (0 when within its span).
    const outside_x = Math.max(0, grid.origin_x - p_x, p_x - grid_high_x);
    const outside_y = Math.max(0, grid.origin_y - p_y, p_y - grid_high_y);
    const outside_z = Math.max(0, grid.origin_z - p_z, p_z - grid_high_z);
    let untested_lower_bound_squared = Infinity;
    const consider_slab = (gap_along_axis: number, outside_other_axis: number, outside_third_axis: number): void => {
      const gap = Math.max(0, gap_along_axis);
      untested_lower_bound_squared = Math.min(untested_lower_bound_squared, gap * gap + outside_other_axis * outside_other_axis + outside_third_axis * outside_third_axis);
    };
    if (low_i > 0) consider_slab(p_x - box_low_x, outside_y, outside_z);
    if (high_i < grid.cells_x - 1) consider_slab(box_high_x - p_x, outside_y, outside_z);
    if (low_j > 0) consider_slab(p_y - box_low_y, outside_x, outside_z);
    if (high_j < grid.cells_y - 1) consider_slab(box_high_y - p_y, outside_x, outside_z);
    if (low_k > 0) consider_slab(p_z - box_low_z, outside_x, outside_y);
    if (high_k < grid.cells_z - 1) consider_slab(box_high_z - p_z, outside_x, outside_y);
    if (best_distance_squared <= untested_lower_bound_squared) break;
  }
  if (best_triangle < 0) return null;
  return {
    point: v3(best_x, best_y, best_z),
    triangle: best_triangle,
    distance: Math.sqrt(best_distance_squared),
    feature: TRIANGLE_FEATURES[best_feature],
  };
}

// The direction that points out of the mesh at the nearest point: the pseudonormal of its
// feature (not unit; zero only where the faces around it cancel).
export function outward_pseudonormal_at(grid: MeshSearchGrid, nearest: MeshNearestPoint): V3 {
  const triangle = nearest.triangle;
  switch (nearest.feature) {
    case "face": return v3(grid.face_normals[triangle * 3], grid.face_normals[triangle * 3 + 1], grid.face_normals[triangle * 3 + 2]);
    case "vertex_a": return pseudonormal_of(grid.vertex_pseudonormals, triangle, 0);
    case "vertex_b": return pseudonormal_of(grid.vertex_pseudonormals, triangle, 1);
    case "vertex_c": return pseudonormal_of(grid.vertex_pseudonormals, triangle, 2);
    case "edge_ab": return pseudonormal_of(grid.edge_pseudonormals, triangle, 0);
    case "edge_bc": return pseudonormal_of(grid.edge_pseudonormals, triangle, 1);
    case "edge_ca": return pseudonormal_of(grid.edge_pseudonormals, triangle, 2);
  }
}

function pseudonormal_of(pseudonormals: Float64Array, triangle: number, slot: number): V3 {
  const at = triangle * 9 + slot * 3;
  return v3(pseudonormals[at], pseudonormals[at + 1], pseudonormals[at + 2]);
}

// The distance from `point` to the mesh, positive when the point is on the outside of the
// mesh (the side its normals point to), negative inside.
export function signed_distance_to_mesh(grid: MeshSearchGrid, point: V3): number {
  return signed_distance_to_mesh_within(grid, point, Infinity)!;
}

// signed_distance_to_mesh, looking only as far as `distance_limit`
// (nearest_point_on_mesh_search_grid_within): null when the mesh is farther than that.
export function signed_distance_to_mesh_within(grid: MeshSearchGrid, point: V3, distance_limit: number): number | null {
  const signed_nearest = signed_nearest_point_on_mesh_search_grid_within(grid, point, distance_limit);
  if (signed_nearest === null) return null;
  return signed_nearest.signed_distance;
}

// signed_distance_to_mesh_within with the triangle the nearest point lies on (its index in
// the mesh the grid was built from: build_mesh_search_grid keeps the mesh's triangle order).
export type SignedNearestPoint = { signed_distance: number; triangle: number };
export function signed_nearest_point_on_mesh_search_grid_within(grid: MeshSearchGrid, point: V3, distance_limit: number): SignedNearestPoint | null {
  const nearest = nearest_point_on_mesh_search_grid_within(grid, point, distance_limit);
  if (nearest === null) return null;
  const outward = outward_pseudonormal_at(grid, nearest);
  const side = (point.x - nearest.point.x) * outward.x + (point.y - nearest.point.y) * outward.y + (point.z - nearest.point.z) * outward.z;
  if (side < 0) return { signed_distance: -nearest.distance, triangle: nearest.triangle };
  return { signed_distance: nearest.distance, triangle: nearest.triangle };
}
