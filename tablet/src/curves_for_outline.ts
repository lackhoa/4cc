// A closed 2D outline (outline_of_mesh.ts) as few cubic curves (plan-simple-patches-for-any-shape
// step 2): the corners of the outline are the start points (step 2b; with fewer than two
// corners, see start_indices_for_outline); each run of outline between two neighbouring start
// points gets one curve. The handle directions come from the outline at each end;
// only the two handle lengths are fitted. The method is the one of the figure
// tasks/autodraw_draw_as_data/figure-few-curves-for-a-2d-outline.html.
//
// Shaped for the steps after this one: splitting a curve at its furthest-off point is
// fitted_curve_for_run on the two halves plus join_at on the new point, so both are exported
// and take any run of the outline, not only the first two.
//
// Pure: works on points in mm, names no bone and imports nothing from a page.
import { V2 } from "./math";

// TOUR mesh-outline-to-curves/measuring-a-direction
// How far along the outline its direction at a point is measured, as a share of the outline's
// length. A chord over this span: long enough that the 0/45/90 degree staircase of the
// outline (steps of one mask cell, 1/1000 of the shape's larger size) tilts it by a few degrees
// at most (one cell over about 26 cells, about 2.2 degrees, on the test phalanx), short enough
// to follow the outline's own bends. A share rather than fixed mm because the staircase scales
// with the shape (the cell is a share of its size), so the same share means the same staircase
// error at any size. The corner test uses the same span.
//
// - Chosen by Claude, not tested on its own.
// - Everything later that speaks of a direction or a turn of the outline uses this span: the
//   corner test, corner or smooth at each join, and the handle directions.
// - Weakness: it is a share of the whole length. On a long outline with small real details
//   (the teeth of the mandible) the span is longer than the detail, which is smoothed away.
const OUTLINE_DIRECTION_SPAN_SHARE = 0.01;
// TOUR mesh-outline-to-curves/what-a-corner-is
// A start point where the outline turns by more than this, measured over the span above, is a
// corner: each curve meeting there keeps its own handle direction. Below it, a smooth join.
//
// - Chosen by Claude. Khoa has never moved it on its own.
// - The whole result hangs on it: the corners are the first start points, and every join (the
//   first ones and those added by splits) is a corner or smooth by this same number.
// - Weakness: it is measured over the 1 % span. A sharp corner smaller than the span reads as a
//   gentle bend, and a round end that turns fast can read as a corner.
export const CORNER_ANGLE_DEGREES = 35;
// TOUR mesh-outline-to-curves/fitting-one-curve
// Rounds of: fit the two handle lengths, then match each outline point again to the nearest
// place on the new curve. As in the figure.
const FITTING_ROUNDS = 4;
// TOUR mesh-outline-to-curves/distance-and-area
// The curve is looked at as this many straight pieces when finding the place on it nearest to
// an outline point. On a curve as long as half the test phalanx (about 45 mm) one piece is
// 0.2 mm, which strays from the curve by far less than the staircase. Chosen by Claude.
const CURVE_PIECES_FOR_NEAREST = 200;
// TOUR mesh-outline-to-curves/fitting-one-curve
// The shortest a handle may be, as a share of the chord. A floor exists because a zero or
// negative handle length turns the curve back on itself at that end (the handle points against
// the outline's direction). The least squares is solved with length >= floor: where the free
// answer breaks the bound, the best answer lies on it, so that length is held at the floor and
// the other fitted again.
const SMALLEST_HANDLE_SHARE_OF_CHORD = 0.02;
// TOUR mesh-outline-to-curves/turn-limit
// The curve is looked at as this many steps when adding up how far it turns. Enough for the
// drop pass's turn limit, which is a coarse rule (a round 60 degrees), and cheap: the drop pass
// measures the turn of every curve across a join in every round. Chosen by Claude.
const CURVE_STEPS_FOR_TURN = 32;
// TOUR mesh-outline-to-curves/dropping-joins
// The price of one curve in the drop pass, as this factor times the allowed distance squared
// (mm²), so it scales with the shape as the allowed distance does. 2 was the start value of the
// page's price slider; Khoa looked at the phalanx, mandible, scapula and pelvis with it on
// 2026-12-06 and found it suits all four, so it became fixed and the slider went away.
//
// - Weakness: found by eye on four shapes only.
export const CURVE_PRICE_FACTOR = 2;
// TOUR mesh-outline-to-curves/turn-limit
// The most one curve across a dropped join may turn (curve_turn_degrees), in degrees. Khoa finds
// curves that turn about 90 degrees or more no good; 60 was the start value of the page's slider,
// and his look at the same four shapes on 2026-12-06 found it suits all of them, so it became fixed.
export const LARGEST_TURN_DEGREES = 60;

// The outline point of a run that is furthest from the run's curve.
export type FurthestOffPoint = {
  outline_index: number;
  distance_mm: number;
  // The place on the curve nearest to that outline point.
  nearest_on_curve_mm: V2;
};

// One cubic curve standing for the outline from first_index forwards (in the outline's order,
// going round past the last point) to last_index.
export type OutlineCurve = {
  control_points_mm: [V2, V2, V2, V2];
  first_index: number;
  last_index: number;
  // null when the run has no points between its ends.
  furthest_off: FurthestOffPoint | null;
  // The area between the curve and its run of the outline, in mm² (see fitted_curve_for_run):
  // the closeness part of the drop pass's loss.
  area_mm2: number;
  // The length of the curve's run of the outline, in mm: area_mm2 / run_length_mm is the outline
  // points' mean distance to the curve, each weighted by its share of the run.
  run_length_mm: number;
};

// Where two curves meet, at an outline point.
export type CurveJoin = {
  outline_index: number;
  is_corner: boolean;
  // How much the outline turns there, measured over the direction span: 0 on a straight line.
  turn_degrees: number;
};

export type CurvesForOutline = {
  // The corners found (corners_of_outline), in outline order; with two or more they are the
  // start points.
  corner_indices: number[];
  // In outline order; curve k runs from start k to start k + 1, the last back to the first.
  start_indices: number[];
  curves: OutlineCurve[];
  joins: CurveJoin[];
  // Over all curves; null only when no curve has points between its ends.
  furthest_off: (FurthestOffPoint & { curve_index: number }) | null;
};

function distance(a: V2, b: V2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function unit(dx: number, dy: number): V2 {
  const length = Math.hypot(dx, dy);
  return { x: dx / length, y: dy / length };
}

function curve_point(control: [V2, V2, V2, V2], t: number): V2 {
  const s = 1 - t;
  const b0 = s * s * s, b1 = 3 * s * s * t, b2 = 3 * s * t * t, b3 = t * t * t;
  return {
    x: b0 * control[0].x + b1 * control[1].x + b2 * control[2].x + b3 * control[3].x,
    y: b0 * control[0].y + b1 * control[1].y + b2 * control[2].y + b3 * control[3].y,
  };
}

function outline_length(points: V2[]): number {
  let length = 0;
  for (let i = 0; i < points.length; i++) length += distance(points[i], points[(i + 1) % points.length]);
  return length;
}

// The two points furthest from each other, as indices with the smaller first. Only points on
// the convex hull can be such a pair; the hull is walked with rotating calipers (for each hull
// edge, the hull point furthest from its line), so the whole is n log n for the sort, not
// quadratic (a smooth outline can have all its points on the hull).
function furthest_pair(points: V2[]): [number, number] {
  const order = points.map((_, index) => index);
  order.sort((first, second) => points[first].x - points[second].x || points[first].y - points[second].y);
  // Whether going from `origin` to `middle` and on to `last` turns left (counterclockwise).
  const turns_left = (origin: number, middle: number, last: number): boolean =>
    (points[middle].x - points[origin].x) * (points[last].y - points[origin].y) - (points[middle].y - points[origin].y) * (points[last].x - points[origin].x) > 0;
  // Andrew's monotone chain: lower then upper half.
  const hull: number[] = [];
  for (const index of order) {
    while (hull.length >= 2 && !turns_left(hull[hull.length - 2], hull[hull.length - 1], index)) hull.pop();
    hull.push(index);
  }
  const lower_size = hull.length;
  for (let k = order.length - 2; k >= 0; k--) {
    const index = order[k];
    while (hull.length > lower_size && !turns_left(hull[hull.length - 2], hull[hull.length - 1], index)) hull.pop();
    hull.push(index);
  }
  hull.pop(); // the first point again; the hull now runs counterclockwise
  const hull_count = hull.length;
  if (hull_count < 2) return [0, Math.min(1, points.length - 1)];
  // Twice the area of the triangle of three hull points (positions in `hull`): for a fixed edge
  // from edge_start to edge_end, how far `other` is from its line.
  const twice_area = (edge_start: number, edge_end: number, other: number): number => {
    const start = points[hull[edge_start]], end = points[hull[edge_end]], other_point = points[hull[other]];
    return Math.abs((end.x - start.x) * (other_point.y - start.y) - (end.y - start.y) * (other_point.x - start.x));
  };
  let best: [number, number] = [0, 0];
  let best_distance = -1;
  const try_pair = (first_hull_position: number, second_hull_position: number): void => {
    const first_index = hull[first_hull_position], second_index = hull[second_hull_position];
    const pair_distance = distance(points[first_index], points[second_index]);
    if (pair_distance > best_distance) {
      best_distance = pair_distance;
      best = [Math.min(first_index, second_index), Math.max(first_index, second_index)];
    }
  };
  let far = 1;
  for (let edge = 0; edge < hull_count; edge++) {
    const next = (edge + 1) % hull_count;
    // The far point only moves forwards as the edge goes round, so this loop is linear in all.
    while (twice_area(edge, next, (far + 1) % hull_count) > twice_area(edge, next, far)) far = (far + 1) % hull_count;
    try_pair(edge, far);
    try_pair(next, far);
  }
  return best;
}

// TOUR mesh-outline-to-curves/measuring-a-direction
// Which way the outline leaves the point `index`: forwards (side +1) or backwards (side -1), as
// the unit chord from the point to the place `span_mm` further along the outline.
function outline_direction(points: V2[], index: number, side: 1 | -1, span_mm: number): V2 {
  const count = points.length;
  let walked = 0;
  let i = index;
  for (let step = 0; step < count; step++) {
    const next = (i + side + count) % count;
    const piece = distance(points[i], points[next]);
    if (walked + piece >= span_mm) {
      // Stop exactly at the span, between i and next.
      const share = piece === 0 ? 0 : (span_mm - walked) / piece;
      const end = { x: points[i].x + share * (points[next].x - points[i].x), y: points[i].y + share * (points[next].y - points[i].y) };
      return unit(end.x - points[index].x, end.y - points[index].y);
    }
    walked += piece;
    i = next;
  }
  // The span is longer than the outline: only with a degenerate outline.
  return unit(points[i].x - points[index].x, points[i].y - points[index].y);
}

// TOUR mesh-outline-to-curves/measuring-a-direction
function direction_span_mm(points: V2[]): number {
  return OUTLINE_DIRECTION_SPAN_SHARE * outline_length(points);
}

// TOUR mesh-outline-to-curves/measuring-a-direction
// How much the outline turns at `outline_index`, in degrees, from the direction it comes in
// with to the one it leaves with, each measured over `span_mm`. 0 on a straight line.
function turn_degrees_at(points: V2[], outline_index: number, span_mm: number): number {
  const forwards = outline_direction(points, outline_index, 1, span_mm);
  const backwards = outline_direction(points, outline_index, -1, span_mm);
  // Straight on: forwards = -backwards, a turn of 0.
  const cosine = -(forwards.x * backwards.x + forwards.y * backwards.y);
  return (Math.acos(Math.max(-1, Math.min(1, cosine))) * 180) / Math.PI;
}

// TOUR mesh-outline-to-curves/corner-or-smooth-join
// Whether the outline turns at `outline_index` by more than CORNER_ANGLE_DEGREES.
//
// - Chosen by Claude, not tested on its own: one test, the same 35° as the corner search, for
//   every join, so every corner found comes out as a corner.
// - Weakness: a join is either a full corner or fully smooth, nothing between. A bend that
//   turns just under 35° gets one straight line through both handles, so the curves round it.
export function join_at(points: V2[], outline_index: number): CurveJoin {
  const turn_degrees = turn_degrees_at(points, outline_index, direction_span_mm(points));
  return { outline_index, is_corner: turn_degrees > CORNER_ANGLE_DEGREES, turn_degrees };
}

// TOUR mesh-outline-to-curves/what-a-corner-is
// The corners of a closed outline, in outline order: the points where the outline turns by more
// than CORNER_ANGLE_DEGREES and by the most within one direction span along the outline on
// either side.
// Why one span: the turn at a point looks one span each way, so every point within one span of
// a sharp corner sees that corner in its window and may pass the threshold too, while a point
// further than one span away does not see it at all. Keeping only the largest turn within one
// span therefore leaves one point per corner. Corners further apart than that are all kept here,
// even when the curve does not need them (a rounded end whose turn hovers at the threshold gives
// two on the test phalanx, 1.2 mm apart): curves_within_allowed_distance drops those when they
// are not worth their curve (curves_with_joins_dropped_by_loss).
// Equal turns (the staircase can give a run of the same value) keep the first one found.
export function corners_of_outline(points: V2[]): number[] {
  const count = points.length;
  const span_mm = direction_span_mm(points);
  // Length along the outline from point 0 to each point, to measure how far apart two points are.
  const along_mm: number[] = [0];
  for (let i = 1; i < count; i++) along_mm.push(along_mm[i - 1] + distance(points[i - 1], points[i]));
  const total_mm = along_mm[count - 1] + distance(points[count - 1], points[0]);
  const candidates: { outline_index: number; turn_degrees: number }[] = [];
  for (let i = 0; i < count; i++) {
    const turn_degrees = turn_degrees_at(points, i, span_mm);
    if (turn_degrees > CORNER_ANGLE_DEGREES) candidates.push({ outline_index: i, turn_degrees });
  }
  // Largest turn first; each one kept takes away the candidates within one span of it. The cost
  // is the candidates times the corners kept, both far fewer than the outline's points.
  candidates.sort((first, second) => second.turn_degrees - first.turn_degrees || first.outline_index - second.outline_index);
  const kept: number[] = [];
  for (const candidate of candidates) {
    const is_near_kept = kept.some((kept_index) => {
      const apart_mm = Math.abs(along_mm[kept_index] - along_mm[candidate.outline_index]);
      return Math.min(apart_mm, total_mm - apart_mm) <= span_mm;
    });
    if (!is_near_kept) kept.push(candidate.outline_index);
  }
  return kept.sort((first, second) => first - second);
}

// TOUR mesh-outline-to-curves/corner-or-smooth-join
// The direction of the handle of a curve that leaves the point `outline_index` towards `side`.
// At a smooth join the handles of both curves lie on one straight line (the mean of the two
// sides' directions), so the curves join without a kink. At a corner each side follows its own
// flank of the outline.
function handle_direction(points: V2[], join: CurveJoin, side: 1 | -1): V2 {
  const span_mm = direction_span_mm(points);
  const own = outline_direction(points, join.outline_index, side, span_mm);
  if (join.is_corner) return own;
  const other = outline_direction(points, join.outline_index, side === 1 ? -1 : 1, span_mm);
  return unit(own.x - other.x, own.y - other.y);
}

// The parameter (0..1) and place on the polyline `samples` (CURVE_PIECES_FOR_NEAREST pieces of
// a curve) nearest to `point`.
function nearest_on_samples(samples: V2[], point: V2): { t: number; place: V2; distance_mm: number } {
  // Plain numbers in the loop, no record per piece: this runs for every outline point in
  // every round.
  let best_distance_squared = Infinity, best_piece = 0, best_u = 0;
  const pieces = samples.length - 1;
  for (let j = 0; j < pieces; j++) {
    const a = samples[j], b = samples[j + 1];
    const dx = b.x - a.x, dy = b.y - a.y;
    const length_squared = dx * dx + dy * dy;
    let u = length_squared === 0 ? 0 : ((point.x - a.x) * dx + (point.y - a.y) * dy) / length_squared;
    u = u < 0 ? 0 : u > 1 ? 1 : u;
    const off_x = point.x - a.x - u * dx, off_y = point.y - a.y - u * dy;
    const distance_squared = off_x * off_x + off_y * off_y;
    if (distance_squared < best_distance_squared) {
      best_distance_squared = distance_squared;
      best_piece = j;
      best_u = u;
    }
  }
  const a = samples[best_piece], b = samples[best_piece + 1];
  const place = { x: a.x + best_u * (b.x - a.x), y: a.y + best_u * (b.y - a.y) };
  return { t: (best_piece + best_u) / pieces, place, distance_mm: Math.sqrt(best_distance_squared) };
}

function curve_samples(control: [V2, V2, V2, V2]): V2[] {
  const samples: V2[] = [];
  for (let j = 0; j <= CURVE_PIECES_FOR_NEAREST; j++) samples.push(curve_point(control, j / CURVE_PIECES_FOR_NEAREST));
  return samples;
}

// TOUR mesh-outline-to-curves/turn-limit
// How far the curve turns, in degrees: the change of its direction added up along the curve,
// each change counted as positive. Why not the angle between the two end directions: an S shape
// turns one way and back, and its ends can point the same way.
// A place where the curve has no direction (zero speed, a cusp) is skipped.
//
// - Adding up every change as positive was chosen by Claude.
// - Weakness: the 60° limit only stops a join from being dropped. Nothing splits a curve that
//   turns more than 60° after the splits, so such curves stay.
export function curve_turn_degrees(control: [V2, V2, V2, V2]): number {
  const [p0, p1, p2, p3] = control;
  let turn_radians = 0;
  let previous_angle: number | null = null;
  for (let j = 0; j <= CURVE_STEPS_FOR_TURN; j++) {
    const t = j / CURVE_STEPS_FOR_TURN, u = 1 - t;
    // The cubic's derivative: its direction at t.
    const dx = 3 * u * u * (p1.x - p0.x) + 6 * u * t * (p2.x - p1.x) + 3 * t * t * (p3.x - p2.x);
    const dy = 3 * u * u * (p1.y - p0.y) + 6 * u * t * (p2.y - p1.y) + 3 * t * t * (p3.y - p2.y);
    if (dx === 0 && dy === 0) continue;
    const angle = Math.atan2(dy, dx);
    if (previous_angle !== null) {
      // The change taken the short way round, between -180 and 180 degrees.
      let change = angle - previous_angle;
      if (change > Math.PI) change -= 2 * Math.PI;
      else if (change < -Math.PI) change += 2 * Math.PI;
      turn_radians += Math.abs(change);
    }
    previous_angle = angle;
  }
  return (turn_radians * 180) / Math.PI;
}

// TOUR mesh-outline-to-curves/fitting-one-curve
// One curve for the outline from first_index forwards to last_index (going round). The ends are
// those outline points; the handle directions come from the joins there; the two handle
// lengths are the ones that bring the curve closest to the points between (least squares),
// with each point matched to the nearest place on the curve again between rounds.
//
// - Chosen by Claude, none tested on its own: ends and handle directions fixed, only the two
//   lengths fitted, 4 rounds, the 2 % floor.
// - Why fix the directions: two numbers instead of four, a problem with one answer, and a
//   smooth join stays smooth.
// - Weakness: the curve is not the closest cubic. A handle direction measured badly (over a
//   noisy span) cannot be repaired by the fit.
// - The fit makes the squared distances small, not the area the drop pass measures. So one
//   curve across a join can fit closer than its two did.
// - A run with fewer than 4 points (ends included) is not fitted: both handles get the floor.
export function fitted_curve_for_run(points: V2[], first_join: CurveJoin, last_join: CurveJoin): OutlineCurve {
  const count = points.length;
  const first_index = first_join.outline_index, last_index = last_join.outline_index;
  const run_indices: number[] = [];
  for (let i = first_index; ; i = (i + 1) % count) {
    run_indices.push(i);
    if (i === last_index) break;
  }
  const run = run_indices.map((i) => points[i]);
  const first = run[0], last = run[run.length - 1];
  const direction_1 = handle_direction(points, first_join, 1);
  const direction_2 = handle_direction(points, last_join, -1);
  const directions_dot = direction_1.x * direction_2.x + direction_1.y * direction_2.y;
  const chord = distance(first, last);

  // First match: by length along the run.
  const along = [0];
  for (let i = 1; i < run.length; i++) along.push(along[i - 1] + distance(run[i - 1], run[i]));
  const total = along[along.length - 1];
  let parameters = along.map((a) => (total === 0 ? 0 : a / total));

  let control: [V2, V2, V2, V2] = [first, first, last, last];
  let samples: V2[] = [];
  for (let round = 0; round < FITTING_ROUNDS; round++) {
    // Normal equations for the two lengths: the curve is
    // (b0 + b1) first + (b2 + b3) last + b1 length_1 direction_1 + b2 length_2 direction_2.
    let a11 = 0, a12 = 0, a22 = 0, r1 = 0, r2 = 0;
    for (let i = 0; i < run.length; i++) {
      const t = parameters[i], s = 1 - t;
      const b0 = s * s * s, b1 = 3 * s * s * t, b2 = 3 * s * t * t, b3 = t * t * t;
      const cx = run[i].x - (b0 + b1) * first.x - (b2 + b3) * last.x;
      const cy = run[i].y - (b0 + b1) * first.y - (b2 + b3) * last.y;
      a11 += b1 * b1;
      a12 += b1 * b2 * directions_dot;
      a22 += b2 * b2;
      r1 += b1 * (cx * direction_1.x + cy * direction_1.y);
      r2 += b2 * (cx * direction_2.x + cy * direction_2.y);
    }
    // Least squares with both lengths at least the floor. Free answer first; where one length
    // breaks the floor, it is held there and the other is the best for that (the 1x1 problem:
    // a22 length_2 = r2 - a12 length_1, and the same the other way). With too few points or a
    // singular system there is nothing to fit, and both stay at the floor.
    const floor = SMALLEST_HANDLE_SHARE_OF_CHORD * chord;
    let length_1 = floor, length_2 = floor;
    const determinant = a11 * a22 - a12 * a12;
    if (run.length >= 4 && Math.abs(determinant) > 1e-12) {
      const free_1 = (a22 * r1 - a12 * r2) / determinant;
      const free_2 = (a11 * r2 - a12 * r1) / determinant;
      if (free_1 >= floor && free_2 >= floor) {
        length_1 = free_1;
        length_2 = free_2;
      } else if (free_1 < floor && free_2 >= floor) {
        const refitted_2 = (r2 - a12 * floor) / a22;
        if (refitted_2 >= floor) length_2 = refitted_2;
      } else if (free_2 < floor && free_1 >= floor) {
        const refitted_1 = (r1 - a12 * floor) / a11;
        if (refitted_1 >= floor) length_1 = refitted_1;
      }
    }
    control = [
      first,
      { x: first.x + length_1 * direction_1.x, y: first.y + length_1 * direction_1.y },
      { x: last.x + length_2 * direction_2.x, y: last.y + length_2 * direction_2.y },
      last,
    ];
    samples = curve_samples(control);
    // Each outline point matched again to the place on the curve nearest to it, for the next
    // round; the ends stay at the curve's ends.
    parameters = run.map((point, i) => (i === 0 ? 0 : i === run.length - 1 ? 1 : nearest_on_samples(samples, point).t));
  }

  // The furthest-off point and the area from the same distances, one pass over the samples.
  // Area: each point's distance to the curve times its share of the outline's length (half the
  // length to each of its two neighbours, the neighbours taken on the whole closed outline). The
  // run's two end points lie on the curve and add nothing, so they are skipped.
  let furthest_off: FurthestOffPoint | null = null;
  let area_mm2 = 0;
  // TOUR mesh-outline-to-curves/distance-and-area
  // The area between a curve and its run of the outline: each point's distance to the curve
  // times its share of the outline's length, added up. Chosen by Claude.
  //
  // - Why: it comes from the same distances as the furthest-off point, in the same pass.
  // - Weakness: it is an estimate, not the exact area. Every distance counts as positive, so
  //   where the curve crosses the outline the two sides add up and never cancel.
  for (let k = 1; k < run.length - 1; k++) {
    const nearest = nearest_on_samples(samples, run[k]);
    if (furthest_off === null || nearest.distance_mm > furthest_off.distance_mm) {
      furthest_off = { outline_index: run_indices[k], distance_mm: nearest.distance_mm, nearest_on_curve_mm: nearest.place };
    }
    area_mm2 += nearest.distance_mm * 0.5 * (distance(run[k - 1], run[k]) + distance(run[k], run[k + 1]));
  }
  return { control_points_mm: control, first_index, last_index, furthest_off, area_mm2, run_length_mm: total };
}

// The outline point furthest from the point `from_index` (straight line, not along the outline).
function furthest_point_from(points: V2[], from_index: number): number {
  let best_index = from_index, best_distance = -1;
  points.forEach((point, index) => {
    const point_distance = distance(point, points[from_index]);
    if (point_distance > best_distance) {
      best_distance = point_distance;
      best_index = index;
    }
  });
  return best_index;
}

// TOUR mesh-outline-to-curves/start-points
// The start points of the first curves:
// - two or more corners: all the corners;
// - one corner: that corner and the outline point furthest from it, so the one real corner is
//   kept as an end (the two points furthest apart could miss it, and a curve would round it off);
// - no corner: the two outline points furthest apart.
//
// Chosen by Claude. Weakness: with fewer than two corners the second start point is only far
// away, not at a place where the shape bends; the splits must then find the shape.
function start_indices_for_outline(points: V2[], corner_indices: number[]): number[] {
  if (corner_indices.length >= 2) return corner_indices;
  if (corner_indices.length === 1) {
    const corner = corner_indices[0];
    const other = furthest_point_from(points, corner);
    return [Math.min(corner, other), Math.max(corner, other)];
  }
  return furthest_pair(points);
}

// TOUR mesh-outline-to-curves/start-points
// The first curves for a closed outline (counterclockwise or not, last point not repeated),
// before any split: one curve between each two neighbouring start points (see
// start_indices_for_outline), going round.
export function first_curves_for_outline(points_mm: V2[]): CurvesForOutline {
  const corner_indices = corners_of_outline(points_mm);
  const start_indices = start_indices_for_outline(points_mm, corner_indices);
  // join_at tells a corner from a smooth join the same way the corner search does, so every
  // found corner comes out as a corner here.
  const joins = start_indices.map((index) => join_at(points_mm, index));
  const curves = joins.map((join, k) => fitted_curve_for_run(points_mm, join, joins[(k + 1) % joins.length]));
  return { corner_indices, start_indices, curves, joins, furthest_off: worst_furthest_off(curves) };
}

function worst_furthest_off(curves: OutlineCurve[]): CurvesForOutline["furthest_off"] {
  let furthest_off: CurvesForOutline["furthest_off"] = null;
  curves.forEach((curve, curve_index) => {
    if (curve.furthest_off === null) return;
    if (furthest_off === null || curve.furthest_off.distance_mm > furthest_off.distance_mm) furthest_off = { ...curve.furthest_off, curve_index };
  });
  return furthest_off;
}

// TOUR mesh-outline-to-curves/splitting
// One split (plan step 3): the curve holding the overall furthest-off point is cut there. The new
// start point's join comes from join_at (smooth or corner, by the same test as the corners), and
// the two halves are fitted again with fitted_curve_for_run. Every other curve is kept as it
// is: a curve depends only on its own run and its two joins, and those did not change. Returns
// `curves` itself when there is nothing to split (no curve has points between its ends).
//
// - Cutting at the furthest-off point was Claude's proposal; Khoa chose that every point must
//   end within the allowed distance (Q13).
// - Why there: it is the place where the curve fails, and it lies on the outline. Not in the
//   middle, not at the sharpest bend.
// - One cut at a time, always the worst one (greedy). Weakness: no look ahead, so the result is
//   within the allowed distance but not with the fewest curves. The drop pass takes some back.
export function curves_after_one_split(points_mm: V2[], curves: CurvesForOutline): CurvesForOutline {
  if (curves.furthest_off === null) return curves;
  const split_curve = curves.furthest_off.curve_index;
  // Not null: the curve holds the overall furthest-off point, so it has a point between its ends.
  return curves_with_curve_split(curves, split_curve, halves_of_curve(points_mm, curves, split_curve)!);
}

// The two curves that take the place of one curve cut at its own furthest-off point, and the
// join at the cut.
type CurveHalves = { new_join: CurveJoin; first_half: OutlineCurve; second_half: OutlineCurve };

// Curve `curve_index` of `curves` cut at its own furthest-off point; null when it has no point
// between its ends. Like the curve itself, this depends only on the curve's two joins.
function halves_of_curve(points_mm: V2[], curves: CurvesForOutline, curve_index: number): CurveHalves | null {
  const furthest_off = curves.curves[curve_index].furthest_off;
  if (furthest_off === null) return null;
  const next = (curve_index + 1) % curves.joins.length;
  const new_join = join_at(points_mm, furthest_off.outline_index);
  return {
    new_join,
    first_half: fitted_curve_for_run(points_mm, curves.joins[curve_index], new_join),
    second_half: fitted_curve_for_run(points_mm, new_join, curves.joins[next]),
  };
}

// `curves` with curve `split_curve` replaced by its two `halves`.
function curves_with_curve_split(curves: CurvesForOutline, split_curve: number, halves: CurveHalves): CurvesForOutline {
  const { new_join, first_half, second_half } = halves;
  // The new start goes right after the split curve's start, so curve k still runs from start k
  // to start k + 1.
  const start_indices = [...curves.start_indices];
  const joins = [...curves.joins];
  const new_curves = [...curves.curves];
  start_indices.splice(split_curve + 1, 0, new_join.outline_index);
  joins.splice(split_curve + 1, 0, new_join);
  new_curves.splice(split_curve, 1, first_half, second_half);
  // When the last curve (the one going round past the outline's point 0) is split beyond point
  // 0, the new start has the smallest index but sits last: turn the lists so the smallest index
  // is first again, which keeps them in increasing order.
  const smallest_position = start_indices.indexOf(Math.min(...start_indices));
  const turned = <T>(list: T[]): T[] => [...list.slice(smallest_position), ...list.slice(0, smallest_position)];
  const turned_curves = turned(new_curves);
  return {
    corner_indices: curves.corner_indices,
    start_indices: turned(start_indices),
    curves: turned_curves,
    joins: turned(joins),
    furthest_off: worst_furthest_off(turned_curves),
  };
}

// TOUR mesh-outline-to-curves/dropping-joins
// The joins of `curves` (corner or smooth, found or added by a split) taken away by the loss
// (Khoa's choice, 2026-12-06): loss = area between the curves and the outline (mm²) + `price_mm2`
// x number of curves. Dropping a join puts one curve, from the join before to the join after,
// in place of its two: one curve less, and the area changes by the "area added". A join can go
// when that one curve is within the limit (`is_within_limit`: for the furthest distance rule,
// every outline point within the allowed distance) and turns by no more than
// `largest_turn_degrees` (curve_turn_degrees), the two hard limits, and the area added is
// under the price, i.e. the drop lowers the loss. Of those, the join with
// the smallest area added goes first; then all joins are measured again on the curves as they
// are now, until none can go. Never fewer than two joins.
// The area added can be below 0 (one curve fits closer than the two did: the fit is least
// squares with handle directions fixed by the outline, not the smallest area), so such a join
// goes at any price above 0.
// Price 0 (Khoa's choice, 2026-12-06): no drop at all, the curves as they come in, even where one
// curve across a join would fit closer than its two; the area is still reported, so a price of
// 0 shows the area the drop pass starts from. (The page's price is fixed above 0 now; checks in
// tablet/tmp still use 0.)
// Why one drop at a time, smallest first, rather than every join under the price at once: a drop
// changes the curves on both sides, so the area its neighbours would add is no longer the one
// measured.
// Why a turn limit (Khoa, 2026-12-06): a curve that turns about 90 degrees or more is no good
// (the mandible's back ends, where the curve across a dropped 76 degree corner turned 130). The
// limit only stops a join from going; curves that already turn more after the splits stay.
//
// - The loss and both limits are Khoa's. The order (one at a time, smallest area added first)
//   was chosen by Claude, not tested on its own.
// - Weakness: greedy again. Dropping another join first could end with fewer curves.
// - The area rules (step 9, see LimitRule) pass their own limit and an Infinity price: no
//   price test, a join goes whenever the curve across is within the limit and the turn, the one
//   adding the least area first.
export function curves_with_joins_dropped_by_loss(
  points_mm: V2[],
  curves: CurvesForOutline,
  is_within_limit: (curve: OutlineCurve) => boolean,
  price_mm2: number,
  largest_turn_degrees: number,
): { curves: CurvesForOutline; dropped_joins: CurveJoin[]; area_mm2: number } {
  if (price_mm2 <= 0) return { curves, dropped_joins: [], area_mm2: total_area_mm2(curves.curves) };
  const joins = [...curves.joins];
  const new_curves = [...curves.curves];
  const dropped_joins: CurveJoin[] = [];
  // The curve across a run (and its area) depends only on the run's two end joins, and a join's
  // kind depends only on its outline point (join_at); so each one is fitted once per call, not
  // again in every round of measuring.
  const across_by_ends = new Map<string, OutlineCurve>();
  const across_of = (first_join: CurveJoin, last_join: CurveJoin): OutlineCurve => {
    const key = `${first_join.outline_index} ${last_join.outline_index}`;
    let across = across_by_ends.get(key);
    if (across === undefined) {
      across = fitted_curve_for_run(points_mm, first_join, last_join);
      across_by_ends.set(key, across);
    }
    return across;
  };
  while (joins.length > 2) {
    let best: { position: number; area_added_mm2: number; across: OutlineCurve } | null = null;
    for (let position = 0; position < joins.length; position++) {
      // Curve k runs from join k to join k + 1: the curves meeting at this join are previous and
      // position.
      const previous = (position - 1 + joins.length) % joins.length;
      const next = (position + 1) % joins.length;
      const across = across_of(joins[previous], joins[next]);
      if (!is_within_limit(across)) continue;
      if (curve_turn_degrees(across.control_points_mm) > largest_turn_degrees) continue;
      const area_added_mm2 = across.area_mm2 - new_curves[previous].area_mm2 - new_curves[position].area_mm2;
      if (area_added_mm2 >= price_mm2) continue;
      if (best === null || area_added_mm2 < best.area_added_mm2) best = { position, area_added_mm2, across };
    }
    if (best === null) break;
    const position = best.position;
    const previous = (position - 1 + joins.length) % joins.length;
    dropped_joins.push(joins[position]);
    // The one across takes the place of the first of the two curves.
    if (position === 0) {
      new_curves[previous] = best.across;
      new_curves.splice(0, 1);
    } else {
      new_curves.splice(previous, 2, best.across);
    }
    joins.splice(position, 1);
  }
  return {
    curves: {
      corner_indices: curves.corner_indices,
      start_indices: joins.map((join) => join.outline_index),
      curves: new_curves,
      joins,
      furthest_off: worst_furthest_off(new_curves),
    },
    dropped_joins: dropped_joins.sort((first, second) => first.outline_index - second.outline_index),
    area_mm2: total_area_mm2(new_curves),
  };
}

// The area between all `curves` and the outline, in mm²: the sum of each curve's own area.
function total_area_mm2(curves: OutlineCurve[]): number {
  return curves.reduce((sum, curve) => sum + curve.area_mm2, 0);
}

export type CurvesWithinAllowedDistance = CurvesForOutline & {
  // Joins (corners found, or points added by a split) that the drop pass took away, in outline
  // order.
  dropped_joins: CurveJoin[];
  // Between the curves and the outline, after the drop pass (the sum of OutlineCurve.area_mm2).
  area_mm2: number;
  split_count: number;
  // True when the splits stopped at the cap with a curve still over its limit.
  is_split_cap_hit: boolean;
  // Curves over their limit after the splits that could not be cut (no point between their
  // ends): 0 for the furthest distance rule, whose curves without such a point are within it.
  uncut_over_limit_count: number;
};

// TOUR mesh-outline-to-curves/limit-rules
// The limit each curve must keep, set by the allowed distance d (the slider), the page's "rule"
// choice (step 9, so Khoa can compare; his words for the area rules: "put a limit on the area
// difference", in place of the furthest distance):
// - "furthest_distance": every outline point within d of its curve. Split at the overall
//   furthest-off point (curves_split_to_allowed_distance), then joins dropped by loss, at the
//   price CURVE_PRICE_FACTOR x d² per curve.
// - "area_per_curve": the curve's area between it and the outline at most CURVE_PRICE_FACTOR x d²,
//   the same number as the price, so the area of one curve weighs as much as one curve.
// - "average_distance": the curve's area divided by the length of its run of the outline at most
//   d: the outline points' mean distance to the curve, each weighted by its share of the run
//   (how the area is added up), so d means the same as in the furthest distance rule, averaged.
// For the two area rules: split the curve furthest over its limit (curves_split_to_limit), then
// drop joins while the curve across is within the same limit and the turn limit, with no price
// and no distance test. The furthest distance is only reported and may be over d.
//
// - Weakness of "area_per_curve": the limit does not grow with the curve's length, so a long gentle
//   curve and a short sharp one get the same area, and long runs are cut more than their
//   distance would need. Measured 2026-12-06 at the page's start value: about twice the curves
//   of the furthest distance rule (phalanx 14, mandible 33, scapula 19, pelvis 23 against
//   6/18/10/14), with every point within 0.3 to 0.6 x d.
// - Weakness of "average_distance": a short bump far off can hide in a long run's average, so
//   thin parts of the shape can be cut across. Measured the same day: fewer curves (5/8/8/12)
//   with the furthest point 1.05 to 2.2 x d off (mandible 3.55 mm at d = 1.62 mm).
export type LimitRule = "furthest_distance" | "area_per_curve" | "average_distance";

// How far `curve` is towards its limit under one of the area rules, for the allowed distance
// `allowed_distance_mm`: 1 at the limit, over 1 past it.
function share_of_area_limit(curve: OutlineCurve, limit_rule: Exclude<LimitRule, "furthest_distance">, allowed_distance_mm: number): number {
  if (limit_rule === "area_per_curve") return curve.area_mm2 / (CURVE_PRICE_FACTOR * allowed_distance_mm * allowed_distance_mm);
  // A run of no length has no area either.
  return curve.run_length_mm === 0 ? 0 : curve.area_mm2 / curve.run_length_mm / allowed_distance_mm;
}

// Whether `curve` keeps the limit of `limit_rule` for the allowed distance `allowed_distance_mm`.
function is_curve_within_limit(curve: OutlineCurve, limit_rule: LimitRule, allowed_distance_mm: number): boolean {
  if (limit_rule === "furthest_distance") return curve.furthest_off === null || curve.furthest_off.distance_mm <= allowed_distance_mm;
  return share_of_area_limit(curve, limit_rule, allowed_distance_mm) <= 1;
}

// TOUR mesh-outline-to-curves/whole-program
// The curves for the outline with every outline point within `allowed_distance_mm` of its
// curve where the splits can reach that (Khoa's decision Q13): the first curves, then split at
// the furthest-off point while that is further than allowed, then the joins dropped that are not
// worth their curve at CURVE_PRICE_FACTOR x allowed distance² per curve, where the curve across
// turns by no more than LARGEST_TURN_DEGREES (see curves_with_joins_dropped_by_loss).
// The turn limit does not split: it only stops a join from being dropped.
// Why the drop runs after the splits, not before: before any split the curve across a corner
// runs to the far corners and is off by more than the allowed distance for reasons that have
// nothing to do with that corner, so the test would say little about the corner itself. After
// the splits the join's neighbours are near it, and the test asks only whether this join is
// needed.
//
// - The allowed distance is the one steering number: Khoa sets it with the page's slider.
//   Every other number in this tour is fixed in the program.
// - Khoa chose, by eye on the phalanx, mandible, scapula and pelvis (2026-12-06): the allowed
//   distance, the price factor 2 and the turn limit 60°. The rest were chosen by Claude and
//   not tested on their own.
// - Splitting before dropping was chosen by Claude, for the reason above.
// - All of this is `limit_rule` "furthest_distance". The two area rules (see LimitRule) split
//   and drop by their own limit, with no price.
export function curves_within_allowed_distance(points_mm: V2[], allowed_distance_mm: number, limit_rule: LimitRule): CurvesWithinAllowedDistance {
  const is_within_limit = (curve: OutlineCurve): boolean => is_curve_within_limit(curve, limit_rule, allowed_distance_mm);
  if (limit_rule === "furthest_distance") {
    const split = curves_split_to_allowed_distance(points_mm, allowed_distance_mm);
    const price_mm2 = CURVE_PRICE_FACTOR * allowed_distance_mm * allowed_distance_mm;
    const dropped = curves_with_joins_dropped_by_loss(points_mm, split.curves, is_within_limit, price_mm2, LARGEST_TURN_DEGREES);
    return { ...dropped.curves, dropped_joins: dropped.dropped_joins, area_mm2: dropped.area_mm2, split_count: split.split_count, is_split_cap_hit: split.is_split_cap_hit, uncut_over_limit_count: 0 };
  }
  const split = curves_split_to_limit(points_mm, (curve) => share_of_area_limit(curve, limit_rule, allowed_distance_mm));
  // Infinity: every drop that keeps the limit and the turn lowers the "loss", so there is no price test.
  const dropped = curves_with_joins_dropped_by_loss(points_mm, split.curves, is_within_limit, Number.POSITIVE_INFINITY, LARGEST_TURN_DEGREES);
  return {
    ...dropped.curves,
    dropped_joins: dropped.dropped_joins,
    area_mm2: dropped.area_mm2,
    split_count: split.split_count,
    is_split_cap_hit: split.is_split_cap_hit,
    uncut_over_limit_count: split.uncut_over_limit_count,
  };
}

// TOUR mesh-outline-to-curves/splitting
// The first curves, split at the furthest-off point while that is further than
// `allowed_distance_mm`: the curves the drop pass starts from. Exported so a check can run the
// drop pass on them with other prices and turn limits than the fixed ones.
export function curves_split_to_allowed_distance(
  points_mm: V2[],
  allowed_distance_mm: number,
): { curves: CurvesForOutline; split_count: number; is_split_cap_hit: boolean } {
  let curves = first_curves_for_outline(points_mm);
  // Every split makes one outline point between a curve's ends into a start point, and a curve
  // with no point between its ends cannot be split; so after as many splits as there are outline
  // points nothing could be split anyway. The cap is that bound, so the loop ends whatever the
  // distances do (a split can make the furthest-off distance larger); hitting it would mean the
  // allowed distance cannot be reached, and the result says so.
  const split_cap = points_mm.length;
  let split_count = 0;
  let is_split_cap_hit = false;
  while (curves.furthest_off !== null && curves.furthest_off.distance_mm > allowed_distance_mm) {
    if (split_count >= split_cap) {
      is_split_cap_hit = true;
      break;
    }
    const split = curves_after_one_split(points_mm, curves);
    if (split === curves) break;
    curves = split;
    split_count += 1;
  }
  return { curves, split_count, is_split_cap_hit };
}

// TOUR mesh-outline-to-curves/limit-rules
// The first curves, split for an area rule (step 9): the curve furthest over its limit (the
// largest `share_of_limit`, over 1) is cut at its own furthest-off point (halves_of_curve, the
// same cut as curves_after_one_split's), until every curve is within its limit. A curve over the
// limit with no point between its ends cannot be cut: it is left as it is and counted.
//
// - Cutting the curve furthest over first, at its furthest-off point: chosen by Claude, the same
//   order and place as the split by distance, so only the limit differs between the rules.
// - Weakness: greedy as the split by distance is, and the furthest-off point is not always where
//   a cut takes away the most area.
export function curves_split_to_limit(
  points_mm: V2[],
  share_of_limit: (curve: OutlineCurve) => number,
): { curves: CurvesForOutline; split_count: number; is_split_cap_hit: boolean; uncut_over_limit_count: number } {
  let curves = first_curves_for_outline(points_mm);
  // The same bound as the split by distance: every split turns an outline point into a start
  // point, so the loop ends; hitting it is reported, it is no tuning.
  const split_cap = points_mm.length;
  let split_count = 0;
  let is_split_cap_hit = false;
  for (;;) {
    let worst: { curve_index: number; share: number } | null = null;
    for (let curve_index = 0; curve_index < curves.curves.length; curve_index++) {
      const curve = curves.curves[curve_index];
      // A curve with no point between its ends cannot be cut: never picked, so the loop moves on.
      if (curve.furthest_off === null) continue;
      const share = share_of_limit(curve);
      if (share > 1 && (worst === null || share > worst.share)) worst = { curve_index, share };
    }
    if (worst === null) break;
    if (split_count >= split_cap) {
      is_split_cap_hit = true;
      break;
    }
    // Not null: the curve has a point between its ends.
    curves = curves_with_curve_split(curves, worst.curve_index, halves_of_curve(points_mm, curves, worst.curve_index)!);
    split_count += 1;
  }
  const uncut_over_limit_count = curves.curves.filter((curve) => curve.furthest_off === null && share_of_limit(curve) > 1).length;
  return { curves, split_count, is_split_cap_hit, uncut_over_limit_count };
}
