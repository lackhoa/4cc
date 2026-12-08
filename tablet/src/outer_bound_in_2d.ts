// Curves on a 2D outline, for the page test-outer-bound-in-2d (Khoa, plans Q12 to Q24): closed
// test outlines (three sections of a phalanx mesh and a made-up peanut), cubic curves placed on
// them by Khoa's rules (curves_by_rules_2d) or by his hand, and how far the outline is from those
// curves. The page once also ran the shipped cut search of outer_bound_by_curved_cuts.ts in 2D and
// let Khoa place cuts by hand; plan Q24 (2026-12-08) took that out, keeping the curves only. The
// write-up: ~/notes/tasks/autodraw_draw_as_data/docs-where-curves-end-on-a-2d-outline.md.
// Units: mm.
import { V2, V3, v3_dot } from "./math";
import { MeshTriangles } from "./outline_of_mesh";
import { StartBox } from "./first_block_on_mesh";
import { OuterBoundDistance } from "./outer_bound_by_flat_cuts";

// Vertices of each curve, evenly spaced along it (the solve reads vertices only, so dense).
export const CURVE_VERTICES_2D = 480;
// Measured points, evenly spaced along the curve, half a step off the vertices.
export const MEASURED_POINTS_2D = 200;

// One test curve: a closed loop in mm, in its own frame (its rectangle centred on the origin and
// axis aligned), CURVE_VERTICES_2D vertices.
export type Curve2d = { name: string; label: string; vertices: V2[] };

// What the page and the score need for one curve, in mm, the curve laid in z = 0: the measured
// points the distance is taken from, and the half sizes of its rectangle for the picture. (It held
// the cut search's candidates and rectangle sides too, before plan Q24.)
export type OuterBoundProblem2d = {
  curve: Curve2d;
  measured_points: V3[];
  half_width: number;
  half_height: number;
};

// ---- curves ----

export function loop_length(points: V2[]): number {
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
export function loop_area(points: V2[]): number {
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
// on the plane counts as above it (so no piece has its end at a vertex). Also used by
// sections_on_mesh.ts (test-sections-on-mesh).
export function mesh_section_loops(mesh: MeshTriangles, normal: V3, offset: number): V3[][] {
  return mesh_section_walks(mesh, normal, offset).map((walk) => walk.points);
}

// The same loops, each with whether its walk got back to where it started (`closed`): false when
// it stopped at a crossing with no further piece (a hole in the mesh, or an edge shared by more
// than two triangles). sections_on_mesh.ts skips the open ones; a test on the points' gaps could
// not tell (a closed loop's last step may be its longest).
export function mesh_section_walks(mesh: MeshTriangles, normal: V3, offset: number): { points: V3[]; closed: boolean }[] {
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
  const loops: { points: V3[]; closed: boolean }[] = [];
  for (const pieces of pieces_at.values()) {
    for (const first of pieces) {
      if (used.has(first)) continue;
      used.add(first);
      const keys = [first[0]];
      let at = first[1];
      let closed = true;
      while (at !== first[0]) {
        keys.push(at);
        const next = (pieces_at.get(at) ?? []).find((piece) => !used.has(piece));
        if (next === undefined) {
          closed = false;
          break;
        }
        used.add(next);
        at = next[0] === at ? next[1] : next[0];
      }
      loops.push({ points: keys.map((key) => point_of_edge.get(key)!), closed });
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

// ---- the problem: the measured points ----

const in_plane = (point: V2): V3 => ({ x: point.x, y: point.y, z: 0 });

// The curve's measured points and half sizes. The curve is centred on the origin in its own frame
// (loop_in_own_frame), so the largest |x| and |y| are its rectangle's half sizes.
export function outer_bound_problem_2d(curve: Curve2d): OuterBoundProblem2d {
  const measured_points = loop_resampled(curve.vertices, MEASURED_POINTS_2D, 0.5).map(in_plane);
  const half_width = Math.max(...curve.vertices.map((point) => Math.abs(point.x))), half_height = Math.max(...curve.vertices.map((point) => Math.abs(point.y)));
  return { curve, measured_points, half_width, half_height };
}

// The distance from `point` to the nearest of `segments` (x0 y0 x1 y1 each, hand_curves_segments),
// and that nearest point.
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
// rectangle, no inside or outside). The score is each measured point's distance to the nearest
// point on any of them.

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

// The breaks of the closed outline `vertices` (evenly spaced) by the rules, and a cubic between
// each two neighbouring breaks. Three passes, each keeping every join at least the smallest stroke
// (along the outline) from the joins already taken:
// 1. corners: the outline's turn over a 1.0 mm chord either side of a vertex; a join at each peak
//    above the corner limit, strongest first;
// 2. no S unless too shallow: fit a cubic between each two corners; where it changes side, split
//    it there if its weaker side turns at least the S limit (one pass, the parts are not tested
//    again);
// 3. distance limit: again and again, split the curve whose furthest outline vertex is furthest
//    from it, at that vertex, while that is over the limit; a curve whose furthest vertex is too
//    near a join is left alone.
// With fewer than 2 corners a fallback adds ends (vertex 0 and the one half the loop on), so a
// closed outline with no corner still gets curves.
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
