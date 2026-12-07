// The first block on a mesh (plan-first-block-on-a-mesh, in ~/notes/tasks/autodraw_draw_as_data/):
// one block of 6 patches laid on a mesh. Shown on the page test-first-block-on-mesh. Nothing
// here knows what the mesh is of: it reads triangles only.
//
// Step 1: the start box, the box round the mesh along the mesh's own three
// directions (plan Q1, option A). Its corners are where the block's 8 block corners start; the
// later steps move them onto the mesh.
// Step 2: the block corners on the mesh, straight lines between them, the 6 patches filled
// (bilinear), and how far the mesh is from the patches.
// Step 3: the 12 lines fitted onto the mesh as curves (plan Q2, option A: points along the
// straight line each moved to the nearest point of the mesh, one cubic fitted through them, its
// ends fixed), with the app's own fit (patch.ts, the refit of a stroke drawn on a patch); the
// patches filled from their 4 curves with the app's Coons blend; the distance again, and the
// point of the mesh furthest from the block.
// Step 4: the block wrapped onto the mesh's convex hull (convex_hull_of_mesh.ts) instead of the
// mesh, so that the bone is inside it: the same functions, given the hull as the mesh to lay the
// block on (the start box stays the bone's). The distance is still measured from the bone, plus
// how many of its points are outside the block.
import { V3, v3_add, v3_cross, v3_dot, v3_length, v3_lerp, v3_scale, v3_sub } from "./math";
import { nearest_point_on_mesh } from "./mesh_projection";
import { MeshTriangles, side_view_where_mesh_is_thinnest } from "./outline_of_mesh";
import { ON_SURFACE_STROKE_SAMPLES, coons_grid_from_side_samples, planar_fitted_handles_through_projected_samples } from "./patch";
import { ReferenceMesh, reference_mesh_from_positions } from "./reference";

// The box round the mesh along its own three directions, in the mesh's units.
//
// - `own_directions`: unit length, the one the points spread most along first, then the two
//   across (spread most, then least). Square to each other.
//   NOTE: left-handed, [0] × [1] = -[2] (they come from a SideView, where picture_y =
//   picture_x × view_direction). Whatever decides which way a patch faces must allow for it.
// - `half_sizes`: half the box's side along each own direction, in the same order.
// - `start_box_corners`: the 8 corners of the box. Corner i is centre +- half_sizes along each
//   direction: bit 0 of i set = + along own_directions[0] (the long one), bit 1 along [1],
//   bit 2 along [2]. The same numbering as the plan's figure, so steps 2 to 5 can follow it.
// - `start_box_edges`: the 12 edges as pairs of corner numbers, from a corner whose bit `axis`
//   is 0 to the one where it is 1; `axis` says which own direction the edge runs along.
export type StartBox = {
  centre: V3;
  own_directions: V3[];
  half_sizes: number[];
  start_box_corners: V3[];
  start_box_edges: { from: number; to: number; axis: number }[];
};

// The positions named by the mesh's triangles, each once. The loaders pass a part of a larger
// mesh as the whole mesh's positions with that part's indices (MeshTriangles), so the
// positions alone would be the whole skeleton.
function used_positions_of_mesh(mesh: MeshTriangles): V3[] {
  return [...new Set(mesh.triangle_indices)].map((index) => mesh.positions[index]);
}

// The start box of `mesh` (plan Q1, A).
//
// The own directions are the principal directions of the mesh's points (eigenvectors of their
// covariance), taken from side_view_where_mesh_is_thinnest, which already computes them for the
// 2D page: its picture_x is the direction of most spread, its view_direction the one of least,
// and its picture_y (x × view) the one between. Same as the plan's figure: every vertex weighs
// the same, whatever the size of its triangles.
//
// - Why the box along these directions and not along x, y, z: it then fits the shape however
//   the shape lies in space, and asks nothing about what the shape is.
// - Weakness (from side_view_where_mesh_is_thinnest): when two spreads are about equal, the two
//   directions are not well defined, so a small change to the mesh can turn the box about the
//   third.
export function start_box_of_mesh(mesh: MeshTriangles): StartBox {
  const thinnest_view = side_view_where_mesh_is_thinnest(mesh);
  const own_directions = [thinnest_view.picture_x, thinnest_view.picture_y, thinnest_view.view_direction];
  const mean_of_points = thinnest_view.centre;

  // Lowest and highest along each own direction, measured from the mean of the points.
  const lowest = [Infinity, Infinity, Infinity];
  const highest = [-Infinity, -Infinity, -Infinity];
  for (const position of used_positions_of_mesh(mesh)) {
    const offset = v3_sub(position, mean_of_points);
    own_directions.forEach((direction, axis) => {
      const along = v3_dot(offset, direction);
      lowest[axis] = Math.min(lowest[axis], along);
      highest[axis] = Math.max(highest[axis], along);
    });
  }
  // The box's centre is the middle of the extents, not the mean of the points (a shape with
  // more points at one end has its mean off the middle).
  let centre = mean_of_points;
  own_directions.forEach((direction, axis) => {
    centre = v3_add(centre, v3_scale(direction, (lowest[axis] + highest[axis]) / 2));
  });
  const half_sizes = own_directions.map((_, axis) => (highest[axis] - lowest[axis]) / 2);

  const start_box_corners: V3[] = [];
  for (let start_box_corner_number = 0; start_box_corner_number < 8; start_box_corner_number++) {
    let start_box_corner = centre;
    own_directions.forEach((direction, axis) => {
      const sign = start_box_corner_number & (1 << axis) ? 1 : -1;
      start_box_corner = v3_add(start_box_corner, v3_scale(direction, sign * half_sizes[axis]));
    });
    start_box_corners.push(start_box_corner);
  }
  const start_box_edges: StartBox["start_box_edges"] = [];
  for (let from = 0; from < 8; from++) {
    for (let axis = 0; axis < 3; axis++) {
      if (from & (1 << axis)) continue;
      start_box_edges.push({ from, to: from | (1 << axis), axis });
    }
  }
  return { centre, own_directions, half_sizes, start_box_corners, start_box_edges };
}

// Half the box's space diagonal: no point of the box is further than this from its centre.
export function start_box_half_diagonal(start_box: StartBox): number {
  return Math.hypot(...start_box.half_sizes);
}

// ---- step 2: the block, its block corners on the mesh, straight lines, flat-ish patches ----

// One block: 8 block corners, 12 lines, 6 patches of 4 sides (the plan's Names).
//
// - `block_corners`: numbered as the start box's corners (StartBox), each the start box corner
//   of the same number moved to the nearest point of the mesh (plan Q1, A).
// - `block_corner_moves`: how far each block corner moved from its start box corner, in the
//   mesh's units.
// - `block_lines`: the 12 lines, the same pairs as `start_box_edges`. Straight in step 2.
// - `block_line_handles`: per line (same order), the two inner control points of its cubic from
//   block corner `from` (p0) to `to` (p3). A thirds of the way along for a straight line
//   (block_on_mesh_from_start_box), fitted onto the mesh by block_with_curves_fitted_to_mesh.
// - `block_patches`: the 6 patches, one per face of the start box, each as 4 block corner numbers
//   [c00, c10, c11, c01] going round the face: c10 is c00 one step along own direction `a`,
//   c01 one step along `b`, c11 both. The order does not say which way the patch faces (the
//   own directions are left-handed, and no step so far needs a facing).
export type Block = {
  block_corners: V3[];
  block_corner_moves: number[];
  block_lines: { from: number; to: number; axis: number }[];
  block_line_handles: { p1: V3; p2: V3 }[];
  block_patches: number[][];
};

// Cells along each side of a patch's grid, for the distance and for drawing. The same as the
// plan's figure (10), so the numbers can be compared. Chosen by Claude there, not tested on its
// own; on a patch between straight lines the grid is exact along its lines, and inside it is
// off the bilinear surface by its bulge over one cell, far below a mm on the phalanx.
export const BLOCK_PATCH_GRID_CELLS = 10;

// The mesh as the nearest-point search wants it (mesh_projection.ts reads triangle_positions only).
function reference_mesh_of_mesh(mesh: MeshTriangles): ReferenceMesh {
  return reference_mesh_from_positions(mesh.positions, mesh.triangle_indices);
}

// The block whose block corners start at the corners of `start_box` (plan Q1, A): each goes to
// the nearest point of the mesh (on its triangles, not the nearest vertex); the lines are straight.
export function block_on_mesh_from_start_box(mesh: MeshTriangles, start_box: StartBox): Block {
  const reference_mesh = reference_mesh_of_mesh(mesh);
  const block_corners = start_box.start_box_corners.map((start_box_corner) => nearest_point_on_mesh(reference_mesh, start_box_corner));
  const block_corner_moves = block_corners.map((block_corner, number) => v3_length(v3_sub(block_corner, start_box.start_box_corners[number])));
  const block_patches: number[][] = [];
  // Per own direction `fixed`, the face at its low side (bit clear) and at its high side.
  for (let fixed = 0; fixed < 3; fixed++) {
    for (let side = 0; side < 2; side++) {
      const a = (fixed + 1) % 3, b = (fixed + 2) % 3;
      const c00 = side << fixed;
      block_patches.push([c00, c00 | (1 << a), c00 | (1 << a) | (1 << b), c00 | (1 << b)]);
    }
  }
  const block_lines = start_box.start_box_edges.map((edge) => ({ ...edge }));
  const block_line_handles = block_lines.map((line) => ({
    p1: v3_lerp(block_corners[line.from], block_corners[line.to], 1 / 3),
    p2: v3_lerp(block_corners[line.from], block_corners[line.to], 2 / 3),
  }));
  return { block_corners, block_corner_moves, block_lines, block_line_handles, block_patches };
}

// The point at `t` (0 at block corner `from`, 1 at `to`) of line `line_number` of `block`.
export function block_line_point(block: Block, line_number: number, t: number): V3 {
  const line = block.block_lines[line_number];
  const { p1, p2 } = block.block_line_handles[line_number];
  const p0 = block.block_corners[line.from], p3 = block.block_corners[line.to];
  const s = 1 - t;
  return v3_add(v3_add(v3_scale(p0, s * s * s), v3_scale(p1, 3 * s * s * t)), v3_add(v3_scale(p2, 3 * s * t * t), v3_scale(p3, t * t * t)));
}

// The block's lines fitted onto the mesh (plan Q2, option A), and per line the largest distance
// one of its sampled points moved to the mesh, in the mesh's units (a jump through a thin part
// would show there).
export type BlockWithFittedCurves = { block: Block; largest_sample_moves: number[] };

// `block` with each line pushed out onto the mesh: ON_SURFACE_STROKE_SAMPLES + 1 points evenly
// along the straight line (ends included, as the app samples a stroke drawn on a patch), each
// inner one moved to the nearest point of the mesh (the ends are the block corners, already on
// it), then the app's planar fit of the two handles, ends fixed
// (planar_fitted_handles_through_projected_samples, patch.ts). Block corners and patches stay.
export function block_with_curves_fitted_to_mesh(mesh: MeshTriangles, block: Block): BlockWithFittedCurves {
  const reference_mesh = reference_mesh_of_mesh(mesh);
  const largest_sample_moves: number[] = [];
  const block_line_handles = block.block_lines.map((line) => {
    const p0 = block.block_corners[line.from], p3 = block.block_corners[line.to];
    const projected: V3[] = [];
    let largest_move = 0;
    for (let i = 0; i <= ON_SURFACE_STROKE_SAMPLES; i++) {
      if (i === 0 || i === ON_SURFACE_STROKE_SAMPLES) {
        projected.push(i === 0 ? p0 : p3);
        continue;
      }
      const on_line = v3_lerp(p0, p3, i / ON_SURFACE_STROKE_SAMPLES);
      const on_mesh = nearest_point_on_mesh(reference_mesh, on_line);
      largest_move = Math.max(largest_move, v3_length(v3_sub(on_mesh, on_line)));
      projected.push(on_mesh);
    }
    largest_sample_moves.push(largest_move);
    return planar_fitted_handles_through_projected_samples(p0, p3, projected);
  });
  return { block: { ...block, block_line_handles }, largest_sample_moves };
}

// The number of the line of `block` from block corner `from` along own direction `axis`.
function block_line_number(block: Block, from: number, axis: number): number {
  return block.block_lines.findIndex((line) => line.from === from && line.axis === axis);
}

// Line `line_number` sampled at `cells` + 1 evenly spaced t, from `from` to `to`, or backwards.
function block_line_samples(block: Block, line_number: number, cells: number, is_backwards: boolean): V3[] {
  const samples: V3[] = [];
  for (let k = 0; k <= cells; k++) samples.push(block_line_point(block, line_number, is_backwards ? 1 - k / cells : k / cells));
  return samples;
}

// The grid of one patch of `block` (its number in block_patches): (cells + 1)² points, row by
// row, u (from c00 towards c10) fastest. Filled from the patch's 4 lines with the app's Coons
// blend (coons_grid_from_side_samples, patch.ts), the sides in its loop order: c00 -> c10
// (bottom), c10 -> c11 (right), c11 -> c01 (top, backwards along its line), c01 -> c00 (left,
// backwards). With 4 straight lines that is the bilinear surface between the 4 block corners
// (step 2), which in general do not lie in one plane.
export function block_patch_grid_points(block: Block, patch_number: number, cells: number): V3[] {
  const [c00, c10, , c01] = block.block_patches[patch_number];
  // The patch's two own directions: c10 is c00 one step along `a`, c01 one step along `b`.
  const a = Math.log2(c10 ^ c00), b = Math.log2(c01 ^ c00);
  const bottom = block_line_samples(block, block_line_number(block, c00, a), cells, false);
  const right = block_line_samples(block, block_line_number(block, c10, b), cells, false);
  const top_backwards = block_line_samples(block, block_line_number(block, c01, a), cells, true);
  const left_backwards = block_line_samples(block, block_line_number(block, c00, b), cells, true);
  const grid = coons_grid_from_side_samples(bottom, right, top_backwards, left_backwards, cells);
  // grid.positions[i][j] is at u = i / cells, v = j / cells.
  const points: V3[] = [];
  for (let row = 0; row <= cells; row++) {
    for (let column = 0; column <= cells; column++) points.push(grid.positions[column][row]);
  }
  return points;
}

// All 6 patches as triangles, 3 corners each, two per grid cell.
function block_surface_triangle_positions(block: Block): V3[] {
  const cells = BLOCK_PATCH_GRID_CELLS;
  const triangle_positions: V3[] = [];
  block.block_patches.forEach((_, patch_number) => {
    const grid = block_patch_grid_points(block, patch_number, cells);
    for (let row = 0; row < cells; row++) {
      for (let column = 0; column < cells; column++) {
        const k = row * (cells + 1) + column;
        triangle_positions.push(grid[k], grid[k + 1], grid[k + cells + 2]);
        triangle_positions.push(grid[k], grid[k + cells + 2], grid[k + cells + 1]);
      }
    }
  });
  return triangle_positions;
}

// The points the mesh is measured at: every vertex its triangles use, once, then every
// triangle's centroid. Not weighted by area. The same as the plan's figure and as
// cut_simple_shape_to_bone_mesh.ts (bone_mesh_points) measures a mesh. Exported for step 5
// (outer_bound_by_flat_cuts.ts measures the outer bound at the same points).
export function mesh_sample_points(mesh: MeshTriangles): V3[] {
  const points = [...new Set(mesh.triangle_indices)].map((index) => mesh.positions[index]);
  for (let corner = 0; corner < mesh.triangle_indices.length; corner += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => mesh.positions[mesh.triangle_indices[corner + k]]);
    points.push(v3_scale(v3_add(a, v3_add(b, c)), 1 / 3));
  }
  return points;
}

// How far the mesh is from the block, one way only (mesh to block): for each sample point of
// the mesh (mesh_sample_points), the distance to the nearest point of the 6 patches. In the
// mesh's units. `furthest_mesh_point`: the sample point with the largest distance (the first
// one found on a tie); `nearest_block_point`: its nearest point on the patches.
// Step 4: `outside_count`, how many sample points are outside the block
// (is_point_inside_block_surface), and of those the one furthest from the patches:
// `largest_outside` (0 when none is outside), `furthest_outside_mesh_point` and its
// `nearest_block_point_of_outside` (null when none is outside).
export type MeshToBlockDistance = {
  mean: number;
  largest: number;
  sample_count: number;
  furthest_mesh_point: V3;
  nearest_block_point: V3;
  outside_count: number;
  largest_outside: number;
  furthest_outside_mesh_point: V3 | null;
  nearest_block_point_of_outside: V3 | null;
};

// Directions of the rays for the inside test: three unit vectors along no axis and no simple
// diagonal, so a ray seldom runs exactly along a grid line of a patch.
const INSIDE_TEST_RAY_DIRECTIONS: V3[] = [
  { x: 0.5773, y: 0.6212, z: 0.5300 },
  { x: -0.4123, y: 0.3011, z: 0.8597 },
  { x: 0.2711, y: -0.8846, z: 0.3794 },
].map((direction) => v3_scale(direction, 1 / v3_length(direction)));

// How many triangles of `triangle_positions` (3 corners each) the ray from `origin` along
// `direction` crosses (Möller–Trumbore; hits at the origin itself, t <= 0, are not counted).
function ray_crossing_count(triangle_positions: V3[], origin: V3, direction: V3): number {
  let count = 0;
  for (let corner = 0; corner < triangle_positions.length; corner += 3) {
    const a = triangle_positions[corner], b = triangle_positions[corner + 1], c = triangle_positions[corner + 2];
    const edge_1 = v3_sub(b, a), edge_2 = v3_sub(c, a);
    const p = v3_cross(direction, edge_2);
    const determinant = v3_dot(edge_1, p);
    if (Math.abs(determinant) < 1e-12) continue;
    const to_origin = v3_sub(origin, a);
    const u = v3_dot(to_origin, p) / determinant;
    if (u < 0 || u > 1) continue;
    const q = v3_cross(to_origin, edge_1);
    const v = v3_dot(direction, q) / determinant;
    if (v < 0 || u + v > 1) continue;
    if (v3_dot(edge_2, q) / determinant > 0) count++;
  }
  return count;
}

// Is `point` inside the closed surface made of the block's 6 patch grids (as triangles)?
// Ray parity: a ray from the point crosses the surface an odd number of times when the point is
// inside. Three rays (INSIDE_TEST_RAY_DIRECTIONS) and the majority decides, because one ray
// through a shared edge or block corner of the triangles counts that crossing twice (or not at
// all). Needs no facing of the patches (the block's own directions are left-handed).
// Weak cases: a block whose patches fold through each other (a fitted curve crossing another
// patch) has no clear inside, parity then says odd crossings; a point within rounding of the
// surface can go either way (its distance is near 0 then, so it does not matter for the numbers);
// the surface is the 10x10 triangle grid, not the exact Coons patches.
function is_point_inside_block_surface(triangle_positions: V3[], point: V3): boolean {
  const odd_votes = INSIDE_TEST_RAY_DIRECTIONS.filter((direction) => ray_crossing_count(triangle_positions, point, direction) % 2 === 1).length;
  return odd_votes >= 2;
}

export function distance_from_mesh_to_block(mesh: MeshTriangles, block: Block): MeshToBlockDistance {
  const surface_positions = block_surface_triangle_positions(block);
  const block_surface = reference_mesh_from_positions(surface_positions, surface_positions.map((_, index) => index));
  const sample_points = mesh_sample_points(mesh);
  let sum = 0, largest = 0;
  let furthest_mesh_point = sample_points[0], nearest_block_point = sample_points[0];
  let outside_count = 0, largest_outside = 0;
  let furthest_outside_mesh_point: V3 | null = null, nearest_block_point_of_outside: V3 | null = null;
  for (const point of sample_points) {
    const nearest = nearest_point_on_mesh(block_surface, point);
    const distance = v3_length(v3_sub(nearest, point));
    sum += distance;
    if (distance > largest) {
      largest = distance;
      furthest_mesh_point = point;
      nearest_block_point = nearest;
    }
    if (!is_point_inside_block_surface(surface_positions, point)) {
      outside_count++;
      if (furthest_outside_mesh_point === null || distance > largest_outside) {
        largest_outside = distance;
        furthest_outside_mesh_point = point;
        nearest_block_point_of_outside = nearest;
      }
    }
  }
  return {
    mean: sum / sample_points.length,
    largest,
    sample_count: sample_points.length,
    furthest_mesh_point,
    nearest_block_point,
    outside_count,
    largest_outside,
    furthest_outside_mesh_point,
    nearest_block_point_of_outside,
  };
}
