// A reference bone turned into patches the drawing can hold
// (plan-limb-bones-copied-from-reference-mesh.md, step 3): the triangles of one bone, or of
// the bones of one block, become `ring_count` rings of four points along the bone's long
// axis, four curved lines per ring, four lines along the bone between neighbouring rings,
// a side patch between each pair of neighbouring rings in each of the four quarters, and a
// cap patch on each end ring. 2 rings give 6 patches, 4 rings give 14.
//
// - Long axis: the principal axis of the mesh points (largest spread). The other two
//   principal axes, `across_a` and `across_b`, give the four ring directions +a, +b, -a, -b.
// - A ring's slice: where the ring's plane cuts the triangles (the crossing points of their
//   edges), plus the mesh points within a thin slab on either side of the plane, put onto
//   it. Each ring therefore lies exactly in its plane. A plane in a gap between the bones
//   of a block cuts nothing: the slab is widened until it holds points.
// - A ring's four points: the outermost points of the slice in the four directions. Its
//   four lines follow the slice's outer outline (its convex hull, so a block of separate
//   bones gets one outline around all of them); see fit_ring_line_handles.
// - The lines along the bone get Catmull-Rom tangents, so they pass smoothly through the
//   middle rings.
// - Smooth knots on the middle rings only: between the two ring lines at each point and
//   between the two lines along the bone there. An end ring has none: its cap needs four
//   corners. A side patch meets one ring line and one line along the bone at each corner,
//   never a knotted pair, so it keeps its four corners.
// All points are on the skull bone (the bone the line tool puts points on) and nothing is
// named. The result is built in a document of its own; add_converted_bone_to_document
// adds it to a drawing with that drawing's next ids.

import { Layer, Patch, SKULL_BONE_ID, SmoothKnot, Stroke, StrokeId, TabletDocument, Vertex, VertexId, add_patch, add_stroke, add_vertex, empty_document, set_stroke_world_handle_offsets, stroke_by_id } from "./document";
import { V3, v3, v3_add, v3_cross, v3_dot, v3_normalize, v3_scale, v3_sub } from "./math";

// The two end rings sit this fraction of the bone's length in from its tips: at the very
// tip the slice shrinks to a point.
const END_RING_INSET_FRACTION_OF_LENGTH = 0.05;
// Mesh points this fraction of the bone's length from a ring's plane count to its slice,
// beside the plane's cuts through the triangles.
const SLICE_SLAB_HALF_THICKNESS_FRACTION_OF_LENGTH = 0.01;
// A ring line's handles are fitted to this many points along the outline between its ends.
const OUTLINE_SAMPLES_PER_RING_LINE = 24;
// Rounds of: fit the two handle lengths, then move each outline sample to the curve
// parameter of its nearest curve point.
const RING_LINE_FIT_ROUNDS = 4;
const CURVE_SAMPLES_FOR_NEAREST_PARAMETER = 64;

// The converted bone, with ids counted from 0 in its own document.
export type ConvertedBone = {
  vertices: Vertex[];
  strokes: Stroke[];
  smooth_knots: SmoothKnot[];
  patches: Patch[];
};

type V2 = { x: number; y: number };

// The principal axes of the mesh points, unit length, right-handed.
type BoneFrame = { centroid: V3; axis: V3; across_a: V3; across_b: V3 };

// A point in the bone frame: along the axis, and across it in a and b.
type BoneFramePoint = { along: number; a: number; b: number };

// The four ring directions in the ring plane's (a, b) coordinates, in the order the ring
// runs: +a, +b, -a, -b (counterclockwise with a to the right and b up).
const RING_DIRECTIONS: V2[] = [{ x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }, { x: 0, y: -1 }];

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

function bone_frame_of_points(points: V3[]): BoneFrame {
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

function bone_frame_point(frame: BoneFrame, point: V3): BoneFramePoint {
  const offset = v3_sub(point, frame.centroid);
  return { along: v3_dot(offset, frame.axis), a: v3_dot(offset, frame.across_a), b: v3_dot(offset, frame.across_b) };
}

function world_point(frame: BoneFrame, along: number, a: number, b: number): V3 {
  return v3_add(frame.centroid, v3_add(v3_scale(frame.axis, along), v3_add(v3_scale(frame.across_a, a), v3_scale(frame.across_b, b))));
}

function world_direction_across(frame: BoneFrame, direction: V2): V3 {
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
// `end_tangent` (unit vectors, perpendicular to each other). This keeps the two lines at
// every ring point on one tangent, which a smooth knot there needs. The two lengths are
// fitted by least squares to the outline samples between the ends; since the two handle
// directions are perpendicular each length has its own one-line solution. Each round moves
// every sample to the curve parameter of its nearest curve point. Lengths below 0 are 0.
function fit_ring_line_handles(start: V2, end: V2, start_tangent: V2, end_tangent: V2, outline_samples: V2[]): { start_length: number; end_length: number } {
  const chord_length = Math.hypot(end.x - start.x, end.y - start.y);
  // A quarter circle's handles, as the start: 0.5523 of the radius.
  let start_length = 0.39 * chord_length;
  let end_length = 0.39 * chord_length;
  if (outline_samples.length === 0 || chord_length === 0) return { start_length, end_length };
  let parameters = outline_samples.map((_, index) => (index + 1) / (outline_samples.length + 1));
  for (let round = 0; round < RING_LINE_FIT_ROUNDS; round++) {
    let start_numerator = 0, start_denominator = 0, end_numerator = 0, end_denominator = 0;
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
    });
    start_length = Math.max(0, start_numerator / start_denominator);
    end_length = Math.max(0, end_numerator / end_denominator);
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

// One ring: its four points in (a, b), in ring order, and the handle lengths of its four
// lines (line k runs from point k to point k + 1).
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

function ring_of_slice(along: number, slice: V2[]): Ring {
  const hull = convex_hull(slice);
  const points = RING_DIRECTIONS.map((direction) => hull[outermost_hull_index(hull, direction)]);
  // A corner of the outline can be outermost in two neighbouring directions (seen on the
  // wrist block): the ring line between them would have length 0. The second direction then
  // takes the point where the ray from the middle of the slice in that direction leaves
  // the outline.
  for (let k = 0; k < 4; k++) {
    if (points[k] !== points[(k + 3) % 4]) continue;
    console.log(`convert_reference_bone_meshes_to_patches: at ${along.toFixed(4)} along the axis one outline point is outermost in directions ${(k + 3) % 4} and ${k}; direction ${k} takes the outline point straight out from the middle`);
    points[k] = insert_point_where_ray_leaves_hull(hull, RING_DIRECTIONS[k]);
  }
  const point_indices = points.map((point) => hull.indexOf(point));
  const handle_lengths = [0, 1, 2, 3].map((line) => {
    const next = (line + 1) % 4;
    const outline = outline_samples_between(hull, point_indices[line], point_indices[next], OUTLINE_SAMPLES_PER_RING_LINE);
    // At ring point k the outline runs along direction k + 1 (counterclockwise).
    const start_tangent = RING_DIRECTIONS[next];
    const end_tangent = RING_DIRECTIONS[(next + 1) % 4];
    return fit_ring_line_handles(points[line], points[next], start_tangent, end_tangent, outline);
  });
  return { along, points, handle_lengths };
}

// The handles of a cubic from p0 to p3 with inner control points p1 and p2, as the
// document stores them: offsets from the points at 1/3 and 2/3 of the chord, world space.
function handle_offsets(p0: V3, p1: V3, p2: V3, p3: V3): { d0: V3; d3: V3 } {
  return {
    d0: v3_sub(p1, v3_scale(v3_add(v3_scale(p0, 2), p3), 1 / 3)),
    d3: v3_sub(p2, v3_scale(v3_add(p0, v3_scale(p3, 2)), 1 / 3)),
  };
}

// The converted bone of `triangle_positions` (3 per triangle, world units, the space the
// draw page shows the reference in), with `ring_count` rings (at least 2), its lines on
// `layer`.
export function convert_reference_bone_meshes_to_patches(triangle_positions: V3[], ring_count: number, layer: Layer): ConvertedBone {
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
    rings.push(ring_of_slice(along, slice_points(triangle_corners, along, slab_half_thickness)));
  }

  const converted = empty_document();
  // ring_vertices[ring][k]: the point of `ring` outermost in RING_DIRECTIONS[k].
  const ring_vertices: VertexId[][] = rings.map((ring) => ring.points.map((point) => add_vertex(converted, world_point(frame, ring.along, point.x, point.y), SKULL_BONE_ID)));
  const position_of = (ring: number, k: number): V3 => world_point(frame, rings[ring].along, rings[ring].points[k].x, rings[ring].points[k].y);

  // ring_lines[ring][k]: from point k to point k + 1 of the ring.
  const ring_lines: StrokeId[][] = rings.map((ring, ring_index) => [0, 1, 2, 3].map((k) => {
    const next = (k + 1) % 4;
    const p0 = position_of(ring_index, k);
    const p3 = position_of(ring_index, next);
    const p1 = v3_add(p0, v3_scale(world_direction_across(frame, RING_DIRECTIONS[next]), ring.handle_lengths[k].start_length));
    const p2 = v3_sub(p3, v3_scale(world_direction_across(frame, RING_DIRECTIONS[(next + 1) % 4]), ring.handle_lengths[k].end_length));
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
    lengthwise_lines.push([0, 1, 2, 3].map((k) => {
      const p0 = position_of(ring, k);
      const p3 = position_of(ring + 1, k);
      const p1 = v3_add(p0, v3_scale(tangent_along(ring, k), 1 / 3));
      const p2 = v3_sub(p3, v3_scale(tangent_along(ring + 1, k), 1 / 3));
      const { d0, d3 } = handle_offsets(p0, p1, p2, p3);
      return add_stroke(converted, ring_vertices[ring][k], ring_vertices[ring + 1][k], d0, d3, layer);
    }));
  }

  // The handles already lie on one tangent at every middle-ring point, so the knots are
  // added as they are (smooth_strokes would re-aim and swing the handles).
  for (let ring = 1; ring < ring_count - 1; ring++) {
    for (let k = 0; k < 4; k++) {
      const vertex = ring_vertices[ring][k];
      converted.smooth_knots.push({ vertex, stroke_a: ring_lines[ring][(k + 3) % 4], stroke_b: ring_lines[ring][k] });
      converted.smooth_knots.push({ vertex, stroke_a: lengthwise_lines[ring - 1][k], stroke_b: lengthwise_lines[ring][k] });
    }
  }

  for (let ring = 0; ring < ring_count - 1; ring++) {
    for (let k = 0; k < 4; k++) {
      const next = (k + 1) % 4;
      add_patch(converted, [ring_lines[ring][k], lengthwise_lines[ring][next], ring_lines[ring + 1][k], lengthwise_lines[ring][k]]);
    }
  }
  add_patch(converted, [...ring_lines[0]]);
  add_patch(converted, [...ring_lines[ring_count - 1]]);

  return { vertices: converted.vertices, strokes: converted.strokes, smooth_knots: converted.smooth_knots, patches: converted.patches };
}

// Adds `converted` to `tablet_document` under that document's next ids, every point on its
// skull bone at the converted point's world position; nothing already there changes.
// Returns the ids of the new patches.
export function add_converted_bone_to_document(tablet_document: TabletDocument, converted: ConvertedBone): number[] {
  const new_vertex_ids = new Map<VertexId, VertexId>();
  // In the converted bone's own document the skull bone is at rest, so a stored position
  // and a stored handle offset are world ones.
  for (const vertex of converted.vertices) new_vertex_ids.set(vertex.id, add_vertex(tablet_document, vertex.position, SKULL_BONE_ID));
  const new_stroke_ids = new Map<StrokeId, StrokeId>();
  for (const stroke of converted.strokes) {
    const new_stroke_id = add_stroke(tablet_document, new_vertex_ids.get(stroke.p0_vertex)!, new_vertex_ids.get(stroke.p3_vertex)!, v3(0, 0, 0), v3(0, 0, 0), stroke.layer);
    set_stroke_world_handle_offsets(stroke_by_id(tablet_document, new_stroke_id), tablet_document, { d0: stroke.d0, d3: stroke.d3 });
    new_stroke_ids.set(stroke.id, new_stroke_id);
  }
  for (const knot of converted.smooth_knots) {
    tablet_document.smooth_knots.push({ vertex: new_vertex_ids.get(knot.vertex)!, stroke_a: new_stroke_ids.get(knot.stroke_a)!, stroke_b: new_stroke_ids.get(knot.stroke_b)! });
  }
  return converted.patches.map((patch) => add_patch(tablet_document, patch.strokes.map((stroke_id) => new_stroke_ids.get(stroke_id)!)));
}
