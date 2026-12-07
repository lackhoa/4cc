// Curved cuts on the outer bound, after the flat cuts (plan-first-block-on-a-mesh, step 6; term
// accepted by Khoa):
//
// - "curved cut": a cut whose surface bends one way, a parabola swept along a straight line. In
//   its frame (n the unit normal out of the bound, u the unit bend direction across n, k > 0 the
//   bend, u0 the deepest line) it removes the points p with n·p > c + k (u·p - u0)², c the
//   smallest offset that keeps the whole bone inside (the cut rests on the bone).
//
// The outer bound is then the start box minus what the flat cuts and the curved cuts remove; it is
// no longer convex (what a curved cut keeps is not), but the distance of a point inside it to its
// surface is still the smallest of its distances to each cut's surface (and the box's faces).
//
// The curved cuts are chosen greedily after the first N flat cuts, as in the plan's sketch
// (~/notes/tasks/autodraw_draw_as_data/tmp/outer_bound_curved_cut_sketch.py): every candidate is
// ranked by a first-order distance, the best CURVED_CUT_RANKED_EXACTLY get the exact distance, and
// the one with the lowest mean wins. Pure functions; the page test-first-block-on-mesh draws it.
import { V3, v3_add, v3_cross, v3_dot, v3_length, v3_scale, v3_sub } from "./math";
import { MeshTriangles } from "./outline_of_mesh";
import { StartBox, start_box_half_diagonal } from "./first_block_on_mesh";
import { FlatPlane, OuterBoundByFlatCuts, OuterBoundDistance, fibonacci_sphere_directions, outer_bound_faces } from "./outer_bound_by_flat_cuts";

// The candidates, as the sketch: CURVED_CUT_NORMALS normals of a Fibonacci sphere, per normal
// CURVED_CUT_BEND_DIRECTIONS bend directions (angles j·π/6 round it), per bend direction
// CURVED_CUT_DEEPEST_LINES deepest lines (the inner 7 of 9 evenly spaced over the bone's extent
// along u), per deepest line each bend of CURVED_CUT_BENDS_PER_MM (per mm, so independent of the
// mesh's units). 600 · 6 · 7 · 6 = 151200 candidates.
export const CURVED_CUT_NORMALS = 600;
export const CURVED_CUT_BEND_DIRECTIONS = 6;
export const CURVED_CUT_DEEPEST_LINES = 7;
export const CURVED_CUT_BENDS_PER_MM = [0.005, 0.01, 0.02, 0.03, 0.05, 0.08];
// How many of the best-ranked candidates get the exact distance, per step.
export const CURVED_CUT_RANKED_EXACTLY = 30;
// Curved cuts computed per number of flat cuts; the page's slider runs from 0 to this.
export const CURVED_CUTS_COMPUTED = 4;

// One curved cut (see the top): removes n·p > offset + bend · (u·p - deepest_line)².
export type CurvedCut = { normal: V3; bend_direction: V3; deepest_line: number; bend: number; offset: number };

// All candidates of a mesh, what does not depend on the number of flat cuts. Index of the
// candidate (normal i, bend direction j, deepest line l, bend m):
// ((i · CURVED_CUT_BEND_DIRECTIONS + j) · CURVED_CUT_DEEPEST_LINES + l) · bends + m.
// `normal_dot_point[i · P + p]` and `bend_dot_point[(i · CURVED_CUT_BEND_DIRECTIONS + j) · P + p]`
// for the P measured points; `offsets` per candidate, exact (see curved_cut_offsets).
export type CurvedCutCandidates = {
  normals: V3[];
  bend_directions: V3[];
  deepest_lines: Float64Array;
  bends: number[];
  offsets: Float64Array;
  measured_points: V3[];
  normal_dot_point: Float64Array;
  bend_dot_point: Float64Array;
};

// The curved cuts after some number of flat cuts. `curved_cuts`: the chosen ones in order
// (CURVED_CUTS_COMPUTED). `distance_after_curved_cuts[m]`: the distance with the first m curved
// cuts, m = 0 being the flat cuts alone (one more entry than `curved_cuts`).
export type OuterBoundWithCurvedCuts = { flat_cut_count: number; curved_cuts: CurvedCut[]; distance_after_curved_cuts: OuterBoundDistance[] };

// The bend direction j of normal n: angle j·π/CURVED_CUT_BEND_DIRECTIONS round n from e1, with
// e1 = n × helper normalized and e2 = n × e1 (helper x unless n is near x, then y), as the sketch.
function bend_directions_round(normal: V3): V3[] {
  const helper = Math.abs(normal.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
  const across = v3_cross(normal, helper);
  const e1 = v3_scale(across, 1 / v3_length(across));
  const e2 = v3_cross(normal, e1);
  const directions: V3[] = [];
  for (let j = 0; j < CURVED_CUT_BEND_DIRECTIONS; j++) {
    const angle = (j * Math.PI) / CURVED_CUT_BEND_DIRECTIONS;
    directions.push(v3_add(v3_scale(e1, Math.cos(angle)), v3_scale(e2, Math.sin(angle))));
  }
  return directions;
}

// The mesh's edges, each once, as vertex index pairs.
function mesh_edges(mesh: MeshTriangles): [number, number][] {
  const seen = new Set<string>();
  const edges: [number, number][] = [];
  for (let corner = 0; corner < mesh.triangle_indices.length; corner += 3) {
    for (let k = 0; k < 3; k++) {
      const a = mesh.triangle_indices[corner + k], b = mesh.triangle_indices[corner + ((k + 1) % 3)];
      const key = a < b ? `${a} ${b}` : `${b} ${a}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push([a, b]);
    }
  }
  return edges;
}

// Every candidate of `mesh` with its exact offset. `measured_points`: the points the distance is
// measured from (the flat cuts' measured_points). `mesh_units_per_mm`: the mesh's units in one mm
// (WORLD_PER_MM on the page, 1 for a mesh in mm), for the bends.
//
// The offset c of a candidate is the largest n·p - k (u·p - u0)² over the bone's surface. That
// function is concave, and on a triangle it is linear along the lines where u·p is constant, so
// its largest value on a triangle is on the triangle's edges; on an edge p(λ) = a + λ (b - a) it
// is a concave quadratic in λ, largest at its top when 0 < λ < 1, else at an end (a vertex). So
// c = the largest over the vertices and the edge tops: exact, not sampled.
export function curved_cut_candidates(mesh: MeshTriangles, measured_points: V3[], mesh_units_per_mm: number): CurvedCutCandidates {
  const vertex_indices = [...new Set(mesh.triangle_indices)];
  const vertex_number_of_index = new Map(vertex_indices.map((index, number) => [index, number]));
  const vertices = vertex_indices.map((index) => mesh.positions[index]);
  const edges = mesh_edges(mesh).map(([a, b]) => [vertex_number_of_index.get(a)!, vertex_number_of_index.get(b)!]);
  const normals = fibonacci_sphere_directions(CURVED_CUT_NORMALS);
  const bend_directions = normals.flatMap(bend_directions_round);
  const bends = CURVED_CUT_BENDS_PER_MM.map((bend_per_mm) => bend_per_mm / mesh_units_per_mm);
  const vertex_count = vertices.length, point_count = measured_points.length;
  const deepest_lines = new Float64Array(bend_directions.length * CURVED_CUT_DEEPEST_LINES);
  const offsets = new Float64Array(bend_directions.length * CURVED_CUT_DEEPEST_LINES * bends.length);
  const normal_dot_vertex = new Float64Array(vertex_count), bend_dot_vertex = new Float64Array(vertex_count);
  normals.forEach((normal, i) => {
    for (let v = 0; v < vertex_count; v++) normal_dot_vertex[v] = v3_dot(normal, vertices[v]);
    for (let j = 0; j < CURVED_CUT_BEND_DIRECTIONS; j++) {
      const direction_number = i * CURVED_CUT_BEND_DIRECTIONS + j;
      const bend_direction = bend_directions[direction_number];
      let lowest = Infinity, highest = -Infinity;
      for (let v = 0; v < vertex_count; v++) {
        bend_dot_vertex[v] = v3_dot(bend_direction, vertices[v]);
        lowest = Math.min(lowest, bend_dot_vertex[v]);
        highest = Math.max(highest, bend_dot_vertex[v]);
      }
      // The bone's extent along u is its vertices' (a linear function is extreme at vertices).
      for (let l = 0; l < CURVED_CUT_DEEPEST_LINES; l++) {
        const deepest_line = lowest + ((highest - lowest) * (l + 1)) / (CURVED_CUT_DEEPEST_LINES + 1);
        deepest_lines[direction_number * CURVED_CUT_DEEPEST_LINES + l] = deepest_line;
        bends.forEach((bend, m) => {
          let offset = -Infinity;
          for (let v = 0; v < vertex_count; v++) {
            const across = bend_dot_vertex[v] - deepest_line;
            offset = Math.max(offset, normal_dot_vertex[v] - bend * across * across);
          }
          for (const [a, b] of edges) {
            const across_a = bend_dot_vertex[a] - deepest_line, along_a = normal_dot_vertex[a];
            const across_step = bend_dot_vertex[b] - deepest_line - across_a, along_step = normal_dot_vertex[b] - along_a;
            if (across_step === 0) continue;
            // d/dλ of along_a + λ along_step - bend (across_a + λ across_step)² is zero here.
            const top = (along_step - 2 * bend * across_step * across_a) / (2 * bend * across_step * across_step);
            if (!(top > 0 && top < 1)) continue;
            const across = across_a + top * across_step;
            offset = Math.max(offset, along_a + top * along_step - bend * across * across);
          }
          offsets[(direction_number * CURVED_CUT_DEEPEST_LINES + l) * bends.length + m] = offset;
        });
      }
    }
  });
  const normal_dot_point = new Float64Array(normals.length * point_count);
  normals.forEach((normal, i) => measured_points.forEach((point, p) => { normal_dot_point[i * point_count + p] = v3_dot(normal, point); }));
  const bend_dot_point = new Float64Array(bend_directions.length * point_count);
  bend_directions.forEach((direction, d) => measured_points.forEach((point, p) => { bend_dot_point[d * point_count + p] = v3_dot(direction, point); }));
  return { normals, bend_directions, deepest_lines, bends, offsets, measured_points, normal_dot_point, bend_dot_point };
}

// Candidate number `index` as a curved cut.
function curved_cut_of_candidate(candidates: CurvedCutCandidates, index: number): CurvedCut {
  const bend_count = candidates.bends.length;
  const line_number = Math.floor(index / bend_count);
  const direction_number = Math.floor(line_number / CURVED_CUT_DEEPEST_LINES);
  return {
    normal: candidates.normals[Math.floor(direction_number / CURVED_CUT_BEND_DIRECTIONS)],
    bend_direction: candidates.bend_directions[direction_number],
    deepest_line: candidates.deepest_lines[line_number],
    bend: candidates.bends[index % bend_count],
    offset: candidates.offsets[index],
  };
}

// How far `point` is inside the curved cut measured straight along its normal (negative =
// beyond, removed): offset + bend s² - t. Not the distance, only its sign is the same; for the
// inside tests.
export function room_below_curved_cut(cut: CurvedCut, point: V3): number {
  const across = v3_dot(cut.bend_direction, point) - cut.deepest_line;
  return cut.offset + cut.bend * across * across - v3_dot(cut.normal, point);
}

// The real roots of x³ + p x + q = 0 (one or three).
function real_roots_of_depressed_cubic(p: number, q: number): number[] {
  const half_q = q / 2, third_p = p / 3;
  const discriminant = half_q * half_q + third_p * third_p * third_p;
  if (discriminant >= 0) {
    const root = Math.sqrt(discriminant);
    return [Math.cbrt(-half_q + root) + Math.cbrt(-half_q - root)];
  }
  // Three real roots (p < 0): the trigonometric form.
  const radius = 2 * Math.sqrt(-third_p);
  const angle = Math.acos(Math.max(-1, Math.min(1, (3 * q) / (p * radius)))) / 3;
  return [0, 1, 2].map((j) => radius * Math.cos(angle - (2 * Math.PI * j) / 3));
}

// The distance from the point (s, t) to the parabola t = offset + bend s², and the s of its
// nearest point. The nearest point x makes (x - s) + 2 bend x (offset + bend x² - t) = 0, a cubic
// 2 bend² x³ + (1 + 2 bend (offset - t)) x - s = 0: its real roots, each polished by Newton steps
// (the closed form loses digits when the roots are far apart), the nearest of them.
function distance_to_parabola(s: number, t: number, offset: number, bend: number): { distance: number; nearest_s: number } {
  const cubic = 2 * bend * bend, linear = 1 + 2 * bend * (offset - t);
  let best = { distance: Infinity, nearest_s: s };
  for (let x of real_roots_of_depressed_cubic(linear / cubic, -s / cubic)) {
    for (let step = 0; step < 4; step++) {
      const slope = 3 * cubic * x * x + linear;
      if (slope === 0) break;
      x -= (cubic * x * x * x + linear * x - s) / slope;
    }
    const height = offset + bend * x * x - t;
    const distance = Math.sqrt((x - s) * (x - s) + height * height);
    if (distance < best.distance) best = { distance, nearest_s: x };
  }
  return best;
}

// The distance of `point` (inside the cut) to the curved cut's surface, and its nearest point on it.
export function distance_to_curved_cut(cut: CurvedCut, point: V3): { distance: number; nearest_point: V3 } {
  const s = v3_dot(cut.bend_direction, point) - cut.deepest_line, t = v3_dot(cut.normal, point);
  const { distance, nearest_s } = distance_to_parabola(s, t, cut.offset, cut.bend);
  const nearest_t = cut.offset + cut.bend * nearest_s * nearest_s;
  return { distance, nearest_point: v3_add(point, v3_add(v3_scale(cut.bend_direction, nearest_s - s), v3_scale(cut.normal, nearest_t - t))) };
}

// The measured points' distances to the outer bound and the summary (see OuterBoundDistance).
function distance_summary(measured_points: V3[], distances: number[], nearest_points: V3[]): OuterBoundDistance {
  let largest = -1, furthest = 0;
  distances.forEach((distance, p) => { if (distance > largest) { largest = distance; furthest = p; } });
  const mean = distances.reduce((sum, distance) => sum + distance, 0) / distances.length;
  return { mean, largest, furthest_point: measured_points[furthest], nearest_bound_point: nearest_points[furthest] };
}

// The first CURVED_CUTS_COMPUTED curved cuts after the first `flat_cut_count` flat cuts of
// `outer_bound`, chosen greedily from `candidates` (see the top). Per step every candidate's
// worth is the mean over the measured points of min(their distance so far, the first-order
// distance (c + k s² - t) / sqrt(1 + (2 k s)²)); the CURVED_CUT_RANKED_EXACTLY best get the
// exact distance, and the lowest exact mean wins (on a tie the better ranked).
export function curved_cuts_after_flat_cuts(candidates: CurvedCutCandidates, outer_bound: OuterBoundByFlatCuts, flat_cut_count: number, curved_cut_count: number = CURVED_CUTS_COMPUTED): OuterBoundWithCurvedCuts {
  const { measured_points, normal_dot_point, bend_dot_point, deepest_lines, offsets, bends } = candidates;
  const point_count = measured_points.length, bend_count = bends.length;
  // Distance so far and its nearest point on the outer bound, per measured point: the planes first.
  const planes: FlatPlane[] = [...outer_bound.start_box_planes, ...outer_bound.flat_cuts.slice(0, flat_cut_count)];
  const distances: number[] = [], nearest_points: V3[] = [];
  for (const point of measured_points) {
    let room = Infinity, nearest_plane = planes[0];
    for (const plane of planes) {
      const plane_room = plane.offset - v3_dot(plane.normal, point);
      if (plane_room < room) { room = plane_room; nearest_plane = plane; }
    }
    distances.push(room);
    nearest_points.push(v3_add(point, v3_scale(nearest_plane.normal, room)));
  }
  const curved_cuts: CurvedCut[] = [];
  const distance_after_curved_cuts = [distance_summary(measured_points, distances, nearest_points)];
  const distance_so_far = new Float64Array(distances);
  for (let m = 0; m < curved_cut_count; m++) {
    // The CURVED_CUT_RANKED_EXACTLY lowest sums, lowest first. A candidate's sum stops being added
    // up once past the worst kept (every term is >= 0: the measured points are inside every cut).
    const ranked_indices: number[] = [], ranked_sums: number[] = [];
    let worst_kept = Infinity;
    for (let direction_number = 0; direction_number < candidates.bend_directions.length; direction_number++) {
      const normal_row = Math.floor(direction_number / CURVED_CUT_BEND_DIRECTIONS) * point_count, bend_row = direction_number * point_count;
      for (let l = 0; l < CURVED_CUT_DEEPEST_LINES; l++) {
        const line_number = direction_number * CURVED_CUT_DEEPEST_LINES + l, deepest_line = deepest_lines[line_number];
        for (let b = 0; b < bend_count; b++) {
          const index = line_number * bend_count + b, bend = bends[b], offset = offsets[index];
          let sum = 0;
          for (let p = 0; p < point_count && sum < worst_kept; p++) {
            const s = bend_dot_point[bend_row + p] - deepest_line;
            const first_order = (offset + bend * s * s - normal_dot_point[normal_row + p]) / Math.sqrt(1 + 4 * bend * bend * s * s);
            sum += first_order < distance_so_far[p] ? first_order : distance_so_far[p];
          }
          if (sum >= worst_kept) continue;
          let at = ranked_sums.length;
          while (at > 0 && ranked_sums[at - 1] > sum) at--;
          ranked_sums.splice(at, 0, sum);
          ranked_indices.splice(at, 0, index);
          if (ranked_sums.length > CURVED_CUT_RANKED_EXACTLY) { ranked_sums.pop(); ranked_indices.pop(); }
          if (ranked_sums.length === CURVED_CUT_RANKED_EXACTLY) worst_kept = ranked_sums[ranked_sums.length - 1];
        }
      }
    }
    let best_sum = Infinity, best_cut: CurvedCut | null = null, best_after: { distance: number; nearest_point: V3 }[] = [];
    for (const index of ranked_indices) {
      const cut = curved_cut_of_candidate(candidates, index);
      const after = measured_points.map((point) => distance_to_curved_cut(cut, point));
      const sum = after.reduce((total, { distance }, p) => total + Math.min(distance_so_far[p], distance), 0);
      if (sum < best_sum) { best_sum = sum; best_cut = cut; best_after = after; }
    }
    curved_cuts.push(best_cut!);
    best_after.forEach(({ distance, nearest_point }, p) => {
      if (distance < distance_so_far[p]) { distance_so_far[p] = distance; nearest_points[p] = nearest_point; }
    });
    distance_after_curved_cuts.push(distance_summary(measured_points, [...distance_so_far], nearest_points));
  }
  return { flat_cut_count, curved_cuts, distance_after_curved_cuts };
}

// ---- the outer bound's surface with curved cuts, for drawing ----

// One small piece of the outer bound's surface: a triangle of a flat face (start box face or flat
// cut) or a grid cell of a curved cut's sheet, with its outward normal. `flat_cut_number` 1 .. N
// for a flat cut, `curved_cut_number` 1 .. M for a curved cut, both null for the start box.
export type OuterBoundPiece = { corners: V3[]; outward_normal: V3; flat_cut_number: number | null; curved_cut_number: number | null };
// A short piece of the outer bound's edges, made by the same kinds as OuterBoundPiece.
export type OuterBoundEdgePiece = { from: V3; to: V3; flat_cut_number: number | null; curved_cut_number: number | null };

// Pieces about this share of the start box's half diagonal across. Chosen by Claude.
const PIECE_SIZE_SHARE = 1 / 20;
// Cells per side of the grid a curved cut's sheet is cut into, over twice the half diagonal.
const CURVED_SHEET_GRID_CELLS = 48;
// Points this close outside a cut count as inside, against rounding (share of the half diagonal).
const INSIDE_TOLERANCE_SHARE = 1e-9;

// The outer bound after `flat_cut_count` flat cuts and the curved cuts `curved_cuts`, cut into
// small pieces for drawing sorted by depth. The flat faces (as outer_bound_faces) cut into small
// triangles, those whose centre a curved cut removes dropped; each curved cut's sheet cut into a
// grid, the cells whose centre is outside the box, a flat cut or another curved cut dropped (so
// its edges are jagged). The edge pieces: the flat faces' edges in short pieces, those a curved
// cut removes dropped, and the sides of the kept sheet cells that border a dropped one.
export function outer_bound_pieces(outer_bound: OuterBoundByFlatCuts, start_box: StartBox, flat_cut_count: number, curved_cuts: CurvedCut[]): { pieces: OuterBoundPiece[]; edge_pieces: OuterBoundEdgePiece[] } {
  const half_diagonal = start_box_half_diagonal(start_box);
  const tolerance = INSIDE_TOLERANCE_SHARE * half_diagonal, piece_size = PIECE_SIZE_SHARE * half_diagonal;
  const planes = [...outer_bound.start_box_planes, ...outer_bound.flat_cuts.slice(0, flat_cut_count)];
  const is_inside_curved_cuts = (point: V3, except: number): boolean => curved_cuts.every((cut, k) => k === except || room_below_curved_cut(cut, point) >= -tolerance);
  const is_inside_planes = (point: V3): boolean => planes.every((plane) => plane.offset - v3_dot(plane.normal, point) >= -tolerance);
  const pieces: OuterBoundPiece[] = [], edge_pieces: OuterBoundEdgePiece[] = [];

  for (const face of outer_bound_faces(outer_bound, start_box, flat_cut_count)) {
    const made_by = { flat_cut_number: face.flat_cut_number, curved_cut_number: null };
    // The face fanned into triangles from its first corner, each cut into levels² small ones.
    for (let k = 1; k + 1 < face.corners.length; k++) {
      const [a, b, c] = [face.corners[0], face.corners[k], face.corners[k + 1]];
      const longest = Math.max(v3_length(v3_sub(b, a)), v3_length(v3_sub(c, b)), v3_length(v3_sub(a, c)));
      const levels = Math.max(1, Math.ceil(longest / piece_size));
      const grid_point = (i: number, j: number): V3 => v3_add(a, v3_add(v3_scale(v3_sub(b, a), i / levels), v3_scale(v3_sub(c, a), j / levels)));
      for (let i = 0; i < levels; i++) {
        for (let j = 0; i + j < levels; j++) {
          const small_triangles = [[grid_point(i, j), grid_point(i + 1, j), grid_point(i, j + 1)]];
          if (i + j + 1 < levels) small_triangles.push([grid_point(i + 1, j), grid_point(i + 1, j + 1), grid_point(i, j + 1)]);
          for (const corners of small_triangles) {
            const centre = v3_scale(v3_add(v3_add(corners[0], corners[1]), corners[2]), 1 / 3);
            if (is_inside_curved_cuts(centre, -1)) pieces.push({ corners, outward_normal: face.plane.normal, ...made_by });
          }
        }
      }
    }
    face.corners.forEach((from, k) => {
      const to = face.corners[(k + 1) % face.corners.length];
      const steps = Math.max(1, Math.ceil(v3_length(v3_sub(to, from)) / piece_size));
      for (let step = 0; step < steps; step++) {
        const piece_from = v3_add(from, v3_scale(v3_sub(to, from), step / steps)), piece_to = v3_add(from, v3_scale(v3_sub(to, from), (step + 1) / steps));
        if (is_inside_curved_cuts(v3_scale(v3_add(piece_from, piece_to), 0.5), -1)) edge_pieces.push({ from: piece_from, to: piece_to, ...made_by });
      }
    });
  }

  curved_cuts.forEach((cut, cut_number) => {
    const made_by = { flat_cut_number: null, curved_cut_number: cut_number + 1 };
    // The sheet's points: (u0 + s) u + w e + (c + k s²) n, e = n × u, round the box's centre.
    const along_line = v3_cross(cut.normal, cut.bend_direction);
    const s_centre = v3_dot(cut.bend_direction, start_box.centre) - cut.deepest_line, w_centre = v3_dot(along_line, start_box.centre);
    const cells = CURVED_SHEET_GRID_CELLS, cell_size = (2 * half_diagonal) / cells;
    const sheet_point = (s: number, w: number): V3 =>
      v3_add(v3_add(v3_scale(cut.bend_direction, cut.deepest_line + s), v3_scale(along_line, w)), v3_scale(cut.normal, cut.offset + cut.bend * s * s));
    const s_of = (row: number) => s_centre - half_diagonal + row * cell_size, w_of = (column: number) => w_centre - half_diagonal + column * cell_size;
    const is_kept: boolean[] = [];
    for (let row = 0; row < cells; row++) {
      for (let column = 0; column < cells; column++) {
        const centre = sheet_point(s_of(row + 0.5), w_of(column + 0.5));
        is_kept.push(is_inside_planes(centre) && is_inside_curved_cuts(centre, cut_number));
      }
    }
    const is_cell_kept = (row: number, column: number): boolean => row >= 0 && row < cells && column >= 0 && column < cells && is_kept[row * cells + column];
    for (let row = 0; row < cells; row++) {
      for (let column = 0; column < cells; column++) {
        if (!is_cell_kept(row, column)) continue;
        const corner = (row_step: number, column_step: number) => sheet_point(s_of(row + row_step), w_of(column + column_step));
        const corners = [corner(0, 0), corner(1, 0), corner(1, 1), corner(0, 1)];
        // The outward normal: the gradient of n·p - k (u·p - u0)², n - 2 k s u.
        const outward = v3_sub(cut.normal, v3_scale(cut.bend_direction, 2 * cut.bend * s_of(row + 0.5)));
        pieces.push({ corners, outward_normal: v3_scale(outward, 1 / v3_length(outward)), ...made_by });
        const sides: [number, number, V3, V3][] = [[row - 1, column, corners[0], corners[3]], [row + 1, column, corners[1], corners[2]], [row, column - 1, corners[0], corners[1]], [row, column + 1, corners[3], corners[2]]];
        for (const [next_row, next_column, from, to] of sides) {
          if (!is_cell_kept(next_row, next_column)) edge_pieces.push({ from, to, ...made_by });
        }
      }
    }
  });
  return { pieces, edge_pieces };
}
