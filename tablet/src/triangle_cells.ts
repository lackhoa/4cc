// A uniform grid of cubic cells over a triangle soup, each cell listing the triangles whose
// bounding box overlaps it. The mesh search grid (mesh_search_grid.ts) walks it in rings for
// a nearest point; the outer wall step (mesh_outer_wall.ts) walks it along rays.

export type TriangleCells = {
  // Cell (i, j, k) spans origin + [i, i + 1) * cell_size on x, and so on.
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
};

// About this many cells per triangle; no axis has more than MAX_CELLS_PER_AXIS.
const CELLS_PER_TRIANGLE = 2;
const MAX_CELLS_PER_AXIS = 256;

// `corners`: 9 numbers per triangle (a, b, c).
export function build_triangle_cells(corners: Float64Array, triangle_count: number): TriangleCells {
  let min_x = Infinity, min_y = Infinity, min_z = Infinity;
  let max_x = -Infinity, max_y = -Infinity, max_z = -Infinity;
  for (let at = 0; at < triangle_count * 9; at += 3) {
    min_x = Math.min(min_x, corners[at]); max_x = Math.max(max_x, corners[at]);
    min_y = Math.min(min_y, corners[at + 1]); max_y = Math.max(max_y, corners[at + 1]);
    min_z = Math.min(min_z, corners[at + 2]); max_z = Math.max(max_z, corners[at + 2]);
  }
  // A little margin, so no corner sits on the far face of the last cell, and a flat mesh
  // still has a volume to cut.
  const margin = Math.max(max_x - min_x, max_y - min_y, max_z - min_z) * 0.001 + 1e-9;
  min_x -= margin; min_y -= margin; min_z -= margin;
  max_x += margin; max_y += margin; max_z += margin;
  const volume = (max_x - min_x) * (max_y - min_y) * (max_z - min_z);
  let cell_size = Math.cbrt(volume / (CELLS_PER_TRIANGLE * Math.max(triangle_count, 1)));
  const longest_extent = Math.max(max_x - min_x, max_y - min_y, max_z - min_z);
  cell_size = Math.max(cell_size, longest_extent / MAX_CELLS_PER_AXIS);
  const cells_x = Math.max(1, Math.ceil((max_x - min_x) / cell_size));
  const cells_y = Math.max(1, Math.ceil((max_y - min_y) / cell_size));
  const cells_z = Math.max(1, Math.ceil((max_z - min_z) / cell_size));

  // Each triangle goes into every cell its bounding box overlaps: count, then fill.
  const cell_of = (value: number, origin: number, cell_count: number): number => Math.min(cell_count - 1, Math.max(0, Math.floor((value - origin) / cell_size)));
  const triangle_cell_ranges = new Int32Array(triangle_count * 6);
  const cell_counts = new Int32Array(cells_x * cells_y * cells_z + 1);
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    const at = triangle * 9;
    const low_i = cell_of(Math.min(corners[at], corners[at + 3], corners[at + 6]), min_x, cells_x);
    const high_i = cell_of(Math.max(corners[at], corners[at + 3], corners[at + 6]), min_x, cells_x);
    const low_j = cell_of(Math.min(corners[at + 1], corners[at + 4], corners[at + 7]), min_y, cells_y);
    const high_j = cell_of(Math.max(corners[at + 1], corners[at + 4], corners[at + 7]), min_y, cells_y);
    const low_k = cell_of(Math.min(corners[at + 2], corners[at + 5], corners[at + 8]), min_z, cells_z);
    const high_k = cell_of(Math.max(corners[at + 2], corners[at + 5], corners[at + 8]), min_z, cells_z);
    triangle_cell_ranges.set([low_i, high_i, low_j, high_j, low_k, high_k], triangle * 6);
    for (let k = low_k; k <= high_k; k++) {
      for (let j = low_j; j <= high_j; j++) {
        for (let i = low_i; i <= high_i; i++) cell_counts[i + cells_x * (j + cells_y * k)]++;
      }
    }
  }
  const cell_starts = new Int32Array(cells_x * cells_y * cells_z + 1);
  for (let cell = 0; cell < cells_x * cells_y * cells_z; cell++) cell_starts[cell + 1] = cell_starts[cell] + cell_counts[cell];
  const cell_triangles = new Int32Array(cell_starts[cells_x * cells_y * cells_z]);
  const cell_fill = cell_starts.slice(0, cells_x * cells_y * cells_z);
  for (let triangle = 0; triangle < triangle_count; triangle++) {
    const range = triangle * 6;
    for (let k = triangle_cell_ranges[range + 4]; k <= triangle_cell_ranges[range + 5]; k++) {
      for (let j = triangle_cell_ranges[range + 2]; j <= triangle_cell_ranges[range + 3]; j++) {
        for (let i = triangle_cell_ranges[range]; i <= triangle_cell_ranges[range + 1]; i++) {
          cell_triangles[cell_fill[i + cells_x * (j + cells_y * k)]++] = triangle;
        }
      }
    }
  }
  return { origin_x: min_x, origin_y: min_y, origin_z: min_z, cell_size, cells_x, cells_y, cells_z, cell_starts, cell_triangles };
}

// Does the ray from the origin along the direction leave the cells' box without passing
// through any triangle other than `skipped_triangle`? The cells are walked in the ray's order
// (Amanatides and Woo); the first hit ends the walk. The origin is inside the box.
export function ray_escapes_triangle_cells(cells: TriangleCells, corners: Float64Array, origin_x: number, origin_y: number, origin_z: number, direction_x: number, direction_y: number, direction_z: number, skipped_triangle: number): boolean {
  const cell_size = cells.cell_size;
  const cell_of = (value: number, origin: number, cell_count: number): number => Math.min(cell_count - 1, Math.max(0, Math.floor((value - origin) / cell_size)));
  let i = cell_of(origin_x, cells.origin_x, cells.cells_x);
  let j = cell_of(origin_y, cells.origin_y, cells.cells_y);
  let k = cell_of(origin_z, cells.origin_z, cells.cells_z);
  const step_i = direction_x > 0 ? 1 : -1;
  const step_j = direction_y > 0 ? 1 : -1;
  const step_k = direction_z > 0 ? 1 : -1;
  // Ray distance to the next cell wall on each axis, and between two walls.
  const next_wall = (index: number, step: number, origin: number, position: number, direction: number): number => {
    if (direction === 0) return Infinity;
    const wall = origin + (index + (step > 0 ? 1 : 0)) * cell_size;
    return (wall - position) / direction;
  };
  let wall_t_x = next_wall(i, step_i, cells.origin_x, origin_x, direction_x);
  let wall_t_y = next_wall(j, step_j, cells.origin_y, origin_y, direction_y);
  let wall_t_z = next_wall(k, step_k, cells.origin_z, origin_z, direction_z);
  const wall_step_x = direction_x === 0 ? Infinity : cell_size / Math.abs(direction_x);
  const wall_step_y = direction_y === 0 ? Infinity : cell_size / Math.abs(direction_y);
  const wall_step_z = direction_z === 0 ? Infinity : cell_size / Math.abs(direction_z);
  for (;;) {
    const cell = i + cells.cells_x * (j + cells.cells_y * k);
    const end = cells.cell_starts[cell + 1];
    for (let at = cells.cell_starts[cell]; at < end; at++) {
      const triangle = cells.cell_triangles[at];
      if (triangle === skipped_triangle) continue;
      if (ray_hits_triangle(corners, triangle, origin_x, origin_y, origin_z, direction_x, direction_y, direction_z)) return false;
    }
    if (wall_t_x <= wall_t_y && wall_t_x <= wall_t_z) {
      i += step_i;
      if (i < 0 || i >= cells.cells_x) return true;
      wall_t_x += wall_step_x;
    } else if (wall_t_y <= wall_t_z) {
      j += step_j;
      if (j < 0 || j >= cells.cells_y) return true;
      wall_t_y += wall_step_y;
    } else {
      k += step_k;
      if (k < 0 || k >= cells.cells_z) return true;
      wall_t_z += wall_step_z;
    }
  }
}

export type RayHit = { triangle: number; distance: number };

// The first triangle other than `skipped_triangle` the ray passes through within
// `distance_limit` (in units of the direction's length), or null. Walks the cells like
// ray_escapes_triangle_cells, and stops once the nearest hit so far is before the next cell.
export function first_ray_hit_triangle_cells(cells: TriangleCells, corners: Float64Array, origin_x: number, origin_y: number, origin_z: number, direction_x: number, direction_y: number, direction_z: number, skipped_triangle: number, distance_limit: number): RayHit | null {
  const cell_size = cells.cell_size;
  const cell_of = (value: number, origin: number, cell_count: number): number => Math.min(cell_count - 1, Math.max(0, Math.floor((value - origin) / cell_size)));
  let i = cell_of(origin_x, cells.origin_x, cells.cells_x);
  let j = cell_of(origin_y, cells.origin_y, cells.cells_y);
  let k = cell_of(origin_z, cells.origin_z, cells.cells_z);
  const step_i = direction_x > 0 ? 1 : -1;
  const step_j = direction_y > 0 ? 1 : -1;
  const step_k = direction_z > 0 ? 1 : -1;
  const next_wall = (index: number, step: number, origin: number, position: number, direction: number): number => {
    if (direction === 0) return Infinity;
    const wall = origin + (index + (step > 0 ? 1 : 0)) * cell_size;
    return (wall - position) / direction;
  };
  let wall_t_x = next_wall(i, step_i, cells.origin_x, origin_x, direction_x);
  let wall_t_y = next_wall(j, step_j, cells.origin_y, origin_y, direction_y);
  let wall_t_z = next_wall(k, step_k, cells.origin_z, origin_z, direction_z);
  const wall_step_x = direction_x === 0 ? Infinity : cell_size / Math.abs(direction_x);
  const wall_step_y = direction_y === 0 ? Infinity : cell_size / Math.abs(direction_y);
  const wall_step_z = direction_z === 0 ? Infinity : cell_size / Math.abs(direction_z);
  let best_distance = distance_limit;
  let best_triangle = -1;
  for (;;) {
    const cell = i + cells.cells_x * (j + cells.cells_y * k);
    const end = cells.cell_starts[cell + 1];
    for (let at = cells.cell_starts[cell]; at < end; at++) {
      const triangle = cells.cell_triangles[at];
      if (triangle === skipped_triangle) continue;
      const distance = ray_distance_to_triangle(corners, triangle, origin_x, origin_y, origin_z, direction_x, direction_y, direction_z);
      if (distance > 0 && distance < best_distance) {
        best_distance = distance;
        best_triangle = triangle;
      }
    }
    const next_t = Math.min(wall_t_x, wall_t_y, wall_t_z);
    if (best_distance <= next_t) break;
    if (wall_t_x <= wall_t_y && wall_t_x <= wall_t_z) {
      i += step_i;
      if (i < 0 || i >= cells.cells_x) break;
      wall_t_x += wall_step_x;
    } else if (wall_t_y <= wall_t_z) {
      j += step_j;
      if (j < 0 || j >= cells.cells_y) break;
      wall_t_y += wall_step_y;
    } else {
      k += step_k;
      if (k < 0 || k >= cells.cells_z) break;
      wall_t_z += wall_step_z;
    }
  }
  if (best_triangle < 0) return null;
  return { triangle: best_triangle, distance: best_distance };
}

// Moller and Trumbore: does the ray pass through the triangle at a distance greater than zero?
function ray_hits_triangle(corners: Float64Array, triangle: number, origin_x: number, origin_y: number, origin_z: number, direction_x: number, direction_y: number, direction_z: number): boolean {
  return ray_distance_to_triangle(corners, triangle, origin_x, origin_y, origin_z, direction_x, direction_y, direction_z) > 0;
}

// The distance along the ray (in units of the direction's length) at which it passes through
// the triangle, or -1 when it misses.
function ray_distance_to_triangle(corners: Float64Array, triangle: number, origin_x: number, origin_y: number, origin_z: number, direction_x: number, direction_y: number, direction_z: number): number {
  const at = triangle * 9;
  const edge1_x = corners[at + 3] - corners[at], edge1_y = corners[at + 4] - corners[at + 1], edge1_z = corners[at + 5] - corners[at + 2];
  const edge2_x = corners[at + 6] - corners[at], edge2_y = corners[at + 7] - corners[at + 1], edge2_z = corners[at + 8] - corners[at + 2];
  const p_x = direction_y * edge2_z - direction_z * edge2_y;
  const p_y = direction_z * edge2_x - direction_x * edge2_z;
  const p_z = direction_x * edge2_y - direction_y * edge2_x;
  const determinant = edge1_x * p_x + edge1_y * p_y + edge1_z * p_z;
  if (Math.abs(determinant) < 1e-300) return -1;
  const inverse = 1 / determinant;
  const t_x = origin_x - corners[at], t_y = origin_y - corners[at + 1], t_z = origin_z - corners[at + 2];
  const u = (t_x * p_x + t_y * p_y + t_z * p_z) * inverse;
  if (u < 0 || u > 1) return -1;
  const q_x = t_y * edge1_z - t_z * edge1_y;
  const q_y = t_z * edge1_x - t_x * edge1_z;
  const q_z = t_x * edge1_y - t_y * edge1_x;
  const v = (direction_x * q_x + direction_y * q_y + direction_z * q_z) * inverse;
  if (v < 0 || u + v > 1) return -1;
  const distance = (edge2_x * q_x + edge2_y * q_y + edge2_z * q_z) * inverse;
  if (distance <= 0) return -1;
  return distance;
}
