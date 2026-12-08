// The outer bound's cut search in 2D, for the page test-outer-bound-in-2d (Khoa, plan Q12: look
// at what the search does on a few closed curves, then try to beat it by hand).
//
// The 2D problem is the 3D one with the curve laid in the plane z = 0: the "bone" is a closed
// polyline (vertices and edges), the start box its bounding rectangle in its own two directions
// (the curve turned so the one its points spread most along is x, the rectangle then axis
// aligned, as the 3D start box is along the mesh's own directions), a cut removes
// n·p > offset + bend (u·p - deepest_line)² with n in the plane and u = n turned 90 degrees.
// A cut's sheet is the parabola swept along z, so a point of the plane is as far from the sheet
// as from the parabola in the plane: the 3D distance is the 2D one.
//
// The program side is the SHIPPED search of outer_bound_by_curved_cuts.ts, not a copy: the
// candidates by curved_cut_candidates_of_shape (CURVED_CUT_NORMALS_2D in-plane normals, one bend
// direction each, the same deepest lines, bends and flat candidates as in 3D; the flat ones are
// the same normals plus the curve's convex hull edge normals, as the 3D flat candidates add the
// hull's face normals), the cuts by cuts_chosen_greedily (the same ranking, refinement, constants)
// with the rectangle's four sides as the planes. A hand cut gets its offset from the same
// curved_cut_resting_offset, and both are scored by distance_to_bound_2d, the same definition as
// the greedy choice (min over the sides' rooms and the cuts' exact distances). Units: mm.
import { V2, V3, v3_dot } from "./math";
import { MeshTriangles } from "./outline_of_mesh";
import { StartBox } from "./first_block_on_mesh";
import { FlatPlane, OuterBoundDistance } from "./outer_bound_by_flat_cuts";
import {
  CURVED_CUT_DEEPEST_LINES,
  CUTS_COMPUTED,
  CurvedCut,
  CurvedCutCandidates,
  curved_cut_candidates_of_shape,
  curved_cut_of_candidate,
  curved_cut_resting_offset,
  cuts_chosen_greedily,
  distance_to_curved_cut,
  refined_cut,
  room_below_curved_cut,
} from "./outer_bound_by_curved_cuts";

// Vertices of each curve, evenly spaced along it (the solve reads vertices only, so dense).
export const CURVE_VERTICES_2D = 480;
// Measured points, evenly spaced along the curve, half a step off the vertices.
export const MEASURED_POINTS_2D = 200;
// In-plane normals of the bent and flat candidates (angles 360°·i / this).
export const CURVED_CUT_NORMALS_2D = 360;
// The largest bend a hand cut may have, per mm: the program's largest solve bend.
export const HAND_CUT_BEND_LARGEST_PER_MM = 0.08;

// One test curve: a closed loop in mm, in its own frame (its rectangle centred on the origin and
// axis aligned), CURVE_VERTICES_2D vertices.
export type Curve2d = { name: string; label: string; vertices: V2[] };

// Everything the search and the scoring need for one curve, in mm, the curve laid in z = 0.
export type OuterBoundProblem2d = {
  curve: Curve2d;
  vertices: V3[];
  edges: [number, number][];
  measured_points: V3[];
  half_width: number;
  half_height: number;
  side_planes: FlatPlane[];
  candidates: CurvedCutCandidates;
};

// A hand cut: what Khoa sets, the same freedom as a program cut (normal, deepest line, bend);
// the offset is not his (resting, see hand_cut_as_curved_cut). `angle_degrees`: of n from +x;
// `deepest_line_mm`: u0 (the curve's rectangle is centred on the origin, so 0 is its middle).
// `in_from_resting_mm` (plan Q13, the going-in trial): how far the cut sits in from resting, used
// only while cuts may go into the curve; missing in hand cuts stored before it (read as 0).
export type HandCut = { angle_degrees: number; deepest_line_mm: number; bend_per_mm: number; in_from_resting_mm?: number };

// ---- curves ----

function loop_length(points: V2[]): number {
  let length = 0;
  points.forEach((point, k) => { const next = points[(k + 1) % points.length]; length += Math.hypot(next.x - point.x, next.y - point.y); });
  return length;
}

// `count` points evenly spaced along the closed loop `points`, the first `start_share` of a step
// after its first point.
export function loop_resampled(points: V2[], count: number, start_share = 0): V2[] {
  const step = loop_length(points) / count;
  const resampled: V2[] = [];
  let k = 0, travelled_before_k = 0;
  for (let i = 0; i < count; i++) {
    const wanted = (i + start_share) * step;
    for (;;) {
      const a = points[k % points.length], b = points[(k + 1) % points.length];
      const side = Math.hypot(b.x - a.x, b.y - a.y);
      if (travelled_before_k + side >= wanted || k >= 2 * points.length) {
        const share = side > 0 ? Math.max(0, Math.min(1, (wanted - travelled_before_k) / side)) : 0;
        resampled.push({ x: a.x + (b.x - a.x) * share, y: a.y + (b.y - a.y) * share });
        break;
      }
      travelled_before_k += side;
      k++;
    }
  }
  return resampled;
}

// The loop's signed area (positive when counter-clockwise).
function loop_area(points: V2[]): number {
  let twice = 0;
  points.forEach((point, k) => { const next = points[(k + 1) % points.length]; twice += point.x * next.y - next.x * point.y; });
  return twice / 2;
}

// `points` turned into their own frame: x along the direction they spread most along (the
// largest eigenvector of their spread, as evenly spaced points along the loop), then moved so
// the bounding rectangle is centred on the origin; counter-clockwise.
function loop_in_own_frame(points: V2[]): V2[] {
  const mean = points.reduce((sum, point) => ({ x: sum.x + point.x / points.length, y: sum.y + point.y / points.length }), { x: 0, y: 0 });
  let xx = 0, xy = 0, yy = 0;
  for (const point of points) {
    const dx = point.x - mean.x, dy = point.y - mean.y;
    xx += dx * dx; xy += dx * dy; yy += dy * dy;
  }
  // The angle of the largest eigenvector of [[xx, xy], [xy, yy]].
  const angle = 0.5 * Math.atan2(2 * xy, xx - yy);
  const cos = Math.cos(angle), sin = Math.sin(angle);
  let turned = points.map((point) => ({ x: (point.x - mean.x) * cos + (point.y - mean.y) * sin, y: -(point.x - mean.x) * sin + (point.y - mean.y) * cos }));
  const xs = turned.map((point) => point.x), ys = turned.map((point) => point.y);
  const middle = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
  turned = turned.map((point) => ({ x: point.x - middle.x, y: point.y - middle.y }));
  return loop_area(turned) < 0 ? turned.reverse() : turned;
}

// The loops where the plane normal·p = offset cuts the mesh. Each crossing point is named by
// the mesh edge it is on, so the pieces from two triangles sharing an edge join exactly. A vertex
// on the plane counts as above it (so no piece has its end at a vertex).
function mesh_section_loops(mesh: MeshTriangles, normal: V3, offset: number): V3[][] {
  const height = mesh.positions.map((position) => v3_dot(normal, position) - offset);
  const point_of_edge = new Map<string, V3>();
  const pieces_at = new Map<string, [string, string][]>();
  const edge_key = (a: number, b: number) => (a < b ? `${a} ${b}` : `${b} ${a}`);
  for (let corner = 0; corner < mesh.triangle_indices.length; corner += 3) {
    const crossings: string[] = [];
    for (let k = 0; k < 3; k++) {
      const a = mesh.triangle_indices[corner + k], b = mesh.triangle_indices[corner + ((k + 1) % 3)];
      if ((height[a] >= 0) === (height[b] >= 0)) continue;
      const key = edge_key(a, b);
      if (!point_of_edge.has(key)) {
        const share = height[a] / (height[a] - height[b]);
        const pa = mesh.positions[a], pb = mesh.positions[b];
        point_of_edge.set(key, { x: pa.x + (pb.x - pa.x) * share, y: pa.y + (pb.y - pa.y) * share, z: pa.z + (pb.z - pa.z) * share });
      }
      crossings.push(key);
    }
    if (crossings.length !== 2) continue;
    const piece: [string, string] = [crossings[0], crossings[1]];
    for (const key of piece) pieces_at.set(key, [...(pieces_at.get(key) ?? []), piece]);
  }
  const used = new Set<[string, string]>();
  const loops: V3[][] = [];
  for (const pieces of pieces_at.values()) {
    for (const first of pieces) {
      if (used.has(first)) continue;
      used.add(first);
      const keys = [first[0]];
      let at = first[1];
      while (at !== first[0]) {
        keys.push(at);
        const next = (pieces_at.get(at) ?? []).find((piece) => !used.has(piece));
        if (next === undefined) break;
        used.add(next);
        at = next[0] === at ? next[1] : next[0];
      }
      loops.push(keys.map((key) => point_of_edge.get(key)!));
    }
  }
  return loops;
}

// The longest section loop of the plane through `through` with normal `normal`, in mm in the
// plane's axes `axis_x`, `axis_y`.
function mesh_section_in_mm(mesh: MeshTriangles, normal: V3, through: V3, axis_x: V3, axis_y: V3, world_per_mm: number): V2[] {
  const loops = mesh_section_loops(mesh, normal, v3_dot(normal, through)).map((loop) => loop.map((point) => ({ x: v3_dot(axis_x, point) / world_per_mm, y: v3_dot(axis_y, point) / world_per_mm })));
  if (loops.length === 0) throw new Error("the section plane misses the mesh");
  return loops.reduce((longest, loop) => (loop_length(loop) > loop_length(longest) ? loop : longest));
}

function curve_of_loop(name: string, label: string, loop: V2[]): Curve2d {
  // Dense first so the turn into the own frame weighs the loop evenly, then the vertices.
  const own = loop_in_own_frame(loop_resampled(loop, 4 * CURVE_VERTICES_2D));
  return { name, label, vertices: loop_resampled(own, CURVE_VERTICES_2D) };
}

// Three curves of the phalanx mesh (world units, `world_per_mm`), sections through its start
// box's centre along its own directions: lengthwise (the plane across the box's thinnest
// direction), across the shaft (the plane across the longest direction, at the centre), and
// across the wide end (the same plane moved 0.7 of the half length towards whichever end has the
// larger section).
export function phalanx_curves(mesh: MeshTriangles, start_box: StartBox, world_per_mm: number): Curve2d[] {
  const by_size = [0, 1, 2].sort((a, b) => start_box.half_sizes[b] - start_box.half_sizes[a]);
  const [longest, middle, thinnest] = by_size.map((axis) => start_box.own_directions[axis]);
  const long_half = start_box.half_sizes[by_size[0]];
  const centre = start_box.centre;
  const lengthwise = mesh_section_in_mm(mesh, thinnest, centre, longest, middle, world_per_mm);
  const shaft = mesh_section_in_mm(mesh, longest, centre, middle, thinnest, world_per_mm);
  const end_sections = [0.7, -0.7].map((share) => {
    const through = { x: centre.x + longest.x * share * long_half, y: centre.y + longest.y * share * long_half, z: centre.z + longest.z * share * long_half };
    return mesh_section_in_mm(mesh, longest, through, middle, thinnest, world_per_mm);
  });
  const base = end_sections.reduce((larger, section) => (Math.abs(loop_area(section)) > Math.abs(loop_area(larger)) ? section : larger));
  return [
    curve_of_loop("phalanx-lengthwise", "phalanx, lengthwise section", lengthwise),
    curve_of_loop("phalanx-shaft", "phalanx, cross-section through the shaft", shaft),
    curve_of_loop("phalanx-base", "phalanx, cross-section through the wide end", base),
  ];
}

// A peanut 40 x 15 mm, so one curve has concave sides: r = 1 + 0.45 cos 2θ (concave round
// θ = 90° for 0.45 > 0.2), scaled to the size.
export function peanut_curve(): Curve2d {
  const loop: V2[] = [];
  for (let k = 0; k < 4 * CURVE_VERTICES_2D; k++) {
    const angle = (2 * Math.PI * k) / (4 * CURVE_VERTICES_2D), radius = 1 + 0.45 * Math.cos(2 * angle);
    loop.push({ x: radius * Math.cos(angle), y: radius * Math.sin(angle) });
  }
  const width = Math.max(...loop.map((point) => point.x)) * 2, height = Math.max(...loop.map((point) => point.y)) * 2;
  return curve_of_loop("peanut", "peanut, 40 x 15 mm (made up)", loop.map((point) => ({ x: (point.x * 40) / width, y: (point.y * 15) / height })));
}

// ---- the problem and the search ----

const in_plane = (point: V2): V3 => ({ x: point.x, y: point.y, z: 0 });
// u for normal n: n turned 90 degrees in the plane.
export const bend_direction_in_plane = (normal: V3): V3 => ({ x: -normal.y, y: normal.x, z: 0 });

// The outer normals of the convex hull's edges of `points` (monotone chain).
function convex_hull_edge_normals(points: V2[]): V3[] {
  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const turn = (o: V2, a: V2, b: V2) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = (list: V2[]): V2[] => {
    const chain: V2[] = [];
    for (const point of list) {
      while (chain.length >= 2 && turn(chain[chain.length - 2], chain[chain.length - 1], point) <= 0) chain.pop();
      chain.push(point);
    }
    chain.pop();
    return chain;
  };
  const hull = [...half(sorted), ...half([...sorted].reverse())]; // counter-clockwise
  return hull.map((point, k) => {
    const next = hull[(k + 1) % hull.length], length = Math.hypot(next.x - point.x, next.y - point.y);
    return { x: (next.y - point.y) / length, y: -(next.x - point.x) / length, z: 0 };
  });
}

export function outer_bound_problem_2d(curve: Curve2d): OuterBoundProblem2d {
  const edges = curve.vertices.map((_, k): [number, number] => [k, (k + 1) % curve.vertices.length]);
  const measured_points = loop_resampled(curve.vertices, MEASURED_POINTS_2D, 0.5).map(in_plane);
  return outer_bound_problem_of_shape(curve, curve.vertices, edges, measured_points);
}

// The axis-aligned bounding rectangle of `vertices` as its four sides' outer planes, in the order
// +x, -x, +y, -y.
function bounding_side_planes(vertices: V2[]): FlatPlane[] {
  return [
    { normal: { x: 1, y: 0, z: 0 }, offset: Math.max(...vertices.map((point) => point.x)) },
    { normal: { x: -1, y: 0, z: 0 }, offset: -Math.min(...vertices.map((point) => point.x)) },
    { normal: { x: 0, y: 1, z: 0 }, offset: Math.max(...vertices.map((point) => point.y)) },
    { normal: { x: 0, y: -1, z: 0 }, offset: -Math.min(...vertices.map((point) => point.y)) },
  ];
}

// The problem of any shape of `curve` given by its `vertices` and `edges` (the whole curve, or one
// of two pieces of it, plan Q14) with its own `measured_points`: its rectangle, the bounding one
// of its vertices, and the candidates on it. For the whole curve the rectangle is centred on the
// origin (loop_in_own_frame), so `half_width` / `half_height` are its half sizes; for a piece they
// are only the largest |x| and |y| (the sides are in `side_planes`).
function outer_bound_problem_of_shape(curve: Curve2d, shape_vertices: V2[], edges: [number, number][], measured_points: V3[]): OuterBoundProblem2d {
  const vertices = shape_vertices.map(in_plane);
  const half_width = Math.max(...shape_vertices.map((point) => Math.abs(point.x))), half_height = Math.max(...shape_vertices.map((point) => Math.abs(point.y)));
  const side_planes = bounding_side_planes(shape_vertices);
  const normals: V3[] = [];
  for (let i = 0; i < CURVED_CUT_NORMALS_2D; i++) {
    const angle = (2 * Math.PI * i) / CURVED_CUT_NORMALS_2D;
    normals.push({ x: Math.cos(angle), y: Math.sin(angle), z: 0 });
  }
  const flat_normals = [...normals, ...convex_hull_edge_normals(shape_vertices)];
  const candidates = curved_cut_candidates_of_shape(vertices, edges, normals, (normal) => [bend_direction_in_plane(normal)], flat_normals, measured_points, 1);
  return { curve, vertices, edges, measured_points, half_width, half_height, side_planes, candidates };
}

// The program's CUTS_COMPUTED cuts (or `cut_count`) and the distance after 0 .. that many of them.
export function program_cuts_2d(problem: OuterBoundProblem2d, cut_count = CUTS_COMPUTED): { cuts: CurvedCut[]; distance_after_cuts: OuterBoundDistance[] } {
  return cuts_chosen_greedily(problem.candidates, problem.side_planes, cut_count);
}

// The cut of normal angle `angle_radians`, deepest line, bend, sitting `in_from_resting` mm in
// from resting on the curve (0: resting, offset by curved_cut_resting_offset).
function cut_in_from_resting(problem: OuterBoundProblem2d, angle_radians: number, deepest_line: number, bend: number, in_from_resting: number): CurvedCut {
  const normal = { x: Math.cos(angle_radians), y: Math.sin(angle_radians), z: 0 }, bend_direction = bend_direction_in_plane(normal);
  const normal_dot_vertex = new Float64Array(problem.vertices.map((vertex) => v3_dot(normal, vertex)));
  const bend_dot_vertex = new Float64Array(problem.vertices.map((vertex) => v3_dot(bend_direction, vertex)));
  const offset = curved_cut_resting_offset(normal_dot_vertex, bend_dot_vertex, problem.edges, deepest_line, bend);
  return { normal, bend_direction, deepest_line, bend, offset: offset - in_from_resting };
}

// A hand cut as a curved cut: resting on the curve, or, when `may_go_in`, its
// `in_from_resting_mm` in from resting.
export function hand_cut_as_curved_cut(problem: OuterBoundProblem2d, hand_cut: HandCut, may_go_in = false): CurvedCut {
  const bend = Math.max(0, Math.min(HAND_CUT_BEND_LARGEST_PER_MM, hand_cut.bend_per_mm));
  const in_from_resting = may_go_in ? Math.max(0, hand_cut.in_from_resting_mm ?? 0) : 0;
  return cut_in_from_resting(problem, (hand_cut.angle_degrees * Math.PI) / 180, hand_cut.deepest_line_mm, bend, in_from_resting);
}

// The measured points' distance to the bound of the rectangle and `cuts`: per point the smallest
// of the sides' rooms and the cuts' exact distances (as cuts_chosen_greedily), summarised.
export function distance_to_bound_2d(problem: OuterBoundProblem2d, cuts: CurvedCut[]): OuterBoundDistance {
  let sum = 0, largest = -1, furthest_point = problem.measured_points[0], nearest_bound_point = furthest_point;
  for (const point of problem.measured_points) {
    let distance = Infinity, nearest = point;
    for (const plane of problem.side_planes) {
      const room = plane.offset - v3_dot(plane.normal, point);
      if (room < distance) { distance = room; nearest = { x: point.x + plane.normal.x * room, y: point.y + plane.normal.y * room, z: 0 }; }
    }
    for (const cut of cuts) {
      const to_cut = distance_to_curved_cut(cut, point);
      if (to_cut.distance < distance) { distance = to_cut.distance; nearest = to_cut.nearest_point; }
    }
    sum += distance;
    if (distance > largest) { largest = distance; furthest_point = point; nearest_bound_point = nearest; }
  }
  return { mean: sum / problem.measured_points.length, largest, furthest_point, nearest_bound_point };
}

// How far the curve's furthest vertex is beyond any of `cuts`, in mm (<= 0: every vertex inside
// or on every cut). The check that cuts rest on the curve and never slice it.
export function largest_vertex_beyond_cuts(problem: OuterBoundProblem2d, cuts: CurvedCut[]): number {
  let largest = -Infinity;
  for (const cut of cuts) for (const vertex of problem.vertices) largest = Math.max(largest, -room_below_curved_cut(cut, vertex));
  return largest;
}

// ---- the going-in trial (plan Q13): cuts may pass into the curve ----
//
// Khoa lifted, for a trial on this page only, the rule that a cut rests on the curve: a cut may
// sit any depth in. The score is the same distance from the measured points to the border of what
// is kept (the rectangle minus every cut), now on both sides: a point the cuts have cut off counts
// by how far it is outside the kept region. It goes to 3D only if it clearly beats resting cuts.

// The score with the counts the trial adds: how many measured points are outside the kept region
// and the largest distance of those (0 if none).
export type KeptRegionDistance = OuterBoundDistance & { outside_count: number; deepest_outside: number };

// A point is inside a cut or side if it is less than this beyond it (mm): resting cuts touch the
// curve, and the measured points on it come out a rounding error beyond.
const INSIDE_TOLERANCE_MM = 1e-9;
// The border is sampled this finely along each cut and side (mm): the chord of the most bent cut
// (0.08/mm) is at most k h² / 4 = 0.00125 mm off its arc (measured 0.0012 on the shaft section),
// under the 0.005 asked for, and the run ends are found by bisection.
export const BORDER_STEP_MM = 0.25;
const BORDER_END_BISECTIONS = 40;

function is_inside_cuts(cuts: CurvedCut[], point: V3, skipped_cut: number): boolean {
  for (let k = 0; k < cuts.length; k++) if (k !== skipped_cut && room_below_curved_cut(cuts[k], point) < -INSIDE_TOLERANCE_MM) return false;
  return true;
}

// The border and the inside tests need only the rectangle: the two-pieces line search (plan Q14)
// scores pieces' rectangles before it builds any candidates.
type HasSidePlanes = Pick<OuterBoundProblem2d, "side_planes">;

function is_inside_sides(problem: HasSidePlanes, point: V3): boolean {
  for (const plane of problem.side_planes) if (v3_dot(plane.normal, point) > plane.offset + INSIDE_TOLERANCE_MM) return false;
  return true;
}

// The kept region's border as segments, 4 numbers each (x0 y0 x1 y1): each side of the rectangle
// and each cut sampled every BORDER_STEP_MM, where it is inside everything else, the ends of each
// run found by bisection. Empty if nothing is kept.
//
// A kept piece shorter than a step can fall between two samples that are both cut off (a cut
// resting where earlier cuts left a sliver: 0.036 mm of the 16th cut on the shaft section was
// missed so). Its ends are still found, as the run ends of the boundaries it meets, so a second
// pass samples each boundary again with those ends added wherever they are not already in a run.
type BorderPiece = {
  point_at: (s: number) => V3;
  parameter_of: (point: V3) => number;
  is_on: (point: V3) => boolean;
  from: number;
  to: number;
  is_kept: (point: V3) => boolean;
};
const ON_BOUNDARY_MM = 1e-7;

// `step` other than BORDER_STEP_MM only for checking the sampling against a finer one.
export function kept_region_border(problem: HasSidePlanes, cuts: CurvedCut[], step = BORDER_STEP_MM): Float64Array {
  // One boundary sampled at its steps and at `extra` parameters: its kept segments, the kept
  // runs as parameter intervals, and the run ends.
  const sampled = (piece: BorderPiece, extra: number[]) => {
    const { point_at, from, to, is_kept } = piece;
    const count = Math.max(1, Math.ceil((to - from) / step));
    const parameters: number[] = [];
    for (let j = 0; j <= count; j++) parameters.push(from + ((to - from) * j) / count);
    parameters.push(...extra.filter((s) => s > from && s < to));
    parameters.sort((a, b) => a - b);
    const segments: number[] = [], runs: number[] = [], ends: V3[] = [];
    let previous_s = parameters[0], previous_point = point_at(previous_s), previous_kept = is_kept(previous_point);
    let run_start = previous_s;
    for (let j = 1; j < parameters.length; j++) {
      const s = parameters[j], point = point_at(s), kept = is_kept(point);
      if (kept && previous_kept) segments.push(previous_point.x, previous_point.y, point.x, point.y);
      else if (kept !== previous_kept) {
        // The run's end: bisection between the kept sample and the other.
        let kept_s = kept ? s : previous_s, other_s = kept ? previous_s : s;
        for (let step = 0; step < BORDER_END_BISECTIONS; step++) {
          const middle = (kept_s + other_s) / 2;
          if (is_kept(point_at(middle))) kept_s = middle; else other_s = middle;
        }
        const end = point_at(kept_s), kept_point = kept ? point : previous_point;
        segments.push(end.x, end.y, kept_point.x, kept_point.y);
        ends.push(end);
        if (kept) run_start = kept_s; else runs.push(run_start, kept_s);
      }
      previous_s = s; previous_point = point; previous_kept = kept;
    }
    if (previous_kept) runs.push(run_start, previous_s);
    return { segments, runs, ends };
  };
  const pieces: BorderPiece[] = [];
  // The corners from the side planes, not ± half_width / half_height: the curve's frame centres
  // it only to a rounding (2 µm on the shaft section), and the score is to the planes.
  const [right, left, top, bottom] = problem.side_planes.map((plane) => plane.offset);
  const corners: V3[] = [{ x: -left, y: -bottom, z: 0 }, { x: right, y: -bottom, z: 0 }, { x: right, y: top, z: 0 }, { x: -left, y: top, z: 0 }];
  corners.forEach((from, k) => {
    const to = corners[(k + 1) % 4], plane = problem.side_planes[[3, 0, 2, 1][k]];
    const length = Math.hypot(to.x - from.x, to.y - from.y), along = { x: (to.x - from.x) / length, y: (to.y - from.y) / length };
    pieces.push({
      point_at: (s) => ({ x: from.x + along.x * s, y: from.y + along.y * s, z: 0 }),
      parameter_of: (point) => (point.x - from.x) * along.x + (point.y - from.y) * along.y,
      is_on: (point) => Math.abs(plane.offset - v3_dot(plane.normal, point)) < ON_BOUNDARY_MM,
      from: 0,
      to: length,
      // A point of a side is inside the other sides: only the cuts are tested.
      is_kept: (point) => is_inside_cuts(cuts, point, -1),
    });
  });
  // A cut's points with |u·p| beyond the rectangle's half diagonal are outside it.
  const reach = Math.hypot(Math.max(left, right), Math.max(top, bottom)) + 0.01;
  cuts.forEach((cut, k) => {
    pieces.push({
      point_at: (along) => {
        const height = cut.offset + cut.bend * along * along, across = cut.deepest_line + along;
        return { x: cut.bend_direction.x * across + cut.normal.x * height, y: cut.bend_direction.y * across + cut.normal.y * height, z: 0 };
      },
      parameter_of: (point) => v3_dot(cut.bend_direction, point) - cut.deepest_line,
      is_on: (point) => Math.abs(room_below_curved_cut(cut, point)) < ON_BOUNDARY_MM,
      from: -reach - cut.deepest_line,
      to: reach - cut.deepest_line,
      is_kept: (point) => is_inside_sides(problem, point) && is_inside_cuts(cuts, point, k),
    });
  });
  const first_pass = pieces.map((piece) => sampled(piece, []));
  const all_ends = first_pass.flatMap((result) => result.ends);
  const segments: number[] = [];
  pieces.forEach((piece, k) => {
    const { runs } = first_pass[k];
    const is_in_a_run = (s: number) => { for (let r = 0; r < runs.length; r += 2) if (s >= runs[r] - 1e-9 && s <= runs[r + 1] + 1e-9) return true; return false; };
    const missed = all_ends.filter((end) => piece.is_on(end)).map(piece.parameter_of).filter((s) => !is_in_a_run(s));
    segments.push(...(missed.length > 0 ? sampled(piece, missed).segments : first_pass[k].segments));
  });
  return new Float64Array(segments);
}

// The distance from `point` to the nearest of `segments` (kept_region_border), and that nearest point.
export function nearest_on_segments(segments: Float64Array, point: V3): { distance: number; nearest_point: V3 } {
  let best = Infinity, best_x = point.x, best_y = point.y;
  for (let at = 0; at < segments.length; at += 4) {
    const x0 = segments[at], y0 = segments[at + 1], dx = segments[at + 2] - x0, dy = segments[at + 3] - y0;
    const length_squared = dx * dx + dy * dy;
    const share = length_squared > 0 ? Math.max(0, Math.min(1, ((point.x - x0) * dx + (point.y - y0) * dy) / length_squared)) : 0;
    const x = x0 + dx * share, y = y0 + dy * share;
    const distance_squared = (point.x - x) * (point.x - x) + (point.y - y) * (point.y - y);
    if (distance_squared < best) { best = distance_squared; best_x = x; best_y = y; }
  }
  return { distance: Math.sqrt(best), nearest_point: { x: best_x, y: best_y, z: 0 } };
}

// ---- curves by hand (plan Q15) ----
// Khoa's own approximation of the shape: cubic beziers he places, which ARE the border (no
// rectangle, no cuts, no inside or outside). The score is each measured point's distance to the
// nearest point on any of them.

// End points `points[0]` and `points[3]`, handles `points[1]` and `points[2]`, mm.
export type HandCurve = { points: [V2, V2, V2, V2] };
// Each curve is sampled to a polyline of at least this many segments, and steps of at most
// HAND_CURVE_STEP_MM along its control polygon (which is longer than the curve).
export const HAND_CURVE_SAMPLES_FEWEST = 200;
export const HAND_CURVE_STEP_MM = 0.05;

export function point_on_hand_curve(curve: HandCurve, t: number): V2 {
  const [p0, p1, p2, p3] = curve.points, s = 1 - t;
  const a = s * s * s, b = 3 * s * s * t, c = 3 * s * t * t, d = t * t * t;
  return { x: a * p0.x + b * p1.x + c * p2.x + d * p3.x, y: a * p0.y + b * p1.y + c * p2.y + d * p3.y };
}

// The curves as segments (x0, y0, x1, y1 each), for nearest_on_segments.
export function hand_curves_segments(curves: HandCurve[]): Float64Array {
  const segments: number[] = [];
  for (const curve of curves) {
    const [p0, p1, p2, p3] = curve.points;
    const polygon_mm = Math.hypot(p1.x - p0.x, p1.y - p0.y) + Math.hypot(p2.x - p1.x, p2.y - p1.y) + Math.hypot(p3.x - p2.x, p3.y - p2.y);
    const count = Math.max(HAND_CURVE_SAMPLES_FEWEST, Math.ceil(polygon_mm / HAND_CURVE_STEP_MM));
    let previous = p0;
    for (let k = 1; k <= count; k++) {
      const next = point_on_hand_curve(curve, k / count);
      segments.push(previous.x, previous.y, next.x, next.y);
      previous = next;
    }
  }
  return new Float64Array(segments);
}

// Every measured point's distance to the nearest point on the curves: mean, largest and where.
// Infinite with no curves.
export function distance_to_hand_curves_2d(problem: OuterBoundProblem2d, curves: HandCurve[]): OuterBoundDistance {
  const segments = hand_curves_segments(curves);
  let sum = 0, largest = -1, furthest_point = problem.measured_points[0], nearest_bound_point = furthest_point;
  for (const point of problem.measured_points) {
    const { distance, nearest_point } = segments.length > 0 ? nearest_on_segments(segments, point) : { distance: Infinity, nearest_point: point };
    sum += distance;
    if (distance > largest) { largest = distance; furthest_point = point; nearest_bound_point = nearest_point; }
  }
  return { mean: sum / problem.measured_points.length, largest, furthest_point, nearest_bound_point };
}

// ---- curves by Khoa's two rules (plan Q18) ----
//
// Khoa drew curves by hand on the lengthwise phalanx and named two rules: (1) a curve ends at a
// corner of the outline, (2) no S curves (a curve bends to one side only, so it ends where the
// outline changes side). This places curves by those two rules alone, to see whether they give
// his drawing: break the outline at its corners, fit one cubic between each two breaks, then split
// a fitted S where its weaker side turns enough (plan Q19 to Q22, measured against his 7 joins on
// the lengthwise phalanx). Then (plan Q23) a curve that fits worse than a distance limit is split
// at the outline vertex furthest from it, again and again.

// The scale these rules were read off (accepted tech debt). Every RULE_ constant below was read off
// Khoa's 7 hand joins on phalanx-lengthwise (plan Q19 to Q22): that outline (Curve2d.vertices, mm)
// has a bounding box of 41.4 x 15.8 mm and is 105.9 mm round. The lengths are fixed mm, right for
// that bone only: the 1.0 mm chord is 2.4% of its length (0.9% of its outline), the 4 mm smallest
// stroke 9.7% of its length (3.8% of its outline). The two angle limits (24 and 6 degrees) are
// angles, but measured with the 1.0 mm chord on that same outline, so they belong to that scale too
// (a longer chord on a bigger bone sees the same corner turn differently).
// TODO: scale the chord and the smallest stroke with the bone (e.g. as a fraction of its length)
// and check the angle limits again at that scale.
//
// The turn of the outline at a vertex: the chord from the vertex this far back along the outline
// against the chord to the vertex this far on (mm, rounded to whole vertices; the vertices are
// evenly spaced). Scale: see the block above (2.4% of phalanx-lengthwise's length).
export const RULE_TURN_CHORD_MM = 1.0;
// A join at every peak of the turn (the largest either way within one chord) above this. Scale:
// an angle, but read off with the 1.0 mm chord on phalanx-lengthwise (block above).
export const RULE_CORNER_LIMIT_DEGREES = 24;
// No join closer than this (mm along the outline) to a join already taken; peaks strongest first.
// Scale: see the block above (9.7% of phalanx-lengthwise's length).
export const RULE_SMALLEST_STROKE_MM = 4;
// A fitted S is split at its change of side when its weaker side (the cubic's own tangent turn
// before or after the change, the smaller) turns at least this: Khoa's curves 2 and 5 on
// phalanx-lengthwise turn back 6 degrees, read on his cubics. Scale: an angle, but read off on
// phalanx-lengthwise between corners placed with the 1.0 mm chord (block above).
export const RULE_S_LIMIT_DEGREES = 6;
// Third pass (plan Q23, Khoa 2026-12-08): a curve with an outline vertex further than this (mm)
// from its cubic is split at its furthest vertex. Scale: read off the peanut (40 x 15 mm, which has
// no corner) and the three phalanx outlines, whose fits at the other rules' defaults are within
// 0.36 mm, so they stay as they are; 1.2% of phalanx-lengthwise's 41 mm length. Same TODO as the
// block above: scale with the bone.
export const RULE_DISTANCE_LIMIT_MM = 0.5;
// The distance pass adds at most this many joins (a safety cap; the smallest stroke already
// bounds it by loop / smallest stroke).
const RULE_DISTANCE_ROUNDS_MOST = 100;
// Rounds of moving each outline point's curve parameter to its nearest place on the fitted cubic.
const RULE_FIT_ROUNDS = 4;

// `distance_limit_mm`: Infinity turns the distance pass off.
export type RuleSettings = { corner_limit_degrees: number; smallest_stroke_mm: number; s_limit_degrees: number; distance_limit_mm: number };
export const RULE_SETTINGS_DEFAULT: RuleSettings = {
  corner_limit_degrees: RULE_CORNER_LIMIT_DEGREES,
  smallest_stroke_mm: RULE_SMALLEST_STROKE_MM,
  s_limit_degrees: RULE_S_LIMIT_DEGREES,
  distance_limit_mm: RULE_DISTANCE_LIMIT_MM,
};

// `turn_degrees`: for a corner the outline's turn there (signed, left positive), for an S split the
// weaker side's turn, for a distance split 0 (its `distance_mm` says why). `fallback`: not a rule; a
// loop with fewer than 2 breaks needs some ends for its curves.
export type RuleBreak = { point: V2; rule: "corner" | "S split" | "distance split" | "fallback"; vertex: number; turn_degrees: number; distance_mm?: number };
// One stretch between neighbouring corner (or fallback) joins, before the S rule: `change_vertex`
// the outline vertex nearest the fitted cubic's change of side (null: the fit bends one way), the
// cubic's tangent turn before and after that change (degrees, signed), the weaker of the two in
// size, and whether the stretch was split there.
export type RuleStretch = {
  from_vertex: number; to_vertex: number; change_vertex: number | null;
  turn_before_degrees: number; turn_after_degrees: number; weaker_degrees: number; is_split: boolean;
};
// `is_s`: the fitted cubic's control polygon turns both ways (the fit still breaks rule 2).
export type CurvesByRules = { curves: HandCurve[]; is_s: boolean[]; breaks: RuleBreak[]; stretches: RuleStretch[] };

// The cubic with end points `points[0]` and the last fixed, nearest to `points` in least squares,
// the parameters by chord length first, then moved to each point's nearest place a few rounds.
// Too few points for the handles: the straight line, handles at thirds.
export function cubic_fitted_with_ends(points: V2[]): HandCurve {
  const first = points[0], last = points[points.length - 1];
  const straight: HandCurve = { points: [first, { x: first.x + (last.x - first.x) / 3, y: first.y + (last.y - first.y) / 3 }, { x: first.x + (2 * (last.x - first.x)) / 3, y: first.y + (2 * (last.y - first.y)) / 3 }, last] };
  if (points.length < 4) return straight;
  const along = [0];
  for (let k = 1; k < points.length; k++) along.push(along[k - 1] + Math.hypot(points[k].x - points[k - 1].x, points[k].y - points[k - 1].y));
  const total = along[along.length - 1];
  if (total <= 0) return straight;
  const t = along.map((length) => length / total);
  let curve = straight;
  for (let round = 0; round <= RULE_FIT_ROUNDS; round++) {
    // Normal equations for the two handles (x and y apart, the same 2 x 2 matrix).
    let a11 = 0, a12 = 0, a22 = 0, r1x = 0, r1y = 0, r2x = 0, r2y = 0;
    t.forEach((tk, k) => {
      const s = 1 - tk, b0 = s * s * s, b1 = 3 * s * s * tk, b2 = 3 * s * tk * tk, b3 = tk * tk * tk;
      const rx = points[k].x - b0 * first.x - b3 * last.x, ry = points[k].y - b0 * first.y - b3 * last.y;
      a11 += b1 * b1; a12 += b1 * b2; a22 += b2 * b2;
      r1x += b1 * rx; r1y += b1 * ry; r2x += b2 * rx; r2y += b2 * ry;
    });
    const determinant = a11 * a22 - a12 * a12;
    if (Math.abs(determinant) < 1e-12 * Math.max(1, a11 * a22)) return curve;
    curve = {
      points: [
        first,
        { x: (a22 * r1x - a12 * r2x) / determinant, y: (a22 * r1y - a12 * r2y) / determinant },
        { x: (a11 * r2x - a12 * r1x) / determinant, y: (a11 * r2y - a12 * r1y) / determinant },
        last,
      ],
    };
    if (round === RULE_FIT_ROUNDS) break;
    // One Newton step per inner point towards its nearest place on the curve; the ends stay at 0, 1.
    const [p0, p1, p2, p3] = curve.points;
    for (let k = 1; k < t.length - 1; k++) {
      const tk = t[k], s = 1 - tk;
      const at = point_on_hand_curve(curve, tk);
      const d1 = { x: 3 * s * s * (p1.x - p0.x) + 6 * s * tk * (p2.x - p1.x) + 3 * tk * tk * (p3.x - p2.x), y: 3 * s * s * (p1.y - p0.y) + 6 * s * tk * (p2.y - p1.y) + 3 * tk * tk * (p3.y - p2.y) };
      const d2 = { x: 6 * s * (p2.x - 2 * p1.x + p0.x) + 6 * tk * (p3.x - 2 * p2.x + p1.x), y: 6 * s * (p2.y - 2 * p1.y + p0.y) + 6 * tk * (p3.y - 2 * p2.y + p1.y) };
      const off = { x: at.x - points[k].x, y: at.y - points[k].y };
      const denominator = d1.x * d1.x + d1.y * d1.y + off.x * d2.x + off.y * d2.y;
      if (Math.abs(denominator) > 1e-12) t[k] = Math.max(0, Math.min(1, tk - (off.x * d1.x + off.y * d1.y) / denominator));
    }
  }
  return curve;
}

// The control polygon turns both ways: the cubic may be an S (a polygon turning one way only
// means the cubic does not).
export function hand_curve_is_s(curve: HandCurve): boolean {
  const [p0, p1, p2, p3] = curve.points;
  const turn_1 = (p1.x - p0.x) * (p2.y - p1.y) - (p1.y - p0.y) * (p2.x - p1.x);
  const turn_2 = (p2.x - p1.x) * (p3.y - p2.y) - (p2.y - p1.y) * (p3.x - p2.x);
  return turn_1 * turn_2 < 0;
}

// The parameters in (0, 1) where the cubic changes side (B' x B'' changes sign), found by sampling:
// a cubic has at most 2.
function hand_curve_side_changes(curve: HandCurve): number[] {
  const [p0, p1, p2, p3] = curve.points;
  const cross_at = (t: number) => {
    const s = 1 - t;
    const d1 = { x: 3 * s * s * (p1.x - p0.x) + 6 * s * t * (p2.x - p1.x) + 3 * t * t * (p3.x - p2.x), y: 3 * s * s * (p1.y - p0.y) + 6 * s * t * (p2.y - p1.y) + 3 * t * t * (p3.y - p2.y) };
    const d2 = { x: 6 * s * (p2.x - 2 * p1.x + p0.x) + 6 * t * (p3.x - 2 * p2.x + p1.x), y: 6 * s * (p2.y - 2 * p1.y + p0.y) + 6 * t * (p3.y - 2 * p2.y + p1.y) };
    return d1.x * d2.y - d1.y * d2.x;
  };
  const steps = 200, changes: number[] = [];
  for (let k = 0; k < steps; k++) {
    const a = cross_at(k / steps), b = cross_at((k + 1) / steps);
    if (a * b < 0) changes.push((k + a / (a - b)) / steps);
  }
  return changes;
}

// How far the cubic's tangent turns from parameter `from` to `to` (degrees, left positive), summed
// over small steps so a turn past 180 degrees is counted whole.
function hand_curve_tangent_turn(curve: HandCurve, from: number, to: number): number {
  const [p0, p1, p2, p3] = curve.points;
  const direction_at = (t: number) => {
    const s = 1 - t;
    return Math.atan2(
      3 * s * s * (p1.y - p0.y) + 6 * s * t * (p2.y - p1.y) + 3 * t * t * (p3.y - p2.y),
      3 * s * s * (p1.x - p0.x) + 6 * s * t * (p2.x - p1.x) + 3 * t * t * (p3.x - p2.x),
    );
  };
  const steps = 200;
  let sum = 0, previous = direction_at(from);
  for (let k = 1; k <= steps; k++) {
    const direction = direction_at(from + ((to - from) * k) / steps);
    sum += Math.atan2(Math.sin(direction - previous), Math.cos(direction - previous));
    previous = direction;
  }
  return (sum * 180) / Math.PI;
}

// The breaks of the closed outline `vertices` (evenly spaced) by the two rules, and a cubic between
// each two neighbouring breaks.
export function curves_by_rules_2d(vertices: V2[], settings: RuleSettings = RULE_SETTINGS_DEFAULT): CurvesByRules {
  const n = vertices.length;
  const at = (k: number) => vertices[((k % n) + n) % n];
  // Arc length from vertex 0 to each vertex, and the whole loop.
  const along = [0];
  for (let k = 1; k <= n; k++) along.push(along[k - 1] + Math.hypot(at(k).x - at(k - 1).x, at(k).y - at(k - 1).y));
  const loop_mm = along[n];
  const forward_mm = (from: number, to: number) => (((along[((to % n) + n) % n] - along[((from % n) + n) % n]) % loop_mm) + loop_mm) % loop_mm;
  const apart_mm = (a: number, b: number) => Math.min(forward_mm(a, b), forward_mm(b, a));
  const degrees = (radians: number) => (radians * 180) / Math.PI;
  const angle_between = (a: V2, b: V2) => Math.atan2(a.x * b.y - a.y * b.x, a.x * b.x + a.y * b.y);
  // The chord in whole vertices (at least 1).
  const chord = Math.max(1, Math.round(RULE_TURN_CHORD_MM / (loop_mm / n)));
  // Rule 1's turn at each vertex (degrees, positive to the left): the chord in against the chord out.
  const corner_turn = vertices.map((vertex, k) => {
    const before = at(k - chord), after = at(k + chord);
    return degrees(angle_between({ x: vertex.x - before.x, y: vertex.y - before.y }, { x: after.x - vertex.x, y: after.y - vertex.y }));
  });
  const accepted: number[] = [];
  const far_enough = (k: number) => accepted.every((join) => apart_mm(k, join) >= settings.smallest_stroke_mm);

  // Rule 1, corners: the peaks of the turn (either way, the largest within one chord, on a tie the
  // first along the outline) above the limit, strongest first, each at least the smallest stroke
  // from the joins already taken. The window does not reliably merge two opposite kinks about one
  // chord apart: the step on phalanx-lengthwise's upper side near (-12.2, 4.5) is -32 and +32
  // degrees 5 vertices (1.1 mm) apart, one peak with the window in whole vertices but two if it
  // were 1.0 mm of arc. The smallest stroke is what merges them; at stroke 0 the count of 7 hangs
  // on that rounding.
  const peaks: number[] = [];
  for (let k = 0; k < n; k++) {
    const size = Math.abs(corner_turn[k]);
    if (size <= settings.corner_limit_degrees) continue;
    let is_peak = true;
    for (let j = 1; j <= chord && is_peak; j++) {
      const after = Math.abs(corner_turn[(k + j) % n]), before = Math.abs(corner_turn[(k - j + n) % n]);
      if (after > size || before > size || (before === size && (k - j + n) % n < k) || (after === size && (k + j) % n < k)) is_peak = false;
    }
    if (is_peak) peaks.push(k);
  }
  peaks.sort((a, b) => Math.abs(corner_turn[b]) - Math.abs(corner_turn[a]) || a - b);
  const breaks: RuleBreak[] = [];
  for (const k of peaks) {
    if (!far_enough(k)) continue;
    accepted.push(k);
    breaks.push({ point: { ...vertices[k] }, rule: "corner", vertex: k, turn_degrees: corner_turn[k] });
  }
  // Fallback, not a rule: a closed loop needs 2 ends at least. None: vertex 0 and the opposite one
  // (half the loop on, the vertices being evenly spaced); one: the opposite of it.
  if (breaks.length === 0) breaks.push({ point: { ...vertices[0] }, rule: "fallback", vertex: 0, turn_degrees: corner_turn[0] });
  if (breaks.length === 1) {
    const vertex = (breaks[0].vertex + Math.floor(n / 2)) % n;
    breaks.push({ point: { ...vertices[vertex] }, rule: "fallback", vertex, turn_degrees: corner_turn[vertex] });
  }
  for (const each of breaks) if (!accepted.includes(each.vertex)) accepted.push(each.vertex);
  breaks.sort((a, b) => a.vertex - b.vertex);

  const stretch_points = (from: number, to: number) => {
    const count = ((to - from + n) % n) || n;
    const points: V2[] = [];
    for (let k = 0; k <= count; k++) points.push(at(from + k));
    return points;
  };
  // Rule 2, no S: fit each stretch between corners; where the fit changes side, the cubic's tangent
  // turn before and after that place (measured on the cubic, as Khoa's back-turns were read on his
  // own cubics). Split only when the weaker side (the smaller turn in size) turns at least the S
  // limit, at the outline vertex nearest the change, if that is the smallest stroke from every
  // join. One pass: the parts are not tested again.
  const corner_breaks = [...breaks];
  const stretches: RuleStretch[] = corner_breaks.map((from, b) => {
    const to = corner_breaks[(b + 1) % corner_breaks.length];
    const points = stretch_points(from.vertex, to.vertex);
    const fitted = cubic_fitted_with_ends(points);
    const stretch: RuleStretch = { from_vertex: from.vertex, to_vertex: to.vertex, change_vertex: null, turn_before_degrees: 0, turn_after_degrees: 0, weaker_degrees: 0, is_split: false };
    // A cubic may change side twice: the change whose weaker side is largest.
    for (const t of hand_curve_side_changes(fitted)) {
      const place = point_on_hand_curve(fitted, t);
      let nearest = 1;
      for (let k = 1; k < points.length - 1; k++) if (Math.hypot(points[k].x - place.x, points[k].y - place.y) < Math.hypot(points[nearest].x - place.x, points[nearest].y - place.y)) nearest = k;
      const vertex = (from.vertex + nearest) % n;
      const before = hand_curve_tangent_turn(fitted, 0, t), after = hand_curve_tangent_turn(fitted, t, 1);
      // With two changes of side, one side holds the middle bend too and may net either way.
      const weaker = before * after < 0 ? Math.min(Math.abs(before), Math.abs(after)) : 0;
      if (stretch.change_vertex === null || weaker > stretch.weaker_degrees) {
        Object.assign(stretch, { change_vertex: vertex, turn_before_degrees: before, turn_after_degrees: after, weaker_degrees: weaker });
      }
    }
    return stretch;
  });
  for (const stretch of stretches) {
    const vertex = stretch.change_vertex;
    if (vertex === null || stretch.weaker_degrees <= 0 || stretch.weaker_degrees < settings.s_limit_degrees || !far_enough(vertex)) continue;
    stretch.is_split = true;
    accepted.push(vertex);
    breaks.push({ point: { ...vertices[vertex] }, rule: "S split", vertex, turn_degrees: stretch.weaker_degrees });
  }
  breaks.sort((a, b) => a.vertex - b.vertex);

  // Rule 3, distance (plan Q23): repeat: of all curves, the one whose furthest outline vertex is
  // furthest from its cubic; above the limit, a join at that vertex if it is the smallest stroke
  // from every join, then refit. A curve whose furthest vertex is too near a join is left alone (no
  // other vertex of it is tried: the split would not be at the worst place) and the next curve is
  // taken. A stretch's furthest vertex only changes when the stretch does, so the worst of each
  // stretch is kept by its two end vertices.
  const worst_of_stretch = new Map<string, { distance_mm: number; vertex: number }>();
  const worst_of = (from: number, to: number) => {
    const key = `${from}-${to}`;
    let worst = worst_of_stretch.get(key);
    if (worst === undefined) {
      const points = stretch_points(from, to);
      const segments = hand_curves_segments([cubic_fitted_with_ends(points)]);
      worst = { distance_mm: 0, vertex: from };
      for (let k = 1; k < points.length - 1; k++) {
        const { distance } = nearest_on_segments(segments, { x: points[k].x, y: points[k].y, z: 0 });
        if (distance > worst.distance_mm) worst = { distance_mm: distance, vertex: (from + k) % n };
      }
      worst_of_stretch.set(key, worst);
    }
    return worst;
  };
  for (let round = 0; round < RULE_DISTANCE_ROUNDS_MOST; round++) {
    const too_far = breaks
      .map((from, b) => worst_of(from.vertex, breaks[(b + 1) % breaks.length].vertex))
      .filter((worst) => worst.distance_mm > settings.distance_limit_mm)
      .sort((a, b) => b.distance_mm - a.distance_mm);
    const split = too_far.find((worst) => far_enough(worst.vertex));
    if (split === undefined) break;
    accepted.push(split.vertex);
    breaks.push({ point: { ...vertices[split.vertex] }, rule: "distance split", vertex: split.vertex, turn_degrees: 0, distance_mm: split.distance_mm });
    breaks.sort((a, b) => a.vertex - b.vertex);
  }

  const curves = breaks.map((from, b) => cubic_fitted_with_ends(stretch_points(from.vertex, breaks[(b + 1) % breaks.length].vertex)));
  return { curves, is_s: curves.map(hand_curve_is_s), breaks, stretches };
}

// The score on both sides, exact: a measured point inside the kept region is as far from its
// border as from the nearest of the sides and cuts (the region is their intersection: leaving it
// means leaving one of them), the closed form of distance_to_bound_2d, so resting cuts score as
// before; a point outside is as far as the nearest point of the sampled border
// (kept_region_border). Infinite if nothing is kept.
export function distance_to_kept_region_2d(problem: OuterBoundProblem2d, cuts: CurvedCut[]): KeptRegionDistance {
  let border: Float64Array | null = null;
  let sum = 0, largest = -1, furthest_point = problem.measured_points[0], nearest_bound_point = furthest_point;
  let outside_count = 0, deepest_outside = 0;
  for (const point of problem.measured_points) {
    let distance: number, nearest: V3;
    if (is_inside_sides(problem, point) && is_inside_cuts(cuts, point, -1)) {
      distance = Infinity; nearest = point;
      for (const plane of problem.side_planes) {
        const room = plane.offset - v3_dot(plane.normal, point);
        if (room < distance) { distance = room; nearest = { x: point.x + plane.normal.x * room, y: point.y + plane.normal.y * room, z: 0 }; }
      }
      for (const cut of cuts) {
        const to_cut = distance_to_curved_cut(cut, point);
        // Abs: a point on a flat resting cut can come out a rounding error beyond (negative).
        if (Math.abs(to_cut.distance) < distance) { distance = Math.abs(to_cut.distance); nearest = to_cut.nearest_point; }
      }
    } else {
      if (border === null) border = kept_region_border(problem, cuts);
      ({ distance, nearest_point: nearest } = border.length > 0 ? nearest_on_segments(border, point) : { distance: Infinity, nearest_point: point });
      outside_count++;
      deepest_outside = Math.max(deepest_outside, distance);
    }
    sum += distance;
    if (distance > largest) { largest = distance; furthest_point = point; nearest_bound_point = nearest; }
  }
  return { mean: sum / problem.measured_points.length, largest, furthest_point, nearest_bound_point, outside_count, deepest_outside };
}

// The check of the sampled border: the largest difference, over the measured points inside the
// kept region, between their distance to the sampled border and the closed form (mm).
export function kept_region_border_error(problem: OuterBoundProblem2d, cuts: CurvedCut[]): number {
  const border = kept_region_border(problem, cuts);
  let largest = 0;
  for (const point of problem.measured_points) {
    if (!is_inside_cuts(cuts, point, -1)) continue;
    let exact = Infinity;
    for (const plane of problem.side_planes) exact = Math.min(exact, plane.offset - v3_dot(plane.normal, point));
    for (const cut of cuts) exact = Math.min(exact, Math.abs(distance_to_curved_cut(cut, point).distance));
    largest = Math.max(largest, Math.abs(nearest_on_segments(border, point).distance - exact));
  }
  return largest;
}

// How far in from resting each candidate is tried when ranking (mm), 0 (resting) first.
export const GOING_IN_DEPTHS_MM = [0, 0.05, 0.1, 0.2, 0.35, 0.5, 0.75, 1, 1.5, 2, 3, 5];
// How many of the best ranked (any depth), and how many of the best resting ones, are solved and
// get the exact score each round (as CURVED_CUT_RANKED_EXACTLY in the resting search).
export const GOING_IN_RANKED_EXACTLY = 30;
// The pattern search's first steps (angle, deepest line, bend, depth in from resting), halved
// this many times.
const GOING_IN_SEARCH_STEPS = [(0.5 * Math.PI) / 180, 1, 0.01, 0.25];
const GOING_IN_SEARCH_HALVINGS = 8;

// Per measured point, for the fast estimate: `room`, the distance to the nearest side or cut it
// is inside of, and `depth`, the largest distance beyond a cut it is beyond (0 if none). The
// estimate of a point's distance is its depth if beyond any cut, else its room (a lower bound
// outside: the border may be further than the sheet it is beyond).
type RoomsAndDepths = { room: Float64Array; depth: Float64Array };

function rooms_and_depths(problem: OuterBoundProblem2d, cuts: CurvedCut[]): RoomsAndDepths {
  const count = problem.measured_points.length;
  const room = new Float64Array(count), depth = new Float64Array(count);
  problem.measured_points.forEach((point, p) => {
    let point_room = Infinity, point_depth = 0;
    for (const plane of problem.side_planes) point_room = Math.min(point_room, plane.offset - v3_dot(plane.normal, point));
    for (const cut of cuts) {
      const distance = Math.abs(distance_to_curved_cut(cut, point).distance);
      if (room_below_curved_cut(cut, point) >= -INSIDE_TOLERANCE_MM) point_room = Math.min(point_room, distance);
      else point_depth = Math.max(point_depth, distance);
    }
    room[p] = point_room; depth[p] = point_depth;
  });
  return { room, depth };
}

// A point's estimated distance once a new cut is added, `signed` its first-order distance to
// the new cut (positive inside).
function estimated_term(state: RoomsAndDepths, p: number, signed: number): number {
  if (signed >= 0) return state.depth[p] > 0 ? state.depth[p] : Math.min(state.room[p], signed);
  return Math.max(state.depth[p], -signed);
}

function estimated_sum(problem: OuterBoundProblem2d, state: RoomsAndDepths, cut: CurvedCut): number {
  let sum = 0;
  problem.measured_points.forEach((point, p) => {
    const across = v3_dot(cut.bend_direction, point) - cut.deepest_line;
    const signed = (cut.offset + cut.bend * across * across - v3_dot(cut.normal, point)) / Math.sqrt(1 + 4 * cut.bend * cut.bend * across * across);
    sum += estimated_term(state, p, signed);
  });
  return sum;
}

// `start` moved by a pattern search on the estimate: its angle, deepest line, bend (0 ..
// HAND_CUT_BEND_LARGEST_PER_MM) and depth in from resting (>= 0, no upper limit), each tried a
// step up and down, a move kept if it lowers the estimated sum, the steps halved when none does.
function cut_searched_going_in(problem: OuterBoundProblem2d, state: RoomsAndDepths, start: CurvedCut): CurvedCut {
  const angle = Math.atan2(start.normal.y, start.normal.x);
  const resting = cut_in_from_resting(problem, angle, start.deepest_line, start.bend, 0);
  const cut_of = (values: number[]) => cut_in_from_resting(problem, values[0], values[1], Math.max(0, Math.min(HAND_CUT_BEND_LARGEST_PER_MM, values[2])), Math.max(0, values[3]));
  let values = [angle, start.deepest_line, start.bend, Math.max(0, resting.offset - start.offset)];
  let best_cut = cut_of(values), best_sum = estimated_sum(problem, state, best_cut);
  const steps = [...GOING_IN_SEARCH_STEPS];
  for (let halving = 0; halving <= GOING_IN_SEARCH_HALVINGS; halving++) {
    for (let improved = true, moves = 0; improved && moves < 50; moves++) {
      improved = false;
      for (let which = 0; which < values.length; which++) {
        for (const sign of [1, -1]) {
          const tried = [...values];
          tried[which] += sign * steps[which];
          if ((which === 2 && (tried[2] < 0 || tried[2] > HAND_CUT_BEND_LARGEST_PER_MM)) || (which === 3 && tried[3] < 0)) continue;
          const cut = cut_of(tried), sum = estimated_sum(problem, state, cut);
          if (sum < best_sum) { best_sum = sum; best_cut = cut; values = tried; improved = true; }
        }
      }
    }
    for (let which = 0; which < steps.length; which++) steps[which] /= 2;
  }
  return best_cut;
}

// The program with cuts that may go in: CUTS_COMPUTED cuts chosen greedily, lowest exact mean
// (distance_to_kept_region_2d) first. Each round:
// - every candidate of the resting search (the same normals, deepest lines, bend, flat ones) at
//   each depth of GOING_IN_DEPTHS_MM in from its resting offset is ranked by the estimated sum
//   (rooms_and_depths, first-order distance to the new cut);
// - the GOING_IN_RANKED_EXACTLY best resting ones (depth 0) are refined by the resting search's
//   own refined_cut, so its kind of choice is always among those tried;
// - the GOING_IN_RANKED_EXACTLY best at any depth are tried as they are and after
//   cut_searched_going_in (angle, deepest line, bend and depth together);
// - every one tried gets the exact score with the cuts so far, and the lowest mean wins.
// A new cut can make a point worse now (bury it), so the exact score is of the whole set of cuts.
export function program_cuts_going_in_2d(problem: OuterBoundProblem2d): { cuts: CurvedCut[]; distance_after_cuts: KeptRegionDistance[] } {
  const cuts: CurvedCut[] = [];
  const distance_after_cuts = [distance_to_kept_region_2d(problem, [])];
  for (let m = 0; m < CUTS_COMPUTED; m++) {
    const { cut, distance } = next_cut_going_in(problem, cuts);
    cuts.push(cut);
    distance_after_cuts.push(distance);
  }
  return { cuts, distance_after_cuts };
}

// One round of program_cuts_going_in_2d: the cut to add to `cuts` and the exact score after it.
// Exported to check a round from the resting search's state against the resting search's choice.
export function next_cut_going_in(problem: OuterBoundProblem2d, cuts: CurvedCut[]): { cut: CurvedCut; distance: KeptRegionDistance } {
  const { candidates } = problem;
  const { normal_dot_point, bend_dot_point, deepest_lines, offsets, bends } = candidates;
  const point_count = problem.measured_points.length, bend_count = bends.length;
  const signed_values = new Float64Array(point_count), roots = new Float64Array(point_count);
  {
    const state = rooms_and_depths(problem, cuts);
    type Ranked = { index: number; in_from_resting: number; sum: number };
    const ranked_any: Ranked[] = [], ranked_resting: Ranked[] = [];
    const worst_of = (list: Ranked[]) => (list.length < GOING_IN_RANKED_EXACTLY ? Infinity : list[list.length - 1].sum);
    const rank = (list: Ranked[], item: Ranked) => {
      if (item.sum >= worst_of(list)) return;
      let at = list.length;
      while (at > 0 && list[at - 1].sum > item.sum) at--;
      list.splice(at, 0, item);
      if (list.length > GOING_IN_RANKED_EXACTLY) list.pop();
    };
    // One candidate: `signed_values[p]` its first-order distance at resting times roots[p]
    // (height over the normal), so a depth d in lowers it by d / roots[p].
    const rank_candidate = (index: number) => {
      for (const in_from_resting of GOING_IN_DEPTHS_MM) {
        const cutoff = in_from_resting === 0 ? Math.max(worst_of(ranked_any), worst_of(ranked_resting)) : worst_of(ranked_any);
        let sum = 0;
        for (let p = 0; p < point_count && sum < cutoff; p++) sum += estimated_term(state, p, (signed_values[p] - in_from_resting) / roots[p]);
        if (sum >= cutoff) continue;
        rank(ranked_any, { index, in_from_resting, sum });
        if (in_from_resting === 0) rank(ranked_resting, { index, in_from_resting, sum });
      }
    };
    for (let f = 0; f < candidates.flat_normals.length; f++) {
      const row = f * point_count;
      for (let p = 0; p < point_count; p++) { signed_values[p] = candidates.flat_offsets[f] - candidates.flat_normal_dot_point[row + p]; roots[p] = 1; }
      rank_candidate(offsets.length + f);
    }
    for (let direction_number = 0; direction_number < candidates.bend_directions.length; direction_number++) {
      const normal_row = Math.floor(direction_number / candidates.bend_directions_per_normal) * point_count, bend_row = direction_number * point_count;
      for (let l = 0; l < CURVED_CUT_DEEPEST_LINES; l++) {
        const line_number = direction_number * CURVED_CUT_DEEPEST_LINES + l, deepest_line = deepest_lines[line_number];
        for (let b = 0; b < bend_count; b++) {
          const index = line_number * bend_count + b, bend = bends[b], offset = offsets[index];
          for (let p = 0; p < point_count; p++) {
            const s = bend_dot_point[bend_row + p] - deepest_line;
            signed_values[p] = offset + bend * s * s - normal_dot_point[normal_row + p];
            roots[p] = Math.sqrt(1 + 4 * bend * bend * s * s);
          }
          rank_candidate(index);
        }
      }
    }
    const tried: CurvedCut[] = [];
    const estimated_distance = new Float64Array(point_count);
    for (let p = 0; p < point_count; p++) estimated_distance[p] = state.depth[p] > 0 ? state.depth[p] : state.room[p];
    for (const { index } of ranked_resting) tried.push(refined_cut(candidates, curved_cut_of_candidate(candidates, index), estimated_distance).cut);
    for (const { index, in_from_resting } of ranked_any) {
      const start = curved_cut_of_candidate(candidates, index);
      const start_in = { ...start, offset: start.offset - in_from_resting };
      tried.push(start_in, cut_searched_going_in(problem, state, start_in));
    }
    let best: { cut: CurvedCut; distance: KeptRegionDistance } | null = null;
    for (const cut of tried) {
      const distance = distance_to_kept_region_2d(problem, [...cuts, cut]);
      if (best === null || distance.mean < best.distance.mean) best = { cut, distance };
    }
    return best!;
  }
}

// ---- two pieces laid over each other (plan Q14) ----
//
// Khoa's question: does a shape made of two carved pieces, the union of their kept regions, beat
// one piece at the same total number of cuts (the peanut's largest distance stays 2.458 mm through
// 4 cuts of one piece)? A straight split line only decides which measured points and which part
// of the curve belong to each piece; it clips nothing. Each piece has its own rectangle (axis
// aligned in the curve's own frame, as the whole curve's: the bounding one of its part) and its
// own resting cuts, searched against its own points only, so a piece may reach past the line into
// the other. The score is the distance from all the measured points to the border of the union,
// both sides counted (border of one piece inside the other is not border).

// The split line n·p = offset, n at `angle_degrees` from +x, in the curve's own frame. Piece 0
// is n·p < offset, piece 1 the rest.
export type SplitLine = { angle_degrees: number; offset_mm: number };
// A line leaving fewer measured points than this on a side is not tried.
export const TWO_PIECES_FEWEST_POINTS = 15;

export const split_line_normal = (line: SplitLine): V2 => ({ x: Math.cos((line.angle_degrees * Math.PI) / 180), y: Math.sin((line.angle_degrees * Math.PI) / 180) });

export function piece_of_point(line: SplitLine, point: V2 | V3): 0 | 1 {
  const normal = split_line_normal(line);
  return normal.x * point.x + normal.y * point.y < line.offset_mm ? 0 : 1;
}

// One piece's part of the curve: vertices, edges (vertex number pairs) and measured points.
type PieceShape = { vertices: V2[]; edges: [number, number][]; measured_points: V3[] };

// The two pieces' parts. The curve's vertices go by side; an edge the line crosses is split at the
// crossing, each half to its side's piece, so every measured point lies on an edge of its own
// piece and the resting cuts keep it (cuts_chosen_greedily needs that: it stops adding up a sum
// once past the worst kept, every term >= 0).
//
// `closed_by_line`: each piece also gets the chords where the line crosses the inside of the curve
// as edges (the crossings sorted along the line, paired in turn, as a closed curve goes in and out
// of it). Without them a piece is an open arc, and a bent cut facing the opening rests on the
// arc's two ends and passes into the bone between them, by up to bend x (half the opening)²; the
// other piece's rectangle need not cover that, and the score (on the curve's points) does not see
// it. With them a piece is the part of the bone on its side, closed, and its resting cuts never
// take bone. The chords carry no measured points: they are not the bone's surface.
function two_pieces_shapes(problem: OuterBoundProblem2d, line: SplitLine, closed_by_line: boolean): [PieceShape, PieceShape] {
  const normal = split_line_normal(line);
  const height = (point: V2) => normal.x * point.x + normal.y * point.y - line.offset_mm;
  const curve_vertices = problem.curve.vertices, count = curve_vertices.length;
  const shapes: [PieceShape, PieceShape] = [{ vertices: [], edges: [], measured_points: [] }, { vertices: [], edges: [], measured_points: [] }];
  const side_of = curve_vertices.map((vertex) => (height(vertex) < 0 ? 0 : 1));
  const number_in_piece = curve_vertices.map((vertex, k) => shapes[side_of[k]].vertices.push(vertex) - 1);
  // Each crossing's place along the line and its vertex number in each piece.
  const crossings: { along: number; number_in: [number, number] }[] = [];
  for (let k = 0; k < count; k++) {
    const next = (k + 1) % count, side = side_of[k], next_side = side_of[next];
    if (side === next_side) { shapes[side].edges.push([number_in_piece[k], number_in_piece[next]]); continue; }
    const a = curve_vertices[k], b = curve_vertices[next], share = height(a) / (height(a) - height(b));
    const crossing = { x: a.x + (b.x - a.x) * share, y: a.y + (b.y - a.y) * share };
    const number_in: [number, number] = [shapes[0].vertices.push(crossing) - 1, shapes[1].vertices.push(crossing) - 1];
    shapes[side].edges.push([number_in_piece[k], number_in[side]]);
    shapes[next_side].edges.push([number_in[next_side], number_in_piece[next]]);
    crossings.push({ along: -normal.y * crossing.x + normal.x * crossing.y, number_in });
  }
  if (closed_by_line) {
    crossings.sort((a, b) => a.along - b.along);
    for (let j = 0; j + 1 < crossings.length; j += 2) {
      for (const side of [0, 1]) shapes[side].edges.push([crossings[j].number_in[side], crossings[j + 1].number_in[side]]);
    }
  }
  for (const point of problem.measured_points) shapes[piece_of_point(line, point)].measured_points.push(point);
  return shapes;
}

// The two pieces' problems (rectangles and candidates), or null if a side has fewer than
// TWO_PIECES_FEWEST_POINTS measured points.
export function two_pieces_problems(problem: OuterBoundProblem2d, line: SplitLine, closed_by_line = true): [OuterBoundProblem2d, OuterBoundProblem2d] | null {
  const shapes = two_pieces_shapes(problem, line, closed_by_line);
  if (shapes.some((shape) => shape.measured_points.length < TWO_PIECES_FEWEST_POINTS)) return null;
  const [first, second] = shapes.map((shape) => outer_bound_problem_of_shape(problem.curve, shape.vertices, shape.edges, shape.measured_points));
  return [first, second];
}

// Inside by more than ON_BOUNDARY_MM in every side and cut.
function is_strictly_inside(problem: HasSidePlanes, cuts: CurvedCut[], point: V3): boolean {
  for (const plane of problem.side_planes) if (plane.offset - v3_dot(plane.normal, point) <= ON_BOUNDARY_MM) return false;
  for (const cut of cuts) if (room_below_curved_cut(cut, point) <= ON_BOUNDARY_MM) return false;
  return true;
}

// Inside or on the border within ON_BOUNDARY_MM.
function is_touching(problem: HasSidePlanes, cuts: CurvedCut[], point: V3): boolean {
  for (const plane of problem.side_planes) if (plane.offset - v3_dot(plane.normal, point) < -ON_BOUNDARY_MM) return false;
  for (const cut of cuts) if (room_below_curved_cut(cut, point) < -ON_BOUNDARY_MM) return false;
  return true;
}

// How far around a border point that lies on another piece's border the union is probed, and in
// how many directions. Far above ON_BOUNDARY_MM, far below a sampling step (BORDER_STEP_MM).
const SEAM_PROBE_MM = 1e-4;
const SEAM_PROBE_DIRECTIONS = 8;

// Whether a point of piece `own`'s border is inside the union, so not part of its border. Strictly
// inside another piece: yes. Clear of every other piece: no. On another piece's border, the two
// borders lie on each other, and there are two cases: they face each other (the two rectangles
// share the edge on the split line, plan Q14), so the stretch is a seam inside the union; or both
// pieces lie on the same side of it, so it is border. Probes all round tell them apart: all in
// some piece means a seam.
export function is_inside_union(pieces: HasSidePlanes[], cuts_of_piece: CurvedCut[][], own: number, x: number, y: number): boolean {
  const point = { x, y, z: 0 };
  let touches_another = false;
  for (let j = 0; j < pieces.length; j++) {
    if (j === own) continue;
    if (is_strictly_inside(pieces[j], cuts_of_piece[j], point)) return true;
    if (is_touching(pieces[j], cuts_of_piece[j], point)) touches_another = true;
  }
  if (!touches_another) return false;
  for (let d = 0; d < SEAM_PROBE_DIRECTIONS; d++) {
    const angle = (2 * Math.PI * d) / SEAM_PROBE_DIRECTIONS;
    const probe = { x: x + SEAM_PROBE_MM * Math.cos(angle), y: y + SEAM_PROBE_MM * Math.sin(angle), z: 0 };
    if (!pieces.some((piece, j) => is_touching(piece, cuts_of_piece[j], probe))) return false;
  }
  return true;
}

// The union's border as segments (as kept_region_border): each piece's border where it is not
// inside the union (is_inside_union: strictly inside another piece, or a seam where the two meet
// face to face); a segment with one end inside is cut where it goes in (by bisection). A piece's
// corner poking less than a sampling step (BORDER_STEP_MM) through a segment of the other's border
// is missed: both ends are outside it.
export function union_border(pieces: HasSidePlanes[], cuts_of_piece: CurvedCut[][], step = BORDER_STEP_MM): Float64Array {
  const segments: number[] = [];
  pieces.forEach((piece, i) => {
    const own = kept_region_border(piece, cuts_of_piece[i], step);
    const is_covered = (x: number, y: number) => is_inside_union(pieces, cuts_of_piece, i, x, y);
    for (let at = 0; at < own.length; at += 4) {
      const x0 = own[at], y0 = own[at + 1], x1 = own[at + 2], y1 = own[at + 3];
      const covered_0 = is_covered(x0, y0), covered_1 = is_covered(x1, y1);
      if (!covered_0 && !covered_1) segments.push(x0, y0, x1, y1);
      else if (covered_0 !== covered_1) {
        // Shares along the segment from (x0, y0): the free end's and the covered end's, closed in.
        let free_share = covered_0 ? 1 : 0, covered_share = covered_0 ? 0 : 1;
        for (let bisection = 0; bisection < BORDER_END_BISECTIONS; bisection++) {
          const middle = (free_share + covered_share) / 2;
          if (is_covered(x0 + (x1 - x0) * middle, y0 + (y1 - y0) * middle)) covered_share = middle; else free_share = middle;
        }
        segments.push(covered_0 ? x1 : x0, covered_0 ? y1 : y0, x0 + (x1 - x0) * free_share, y0 + (y1 - y0) * free_share);
      }
    }
  });
  return new Float64Array(segments);
}

// The two-sided score of the union of the pieces' kept regions: every measured point of the whole
// curve, its distance to the sampled union border (union_border), counted outside if it is in no
// piece. Infinite if nothing is kept.
export function distance_to_union_2d(problem: OuterBoundProblem2d, pieces: HasSidePlanes[], cuts_of_piece: CurvedCut[][]): KeptRegionDistance {
  const border = union_border(pieces, cuts_of_piece);
  let sum = 0, largest = -1, furthest_point = problem.measured_points[0], nearest_bound_point = furthest_point;
  let outside_count = 0, deepest_outside = 0;
  for (const point of problem.measured_points) {
    const { distance, nearest_point } = border.length > 0 ? nearest_on_segments(border, point) : { distance: Infinity, nearest_point: point };
    if (!pieces.some((piece, i) => is_inside_sides(piece, point) && is_inside_cuts(cuts_of_piece[i], point, -1))) {
      outside_count++;
      deepest_outside = Math.max(deepest_outside, distance);
    }
    sum += distance;
    if (distance > largest) { largest = distance; furthest_point = point; nearest_bound_point = nearest_point; }
  }
  return { mean: sum / problem.measured_points.length, largest, furthest_point, nearest_bound_point, outside_count, deepest_outside };
}

// The program for one split line: each piece's own greedy cuts (cuts_chosen_greedily on its own
// points, `cut_count` each: a piece's choice does not depend on the other), then the shared
// budget, each next cut to the piece whose next own cut lowers the union's mean most.
// `cuts_of_piece[i]` is piece i's own order; `piece_of_cut[m]` which piece the m-th cut placed
// went to; `distance_after_cuts[m]` the union's score after m cuts in all.
export type TwoPiecesProgram = {
  line: SplitLine;
  pieces: [OuterBoundProblem2d, OuterBoundProblem2d];
  cuts_of_piece: [CurvedCut[], CurvedCut[]];
  piece_of_cut: number[];
  distance_after_cuts: KeptRegionDistance[];
};

// Each piece's cuts among the first `count` placed.
export function two_pieces_cuts_after(program: TwoPiecesProgram, count: number): [CurvedCut[], CurvedCut[]] {
  const placed = program.piece_of_cut.slice(0, count);
  const [first, second] = program.cuts_of_piece.map((cuts, i) => cuts.slice(0, placed.filter((piece) => piece === i).length));
  return [first, second];
}

export function two_pieces_program(problem: OuterBoundProblem2d, line: SplitLine, cut_count = CUTS_COMPUTED, closed_by_line = true): TwoPiecesProgram | null {
  const pieces = two_pieces_problems(problem, line, closed_by_line);
  if (pieces === null) return null;
  const [first, second] = pieces.map((piece) => cuts_chosen_greedily(piece.candidates, piece.side_planes, cut_count).cuts);
  const cuts_of_piece: [CurvedCut[], CurvedCut[]] = [first, second];
  const counts = [0, 0], piece_of_cut: number[] = [];
  const distance_after_cuts = [distance_to_union_2d(problem, pieces, [[], []])];
  for (let m = 0; m < cut_count; m++) {
    const tried = [0, 1].map((i) => distance_to_union_2d(problem, pieces, cuts_of_piece.map((cuts, j) => cuts.slice(0, counts[j] + (i === j ? 1 : 0)))));
    const chosen = tried[0].mean <= tried[1].mean ? 0 : 1;
    counts[chosen]++;
    piece_of_cut.push(chosen);
    distance_after_cuts.push(tried[chosen]);
  }
  return { line, pieces, cuts_of_piece, piece_of_cut, distance_after_cuts };
}

// The line grid: TWO_PIECES_LINE_ANGLES angles (0 to 180 degrees: the other half only swaps the
// pieces) by TWO_PIECES_LINE_OFFSETS offsets evenly inside the curve's extent along the normal.
export const TWO_PIECES_LINE_ANGLES = 36;
export const TWO_PIECES_LINE_OFFSETS = 15;
// The search runs the program to TWO_PIECES_CHOSEN_AT_CUTS cuts on every line of the grid (about
// a quarter of a second a line), then the best TWO_PIECES_FINALISTS to CUTS_COMPUTED; the line
// kept is the lowest mean at TWO_PIECES_CHOSEN_AT_CUTS cuts. No cheap ranking was found: the best
// line at 4 cuts ranked 189th of 540 by the union of the bare rectangles (shaft cross-section),
// and 336th and 452nd by the union after each piece's own best first cut (lengthwise section,
// wide-end cross-section): there it cuts off a small cap whose gain shows only at the 3rd and 4th
// cut. So the search visits the lines in a spread order (every TWO_PIECES_SPREAD-th angle and
// offset first, then every other, then the rest) and yields the best so far after each line.
export const TWO_PIECES_SPREAD = 4;
export const TWO_PIECES_FINALISTS = 5;
export const TWO_PIECES_CHOSEN_AT_CUTS = 4;

// The grid's line at angle step `a` and offset step `o` (1 to TWO_PIECES_LINE_OFFSETS), or null
// if it leaves fewer than TWO_PIECES_FEWEST_POINTS measured points on a side. Angle steps wrap:
// step -1 is the line at 175 degrees, whose normal is flipped, so its offsets count from the
// other end.
function two_pieces_grid_line(problem: OuterBoundProblem2d, a: number, o: number): SplitLine | null {
  if (a < 0 || a >= TWO_PIECES_LINE_ANGLES) {
    a = ((a % TWO_PIECES_LINE_ANGLES) + TWO_PIECES_LINE_ANGLES) % TWO_PIECES_LINE_ANGLES;
    o = TWO_PIECES_LINE_OFFSETS + 1 - o;
  }
  if (o < 1 || o > TWO_PIECES_LINE_OFFSETS) return null;
  const angle_degrees = (180 * a) / TWO_PIECES_LINE_ANGLES, normal = split_line_normal({ angle_degrees, offset_mm: 0 });
  const heights = problem.curve.vertices.map((vertex) => normal.x * vertex.x + normal.y * vertex.y);
  const lowest = Math.min(...heights), highest = Math.max(...heights);
  const line = { angle_degrees, offset_mm: lowest + ((highest - lowest) * o) / (TWO_PIECES_LINE_OFFSETS + 1) };
  const first_count = problem.measured_points.filter((point) => piece_of_point(line, point) === 0).length;
  return first_count >= TWO_PIECES_FEWEST_POINTS && problem.measured_points.length - first_count >= TWO_PIECES_FEWEST_POINTS ? line : null;
}

// Every line of the grid with its grid steps, in angle-major order.
export function two_pieces_split_lines(problem: OuterBoundProblem2d): { line: SplitLine; a: number; o: number }[] {
  const lines: { line: SplitLine; a: number; o: number }[] = [];
  for (let a = 0; a < TWO_PIECES_LINE_ANGLES; a++) {
    for (let o = 1; o <= TWO_PIECES_LINE_OFFSETS; o++) {
      const line = two_pieces_grid_line(problem, a, o);
      if (line !== null) lines.push({ line, a, o });
    }
  }
  return lines;
}

// The same lines in the search's spread order: those whose angle and offset steps are both
// multiples of TWO_PIECES_SPREAD, then of 2, then the rest.
function two_pieces_lines_spread(problem: OuterBoundProblem2d): SplitLine[] {
  const coarseness = ({ a, o }: { a: number; o: number }) => (a % TWO_PIECES_SPREAD === 0 && o % TWO_PIECES_SPREAD === 0 ? 0 : a % 2 === 0 && o % 2 === 0 ? 1 : 2);
  return two_pieces_split_lines(problem).map((each, order) => ({ ...each, order })).sort((x, y) => coarseness(x) - coarseness(y) || x.order - y.order).map(({ line }) => line);
}

// The program's line and its program to CUTS_COMPUTED cuts, and the finalists (the chosen one
// among them) for the report of which would win at more cuts.
export type TwoPiecesSearch = { program: TwoPiecesProgram; finalists: TwoPiecesProgram[]; lines_tried: number };
// Yielded after each line so that a page can run the search in slices and show the best so far
// (its program to TWO_PIECES_CHOSEN_AT_CUTS cuts; null until a line has worked).
export type TwoPiecesSearchProgress = { stage: string; done: number; total: number; best_so_far: TwoPiecesProgram | null };

export function* two_pieces_search_steps(problem: OuterBoundProblem2d): Generator<TwoPiecesSearchProgress, TwoPiecesSearch | null> {
  const lines = two_pieces_lines_spread(problem);
  const at_cuts: { line: SplitLine; mean: number }[] = [];
  let best_so_far: TwoPiecesProgram | null = null, visited = 0;
  for (const line of lines) {
    visited++;
    const program = two_pieces_program(problem, line, TWO_PIECES_CHOSEN_AT_CUTS);
    if (program !== null) {
      const mean = program.distance_after_cuts[TWO_PIECES_CHOSEN_AT_CUTS].mean;
      at_cuts.push({ line, mean });
      if (best_so_far === null || mean < best_so_far.distance_after_cuts[TWO_PIECES_CHOSEN_AT_CUTS].mean) best_so_far = program;
    }
    yield { stage: `program to ${TWO_PIECES_CHOSEN_AT_CUTS} cuts on every line`, done: visited, total: lines.length, best_so_far };
  }
  const best = at_cuts.sort((a, b) => a.mean - b.mean).slice(0, TWO_PIECES_FINALISTS);
  const finalists: TwoPiecesProgram[] = [];
  for (const { line } of best) {
    const program = two_pieces_program(problem, line);
    if (program !== null) finalists.push(program);
    yield { stage: `program to ${CUTS_COMPUTED} cuts on the best ${best.length}`, done: finalists.length, total: best.length, best_so_far };
  }
  if (finalists.length === 0) return null;
  const program = finalists.reduce((best, each) => (each.distance_after_cuts[TWO_PIECES_CHOSEN_AT_CUTS].mean < best.distance_after_cuts[TWO_PIECES_CHOSEN_AT_CUTS].mean ? each : best));
  return { program, finalists, lines_tried: lines.length };
}

// The search at once (for checks outside the page).
export function two_pieces_searched(problem: OuterBoundProblem2d): TwoPiecesSearch | null {
  const steps = two_pieces_search_steps(problem);
  for (;;) {
    const next = steps.next();
    if (next.done) return next.value;
  }
}
