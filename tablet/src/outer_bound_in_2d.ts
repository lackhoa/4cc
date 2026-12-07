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
  CUTS_COMPUTED,
  CurvedCut,
  CurvedCutCandidates,
  curved_cut_candidates_of_shape,
  curved_cut_resting_offset,
  cuts_chosen_greedily,
  distance_to_curved_cut,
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
export type HandCut = { angle_degrees: number; deepest_line_mm: number; bend_per_mm: number };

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
  const vertices = curve.vertices.map(in_plane);
  const edges = curve.vertices.map((_, k): [number, number] => [k, (k + 1) % curve.vertices.length]);
  const measured_points = loop_resampled(curve.vertices, MEASURED_POINTS_2D, 0.5).map(in_plane);
  const half_width = Math.max(...curve.vertices.map((point) => Math.abs(point.x))), half_height = Math.max(...curve.vertices.map((point) => Math.abs(point.y)));
  // The rectangle is the bounding box centred on the origin (loop_in_own_frame), so its sides are
  // at ± the largest |x| and |y|.
  const side_planes: FlatPlane[] = [
    { normal: { x: 1, y: 0, z: 0 }, offset: Math.max(...curve.vertices.map((point) => point.x)) },
    { normal: { x: -1, y: 0, z: 0 }, offset: -Math.min(...curve.vertices.map((point) => point.x)) },
    { normal: { x: 0, y: 1, z: 0 }, offset: Math.max(...curve.vertices.map((point) => point.y)) },
    { normal: { x: 0, y: -1, z: 0 }, offset: -Math.min(...curve.vertices.map((point) => point.y)) },
  ];
  const normals: V3[] = [];
  for (let i = 0; i < CURVED_CUT_NORMALS_2D; i++) {
    const angle = (2 * Math.PI * i) / CURVED_CUT_NORMALS_2D;
    normals.push({ x: Math.cos(angle), y: Math.sin(angle), z: 0 });
  }
  const flat_normals = [...normals, ...convex_hull_edge_normals(curve.vertices)];
  const candidates = curved_cut_candidates_of_shape(vertices, edges, normals, (normal) => [bend_direction_in_plane(normal)], flat_normals, measured_points, 1);
  return { curve, vertices, edges, measured_points, half_width, half_height, side_planes, candidates };
}

// The program's CUTS_COMPUTED cuts and the distance after 0 .. CUTS_COMPUTED of them.
export function program_cuts_2d(problem: OuterBoundProblem2d): { cuts: CurvedCut[]; distance_after_cuts: OuterBoundDistance[] } {
  return cuts_chosen_greedily(problem.candidates, problem.side_planes, CUTS_COMPUTED);
}

// A hand cut as a cut resting on the curve (offset by curved_cut_resting_offset).
export function hand_cut_as_curved_cut(problem: OuterBoundProblem2d, hand_cut: HandCut): CurvedCut {
  const angle = (hand_cut.angle_degrees * Math.PI) / 180;
  const normal = { x: Math.cos(angle), y: Math.sin(angle), z: 0 }, bend_direction = bend_direction_in_plane(normal);
  const bend = Math.max(0, Math.min(HAND_CUT_BEND_LARGEST_PER_MM, hand_cut.bend_per_mm));
  const normal_dot_vertex = new Float64Array(problem.vertices.map((vertex) => v3_dot(normal, vertex)));
  const bend_dot_vertex = new Float64Array(problem.vertices.map((vertex) => v3_dot(bend_direction, vertex)));
  const offset = curved_cut_resting_offset(normal_dot_vertex, bend_dot_vertex, problem.edges, hand_cut.deepest_line_mm, bend);
  return { normal, bend_direction, deepest_line: hand_cut.deepest_line_mm, bend, offset };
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
