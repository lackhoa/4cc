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
//
// Solved, not listed (after the sketch outer_bound_cut_solved_directly_sketch.py, "coarse+solve"):
// the candidates are a coarse list (3 deepest lines, one bend per bend direction); each of the
// best ranked keeps its normal and bend direction and is solved for its deepest line and bend:
// rounds of "take the points it is nearest for, find the parabola above the bone closest to
// them" (a weighted sum, solved per bend by an upper convex hull, no LP), then the exact resting
// offset. The best of the rounds by exact mean is the candidate's score.
//
// One kind of cut (Khoa, after step 6): a flat cut is a curved cut with bend 0. The candidates
// hold bend-0 cuts too, one per normal (the CURVED_CUT_NORMALS sphere normals and the bone's
// convex hull face normals, as the flat cuts had); for bend 0 the bend direction and deepest line
// do not change the cut. The page chooses all its cuts from the start box alone, flat and bent
// from the one candidate set (curved_cuts_after_flat_cuts with 0 flat cuts).
import { V3, v3_add, v3_cross, v3_dot, v3_length, v3_scale, v3_sub } from "./math";
import { MeshTriangles } from "./outline_of_mesh";
import { StartBox, start_box_half_diagonal } from "./first_block_on_mesh";
import { FlatPlane, OuterBoundByFlatCuts, OuterBoundDistance, convex_hull_face_normals, fibonacci_sphere_directions, outer_bound_faces } from "./outer_bound_by_flat_cuts";

// The candidates: CURVED_CUT_NORMALS normals of a Fibonacci sphere, per normal
// CURVED_CUT_BEND_DIRECTIONS bend directions (angles j·π/6 round it), per bend direction
// CURVED_CUT_DEEPEST_LINES deepest lines (the inner 3 of 5 evenly spaced over the bone's extent
// along u), per deepest line each bend of CURVED_CUT_BENDS_PER_MM (per mm, so independent of the
// mesh's units). 600 · 6 · 3 · 1 = 10800 candidates. Only a coarse start: the best ranked are
// then solved directly for their deepest line and bend (refined_cut). Was 7 deepest lines and 6
// bends (151200 candidates, no solving); the sketch
// (~/notes/tasks/autodraw_draw_as_data/tmp/outer_bound_cut_solved_directly_sketch.py, "coarse+solve")
// measured the short list plus solving as close or better. Here, on the phalanx (mean / largest
// mm): after 4 cuts 0.719 / 2.758 (long list 0.754 / 2.022), after 16 0.338 / 1.344 (0.336 /
// 1.312); 16 cuts in about 0.4 s against 2 to 3 s.
export const CURVED_CUT_NORMALS = 600;
export const CURVED_CUT_BEND_DIRECTIONS = 6;
export const CURVED_CUT_DEEPEST_LINES = 3;
export const CURVED_CUT_BENDS_PER_MM = [0.02];
// How many of the best-ranked candidates get the exact distance (and are solved), per step.
export const CURVED_CUT_RANKED_EXACTLY = 30;
// Solving a ranked candidate (refined_cut): rounds of "the points it is nearest for, solve for
// them"; the bends tried (the cost is convex in the bend, so a short list finds the low one: 0
// and 16 up to the largest); strips along the bend direction, of which only the highest vertex
// can hold the solved cut up (keeps the hulls small; the exact offset afterwards makes the cut
// rest on the bone anyway); and how far from the bone a solved deepest line may be, in bone
// extents along the bend direction (further: nearly flat and tilted, numerically bad).
export const CURVED_CUT_SOLVE_ROUNDS = 3;
export const CURVED_CUT_SOLVE_BENDS_PER_MM = [0, ...Array.from({ length: 16 }, (_, k) => (0.08 * (k + 1)) / 16)];
export const CURVED_CUT_SOLVE_STRIPS = 96;
export const CURVED_CUT_DEEPEST_LINE_REACH = 3;
// Cuts computed (flat and bent, from the start box alone); the page's slider runs from 0 to this.
// Was CURVED_CUTS_COMPUTED = 4 curved cuts per number of flat cuts in step 6.
export const CUTS_COMPUTED = 16;

// One curved cut (see the top): removes n·p > offset + bend · (u·p - deepest_line)².
export type CurvedCut = { normal: V3; bend_direction: V3; deepest_line: number; bend: number; offset: number };

// All candidates of a mesh, what does not depend on the number of flat cuts. Index of the
// candidate (normal i, bend direction j, deepest line l, bend m):
// ((i · D + j) · CURVED_CUT_DEEPEST_LINES + l) · bends + m, D = `bend_directions_per_normal`
// (CURVED_CUT_BEND_DIRECTIONS for a mesh, 1 on the 2D page).
// `normal_dot_point[i · P + p]` and `bend_dot_point[(i · D + j) · P + p]`
// for the P measured points; `offsets` per candidate, exact (see curved_cut_resting_offset).
// The bend-0 (flat) candidates apart, one per normal of `flat_normals`: candidate number
// offsets.length + f is flat candidate f, with `flat_offsets[f]` (the largest n·p over the
// vertices), `flat_normal_dot_point[f · P + p]`, and a bend direction across its normal
// (`flat_bend_directions[f]`, only for drawing its sheet). For solving the ranked candidates:
// the bone's `vertices` and `edges` (vertex number pairs) for exact offsets, and
// CURVED_CUT_SOLVE_BENDS_PER_MM in the mesh's units (`solve_bends`).
export type CurvedCutCandidates = {
  vertices: V3[];
  edges: [number, number][];
  solve_bends: number[];
  bend_directions_per_normal: number;
  normals: V3[];
  bend_directions: V3[];
  deepest_lines: Float64Array;
  bends: number[];
  offsets: Float64Array;
  measured_points: V3[];
  normal_dot_point: Float64Array;
  bend_dot_point: Float64Array;
  flat_normals: V3[];
  flat_bend_directions: V3[];
  flat_offsets: Float64Array;
  flat_normal_dot_point: Float64Array;
};

// The curved cuts after some number of flat cuts. `curved_cuts`: the chosen ones in order
// (CUTS_COMPUTED; bend 0 for a flat one). `distance_after_curved_cuts[m]`: the distance with the first m curved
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
  const edges = mesh_edges(mesh).map(([a, b]): [number, number] => [vertex_number_of_index.get(a)!, vertex_number_of_index.get(b)!]);
  const normals = fibonacci_sphere_directions(CURVED_CUT_NORMALS);
  return curved_cut_candidates_of_shape(vertices, edges, normals, bend_directions_round, [...normals, ...convex_hull_face_normals(mesh)], measured_points, mesh_units_per_mm);
}

// The same as curved_cut_candidates for any shape given by its `vertices` and `edges` (vertex
// number pairs; the offset rule holds for a surface of triangles and for a polyline alike), with
// the bent candidates' `normals`, each normal's bend directions (`bend_directions_of_normal`, the
// same count for every normal; the first one is also its flat candidate's, for drawing), and the
// flat candidates' normals. Split out (2026-12-07) so the 2D test page (test-outer-bound-in-2d)
// runs the same search on a closed curve laid in the plane z = 0: in-plane normals, one bend
// direction each (the normal turned 90 degrees).
// TODO: the 2D page dropped its cuts (plan Q24, 2026-12-08); nothing outside this file uses this
// export now: fold it back into curved_cut_candidates or keep the split, Khoa's call.
export function curved_cut_candidates_of_shape(vertices: V3[], edges: [number, number][], normals: V3[], bend_directions_of_normal: (normal: V3) => V3[], flat_normals: V3[], measured_points: V3[], mesh_units_per_mm: number): CurvedCutCandidates {
  const bend_directions_per_normal = bend_directions_of_normal(normals[0]).length;
  const bend_directions = normals.flatMap((normal) => {
    const directions = bend_directions_of_normal(normal);
    if (directions.length !== bend_directions_per_normal) throw new Error("curved_cut_candidates_of_shape: every normal needs the same number of bend directions");
    return directions;
  });
  const bends = CURVED_CUT_BENDS_PER_MM.map((bend_per_mm) => bend_per_mm / mesh_units_per_mm);
  const vertex_count = vertices.length, point_count = measured_points.length;
  const deepest_lines = new Float64Array(bend_directions.length * CURVED_CUT_DEEPEST_LINES);
  const offsets = new Float64Array(bend_directions.length * CURVED_CUT_DEEPEST_LINES * bends.length);
  const normal_dot_vertex = new Float64Array(vertex_count), bend_dot_vertex = new Float64Array(vertex_count);
  normals.forEach((normal, i) => {
    for (let v = 0; v < vertex_count; v++) normal_dot_vertex[v] = v3_dot(normal, vertices[v]);
    for (let j = 0; j < bend_directions_per_normal; j++) {
      const direction_number = i * bend_directions_per_normal + j;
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
          offsets[(direction_number * CURVED_CUT_DEEPEST_LINES + l) * bends.length + m] = curved_cut_resting_offset(normal_dot_vertex, bend_dot_vertex, edges, deepest_line, bend);
        });
      }
    }
  });
  const normal_dot_point = new Float64Array(normals.length * point_count);
  normals.forEach((normal, i) => measured_points.forEach((point, p) => { normal_dot_point[i * point_count + p] = v3_dot(normal, point); }));
  const bend_dot_point = new Float64Array(bend_directions.length * point_count);
  bend_directions.forEach((direction, d) => measured_points.forEach((point, p) => { bend_dot_point[d * point_count + p] = v3_dot(direction, point); }));
  // The bend-0 candidates: per normal the plane resting on the vertices (a linear function is
  // largest over the surface at a vertex).
  const flat_bend_directions = flat_normals.map((normal) => bend_directions_of_normal(normal)[0]);
  const flat_offsets = new Float64Array(flat_normals.length);
  const flat_normal_dot_point = new Float64Array(flat_normals.length * point_count);
  flat_normals.forEach((normal, f) => {
    let offset = -Infinity;
    for (const vertex of vertices) offset = Math.max(offset, v3_dot(normal, vertex));
    flat_offsets[f] = offset;
    measured_points.forEach((point, p) => { flat_normal_dot_point[f * point_count + p] = v3_dot(normal, point); });
  });
  const solve_bends = CURVED_CUT_SOLVE_BENDS_PER_MM.map((bend_per_mm) => bend_per_mm / mesh_units_per_mm);
  return { vertices, edges, solve_bends, bend_directions_per_normal, normals, bend_directions, deepest_lines, bends, offsets, measured_points, normal_dot_point, bend_dot_point, flat_normals, flat_bend_directions, flat_offsets, flat_normal_dot_point };
}

// The exact offset c of the cut (normal n, bend direction u, `deepest_line` u0, `bend` k) resting
// on the bone (see curved_cut_candidates): the largest n·p - k (u·p - u0)² over the vertices and
// the edge tops. `normal_dot_vertex[v]` = n·v and `bend_dot_vertex[v]` = u·v per vertex number,
// `edges` vertex number pairs. Bend 0: the vertices alone (a linear function has no top inside
// an edge).
// TODO: exported for the 2D page's hand cuts, dropped in plan Q24 (2026-12-08); only this file
// uses it now, the export can go (Khoa's call).
export function curved_cut_resting_offset(normal_dot_vertex: Float64Array, bend_dot_vertex: Float64Array, edges: [number, number][], deepest_line: number, bend: number): number {
  let offset = -Infinity;
  for (let v = 0; v < normal_dot_vertex.length; v++) {
    const across = bend_dot_vertex[v] - deepest_line;
    offset = Math.max(offset, normal_dot_vertex[v] - bend * across * across);
  }
  if (bend === 0) return offset;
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
  return offset;
}

// The cut with normal `normal` and bend direction `bend_direction` solved for the measured points
// numbered `active`, weighted by `weights`: written as n·p > f(x), f(x) = c0 + c1 x + k x² with
// x = u·p, the f that stays above the bone (f(u·v) >= n·v) with 0 <= k <= the largest solve bend
// and the smallest weighted sum of f(x) - n·p over the active points (how far the cut is from
// them, measured along n). Null when no bend gives a usable cut.
//
// No LP library: for a fixed k, subtracting k x² from the bone's points leaves a line c0 + c1 x
// to put above the points (x_v, n·v - k x_v²) with the smallest weighted sum; the sum is W times
// the line's value at the weighted mean x̄ of the active points (plus what does not depend on
// the line), so the best line is the upper convex hull's edge over x̄ (x̄ clamped into the
// bone's extent, else the line could tilt without end). Tried for each of `solve_bends`, the
// cheapest kept. Only the highest vertex per strip of x (CURVED_CUT_SOLVE_STRIPS) goes into the
// hull: the hull stays small, and the exact resting offset afterwards keeps the whole bone inside.
//
// Bend 0 solved: the line would tilt the plane, which a fixed normal cannot; the flat cut with
// this normal instead (the candidate's own flat form). Bend > 0: the line's slope moves the
// deepest line, u0 = -c1 / (2 k); dropped when u0 is more than CURVED_CUT_DEEPEST_LINE_REACH bone
// extents from the bone (a nearly flat cut tilted by a far vertex of the parabola).
function cut_solved_for_points(candidates: CurvedCutCandidates, normal: V3, bend_direction: V3, active: number[], weights: number[]): CurvedCut | null {
  const { vertices, edges, measured_points, solve_bends } = candidates;
  const vertex_count = vertices.length;
  const normal_dot_vertex = new Float64Array(vertex_count), bend_dot_vertex = new Float64Array(vertex_count);
  let lowest = Infinity, highest = -Infinity;
  for (let v = 0; v < vertex_count; v++) {
    normal_dot_vertex[v] = v3_dot(normal, vertices[v]);
    bend_dot_vertex[v] = v3_dot(bend_direction, vertices[v]);
    lowest = Math.min(lowest, bend_dot_vertex[v]);
    highest = Math.max(highest, bend_dot_vertex[v]);
  }
  const extent = highest - lowest;
  if (!(extent > 0)) return null;
  // The weighted sums of 1, x, x² over the active points (the cost W c0 + c1 Σwx + k Σwx² - Σwy).
  let weight_sum = 0, weighted_x = 0, weighted_x_squared = 0;
  active.forEach((p, a) => {
    const x = v3_dot(bend_direction, measured_points[p]);
    weight_sum += weights[a];
    weighted_x += weights[a] * x;
    weighted_x_squared += weights[a] * x * x;
  });
  const mean_x = Math.min(highest, Math.max(lowest, weighted_x / weight_sum));
  const strip_of = (x: number): number => Math.min(CURVED_CUT_SOLVE_STRIPS - 1, Math.floor(((x - lowest) / extent) * CURVED_CUT_SOLVE_STRIPS));
  const strip_highest_vertex = new Int32Array(CURVED_CUT_SOLVE_STRIPS);
  const strip_highest_height = new Float64Array(CURVED_CUT_SOLVE_STRIPS);
  let best: { cost: number; bend: number; slope: number } | null = null;
  for (const bend of solve_bends) {
    strip_highest_vertex.fill(-1);
    strip_highest_height.fill(-Infinity);
    for (let v = 0; v < vertex_count; v++) {
      const x = bend_dot_vertex[v], height = normal_dot_vertex[v] - bend * x * x, strip = strip_of(x);
      if (height > strip_highest_height[strip]) { strip_highest_height[strip] = height; strip_highest_vertex[strip] = v; }
    }
    // The strips' points by x (strips are in x order, but a strip's point is anywhere in it).
    const points: { x: number; y: number }[] = [];
    for (let strip = 0; strip < CURVED_CUT_SOLVE_STRIPS; strip++) {
      if (strip_highest_vertex[strip] >= 0) points.push({ x: bend_dot_vertex[strip_highest_vertex[strip]], y: strip_highest_height[strip] });
    }
    points.sort((a, b) => a.x - b.x || a.y - b.y);
    // The upper hull, left to right (monotone chain); of points with the same x only the highest.
    const hull: { x: number; y: number }[] = [];
    points.forEach((point, k) => {
      if (k + 1 < points.length && points[k + 1].x === point.x) return;
      while (hull.length >= 2) {
        const a = hull[hull.length - 2], b = hull[hull.length - 1];
        if ((b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x) >= 0) hull.pop();
        else break;
      }
      hull.push(point);
    });
    // The hull's edge over x̄: the line c0 + c1 x through its ends.
    let slope = 0, intercept = hull[0].y;
    for (let k = 0; k + 1 < hull.length; k++) {
      if (hull[k + 1].x < mean_x && k + 2 < hull.length) continue;
      slope = (hull[k + 1].y - hull[k].y) / (hull[k + 1].x - hull[k].x);
      intercept = hull[k].y - slope * hull[k].x;
      break;
    }
    if (bend > 0) {
      const deepest_line = -slope / (2 * bend);
      if (deepest_line < lowest - CURVED_CUT_DEEPEST_LINE_REACH * extent || deepest_line > highest + CURVED_CUT_DEEPEST_LINE_REACH * extent) continue;
    }
    const cost = weight_sum * intercept + slope * weighted_x + bend * weighted_x_squared;
    if (best === null || cost < best.cost) best = { cost, bend, slope };
  }
  if (best === null) return null;
  if (best.bend === 0) return { normal, bend_direction, deepest_line: 0, bend: 0, offset: curved_cut_resting_offset(normal_dot_vertex, bend_dot_vertex, edges, 0, 0) };
  const deepest_line = -best.slope / (2 * best.bend);
  return { normal, bend_direction, deepest_line, bend: best.bend, offset: curved_cut_resting_offset(normal_dot_vertex, bend_dot_vertex, edges, deepest_line, best.bend) };
}

// The ranked candidate `cut` solved (cut_solved_for_points) in CURVED_CUT_SOLVE_ROUNDS rounds,
// as the sketch: the active points are those the current cut is nearer to (first-order) than
// their `distance_so_far`, weighted by 1 / sqrt(1 + slope²) of the current cut there (the
// first-order distance is the height over n divided by that root, so the cost is about the sum of
// those distances); fewer than 4 active points ends it. Each round's cut gets the exact distance;
// the lowest sum of min(distance so far, distance) over the rounds wins, the unrefined cut
// included (on a tie the earlier). `after`: the measured points' exact distances to the winner.
// Exported (2026-12-08) for the 2D page's going-in trial, which tries the resting search's own
// refinement each round next to its own (outer_bound_in_2d.ts).
// TODO: the going-in trial is gone (plan Q24, 2026-12-08); only this file uses it now, the export
// can go.
export function refined_cut(candidates: CurvedCutCandidates, cut: CurvedCut, distance_so_far: Float64Array): { cut: CurvedCut; after: { distance: number; nearest_point: V3 }[]; sum: number } {
  const { measured_points } = candidates;
  const exactly = (scored_cut: CurvedCut) => {
    const after = measured_points.map((point) => distance_to_curved_cut(scored_cut, point));
    const sum = after.reduce((total, { distance }, p) => total + Math.min(distance_so_far[p], distance), 0);
    return { cut: scored_cut, after, sum };
  };
  let best = exactly(cut);
  let current = cut;
  for (let round = 0; round < CURVED_CUT_SOLVE_ROUNDS; round++) {
    const active: number[] = [], weights: number[] = [];
    measured_points.forEach((point, p) => {
      const across = v3_dot(current.bend_direction, point) - current.deepest_line;
      const slope = 2 * current.bend * across;
      const root = Math.sqrt(1 + slope * slope);
      const first_order = (current.offset + current.bend * across * across - v3_dot(current.normal, point)) / root;
      if (first_order < distance_so_far[p]) { active.push(p); weights.push(1 / root); }
    });
    if (active.length < 4) break;
    const solved = cut_solved_for_points(candidates, current.normal, current.bend_direction, active, weights);
    if (solved === null) break;
    const scored = exactly(solved);
    if (scored.sum < best.sum) best = scored;
    current = solved;
  }
  return best;
}

// Candidate number `index` as a curved cut (bend 0 for a flat candidate, deepest line 0).
// Exported for the 2D page's going-in trial (outer_bound_in_2d.ts).
// TODO: the going-in trial is gone (plan Q24, 2026-12-08); only this file uses it now, the export
// can go.
export function curved_cut_of_candidate(candidates: CurvedCutCandidates, index: number): CurvedCut {
  if (index >= candidates.offsets.length) {
    const f = index - candidates.offsets.length;
    return { normal: candidates.flat_normals[f], bend_direction: candidates.flat_bend_directions[f], deepest_line: 0, bend: 0, offset: candidates.flat_offsets[f] };
  }
  const bend_count = candidates.bends.length;
  const line_number = Math.floor(index / bend_count);
  const direction_number = Math.floor(line_number / CURVED_CUT_DEEPEST_LINES);
  return {
    normal: candidates.normals[Math.floor(direction_number / candidates.bend_directions_per_normal)],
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
  // Bend 0: a plane (the cubic would divide by 0).
  if (cut.bend === 0) return { distance: cut.offset - t, nearest_point: v3_add(point, v3_scale(cut.normal, cut.offset - t)) };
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

// The first `curved_cut_count` (CUTS_COMPUTED) cuts, flat (bend 0) or bent, after the first `flat_cut_count` flat cuts of
// `outer_bound`, chosen greedily from `candidates` (see the top). Per step every candidate's
// worth is the mean over the measured points of min(their distance so far, the first-order
// distance (c + k s² - t) / sqrt(1 + (2 k s)²)); the CURVED_CUT_RANKED_EXACTLY best are solved
// for their deepest line and bend (refined_cut) and get the exact distance, and the lowest exact
// mean wins (on a tie the better ranked).
export function curved_cuts_after_flat_cuts(candidates: CurvedCutCandidates, outer_bound: OuterBoundByFlatCuts, flat_cut_count: number, curved_cut_count: number = CUTS_COMPUTED): OuterBoundWithCurvedCuts {
  const planes: FlatPlane[] = [...outer_bound.start_box_planes, ...outer_bound.flat_cuts.slice(0, flat_cut_count)];
  const { cuts, distance_after_cuts } = cuts_chosen_greedily(candidates, planes, curved_cut_count);
  return { flat_cut_count, curved_cuts: cuts, distance_after_curved_cuts: distance_after_cuts };
}

// The greedy choice of curved_cuts_after_flat_cuts inside the planes `planes` (the start box's
// faces and any flat cuts, their outer normals): `cut_count` cuts, and the distance after 0 ..
// cut_count of them. Split out (2026-12-07) so the 2D page (test-outer-bound-in-2d) runs it with
// the four sides of its rectangle as the planes.
// TODO: the 2D page dropped its cuts (plan Q24, 2026-12-08); nothing outside this file uses this
// export now: fold it back into curved_cuts_after_flat_cuts or keep the split, Khoa's call.
export function cuts_chosen_greedily(candidates: CurvedCutCandidates, planes: FlatPlane[], cut_count: number): { cuts: CurvedCut[]; distance_after_cuts: OuterBoundDistance[] } {
  const { measured_points, normal_dot_point, bend_dot_point, deepest_lines, offsets, bends } = candidates;
  const point_count = measured_points.length, bend_count = bends.length;
  // Distance so far and its nearest point on the outer bound, per measured point: the planes first.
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
  for (let m = 0; m < cut_count; m++) {
    // The CURVED_CUT_RANKED_EXACTLY lowest sums, lowest first. A candidate's sum stops being added
    // up once past the worst kept (every term is >= 0: the measured points are inside every cut).
    const ranked_indices: number[] = [], ranked_sums: number[] = [];
    let worst_kept = Infinity;
    const rank = (index: number, sum: number): void => {
      if (sum >= worst_kept) return;
      let at = ranked_sums.length;
      while (at > 0 && ranked_sums[at - 1] > sum) at--;
      ranked_sums.splice(at, 0, sum);
      ranked_indices.splice(at, 0, index);
      if (ranked_sums.length > CURVED_CUT_RANKED_EXACTLY) { ranked_sums.pop(); ranked_indices.pop(); }
      if (ranked_sums.length === CURVED_CUT_RANKED_EXACTLY) worst_kept = ranked_sums[ranked_sums.length - 1];
    };
    // The bend-0 candidates first (their first-order distance is exact).
    for (let f = 0; f < candidates.flat_normals.length; f++) {
      const offset = candidates.flat_offsets[f], row = f * point_count;
      let sum = 0;
      for (let p = 0; p < point_count && sum < worst_kept; p++) {
        const room = offset - candidates.flat_normal_dot_point[row + p];
        sum += room < distance_so_far[p] ? room : distance_so_far[p];
      }
      rank(offsets.length + f, sum);
    }
    for (let direction_number = 0; direction_number < candidates.bend_directions.length; direction_number++) {
      const normal_row = Math.floor(direction_number / candidates.bend_directions_per_normal) * point_count, bend_row = direction_number * point_count;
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
          rank(index, sum);
        }
      }
    }
    let best_sum = Infinity, best_cut: CurvedCut | null = null, best_after: { distance: number; nearest_point: V3 }[] = [];
    // Each ranked candidate solved for its deepest line and bend first (refined_cut).
    for (const index of ranked_indices) {
      const { cut, after, sum } = refined_cut(candidates, curved_cut_of_candidate(candidates, index), distance_so_far);
      if (sum < best_sum) { best_sum = sum; best_cut = cut; best_after = after; }
    }
    curved_cuts.push(best_cut!);
    best_after.forEach(({ distance, nearest_point }, p) => {
      if (distance < distance_so_far[p]) { distance_so_far[p] = distance; nearest_points[p] = nearest_point; }
    });
    distance_after_curved_cuts.push(distance_summary(measured_points, [...distance_so_far], nearest_points));
  }
  return { cuts: curved_cuts, distance_after_cuts: distance_after_curved_cuts };
}

// ---- the outer bound's surface with curved cuts, for drawing ----

// One piece of the outer bound's surface: a triangle of a flat face (start box face or flat cut),
// whole or a small one near a curved cut, or a grid cell of a curved cut's sheet, clipped along
// the borders that cross it; with its outward normal. `flat_cut_number` 1 .. N for a flat cut,
// `curved_cut_number` 1 .. M for a curved cut, both null for the start box.
export type OuterBoundPiece = { corners: V3[]; outward_normal: V3; flat_cut_number: number | null; curved_cut_number: number | null };
// A short piece of the outer bound's edges, made by the same kinds as OuterBoundPiece, with the
// outward normal of the face or sheet it is on.
export type OuterBoundEdgePiece = { from: V3; to: V3; outward_normal: V3; flat_cut_number: number | null; curved_cut_number: number | null };

// Pieces near a border about this share of the start box's half diagonal across. Chosen by Claude.
const PIECE_SIZE_SHARE = 1 / 20;
// Cells per side of the grid a curved cut's sheet is cut into, over twice the half diagonal.
const CURVED_SHEET_GRID_CELLS = 48;
// Points this close outside a cut count as inside, against rounding (share of the half diagonal).
const INSIDE_TOLERANCE_SHARE = 1e-9;
// Halvings when looking for where a side crosses a border (2^-50 of a side: far below rounding
// of the picture).
const BORDER_CROSSING_HALVINGS = 50;

// A corner of a piece being clipped: its point, its (s, w) on a curved cut's sheet (unused on a
// flat face), and whether the side from it to the next corner runs along a border.
type ClipCorner = { point: V3; s: number; w: number; is_border_after: boolean };

// `polygon` with what is outside removed, by one Sutherland-Hodgman pass per room of `rooms` (>= 0
// inside; one per plane or cut that may clip it, in turn, so where two borders meet in one piece
// the corner is kept, not cut off by a chord). Where a side crosses, its crossing is found by
// halving the side (`corner_between` gives the corner a share λ along it), keeping the inside
// end, so every corner kept is inside that room. A side that crosses twice is taken as inside or
// outside by its ends: the border is taken as straight within one piece. The side a pass adds
// between its two crossings runs along that border.
function polygon_clipped_by_rooms(polygon: ClipCorner[], rooms: ((point: V3) => number)[], tolerance: number, corner_between: (from: ClipCorner, to: ClipCorner, share: number) => ClipCorner): ClipCorner[] {
  let clipped = polygon;
  for (const room of rooms) {
    const is_inside = clipped.map((corner) => room(corner.point) >= -tolerance);
    if (is_inside.every((inside) => inside)) continue;
    if (!is_inside.some((inside) => inside)) return [];
    const before = clipped;
    clipped = [];
    before.forEach((current, k) => {
      const next_number = (k + 1) % before.length, next = before[next_number];
      if (is_inside[k]) clipped.push(current);
      if (is_inside[k] === is_inside[next_number]) return;
      // Halve [inside end, outside end], as shares from `current`.
      let inside_share = is_inside[k] ? 0 : 1, outside_share = 1 - inside_share;
      for (let halving = 0; halving < BORDER_CROSSING_HALVINGS; halving++) {
        const middle = (inside_share + outside_share) / 2;
        if (room(corner_between(current, next, middle).point) >= -tolerance) inside_share = middle;
        else outside_share = middle;
      }
      // Leaving: the side from here runs along the border to where the polygon comes back in.
      // Coming back in: the side from here is the rest of the side it crossed.
      clipped.push({ ...corner_between(current, next, inside_share), is_border_after: is_inside[k] ? true : current.is_border_after });
    });
  }
  return clipped;
}

// The outer bound after `flat_cut_count` flat cuts and the curved cuts `curved_cuts`, cut into
// pieces for drawing sorted by depth.
//
// - The flat faces (as outer_bound_faces), fanned into triangles. A fan triangle no curved cut
//   reaches is one piece; one that a curved cut crosses is cut into small triangles, each kept
//   whole, dropped, or clipped along the curved cuts.
// - Each curved cut's sheet cut into a grid; each cell kept whole, dropped, or clipped along the
//   box, the flat cuts and the other curved cuts, in the sheet's own (s, w) (so the clipped cell
//   stays on the sheet). A curved cut of bend 0 (a flat cut chosen with the bent ones) is the
//   same, its sheet a plane. Clipped against one plane or cut at a time, so corners stay sharp.
// - The edge pieces: the flat faces' edges in short pieces, cut short where a curved cut removes
//   part of them, and the border sides of every clipped piece.
//
// A piece is kept whole when all its corners are inside, dropped when none is (a border that
// enters and leaves a piece between its corners is missed; pieces are small near borders).
export function outer_bound_pieces(outer_bound: OuterBoundByFlatCuts, start_box: StartBox, flat_cut_count: number, curved_cuts: CurvedCut[]): { pieces: OuterBoundPiece[]; edge_pieces: OuterBoundEdgePiece[] } {
  const half_diagonal = start_box_half_diagonal(start_box);
  const tolerance = INSIDE_TOLERANCE_SHARE * half_diagonal, piece_size = PIECE_SIZE_SHARE * half_diagonal;
  const planes = [...outer_bound.start_box_planes, ...outer_bound.flat_cuts.slice(0, flat_cut_count)];
  const pieces: OuterBoundPiece[] = [], edge_pieces: OuterBoundEdgePiece[] = [];
  // The smallest room in the curved cuts (all but number `except`), and in the planes.
  const room_in_curved_cuts = (point: V3, except: number): number => {
    let room = Infinity;
    curved_cuts.forEach((cut, k) => { if (k !== except) room = Math.min(room, room_below_curved_cut(cut, point)); });
    return room;
  };
  const room_in_planes = (point: V3): number => {
    let room = Infinity;
    for (const plane of planes) room = Math.min(room, plane.offset - v3_dot(plane.normal, point));
    return room;
  };
  // The same, one room per plane and per curved cut, for clipping in turn.
  const plane_rooms = planes.map((plane) => (point: V3): number => plane.offset - v3_dot(plane.normal, point));
  const curved_cut_rooms = curved_cuts.map((cut) => (point: V3): number => room_below_curved_cut(cut, point));
  // Adds `corners` (all inside, a convex piece, or some outside, then clipped) as a piece and its
  // border sides as edge pieces; nothing when none is inside.
  type MadeBy = { flat_cut_number: number | null; curved_cut_number: number | null };
  const add_clipped_piece = (corners: ClipCorner[], rooms: ((point: V3) => number)[], corner_between: (from: ClipCorner, to: ClipCorner, share: number) => ClipCorner, outward_normal: V3, made_by: MadeBy): void => {
    const clipped = polygon_clipped_by_rooms(corners, rooms, tolerance, corner_between);
    if (clipped.length < 3) return;
    pieces.push({ corners: clipped.map((corner) => corner.point), outward_normal, ...made_by });
    clipped.forEach((corner, k) => {
      const next = clipped[(k + 1) % clipped.length];
      if (corner.is_border_after) edge_pieces.push({ from: corner.point, to: next.point, outward_normal, ...made_by });
    });
  };
  const flat_corner = (point: V3): ClipCorner => ({ point, s: 0, w: 0, is_border_after: false });
  const flat_corner_between = (from: ClipCorner, to: ClipCorner, share: number): ClipCorner => flat_corner(v3_add(from.point, v3_scale(v3_sub(to.point, from.point), share)));
  const room_on_flat_face = (point: V3): number => room_in_curved_cuts(point, -1);

  for (const face of outer_bound_faces(outer_bound, start_box, flat_cut_count)) {
    const made_by = { flat_cut_number: face.flat_cut_number, curved_cut_number: null };
    const outward_normal = face.plane.normal;
    // The face fanned into triangles from its first corner; near a curved cut each cut into
    // levels² small ones.
    for (let k = 1; k + 1 < face.corners.length; k++) {
      const [a, b, c] = [face.corners[0], face.corners[k], face.corners[k + 1]];
      const longest = Math.max(v3_length(v3_sub(b, a)), v3_length(v3_sub(c, b)), v3_length(v3_sub(a, c)));
      const levels = Math.max(1, Math.ceil(longest / piece_size));
      const grid_point = (i: number, j: number): V3 => v3_add(a, v3_add(v3_scale(v3_sub(b, a), i / levels), v3_scale(v3_sub(c, a), j / levels)));
      const small_triangles: V3[][] = [];
      for (let i = 0; i < levels; i++) {
        for (let j = 0; i + j < levels; j++) {
          small_triangles.push([grid_point(i, j), grid_point(i + 1, j), grid_point(i, j + 1)]);
          if (i + j + 1 < levels) small_triangles.push([grid_point(i + 1, j), grid_point(i + 1, j + 1), grid_point(i, j + 1)]);
        }
      }
      const is_small_triangle_whole = small_triangles.map((corners) => corners.every((corner) => room_on_flat_face(corner) >= -tolerance));
      if (is_small_triangle_whole.every((is_whole) => is_whole)) {
        pieces.push({ corners: [a, b, c], outward_normal, ...made_by });
        continue;
      }
      small_triangles.forEach((corners, number) => {
        if (is_small_triangle_whole[number]) pieces.push({ corners, outward_normal, ...made_by });
        else add_clipped_piece(corners.map(flat_corner), curved_cut_rooms, flat_corner_between, outward_normal, made_by);
      });
    }
    // The face's edges in short pieces, each cut short where a curved cut removes one end; the
    // pieces kept whole joined back into runs.
    face.corners.forEach((from, k) => {
      const to = face.corners[(k + 1) % face.corners.length];
      const steps = Math.max(1, Math.ceil(v3_length(v3_sub(to, from)) / piece_size));
      const point_at = (share: number): V3 => v3_add(from, v3_scale(v3_sub(to, from), share));
      let run_from: V3 | null = null;
      const end_run = (run_to: V3): void => {
        if (run_from !== null) edge_pieces.push({ from: run_from, to: run_to, outward_normal, ...made_by });
        run_from = null;
      };
      for (let step = 0; step < steps; step++) {
        const step_from = step / steps, step_to = (step + 1) / steps;
        const is_from_inside = room_on_flat_face(point_at(step_from)) >= -tolerance, is_to_inside = room_on_flat_face(point_at(step_to)) >= -tolerance;
        if (is_from_inside && is_to_inside) {
          if (run_from === null) run_from = point_at(step_from);
          continue;
        }
        if (!is_from_inside && !is_to_inside) { end_run(point_at(step_from)); continue; }
        let inside_share = is_from_inside ? step_from : step_to, outside_share = is_from_inside ? step_to : step_from;
        for (let halving = 0; halving < BORDER_CROSSING_HALVINGS; halving++) {
          const middle = (inside_share + outside_share) / 2;
          if (room_on_flat_face(point_at(middle)) >= -tolerance) inside_share = middle;
          else outside_share = middle;
        }
        if (is_from_inside) {
          if (run_from === null) run_from = point_at(step_from);
          end_run(point_at(inside_share));
        } else {
          run_from = point_at(inside_share);
        }
      }
      end_run(to);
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
    const sheet_corner = (s: number, w: number): ClipCorner => ({ point: sheet_point(s, w), s, w, is_border_after: false });
    const sheet_corner_between = (from: ClipCorner, to: ClipCorner, share: number): ClipCorner => sheet_corner(from.s + (to.s - from.s) * share, from.w + (to.w - from.w) * share);
    const room_on_sheet = (point: V3): number => Math.min(room_in_planes(point), room_in_curved_cuts(point, cut_number));
    const rooms_on_sheet = [...plane_rooms, ...curved_cut_rooms.filter((_, k) => k !== cut_number)];
    const s_of = (row: number) => s_centre - half_diagonal + row * cell_size, w_of = (column: number) => w_centre - half_diagonal + column * cell_size;
    // Inside or not per grid corner, so each corner is tested once.
    const is_grid_corner_inside: boolean[] = [];
    for (let row = 0; row <= cells; row++) {
      for (let column = 0; column <= cells; column++) is_grid_corner_inside.push(room_on_sheet(sheet_point(s_of(row), w_of(column))) >= -tolerance);
    }
    for (let row = 0; row < cells; row++) {
      for (let column = 0; column < cells; column++) {
        const corner_steps = [[0, 0], [1, 0], [1, 1], [0, 1]];
        const inside_count = corner_steps.filter(([row_step, column_step]) => is_grid_corner_inside[(row + row_step) * (cells + 1) + column + column_step]).length;
        // A cell with no corner inside is still clipped when a grid corner next to it is inside:
        // a corner of the outer bound (where borders meet at a sharp angle) may poke into it.
        if (inside_count === 0) {
          let is_near_inside = false;
          for (let near_row = Math.max(0, row - 1); near_row <= Math.min(cells, row + 2); near_row++) {
            for (let near_column = Math.max(0, column - 1); near_column <= Math.min(cells, column + 2); near_column++) {
              if (is_grid_corner_inside[near_row * (cells + 1) + near_column]) is_near_inside = true;
            }
          }
          if (!is_near_inside) continue;
        }
        const corners = corner_steps.map(([row_step, column_step]) => sheet_corner(s_of(row + row_step), w_of(column + column_step)));
        // The outward normal: the gradient of n·p - k (u·p - u0)², n - 2 k s u.
        const outward = v3_sub(cut.normal, v3_scale(cut.bend_direction, 2 * cut.bend * s_of(row + 0.5)));
        const outward_normal = v3_scale(outward, 1 / v3_length(outward));
        if (inside_count === 4) pieces.push({ corners: corners.map((corner) => corner.point), outward_normal, ...made_by });
        else add_clipped_piece(corners, rooms_on_sheet, sheet_corner_between, outward_normal, made_by);
      }
    }
  });
  return { pieces, edge_pieces };
}

// For the cut animation of the first-block page: the cut's whole sheet (not clipped to the outer
// bound), a square in its own (s, w) round the start box's centre, `width_share` times as wide
// as the start box seen along s and along w, as (cells + 1)² grid points, rows along s and
// columns along w. The same sheet points as in outer_bound_pieces; bend 0 gives a flat square.
export function curved_cut_sheet_grid(cut: CurvedCut, start_box: StartBox, cells: number, width_share: number): V3[][] {
  const along_line = v3_cross(cut.normal, cut.bend_direction);
  const half_width_along = (direction: V3): number =>
    width_share * start_box.own_directions.reduce((sum, own_direction, k) => sum + start_box.half_sizes[k] * Math.abs(v3_dot(direction, own_direction)), 0);
  const s_centre = v3_dot(cut.bend_direction, start_box.centre) - cut.deepest_line, w_centre = v3_dot(along_line, start_box.centre);
  const s_half = half_width_along(cut.bend_direction), w_half = half_width_along(along_line);
  const sheet_point = (s: number, w: number): V3 =>
    v3_add(v3_add(v3_scale(cut.bend_direction, cut.deepest_line + s), v3_scale(along_line, w)), v3_scale(cut.normal, cut.offset + cut.bend * s * s));
  const rows: V3[][] = [];
  for (let row = 0; row <= cells; row++) {
    const s = s_centre - s_half + (2 * s_half * row) / cells;
    const points: V3[] = [];
    for (let column = 0; column <= cells; column++) points.push(sheet_point(s, w_centre - w_half + (2 * w_half * column) / cells));
    rows.push(points);
  }
  return rows;
}

// The smallest offset of the cut at which every one of `points` is inside it or on it: the
// largest n·p - k (u·p - u0)². For the animation: with the corners of the outer bound's pieces,
// roughly where the sheet first touches it (the corners only, not the points between); with a
// lattice through the start box (n·p - k s² may be largest inside it, not at a corner), roughly
// where the sheet is clear of the box, a clearance added on top.
export function curved_cut_offset_touching(cut: CurvedCut, points: V3[]): number {
  let offset = -Infinity;
  for (const point of points) {
    const across = v3_dot(cut.bend_direction, point) - cut.deepest_line;
    offset = Math.max(offset, v3_dot(cut.normal, point) - cut.bend * across * across);
  }
  return offset;
}
