// A reference bone turned into patches the drawing can hold
// (plan-limb-bones-copied-from-reference-mesh.md, step 3): the triangles of one bone, or of
// the bones of one block, become `ring_count` rings of `points_per_ring` (4, 6 or 8) points
// along the bone's long axis, `points_per_ring` curved lines per ring, `points_per_ring`
// lines along the bone between neighbouring rings, a side patch between each pair of
// neighbouring rings in each of the `points_per_ring` sectors, and a cap patch on each end
// ring. With 4 points per ring, 2 rings give 6 patches, 4 rings give 14.
//
// - Long axis: the principal axis of the mesh points (largest spread). The other two
//   principal axes, `across_a` and `across_b`, give the ring directions, evenly spaced
//   counterclockwise from +a (with 4: +a, +b, -a, -b).
// - A ring's slice: where the ring's plane cuts the triangles (the crossing points of their
//   edges), plus the mesh points within a thin slab on either side of the plane, put onto
//   it. Each ring therefore lies exactly in its plane. A plane in a gap between the bones
//   of a block cuts nothing: the slab is widened until it holds points.
// - A ring's points: the outermost points of the slice in the ring directions. Its lines
//   follow the slice's outer outline (its convex hull, so a block of separate bones gets
//   one outline around all of them); see fit_ring_line_handles.
// - The lines along the bone get Catmull-Rom tangents, so they pass smoothly through the
//   middle rings.
// - Smooth knots on the middle rings: between the two ring lines at each point and between
//   the two lines along the bone there. On an end ring only between the two ring lines at
//   the points that are not corners of its cap (cap_corner_indices): the cap keeps four
//   corners, so it fills as a four-sided Coons patch whose sides are one or two ring lines.
//   A side patch meets one ring line and one line along the bone at each corner, never a
//   knotted pair, so it keeps its four corners.
// All points are on the skull bone (the bone the line tool puts points on) and nothing is
// named. The result is built in a document of its own; add_converted_bone_to_document
// adds it to a drawing with that drawing's next ids.

import { Layer, Patch, PatchId, SKULL_BONE_ID, SmoothKnot, Stroke, StrokeId, TabletDocument, Vertex, VertexId, add_patch, add_stroke, add_vertex, empty_document, set_stroke_world_handle_offsets, stroke_by_id } from "./document";
import { V3, v3, v3_add, v3_cross, v3_dot, v3_normalize, v3_scale, v3_sub } from "./math";

// The two end rings sit this fraction of the bone's length in from its tips: at the very
// tip the slice shrinks to a point.
export const END_RING_INSET_FRACTION_OF_LENGTH = 0.05;
// Mesh points this fraction of the bone's length from a ring's plane count to its slice,
// beside the plane's cuts through the triangles.
const SLICE_SLAB_HALF_THICKNESS_FRACTION_OF_LENGTH = 0.01;
// A ring line's handles are fitted to this many points along the outline between its ends.
const OUTLINE_SAMPLES_PER_RING_LINE = 24;
// Rounds of: fit the two handle lengths, then move each outline sample to the curve
// parameter of its nearest curve point.
const RING_LINE_FIT_ROUNDS = 4;
const CURVE_SAMPLES_FOR_NEAREST_PARAMETER = 64;
// Metres. Two outline points this close are one corner of the outline. The slice cuts an
// edge shared by two triangles once per triangle, and the two results can differ by rounding
// (seen: 1e-19 m apart); and two mesh edges can be cut a few nanometres apart (seen: 1.2e-8 m,
// on the patella). The hull keeps both points of such a pair, and with 6 or 8 points per ring
// each can be outermost in a neighbouring direction.
const SAME_OUTLINE_POINT_DISTANCE = 1e-6;

// The converted bone, with ids counted from 0 in its own document.
export type ConvertedBone = {
  vertices: Vertex[];
  strokes: Stroke[];
  smooth_knots: SmoothKnot[];
  patches: Patch[];
};

export type V2 = { x: number; y: number };

// The principal axes of the mesh points, unit length, right-handed.
export type BoneFrame = { centroid: V3; axis: V3; across_a: V3; across_b: V3 };

// A point in the bone frame: along the axis, and across it in a and b.
export type BoneFramePoint ={ along: number; a: number; b: number };

// How many points a ring has: the page's slider offers these.
export type PointsPerRing = 4 | 6 | 8;

// The ring directions in the ring plane's (a, b) coordinates, in the order the ring runs:
// evenly spaced counterclockwise (a to the right and b up) from +a. Written out, so the
// axis directions are exact (a cosine of a quarter turn is not 0).
const HALF_SQUARE_ROOT_3 = Math.sqrt(3) / 2;
export const RING_DIRECTIONS_BY_POINTS_PER_RING: Record<PointsPerRing, V2[]> = {
  4: [{ x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }, { x: 0, y: -1 }],
  6: [{ x: 1, y: 0 }, { x: 0.5, y: HALF_SQUARE_ROOT_3 }, { x: -0.5, y: HALF_SQUARE_ROOT_3 }, { x: -1, y: 0 }, { x: -0.5, y: -HALF_SQUARE_ROOT_3 }, { x: 0.5, y: -HALF_SQUARE_ROOT_3 }],
  8: [
    { x: 1, y: 0 }, { x: Math.SQRT1_2, y: Math.SQRT1_2 }, { x: 0, y: 1 }, { x: -Math.SQRT1_2, y: Math.SQRT1_2 },
    { x: -1, y: 0 }, { x: -Math.SQRT1_2, y: -Math.SQRT1_2 }, { x: 0, y: -1 }, { x: Math.SQRT1_2, y: -Math.SQRT1_2 },
  ],
};

// The direction the outline runs at a ring point outermost in `direction`: across it,
// counterclockwise (a quarter turn on).
export function outline_direction_at(direction: V2): V2 {
  return { x: -direction.y, y: direction.x };
}

// The ring points that are corners of an end ring's cap: a quarter of the ring apart
// (4: 0, 1, 2, 3; 6: 0, 1, 3, 4; 8: 0, 2, 4, 6). Opposite sides of the cap hold as many
// ring lines.
export function cap_corner_indices(points_per_ring: PointsPerRing): number[] {
  return [0, 1, 2, 3].map((quarter) => Math.floor((quarter * points_per_ring) / 4));
}

// Eigenvalues and unit eigenvectors of a symmetric 3x3 matrix (cyclic Jacobi rotations),
// largest eigenvalue first.
function symmetric_eigen_decomposition(matrix: number[][]): { value: number; vector: V3 }[] {
  const m = matrix.map((row) => [...row]);
  const vectors = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 50; sweep++) {
    const off_diagonal = Math.abs(m[0][1]) + Math.abs(m[0][2]) + Math.abs(m[1][2]);
    if (off_diagonal < 1e-30) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      if (Math.abs(m[p][q]) < 1e-30) continue;
      const theta = (m[q][q] - m[p][p]) / (2 * m[p][q]);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1);
      const s = t * c;
      for (let k = 0; k < 3; k++) {
        const m_kp = m[k][p];
        const m_kq = m[k][q];
        m[k][p] = c * m_kp - s * m_kq;
        m[k][q] = s * m_kp + c * m_kq;
      }
      for (let k = 0; k < 3; k++) {
        const m_pk = m[p][k];
        const m_qk = m[q][k];
        m[p][k] = c * m_pk - s * m_qk;
        m[q][k] = s * m_pk + c * m_qk;
      }
      for (let k = 0; k < 3; k++) {
        const v_kp = vectors[k][p];
        const v_kq = vectors[k][q];
        vectors[k][p] = c * v_kp - s * v_kq;
        vectors[k][q] = s * v_kp + c * v_kq;
      }
    }
  }
  const pairs = [0, 1, 2].map((column) => ({
    value: m[column][column],
    vector: v3_normalize(v3(vectors[0][column], vectors[1][column], vectors[2][column])),
  }));
  pairs.sort((first, second) => second.value - first.value);
  return pairs;
}

// The same direction every run: its largest component made positive.
function with_largest_component_positive(direction: V3): V3 {
  const components = [direction.x, direction.y, direction.z];
  let largest = components[0];
  for (const component of components) {
    if (Math.abs(component) > Math.abs(largest)) largest = component;
  }
  return largest < 0 ? v3_scale(direction, -1) : direction;
}

export function bone_frame_of_points(points: V3[]): BoneFrame {
  let centroid = v3(0, 0, 0);
  for (const point of points) centroid = v3_add(centroid, point);
  centroid = v3_scale(centroid, 1 / points.length);
  const covariance = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const point of points) {
    const offset = v3_sub(point, centroid);
    const components = [offset.x, offset.y, offset.z];
    for (let row = 0; row < 3; row++) {
      for (let column = 0; column < 3; column++) covariance[row][column] += components[row] * components[column];
    }
  }
  const eigen = symmetric_eigen_decomposition(covariance);
  const axis = with_largest_component_positive(eigen[0].vector);
  const across_a = with_largest_component_positive(eigen[1].vector);
  const across_b = v3_normalize(v3_cross(axis, across_a));
  return { centroid, axis, across_a, across_b };
}

export function bone_frame_point(frame: BoneFrame, point: V3): BoneFramePoint {
  const offset = v3_sub(point, frame.centroid);
  return { along: v3_dot(offset, frame.axis), a: v3_dot(offset, frame.across_a), b: v3_dot(offset, frame.across_b) };
}

export function world_point(frame: BoneFrame, along: number, a: number, b: number): V3 {
  return v3_add(frame.centroid, v3_add(v3_scale(frame.axis, along), v3_add(v3_scale(frame.across_a, a), v3_scale(frame.across_b, b))));
}

export function world_direction_across(frame: BoneFrame, direction: V2): V3 {
  return v3_add(v3_scale(frame.across_a, direction.x), v3_scale(frame.across_b, direction.y));
}

// The slice of the mesh at `along`, in the ring plane's (a, b) coordinates: the plane's
// crossings of the triangle edges, plus the points within the slab around the plane. The
// slab is doubled until the slice holds at least 3 points (a plane in a gap of a block).
function slice_points(triangle_corners: BoneFramePoint[], along: number, slab_half_thickness: number): V2[] {
  const points: V2[] = [];
  for (let triangle = 0; triangle < triangle_corners.length; triangle += 3) {
    for (let corner = 0; corner < 3; corner++) {
      const start = triangle_corners[triangle + corner];
      const end = triangle_corners[triangle + ((corner + 1) % 3)];
      if ((start.along - along) * (end.along - along) >= 0) continue;
      const t = (along - start.along) / (end.along - start.along);
      points.push({ x: start.a + t * (end.a - start.a), y: start.b + t * (end.b - start.b) });
    }
  }
  let slab_points: V2[] = [];
  let half_thickness = slab_half_thickness;
  while (true) {
    slab_points = triangle_corners
      .filter((corner) => Math.abs(corner.along - along) <= half_thickness)
      .map((corner) => ({ x: corner.a, y: corner.b }));
    if (points.length + slab_points.length >= 3) break;
    half_thickness *= 2;
  }
  return [...points, ...slab_points];
}

function cross_2d(origin: V2, first: V2, second: V2): number {
  return (first.x - origin.x) * (second.y - origin.y) - (first.y - origin.y) * (second.x - origin.x);
}

// Convex hull, counterclockwise, no repeated or collinear points (monotone chain).
function convex_hull(points: V2[]): V2[] {
  const sorted = [...points].sort((first, second) => first.x - second.x || first.y - second.y);
  if (sorted.length < 3) return sorted;
  const lower: V2[] = [];
  for (const point of sorted) {
    while (lower.length >= 2 && cross_2d(lower[lower.length - 2], lower[lower.length - 1], point) <= 0) lower.pop();
    lower.push(point);
  }
  const upper: V2[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const point = sorted[i];
    while (upper.length >= 2 && cross_2d(upper[upper.length - 2], upper[upper.length - 1], point) <= 0) upper.pop();
    upper.push(point);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

// Index of the hull point farthest in `direction`.
function outermost_hull_index(hull: V2[], direction: V2): number {
  let best_index = 0;
  let best_reach = -Infinity;
  hull.forEach((point, index) => {
    const reach = point.x * direction.x + point.y * direction.y;
    if (reach > best_reach) {
      best_reach = reach;
      best_index = index;
    }
  });
  return best_index;
}

// `sample_count` points evenly spaced by length along the hull from `start_index` to
// `end_index` counterclockwise, the two ends left out.
function outline_samples_between(hull: V2[], start_index: number, end_index: number, sample_count: number): V2[] {
  const path: V2[] = [hull[start_index]];
  for (let index = start_index; index !== end_index; ) {
    index = (index + 1) % hull.length;
    path.push(hull[index]);
  }
  const lengths = [0];
  for (let i = 1; i < path.length; i++) lengths.push(lengths[i - 1] + Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y));
  const total_length = lengths[lengths.length - 1];
  if (total_length === 0) return [];
  const samples: V2[] = [];
  let segment = 1;
  for (let sample = 1; sample <= sample_count; sample++) {
    const length_at = (sample / (sample_count + 1)) * total_length;
    while (lengths[segment] < length_at) segment++;
    const t = (length_at - lengths[segment - 1]) / (lengths[segment] - lengths[segment - 1]);
    samples.push({ x: path[segment - 1].x + t * (path[segment].x - path[segment - 1].x), y: path[segment - 1].y + t * (path[segment].y - path[segment - 1].y) });
  }
  return samples;
}

function bezier_2d(p0: V2, p1: V2, p2: V2, p3: V2, t: number): V2 {
  const s = 1 - t;
  const b0 = s * s * s, b1 = 3 * s * s * t, b2 = 3 * s * t * t, b3 = t * t * t;
  return { x: b0 * p0.x + b1 * p1.x + b2 * p2.x + b3 * p3.x, y: b0 * p0.y + b1 * p1.y + b2 * p2.y + b3 * p3.y };
}

// The handle lengths of one ring line from ring point `start` to ring point `end`. The
// directions are fixed: at a ring point outermost in direction D the outline runs across
// D, so the line leaves `start` along `start_tangent` and arrives at `end` along
// `end_tangent` (unit vectors; perpendicular to each other with 4 points per ring, a sixth
// or an eighth of a turn apart with 6 or 8). This keeps the two lines at every ring point on
// one tangent, which a smooth knot there needs. The two lengths are fitted together by least
// squares to the outline samples between the ends (with perpendicular handle directions
// each length has its own one-line solution). Each round moves every sample to the curve
// parameter of its nearest curve point. A length that comes out below 0 is 0, and the other
// is then fitted alone.
export function fit_ring_line_handles(start: V2, end: V2, start_tangent: V2, end_tangent: V2, outline_samples: V2[]): { start_length: number; end_length: number } {
  const chord_length = Math.hypot(end.x - start.x, end.y - start.y);
  // A quarter circle's handles, as the start: 0.5523 of the radius.
  let start_length = 0.39 * chord_length;
  let end_length = 0.39 * chord_length;
  if (outline_samples.length === 0 || chord_length === 0) return { start_length, end_length };
  let parameters = outline_samples.map((_, index) => (index + 1) / (outline_samples.length + 1));
  for (let round = 0; round < RING_LINE_FIT_ROUNDS; round++) {
    let start_numerator = 0, start_denominator = 0, end_numerator = 0, end_denominator = 0;
    // How much moving one handle moves the curve along the other handle (0 when the two
    // handle directions are perpendicular).
    let cross_term = 0;
    const handle_directions_dot = start_tangent.x * -end_tangent.x + start_tangent.y * -end_tangent.y;
    outline_samples.forEach((sample, index) => {
      const t = parameters[index];
      const s = 1 - t;
      const b1 = 3 * s * s * t;
      const b2 = 3 * s * t * t;
      // The part of the curve the handles do not move: (b0 + b1) start + (b2 + b3) end.
      const fixed_x = (s * s * s + b1) * start.x + (b2 + t * t * t) * end.x;
      const fixed_y = (s * s * s + b1) * start.y + (b2 + t * t * t) * end.y;
      const residual_x = sample.x - fixed_x;
      const residual_y = sample.y - fixed_y;
      start_numerator += b1 * (residual_x * start_tangent.x + residual_y * start_tangent.y);
      start_denominator += b1 * b1;
      // The handle at `end` points back against the arrival direction.
      end_numerator += b2 * (residual_x * -end_tangent.x + residual_y * -end_tangent.y);
      end_denominator += b2 * b2;
      cross_term += b1 * b2 * handle_directions_dot;
    });
    // The two normal equations, solved by eliminating the start length.
    const both_end_length = (end_numerator - (cross_term * start_numerator) / start_denominator) / (end_denominator - (cross_term * cross_term) / start_denominator);
    const both_start_length = (start_numerator - cross_term * both_end_length) / start_denominator;
    if (both_end_length < 0) {
      start_length = Math.max(0, start_numerator / start_denominator);
      end_length = 0;
    } else if (both_start_length < 0) {
      start_length = 0;
      end_length = Math.max(0, end_numerator / end_denominator);
    } else {
      start_length = both_start_length;
      end_length = both_end_length;
    }
    const p1 = { x: start.x + start_length * start_tangent.x, y: start.y + start_length * start_tangent.y };
    const p2 = { x: end.x - end_length * end_tangent.x, y: end.y - end_length * end_tangent.y };
    const curve = Array.from({ length: CURVE_SAMPLES_FOR_NEAREST_PARAMETER + 1 }, (_, i) => bezier_2d(start, p1, p2, end, i / CURVE_SAMPLES_FOR_NEAREST_PARAMETER));
    parameters = outline_samples.map((sample) => {
      let best_index = 0;
      let best_distance = Infinity;
      curve.forEach((point, i) => {
        const distance = Math.hypot(point.x - sample.x, point.y - sample.y);
        if (distance < best_distance) {
          best_distance = distance;
          best_index = i;
        }
      });
      return Math.min(0.99, Math.max(0.01, best_index / CURVE_SAMPLES_FOR_NEAREST_PARAMETER));
    });
  }
  return { start_length, end_length };
}

// One ring: its points in (a, b), in ring order, and the handle lengths of its lines (line
// k runs from point k to point k + 1).
type Ring = { along: number; points: V2[]; handle_lengths: { start_length: number; end_length: number }[] };

// Where the ray from the middle of `hull` (the mean of its points) in `direction` leaves
// it, put into `hull` between the two points of the edge it crosses (the hull stays
// counterclockwise and convex). Returns the point.
function insert_point_where_ray_leaves_hull(hull: V2[], direction: V2): V2 {
  const middle = { x: 0, y: 0 };
  for (const point of hull) {
    middle.x += point.x / hull.length;
    middle.y += point.y / hull.length;
  }
  for (let index = 0; index < hull.length; index++) {
    const start = hull[index];
    const end = hull[(index + 1) % hull.length];
    const edge = { x: end.x - start.x, y: end.y - start.y };
    // middle + ray_length direction = start + edge_fraction edge.
    const determinant = edge.x * direction.y - edge.y * direction.x;
    if (determinant === 0) continue;
    const to_start = { x: start.x - middle.x, y: start.y - middle.y };
    const ray_length = (edge.x * to_start.y - edge.y * to_start.x) / determinant;
    const edge_fraction = (direction.x * to_start.y - direction.y * to_start.x) / determinant;
    if (ray_length <= 0 || edge_fraction < 0 || edge_fraction >= 1) continue;
    if (edge_fraction === 0) return start;
    const point = { x: start.x + edge_fraction * edge.x, y: start.y + edge_fraction * edge.y };
    hull.splice(index + 1, 0, point);
    return point;
  }
  return hull[outermost_hull_index(hull, direction)];
}

function is_same_outline_point(first: V2, second: V2): boolean {
  return Math.hypot(first.x - second.x, first.y - second.y) <= SAME_OUTLINE_POINT_DISTANCE;
}

// Whether `point` comes on `hull` after `start` and before `end`, going counterclockwise
// from `start` (all three are points of `hull`).
function lies_on_hull_between(hull: V2[], start: V2, point: V2, end: V2): boolean {
  const start_index = hull.indexOf(start);
  const steps_from_start = (other: V2) => (hull.indexOf(other) - start_index + hull.length) % hull.length;
  const point_steps = steps_from_start(point);
  return point_steps > 0 && point_steps < steps_from_start(end);
}

// The point `length_fraction` of the way by length along `hull` from `start` to `end`
// counterclockwise (both points of `hull`), put into `hull` there; the hull point itself when
// it lands on one. Returns the point.
function insert_point_along_hull(hull: V2[], start: V2, end: V2, length_fraction: number): V2 {
  const end_index = hull.indexOf(end);
  const path_indices = [hull.indexOf(start)];
  for (let index = path_indices[0]; index !== end_index; ) {
    index = (index + 1) % hull.length;
    path_indices.push(index);
  }
  const lengths = [0];
  for (let i = 1; i < path_indices.length; i++) {
    const from = hull[path_indices[i - 1]];
    const to = hull[path_indices[i]];
    lengths.push(lengths[i - 1] + Math.hypot(to.x - from.x, to.y - from.y));
  }
  const length_at = length_fraction * lengths[lengths.length - 1];
  let segment = 1;
  while (lengths[segment] < length_at) segment++;
  const segment_start = hull[path_indices[segment - 1]];
  const segment_end = hull[path_indices[segment]];
  const t = (length_at - lengths[segment - 1]) / (lengths[segment] - lengths[segment - 1]);
  if (t === 1) return segment_end;
  const point = { x: segment_start.x + t * (segment_end.x - segment_start.x), y: segment_start.y + t * (segment_end.y - segment_start.y) };
  hull.splice(path_indices[segment - 1] + 1, 0, point);
  return point;
}

function ring_of_slice(along: number, slice: V2[], points_per_ring: PointsPerRing): Ring {
  const ring_directions = RING_DIRECTIONS_BY_POINTS_PER_RING[points_per_ring];
  const hull = convex_hull(slice);
  const outermost_points = ring_directions.map((direction) => hull[outermost_hull_index(hull, direction)]);
  const points = [...outermost_points];
  // A corner of the outline can be outermost in two or more neighbouring directions (seen on
  // the wrist block): the ring line between them would have length 0. Each direction after
  // the first of such a run then takes the point where the ray from the middle of the slice
  // in that direction leaves the outline. Two hull points closer than
  // SAME_OUTLINE_POINT_DISTANCE count as one corner.
  // That point must come on the outline after the ring point before it and before the next
  // ring point off the corner, or the ring would run back. With 4 points per ring it did in
  // every slice of every picker entry; with 6 or 8 the ray can leave the outline outside that
  // stretch (directions only a sixth or an eighth of a turn apart), and the direction
  // then takes the point evenly spaced by length along the stretch instead (1/2 of the way
  // when it is the last direction on the corner, 1/3 when one more follows, ...).
  for (let k = 0; k < points_per_ring; k++) {
    const previous = (k + points_per_ring - 1) % points_per_ring;
    if (!is_same_outline_point(outermost_points[k], outermost_points[previous])) continue;
    console.log(`convert_reference_bone_meshes_to_patches: at ${along.toFixed(4)} along the axis one outline point is outermost in directions ${previous} and ${k}; direction ${k} takes the outline point straight out from the middle`);
    let directions_left_on_corner = 1;
    while (is_same_outline_point(points[(k + directions_left_on_corner) % points_per_ring], outermost_points[k])) directions_left_on_corner++;
    const next = (k + directions_left_on_corner) % points_per_ring;
    const hull_length_before = hull.length;
    const ray_point = insert_point_where_ray_leaves_hull(hull, ring_directions[k]);
    if (lies_on_hull_between(hull, points[previous], ray_point, points[next])) {
      points[k] = ray_point;
      continue;
    }
    if (hull.length > hull_length_before) hull.splice(hull.indexOf(ray_point), 1);
    console.log(`convert_reference_bone_meshes_to_patches: at ${along.toFixed(4)} along the axis the ray in direction ${k} leaves the outline outside the stretch from ring point ${previous} to ring point ${next}; direction ${k} takes the point 1/${directions_left_on_corner + 1} of the way along it`);
    points[k] = insert_point_along_hull(hull, points[previous], points[next], 1 / (directions_left_on_corner + 1));
  }
  const point_indices = points.map((point) => hull.indexOf(point));
  const handle_lengths = ring_directions.map((_, line) => {
    const next = (line + 1) % points_per_ring;
    const outline = outline_samples_between(hull, point_indices[line], point_indices[next], OUTLINE_SAMPLES_PER_RING_LINE);
    const start_tangent = outline_direction_at(ring_directions[line]);
    const end_tangent = outline_direction_at(ring_directions[next]);
    return fit_ring_line_handles(points[line], points[next], start_tangent, end_tangent, outline);
  });
  return { along, points, handle_lengths };
}

// The handles of a cubic from p0 to p3 with inner control points p1 and p2, as the
// document stores them: offsets from the points at 1/3 and 2/3 of the chord, world space.
export function handle_offsets(p0: V3, p1: V3, p2: V3, p3: V3): { d0: V3; d3: V3 } {
  return {
    d0: v3_sub(p1, v3_scale(v3_add(v3_scale(p0, 2), p3), 1 / 3)),
    d3: v3_sub(p2, v3_scale(v3_add(p0, v3_scale(p3, 2)), 1 / 3)),
  };
}

// The converted bone of `triangle_positions` (3 per triangle, world units, the space the
// draw page shows the reference in), with `ring_count` rings (at least 2) of
// `points_per_ring` points, its lines on `layer`.
export function convert_reference_bone_meshes_to_patches(triangle_positions: V3[], ring_count: number, points_per_ring: PointsPerRing, layer: Layer): ConvertedBone {
  const ring_directions = RING_DIRECTIONS_BY_POINTS_PER_RING[points_per_ring];
  const point_indices = ring_directions.map((_, k) => k);
  // Each mesh point once, however many triangles share it.
  const unique_points = new Map<string, V3>();
  for (const position of triangle_positions) unique_points.set(`${position.x},${position.y},${position.z}`, position);
  const frame = bone_frame_of_points([...unique_points.values()]);
  const triangle_corners = triangle_positions.map((position) => bone_frame_point(frame, position));
  let along_minimum = Infinity;
  let along_maximum = -Infinity;
  for (const corner of triangle_corners) {
    along_minimum = Math.min(along_minimum, corner.along);
    along_maximum = Math.max(along_maximum, corner.along);
  }
  const length = along_maximum - along_minimum;
  const inset = END_RING_INSET_FRACTION_OF_LENGTH * length;
  const ring_spacing = (length - 2 * inset) / (ring_count - 1);
  const slab_half_thickness = SLICE_SLAB_HALF_THICKNESS_FRACTION_OF_LENGTH * length;
  const rings: Ring[] = [];
  for (let ring = 0; ring < ring_count; ring++) {
    const along = along_minimum + inset + ring * ring_spacing;
    rings.push(ring_of_slice(along, slice_points(triangle_corners, along, slab_half_thickness), points_per_ring));
  }

  const converted = empty_document();
  // ring_vertices[ring][k]: the point of `ring` outermost in ring direction k.
  const ring_vertices: VertexId[][] = rings.map((ring) => ring.points.map((point) => add_vertex(converted, world_point(frame, ring.along, point.x, point.y), SKULL_BONE_ID)));
  const position_of = (ring: number, k: number): V3 => world_point(frame, rings[ring].along, rings[ring].points[k].x, rings[ring].points[k].y);

  // ring_lines[ring][k]: from point k to point k + 1 of the ring.
  const ring_lines: StrokeId[][] = rings.map((ring, ring_index) => point_indices.map((k) => {
    const next = (k + 1) % points_per_ring;
    const p0 = position_of(ring_index, k);
    const p3 = position_of(ring_index, next);
    const p1 = v3_add(p0, v3_scale(world_direction_across(frame, outline_direction_at(ring_directions[k])), ring.handle_lengths[k].start_length));
    const p2 = v3_sub(p3, v3_scale(world_direction_across(frame, outline_direction_at(ring_directions[next])), ring.handle_lengths[k].end_length));
    const { d0, d3 } = handle_offsets(p0, p1, p2, p3);
    return add_stroke(converted, ring_vertices[ring_index][k], ring_vertices[ring_index][next], d0, d3, layer);
  }));

  // lengthwise_lines[ring][k]: from point k of `ring` to point k of ring + 1. Catmull-Rom
  // tangents: half the step from the ring before to the ring after; at an end ring, the
  // one step there is.
  const tangent_along = (ring: number, k: number): V3 => {
    if (ring === 0) return v3_sub(position_of(1, k), position_of(0, k));
    if (ring === ring_count - 1) return v3_sub(position_of(ring, k), position_of(ring - 1, k));
    return v3_scale(v3_sub(position_of(ring + 1, k), position_of(ring - 1, k)), 0.5);
  };
  const lengthwise_lines: StrokeId[][] = [];
  for (let ring = 0; ring < ring_count - 1; ring++) {
    lengthwise_lines.push(point_indices.map((k) => {
      const p0 = position_of(ring, k);
      const p3 = position_of(ring + 1, k);
      const p1 = v3_add(p0, v3_scale(tangent_along(ring, k), 1 / 3));
      const p2 = v3_sub(p3, v3_scale(tangent_along(ring + 1, k), 1 / 3));
      const { d0, d3 } = handle_offsets(p0, p1, p2, p3);
      return add_stroke(converted, ring_vertices[ring][k], ring_vertices[ring + 1][k], d0, d3, layer);
    }));
  }

  // The handles already lie on one tangent at every ring point, so the knots are added as
  // they are (smooth_strokes would re-aim and swing the handles).
  for (let ring = 1; ring < ring_count - 1; ring++) {
    for (let k = 0; k < points_per_ring; k++) {
      const vertex = ring_vertices[ring][k];
      converted.smooth_knots.push({ vertex, stroke_a: ring_lines[ring][(k + points_per_ring - 1) % points_per_ring], stroke_b: ring_lines[ring][k] });
      converted.smooth_knots.push({ vertex, stroke_a: lengthwise_lines[ring - 1][k], stroke_b: lengthwise_lines[ring][k] });
    }
  }
  const cap_corners = cap_corner_indices(points_per_ring);
  for (const ring of [0, ring_count - 1]) {
    for (let k = 0; k < points_per_ring; k++) {
      if (cap_corners.includes(k)) continue;
      converted.smooth_knots.push({ vertex: ring_vertices[ring][k], stroke_a: ring_lines[ring][(k + points_per_ring - 1) % points_per_ring], stroke_b: ring_lines[ring][k] });
    }
  }

  for (let ring = 0; ring < ring_count - 1; ring++) {
    for (let k = 0; k < points_per_ring; k++) {
      const next = (k + 1) % points_per_ring;
      add_patch(converted, [ring_lines[ring][k], lengthwise_lines[ring][next], ring_lines[ring + 1][k], lengthwise_lines[ring][k]]);
    }
  }
  add_patch(converted, [...ring_lines[0]]);
  add_patch(converted, [...ring_lines[ring_count - 1]]);

  return { vertices: converted.vertices, strokes: converted.strokes, smooth_knots: converted.smooth_knots, patches: converted.patches };
}

// Adds `converted` to `tablet_document` under that document's next ids, every point on its
// skull bone at the converted point's world position; nothing already there changes. Every
// new stroke and patch carries `reference_bone_name` (the picker's name) as its
// converted_from_reference_bone. Returns the ids of the new patches.
export function add_converted_bone_to_document(tablet_document: TabletDocument, converted: ConvertedBone, reference_bone_name: string): number[] {
  const new_vertex_ids = new Map<VertexId, VertexId>();
  // In the converted bone's own document the skull bone is at rest, so a stored position
  // and a stored handle offset are world ones.
  for (const vertex of converted.vertices) new_vertex_ids.set(vertex.id, add_vertex(tablet_document, vertex.position, SKULL_BONE_ID));
  const new_stroke_ids = new Map<StrokeId, StrokeId>();
  for (const stroke of converted.strokes) {
    const new_stroke_id = add_stroke(tablet_document, new_vertex_ids.get(stroke.p0_vertex)!, new_vertex_ids.get(stroke.p3_vertex)!, v3(0, 0, 0), v3(0, 0, 0), stroke.layer);
    const new_stroke = stroke_by_id(tablet_document, new_stroke_id);
    set_stroke_world_handle_offsets(new_stroke, tablet_document, { d0: stroke.d0, d3: stroke.d3 });
    new_stroke.converted_from_reference_bone = reference_bone_name;
    new_stroke_ids.set(stroke.id, new_stroke_id);
  }
  for (const knot of converted.smooth_knots) {
    tablet_document.smooth_knots.push({ vertex: new_vertex_ids.get(knot.vertex)!, stroke_a: new_stroke_ids.get(knot.stroke_a)!, stroke_b: new_stroke_ids.get(knot.stroke_b)! });
  }
  const new_patch_ids = converted.patches.map((patch) => add_patch(tablet_document, patch.strokes.map((stroke_id) => new_stroke_ids.get(stroke_id)!)));
  for (const patch of tablet_document.patches) {
    if (new_patch_ids.includes(patch.id)) patch.converted_from_reference_bone = reference_bone_name;
  }
  return new_patch_ids;
}

// A reference bone as a drawing holds it: the patches and strokes carrying its name
// (converted_from_reference_bone) and the end vertices of those strokes. A second write of
// the bone removes them (remove_reference_bone_from_document).
export type ReferenceBoneInDocument = {
  patch_ids: PatchId[];
  stroke_ids: StrokeId[];
  vertex_ids: VertexId[];
};

// Whether a drawing holds any of a reference bone: a patch or a stroke carrying its name.
export function reference_bone_is_held(bone: ReferenceBoneInDocument): boolean {
  if (bone.patch_ids.length > 0) return true;
  return bone.stroke_ids.length > 0;
}

// A copy of `tablet_document` with only its converted reference bones in it: the strokes
// and patches carrying converted_from_reference_bone (a patch also needs all of its strokes
// kept), the end vertices of those strokes, the smooth knots and pins between kept pieces;
// no spheres. The bones, the animations and the id counters are copied as they are. For
// drawing only; `tablet_document` is not changed.
export function converted_reference_bones_of_document(tablet_document: TabletDocument): TabletDocument {
  const copy: TabletDocument = structuredClone(tablet_document);
  const kept_strokes = copy.strokes.filter((stroke) => stroke.converted_from_reference_bone !== undefined);
  const kept_stroke_ids = new Set(kept_strokes.map((stroke) => stroke.id));
  const kept_patches = copy.patches.filter((patch) => {
    if (patch.converted_from_reference_bone === undefined) return false;
    return patch.strokes.every((stroke_id) => kept_stroke_ids.has(stroke_id));
  });
  const kept_patch_ids = new Set(kept_patches.map((patch) => patch.id));
  // A kept stroke that closes onto a dropped one forgets it, as delete_stroke does.
  for (const stroke of kept_strokes) {
    if (stroke.closes_onto_stroke !== undefined && !kept_stroke_ids.has(stroke.closes_onto_stroke)) delete stroke.closes_onto_stroke;
  }
  const kept_vertex_ids = new Set<VertexId>();
  for (const stroke of kept_strokes) {
    kept_vertex_ids.add(stroke.p0_vertex);
    kept_vertex_ids.add(stroke.p3_vertex);
  }
  copy.strokes = kept_strokes;
  copy.patches = kept_patches;
  copy.vertices = copy.vertices.filter((vertex) => kept_vertex_ids.has(vertex.id));
  copy.smooth_knots = copy.smooth_knots.filter((knot) => kept_stroke_ids.has(knot.stroke_a) && kept_stroke_ids.has(knot.stroke_b));
  copy.vertex_pins = copy.vertex_pins.filter((pin) => kept_stroke_ids.has(pin.host_stroke) && kept_vertex_ids.has(pin.vertex));
  copy.vertex_surface_pins = copy.vertex_surface_pins.filter((pin) => kept_patch_ids.has(pin.patch) && kept_vertex_ids.has(pin.vertex));
  copy.spheres = [];
  return copy;
}

// A piece of the drawing outside a reference bone that depends on it, so the bone cannot be
// removed without breaking it. `id` is the vertex's id for a pin of either kind (a vertex
// has at most one pin). `layer` is the line's layer, null for the other kinds.
export type HangingPiece = {
  kind: "line" | "patch" | "vertex pin" | "surface pin" | "sphere";
  id: number;
  layer: Layer | null;
};

// The patches and strokes `tablet_document` holds of the reference bone named
// `reference_bone_name`, and their end vertices. All three lists are empty when the
// drawing holds none of it.
export function reference_bone_in_document(tablet_document: TabletDocument, reference_bone_name: string): ReferenceBoneInDocument {
  const patch_ids = tablet_document.patches.filter((patch) => patch.converted_from_reference_bone === reference_bone_name).map((patch) => patch.id);
  const strokes = tablet_document.strokes.filter((stroke) => stroke.converted_from_reference_bone === reference_bone_name);
  const vertex_ids = new Set<VertexId>();
  for (const stroke of strokes) {
    vertex_ids.add(stroke.p0_vertex);
    vertex_ids.add(stroke.p3_vertex);
  }
  return { patch_ids, stroke_ids: strokes.map((stroke) => stroke.id), vertex_ids: [...vertex_ids] };
}

// The pieces outside `bone` that depend on it: a line using an end vertex of one of its
// strokes, a patch listing one of its strokes, a vertex pin on one of its strokes or of one
// of its vertices, a surface pin on one of its patches or of one of its vertices, a sphere
// centred on one of its vertices. Empty: the bone can be removed and leaves nothing
// pointing at it.
export function pieces_hanging_on_reference_bone(tablet_document: TabletDocument, bone: ReferenceBoneInDocument): HangingPiece[] {
  const patch_ids = new Set(bone.patch_ids);
  const stroke_ids = new Set(bone.stroke_ids);
  const vertex_ids = new Set(bone.vertex_ids);
  const hanging: HangingPiece[] = [];
  for (const stroke of tablet_document.strokes) {
    if (stroke_ids.has(stroke.id)) continue;
    const uses_bone_vertex = vertex_ids.has(stroke.p0_vertex) || vertex_ids.has(stroke.p3_vertex);
    if (uses_bone_vertex) hanging.push({ kind: "line", id: stroke.id, layer: stroke.layer });
  }
  for (const patch of tablet_document.patches) {
    if (patch_ids.has(patch.id)) continue;
    const lists_bone_stroke = patch.strokes.some((stroke_id) => stroke_ids.has(stroke_id));
    if (lists_bone_stroke) hanging.push({ kind: "patch", id: patch.id, layer: null });
  }
  for (const pin of tablet_document.vertex_pins) {
    const refers_to_bone = stroke_ids.has(pin.host_stroke) || vertex_ids.has(pin.vertex);
    if (refers_to_bone) hanging.push({ kind: "vertex pin", id: pin.vertex, layer: null });
  }
  for (const pin of tablet_document.vertex_surface_pins) {
    const refers_to_bone = patch_ids.has(pin.patch) || vertex_ids.has(pin.vertex);
    if (refers_to_bone) hanging.push({ kind: "surface pin", id: pin.vertex, layer: null });
  }
  for (const sphere of tablet_document.spheres) {
    if (vertex_ids.has(sphere.center_vertex)) hanging.push({ kind: "sphere", id: sphere.id, layer: null });
  }
  return hanging;
}

// Removes `bone` from `tablet_document`: its patches, its strokes, the smooth knots on any of
// its strokes, the closes_onto_stroke of a stroke left behind that names one of them, and
// those of its vertices no stroke left behind uses (named ones too). Meant
// for a bone nothing hangs on (pieces_hanging_on_reference_bone empty); everything else in
// the drawing stays as it is.
export function remove_reference_bone_from_document(tablet_document: TabletDocument, bone: ReferenceBoneInDocument): void {
  const patch_ids = new Set(bone.patch_ids);
  const stroke_ids = new Set(bone.stroke_ids);
  const kept_patches = tablet_document.patches.filter((patch) => !patch_ids.has(patch.id));
  const kept_smooth_knots = tablet_document.smooth_knots.filter((knot) => !stroke_ids.has(knot.stroke_a) && !stroke_ids.has(knot.stroke_b));
  const kept_strokes = tablet_document.strokes.filter((stroke) => !stroke_ids.has(stroke.id));
  // A kept stroke that closes onto a removed one forgets it, as delete_stroke does.
  for (const stroke of kept_strokes) {
    if (stroke.closes_onto_stroke !== undefined && stroke_ids.has(stroke.closes_onto_stroke)) delete stroke.closes_onto_stroke;
  }
  const vertex_ids_still_used = new Set<VertexId>();
  for (const stroke of kept_strokes) {
    vertex_ids_still_used.add(stroke.p0_vertex);
    vertex_ids_still_used.add(stroke.p3_vertex);
  }
  const removed_vertex_ids = new Set(bone.vertex_ids.filter((vertex_id) => !vertex_ids_still_used.has(vertex_id)));
  const kept_vertices = tablet_document.vertices.filter((vertex) => !removed_vertex_ids.has(vertex.id));
  tablet_document.patches.splice(0, tablet_document.patches.length, ...kept_patches);
  tablet_document.smooth_knots.splice(0, tablet_document.smooth_knots.length, ...kept_smooth_knots);
  tablet_document.strokes.splice(0, tablet_document.strokes.length, ...kept_strokes);
  tablet_document.vertices.splice(0, tablet_document.vertices.length, ...kept_vertices);
}
