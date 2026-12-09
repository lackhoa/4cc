// A bone's patches made from a simple shape refined by cuts
// (plan-bone-patches-from-simple-shape-refined-by-cuts.md, steps 5 to 8): the first shape is a
// tube of rings along the bone's long axis (tube_patches_of_bone_mesh), each cut adds one ring
// through the bone point furthest from the patches (next_cut_of_bone_shape_patches,
// bone_shape_patches_with_cut), and distances_between_bone_mesh_and_patches says how far the
// patches are from the bone, both ways. No page code: it runs in the browser and in Node.
//
// Everything is in mm in the frame of the drawings (the skull's Frankfurt frame, as
// drawing_page_meshes.ts puts the body skeleton there, without its scale to world units).
// The bone is given as `triangle_positions`: 3 per triangle, in that frame.
//
// - The long axis, the ring directions, the end ring inset and the handle fit are the ones of
//   convert_reference_bone_meshes_to_patches.ts. The one difference: a ring point lies on the
//   bone's own slice outline, not on the convex hull around the slice. A ring point in
//   direction D is the farthest point where the ray from the middle of the slice (the mean of
//   its outline, weighted by length) in direction D crosses the outline: on a slice of several
//   loops or with a dent, the outermost crossing. When the ray crosses nothing (on a curved
//   bone the middle can fall outside the slice) the point is the outline point outermost in D,
//   still on the bone; each such case is logged.
// - A ring cut (Q11) is a plane square to the long axis through the cut's point. Every line it
//   crosses gets one new point there, moved onto the bone's outline in the plane (the same ray
//   rule: a ray from the middle of the slice), and each patch it crosses on two opposite sides
//   of four is split in two by one new line between the two new points. The ray's direction is
//   the crossing's direction from the mean of all the cut's crossings, not from the slice
//   middle: where the lines run beside the bone (the femur's neck) the slice middle can lie
//   outside the ring of crossings, and directions from it would not go round in ring order.
// - The patch surface is the editor's fill (patch.ts patch_surface_grid), built in a
//   throwaway document in world units and scaled back to mm, as merge_bone_mesh_triangles_into_patches.ts does.

import {
  Layer, Patch, PatchId, SKULL_BONE_ID, SmoothKnot, Stroke, StrokeId, StrokeWidths, TabletDocument, Vertex, VertexId, VertexPin, add_patch, add_stroke, add_vertex,
  average_stroke_handle_offsets, empty_document, patch_layer, set_vertex_junction_value, store_stroke_middle_values, stroke_control_points, stroke_fade_profile,
  stroke_width_profile, stroke_world_handle_offsets, vertex_position,
} from "./document";
import { stroke_length_fraction_at } from "./ribbon";
import { V3, v3_add, v3_cross, v3_dot, v3_lerp, v3_scale, v3_sub } from "./math";
import { patch_surface_grid } from "./patch";
import { WORLD_PER_MM } from "./reference_skull_view";
import {
  BoneFrame, BoneFramePoint, END_RING_INSET_FRACTION_OF_LENGTH, PointsPerRing, RING_DIRECTIONS_BY_POINTS_PER_RING, V2,
  bone_frame_of_points, bone_frame_point, cap_corner_indices, fit_ring_line_handles, handle_offsets, outline_direction_at, world_direction_across, world_point,
} from "./convert_reference_bone_meshes_to_patches";

// A ring cut's plane keeps at least this fraction of the bone's length from both ends of
// every line it crosses: closer, one half of the split line would be nearly nothing (and the
// plane of an existing ring is never cut again).
const RING_CUT_MIN_GAP_FRACTION_OF_LENGTH = 0.01;
// A ring line's handles are fitted to the outline where this many rays, evenly spaced in
// angle between its two ends' directions, cross it.
const OUTLINE_RAY_SAMPLES_PER_RING_LINE = 24;
// Where a plane crosses a line: the line's position along the axis is sampled at this many
// steps, and each change of side refined by this many halvings.
const CROSSING_SAMPLES_PER_LINE = 64;
const CROSSING_BISECTION_STEPS = 50;
// Two ring points closer than this fraction of the bone's length are logged as one point.
const SAME_RING_POINT_FRACTION_OF_LENGTH = 1e-6;

// The points, lines and patches of one bone, in mm in the frame of the drawings, every point
// on the skull bone (at rest, so a stored position and a stored handle offset are the mm ones).
export type BoneShapePatches = {
  vertices: Vertex[];
  strokes: Stroke[];
  smooth_knots: SmoothKnot[];
  patches: Patch[];
  vertex_pins: VertexPin[];
};

// One cut. A ring cut goes through `through_point` (mm), in the plane square to the bone's
// long axis there; `distance_mm` is how far that point was from the patches before the cut.
export type BoneShapeCut = { kind: "ring"; through_point: V3; distance_mm: number };

function length_of(vector: V3): number {
  return Math.sqrt(v3_dot(vector, vector));
}

// ---- documents -----------------------------------------------------------------------------

function next_id_after(ids: number[]): number {
  let largest = -1;
  for (const id of ids) largest = Math.max(largest, id);
  return largest + 1;
}

// A document of its own holding a deep copy of `shape`, so the document functions can add to
// it; its next ids follow the shape's largest ones.
function scratch_document_of_shape(shape: BoneShapePatches): TabletDocument {
  const scratch = empty_document();
  scratch.vertices = structuredClone(shape.vertices);
  scratch.strokes = structuredClone(shape.strokes);
  scratch.smooth_knots = structuredClone(shape.smooth_knots);
  scratch.patches = structuredClone(shape.patches);
  scratch.vertex_pins = structuredClone(shape.vertex_pins);
  scratch.next_vertex_id = next_id_after(scratch.vertices.map((vertex) => vertex.id));
  scratch.next_stroke_id = next_id_after(scratch.strokes.map((stroke) => stroke.id));
  scratch.next_patch_id = next_id_after(scratch.patches.map((patch) => patch.id));
  return scratch;
}

function shape_of_document(scratch: TabletDocument): BoneShapePatches {
  return { vertices: scratch.vertices, strokes: scratch.strokes, smooth_knots: scratch.smooth_knots, patches: scratch.patches, vertex_pins: scratch.vertex_pins };
}

// `shape` in a document in world units, for patch_surface_grid (the editor's numbers are
// meant for world units).
function world_document_of_shape(shape: BoneShapePatches): TabletDocument {
  const world_document = scratch_document_of_shape(shape);
  for (const vertex of world_document.vertices) vertex.position = v3_scale(vertex.position, WORLD_PER_MM);
  for (const stroke of world_document.strokes) {
    stroke.d0 = v3_scale(stroke.d0, WORLD_PER_MM);
    stroke.d3 = v3_scale(stroke.d3, WORLD_PER_MM);
  }
  return world_document;
}

// The points, lines and patches of `layer` in `tablet_document` (world units, any bones) as
// BoneShapePatches: every patch of the layer (patch_layer), every line on the layer or
// bounding one of those patches, their points, and the smooth knots and pins among them.
// Ids are kept. Positions and handles are read in world space and put on the skull bone in mm.
export function bone_shape_patches_of_document(tablet_document: TabletDocument, layer: Layer): BoneShapePatches {
  const patches = tablet_document.patches.filter((patch) => patch_layer(patch, tablet_document) === layer);
  const stroke_ids = new Set<StrokeId>();
  for (const stroke of tablet_document.strokes) {
    if (stroke.layer === layer) stroke_ids.add(stroke.id);
  }
  for (const patch of patches) {
    for (const stroke_id of patch.strokes) stroke_ids.add(stroke_id);
  }
  const strokes = tablet_document.strokes.filter((stroke) => stroke_ids.has(stroke.id));
  const vertex_ids = new Set<VertexId>();
  for (const stroke of strokes) {
    vertex_ids.add(stroke.p0_vertex);
    vertex_ids.add(stroke.p3_vertex);
  }
  const mm_per_world = 1 / WORLD_PER_MM;
  const vertices: Vertex[] = tablet_document.vertices
    .filter((vertex) => vertex_ids.has(vertex.id))
    .map((vertex) => ({ ...structuredClone(vertex), bone_id: SKULL_BONE_ID, position: v3_scale(vertex_position(tablet_document, vertex.id), mm_per_world) }));
  const strokes_mm: Stroke[] = strokes.map((stroke) => {
    const offsets = stroke_world_handle_offsets(stroke, tablet_document);
    return { ...structuredClone(stroke), d0: v3_scale(offsets.d0, mm_per_world), d3: v3_scale(offsets.d3, mm_per_world) };
  });
  const smooth_knots = tablet_document.smooth_knots
    .filter((knot) => stroke_ids.has(knot.stroke_a) && stroke_ids.has(knot.stroke_b))
    .map((knot) => ({ ...knot }));
  const vertex_pins = tablet_document.vertex_pins
    .filter((pin) => stroke_ids.has(pin.host_stroke) && vertex_ids.has(pin.vertex))
    .map((pin) => ({ ...pin }));
  return { vertices, strokes: strokes_mm, smooth_knots, patches: structuredClone(patches), vertex_pins };
}

// ---- distances -----------------------------------------------------------------------------

// Closest point of triangle (a, b, c) to p (Ericson, Real-Time Collision Detection 5.1.5;
// the short names are the book's). A private copy of the one in
// merge_bone_mesh_triangles_into_patches.ts, which stays as it is (Q8).
function closest_point_on_triangle(p: V3, a: V3, b: V3, c: V3): V3 {
  const ab = v3_sub(b, a);
  const ac = v3_sub(c, a);
  const ap = v3_sub(p, a);
  const d1 = v3_dot(ab, ap);
  const d2 = v3_dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return a;
  const bp = v3_sub(p, b);
  const d3 = v3_dot(ab, bp);
  const d4 = v3_dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return v3_add(a, v3_scale(ab, d1 / (d1 - d3)));
  const cp = v3_sub(p, c);
  const d5 = v3_dot(ab, cp);
  const d6 = v3_dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return v3_add(a, v3_scale(ac, d2 / (d2 - d6)));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return v3_add(b, v3_scale(v3_sub(c, b), (d4 - d3) / (d4 - d3 + (d5 - d6))));
  const denominator = 1 / (va + vb + vc);
  return v3_add(a, v3_add(v3_scale(ab, vb * denominator), v3_scale(ac, vc * denominator)));
}

// Triangles with a bounding sphere each.
type BoundedTriangles = { corners: V3[]; centers: V3[]; radii: number[] };

// `triangle_corners` has 3 per triangle. Zero-area triangles are left out: they are segments
// a neighbouring triangle's edge covers (a 3-sided fill collapses a grid side to a point), and
// would divide by zero.
function bounded_triangles(triangle_corners: V3[]): BoundedTriangles {
  const corners: V3[] = [];
  const centers: V3[] = [];
  const radii: number[] = [];
  for (let i = 0; i < triangle_corners.length; i += 3) {
    const triangle = [triangle_corners[i], triangle_corners[i + 1], triangle_corners[i + 2]];
    const cross = v3_cross(v3_sub(triangle[1], triangle[0]), v3_sub(triangle[2], triangle[0]));
    if (length_of(cross) < 1e-12) continue;
    corners.push(triangle[0], triangle[1], triangle[2]);
    const center = v3_scale(v3_add(triangle[0], v3_add(triangle[1], triangle[2])), 1 / 3);
    centers.push(center);
    radii.push(Math.max(...triangle.map((corner) => length_of(v3_sub(corner, center)))));
  }
  return { corners, centers, radii };
}

// The exact distance from `point` to the nearest of `triangles`.
function distance_to_bounded_triangles(point: V3, triangles: BoundedTriangles): number {
  let best = Infinity;
  for (let triangle = 0; triangle < triangles.centers.length; triangle++) {
    if (length_of(v3_sub(point, triangles.centers[triangle])) - triangles.radii[triangle] >= best) continue;
    const closest = closest_point_on_triangle(point, triangles.corners[3 * triangle], triangles.corners[3 * triangle + 1], triangles.corners[3 * triangle + 2]);
    best = Math.min(best, length_of(v3_sub(point, closest)));
  }
  return best;
}

// The points the bone is measured at, as the merge measures a region
// (merge_bone_mesh_triangles_into_patches.ts region_test_points): every vertex of the
// triangles once (by exact position), then every triangle's centroid. Not weighted by area.
function bone_mesh_points(triangle_positions: V3[]): V3[] {
  const vertex_by_key = new Map<string, V3>();
  for (const position of triangle_positions) vertex_by_key.set(`${position.x},${position.y},${position.z}`, position);
  const points = [...vertex_by_key.values()];
  for (let i = 0; i < triangle_positions.length; i += 3) {
    points.push(v3_scale(v3_add(triangle_positions[i], v3_add(triangle_positions[i + 1], triangle_positions[i + 2])), 1 / 3));
  }
  return points;
}

// The filled patches of `shape` in mm: two triangles per grid cell, every grid point, and how
// many patches have no fill (patch_surface_grid gives none: 5 sides or more, or lines that do
// not close).
type PatchSurface = { triangle_corners: V3[]; grid_points: V3[]; patches_without_fill: number };

function patch_surface_of_shape(shape: BoneShapePatches): PatchSurface {
  const world_document = world_document_of_shape(shape);
  const mm_per_world = 1 / WORLD_PER_MM;
  const triangle_corners: V3[] = [];
  const grid_points: V3[] = [];
  let patches_without_fill = 0;
  for (const patch of world_document.patches) {
    const grid = patch_surface_grid(patch, world_document);
    if (grid === null) {
      patches_without_fill++;
      continue;
    }
    const positions = grid.positions.map((column) => column.map((position) => v3_scale(position, mm_per_world)));
    for (const column of positions) grid_points.push(...column);
    for (let column = 0; column < grid.columns; column++) {
      for (let row = 0; row < grid.rows; row++) {
        const p00 = positions[column][row];
        const p01 = positions[column][row + 1];
        const p10 = positions[column + 1][row];
        const p11 = positions[column + 1][row + 1];
        triangle_corners.push(p00, p01, p11, p00, p11, p10);
      }
    }
  }
  return { triangle_corners, grid_points, patches_without_fill };
}

type DistanceSummary = { sum: number; largest: number; count: number };

function distance_summary(points: V3[], triangles: BoundedTriangles): DistanceSummary {
  let sum = 0;
  let largest = 0;
  for (const point of points) {
    const distance = distance_to_bounded_triangles(point, triangles);
    sum += distance;
    largest = Math.max(largest, distance);
  }
  return { sum, largest, count: points.length };
}

// Q6, both ways, in mm: from the bone (every vertex and every triangle centroid, as the merge
// page measures) to the nearest filled patch, and from every grid point of every filled patch to
// the nearest bone triangle. Patches without a fill are counted in `patches_without_fill`; they
// take no part in either distance.
export function distances_between_bone_mesh_and_patches(triangle_positions: V3[], shape: BoneShapePatches): {
  bone_to_patch_mean_mm: number;
  bone_to_patch_largest_mm: number;
  patch_to_bone_mean_mm: number;
  patch_to_bone_largest_mm: number;
  patches_without_fill: number;
} {
  const surface = patch_surface_of_shape(shape);
  const bone_to_patch = distance_summary(bone_mesh_points(triangle_positions), bounded_triangles(surface.triangle_corners));
  const patch_to_bone = distance_summary(surface.grid_points, bounded_triangles(triangle_positions));
  return {
    bone_to_patch_mean_mm: bone_to_patch.sum / bone_to_patch.count,
    bone_to_patch_largest_mm: bone_to_patch.largest,
    patch_to_bone_mean_mm: patch_to_bone.sum / patch_to_bone.count,
    patch_to_bone_largest_mm: patch_to_bone.largest,
    patches_without_fill: surface.patches_without_fill,
  };
}

// ---- the bone's slices ---------------------------------------------------------------------

// The bone's frame, as convert_reference_bone_meshes_to_patches makes it: from each mesh
// point once, however many triangles share it.
function bone_frame_of_triangle_positions(triangle_positions: V3[]): BoneFrame {
  const unique_points = new Map<string, V3>();
  for (const position of triangle_positions) unique_points.set(`${position.x},${position.y},${position.z}`, position);
  return bone_frame_of_points([...unique_points.values()]);
}

type AlongRange = { minimum: number; maximum: number; length: number };

function along_range(triangle_corners: BoneFramePoint[]): AlongRange {
  let minimum = Infinity;
  let maximum = -Infinity;
  for (const corner of triangle_corners) {
    minimum = Math.min(minimum, corner.along);
    maximum = Math.max(maximum, corner.along);
  }
  return { minimum, maximum, length: maximum - minimum };
}

// The outline of the bone in the plane at `along`, in the plane's (a, b) coordinates: one
// segment per triangle the plane cuts (segment_ends holds 2 per segment), and the middle of
// the outline (the mean of the segments' midpoints, weighted by length).
type BoneSlice = { along: number; segment_ends: V2[]; middle: V2 };

function slice_of_bone(triangle_corners: BoneFramePoint[], along: number): BoneSlice {
  const segment_ends: V2[] = [];
  for (let triangle = 0; triangle < triangle_corners.length; triangle += 3) {
    const crossings: V2[] = [];
    for (let corner = 0; corner < 3; corner++) {
      const start = triangle_corners[triangle + corner];
      const end = triangle_corners[triangle + ((corner + 1) % 3)];
      // A corner on the plane counts as above it: an edge is crossed when its ends are on
      // different sides, so each cut triangle gives exactly two crossings and no edge is lost.
      const start_is_above = start.along >= along;
      const end_is_above = end.along >= along;
      if (start_is_above === end_is_above) continue;
      const t = (along - start.along) / (end.along - start.along);
      crossings.push({ x: start.a + t * (end.a - start.a), y: start.b + t * (end.b - start.b) });
    }
    if (crossings.length === 2) segment_ends.push(crossings[0], crossings[1]);
  }
  if (segment_ends.length === 0) throw new Error(`slice_of_bone: the plane at ${along.toFixed(3)} mm along the axis cuts no triangle of the bone`);
  let weight_sum = 0;
  let middle_x = 0;
  let middle_y = 0;
  for (let i = 0; i < segment_ends.length; i += 2) {
    const start = segment_ends[i];
    const end = segment_ends[i + 1];
    const segment_length = Math.hypot(end.x - start.x, end.y - start.y);
    weight_sum += segment_length;
    middle_x += segment_length * (start.x + end.x) / 2;
    middle_y += segment_length * (start.y + end.y) / 2;
  }
  if (weight_sum === 0) {
    // Every segment has length 0: the plain mean of their ends.
    for (const point of segment_ends) {
      middle_x += point.x;
      middle_y += point.y;
    }
    weight_sum = segment_ends.length;
  }
  return { along, segment_ends, middle: { x: middle_x / weight_sum, y: middle_y / weight_sum } };
}

// The outline point of `slice` in `direction` (unit) from its middle: the farthest crossing of
// the ray with the outline. With no crossing, the outline point outermost in `direction`, and
// `has_ray_hit` false.
type OutlinePoint = { point: V2; has_ray_hit: boolean };

function outline_point_in_direction(slice: BoneSlice, direction: V2): OutlinePoint {
  let farthest_ray_length = -Infinity;
  let farthest_point: V2 | null = null;
  for (let i = 0; i < slice.segment_ends.length; i += 2) {
    const start = slice.segment_ends[i];
    const end = slice.segment_ends[i + 1];
    const edge = { x: end.x - start.x, y: end.y - start.y };
    // middle + ray_length direction = start + edge_fraction edge.
    const determinant = edge.x * direction.y - edge.y * direction.x;
    if (determinant === 0) continue;
    const to_start = { x: start.x - slice.middle.x, y: start.y - slice.middle.y };
    const ray_length = (edge.x * to_start.y - edge.y * to_start.x) / determinant;
    const edge_fraction = (direction.x * to_start.y - direction.y * to_start.x) / determinant;
    if (ray_length <= 0 || edge_fraction < 0 || edge_fraction > 1) continue;
    if (ray_length <= farthest_ray_length) continue;
    farthest_ray_length = ray_length;
    farthest_point = { x: start.x + edge_fraction * edge.x, y: start.y + edge_fraction * edge.y };
  }
  if (farthest_point !== null) return { point: farthest_point, has_ray_hit: true };
  let outermost = slice.segment_ends[0];
  for (const point of slice.segment_ends) {
    if (point.x * direction.x + point.y * direction.y > outermost.x * direction.x + outermost.y * direction.y) outermost = point;
  }
  return { point: outermost, has_ray_hit: false };
}

function unit_2d(vector: V2): V2 {
  const vector_length = Math.hypot(vector.x, vector.y);
  return { x: vector.x / vector_length, y: vector.y / vector_length };
}

function scaled_2d(vector: V2, factor: number): V2 {
  return { x: vector.x * factor, y: vector.y * factor };
}

// A ring line from the outline point in `start_direction` to the one in `end_direction`
// (unit directions of rays from the slice middle; a cut picks them from the mean of its
// crossings, split_line_onto_bone), running the shorter way round. As in the
// converter, the line leaves its start across `start_direction` and arrives across
// `end_direction` (outline_direction_at, turned round when the line runs clockwise), so
// two ring lines meeting at a point are on one tangent; the two handle lengths are fitted
// to the outline where the rays between the two directions cross it.
type RingLineHandles = { start_tangent: V2; end_tangent: V2; start_length: number; end_length: number };

function ring_line_handles(slice: BoneSlice, start_direction: V2, end_direction: V2, start: V2, end: V2): RingLineHandles {
  const start_angle = Math.atan2(start_direction.y, start_direction.x);
  let turn = Math.atan2(end_direction.y, end_direction.x) - start_angle;
  while (turn > Math.PI) turn -= 2 * Math.PI;
  while (turn <= -Math.PI) turn += 2 * Math.PI;
  const turn_sign = turn >= 0 ? 1 : -1;
  const start_tangent = scaled_2d(outline_direction_at(start_direction), turn_sign);
  const end_tangent = scaled_2d(outline_direction_at(end_direction), turn_sign);
  const outline_samples: V2[] = [];
  for (let sample = 1; sample <= OUTLINE_RAY_SAMPLES_PER_RING_LINE; sample++) {
    const angle = start_angle + (turn * sample) / (OUTLINE_RAY_SAMPLES_PER_RING_LINE + 1);
    const outline = outline_point_in_direction(slice, { x: Math.cos(angle), y: Math.sin(angle) });
    if (outline.has_ray_hit) outline_samples.push(outline.point);
  }
  const lengths = fit_ring_line_handles(start, end, start_tangent, end_tangent, outline_samples);
  return { start_tangent, end_tangent, start_length: lengths.start_length, end_length: lengths.end_length };
}

// The handle offsets (mm) of a ring line in the plane at `along` from `start` to `end`.
function ring_line_offsets(frame: BoneFrame, along: number, start: V2, end: V2, handles: RingLineHandles): { d0: V3; d3: V3 } {
  const p0 = world_point(frame, along, start.x, start.y);
  const p3 = world_point(frame, along, end.x, end.y);
  const p1 = v3_add(p0, v3_scale(world_direction_across(frame, handles.start_tangent), handles.start_length));
  const p2 = v3_sub(p3, v3_scale(world_direction_across(frame, handles.end_tangent), handles.end_length));
  return handle_offsets(p0, p1, p2, p3);
}

// ---- the first shape -----------------------------------------------------------------------

// The tube of `ring_count` rings (at least 2) of `points_per_ring` points around the bone of
// `triangle_positions`, its lines on `layer`: the converter's layout (end rings
// END_RING_INSET_FRACTION_OF_LENGTH in from the tips, the rest evenly between, Catmull-Rom lines
// along the bone, the same smooth knots, side patches and two cap patches), with every ring
// point on the bone's own slice outline (outline_point_in_direction).
export function tube_patches_of_bone_mesh(triangle_positions: V3[], ring_count: number, points_per_ring: PointsPerRing, layer: Layer): BoneShapePatches {
  if (ring_count < 2) throw new Error(`tube_patches_of_bone_mesh: ring_count ${ring_count} is below 2`);
  const ring_directions = RING_DIRECTIONS_BY_POINTS_PER_RING[points_per_ring];
  const point_indices = ring_directions.map((_, k) => k);
  const frame = bone_frame_of_triangle_positions(triangle_positions);
  const triangle_corners = triangle_positions.map((position) => bone_frame_point(frame, position));
  const range = along_range(triangle_corners);
  const inset = END_RING_INSET_FRACTION_OF_LENGTH * range.length;
  const ring_spacing = (range.length - 2 * inset) / (ring_count - 1);
  const same_point_distance = SAME_RING_POINT_FRACTION_OF_LENGTH * range.length;

  const slices: BoneSlice[] = [];
  // ring_points[ring][k]: the outline point of the ring in ring direction k.
  const ring_points: V2[][] = [];
  for (let ring = 0; ring < ring_count; ring++) {
    // The ring spacing line of convert_reference_bone_meshes_to_patches.
    const along = range.minimum + inset + ring * ring_spacing;
    const slice = slice_of_bone(triangle_corners, along);
    const points = ring_directions.map((direction, k) => {
      const outline = outline_point_in_direction(slice, direction);
      if (!outline.has_ray_hit) console.log(`tube_patches_of_bone_mesh: ring ${ring} at ${along.toFixed(2)} mm along the axis: the ray in direction ${k} crosses no outline; it takes the outline point outermost in that direction`);
      return outline.point;
    });
    for (let k = 0; k < points_per_ring; k++) {
      const next = points[(k + 1) % points_per_ring];
      if (Math.hypot(next.x - points[k].x, next.y - points[k].y) <= same_point_distance) console.log(`tube_patches_of_bone_mesh: ring ${ring} at ${along.toFixed(2)} mm along the axis: points ${k} and ${(k + 1) % points_per_ring} are one point`);
    }
    slices.push(slice);
    ring_points.push(points);
  }

  const tube = empty_document();
  const position_of = (ring: number, k: number): V3 => world_point(frame, slices[ring].along, ring_points[ring][k].x, ring_points[ring][k].y);
  const ring_vertices: VertexId[][] = ring_points.map((points, ring) => points.map((_, k) => add_vertex(tube, position_of(ring, k), SKULL_BONE_ID)));

  // ring_lines[ring][k]: from point k to point k + 1 of the ring.
  const ring_lines: StrokeId[][] = ring_points.map((points, ring) => point_indices.map((k) => {
    const next = (k + 1) % points_per_ring;
    const handles = ring_line_handles(slices[ring], ring_directions[k], ring_directions[next], points[k], points[next]);
    const { d0, d3 } = ring_line_offsets(frame, slices[ring].along, points[k], points[next], handles);
    return add_stroke(tube, ring_vertices[ring][k], ring_vertices[ring][next], d0, d3, layer);
  }));

  // lengthwise_lines[ring][k]: from point k of `ring` to point k of ring + 1, with the
  // converter's Catmull-Rom tangents.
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
      return add_stroke(tube, ring_vertices[ring][k], ring_vertices[ring + 1][k], d0, d3, layer);
    }));
  }

  for (let ring = 1; ring < ring_count - 1; ring++) {
    for (let k = 0; k < points_per_ring; k++) {
      const vertex = ring_vertices[ring][k];
      tube.smooth_knots.push({ vertex, stroke_a: ring_lines[ring][(k + points_per_ring - 1) % points_per_ring], stroke_b: ring_lines[ring][k] });
      tube.smooth_knots.push({ vertex, stroke_a: lengthwise_lines[ring - 1][k], stroke_b: lengthwise_lines[ring][k] });
    }
  }
  const cap_corners = cap_corner_indices(points_per_ring);
  for (const ring of [0, ring_count - 1]) {
    for (let k = 0; k < points_per_ring; k++) {
      if (cap_corners.includes(k)) continue;
      tube.smooth_knots.push({ vertex: ring_vertices[ring][k], stroke_a: ring_lines[ring][(k + points_per_ring - 1) % points_per_ring], stroke_b: ring_lines[ring][k] });
    }
  }

  for (let ring = 0; ring < ring_count - 1; ring++) {
    for (let k = 0; k < points_per_ring; k++) {
      const next = (k + 1) % points_per_ring;
      add_patch(tube, [ring_lines[ring][k], lengthwise_lines[ring][next], ring_lines[ring + 1][k], lengthwise_lines[ring][k]]);
    }
  }
  add_patch(tube, [...ring_lines[0]]);
  add_patch(tube, [...ring_lines[ring_count - 1]]);
  return shape_of_document(tube);
}

// ---- ring cuts -----------------------------------------------------------------------------

// The positions along the axis of a line's four control points; the line's position along the
// axis at t is the cubic of these four (the frame is affine).
type LineAlongs = { stroke: Stroke; control_point_alongs: number[] };

function line_alongs_of_document(scratch: TabletDocument, frame: BoneFrame): LineAlongs[] {
  return scratch.strokes.map((stroke) => {
    const { p0, p1, p2, p3 } = stroke_control_points(stroke, scratch);
    return { stroke, control_point_alongs: [p0, p1, p2, p3].map((point) => bone_frame_point(frame, point).along) };
  });
}

function cubic_value(values: number[], t: number): number {
  const s = 1 - t;
  return s * s * s * values[0] + 3 * s * s * t * values[1] + 3 * s * t * t * values[2] + t * t * t * values[3];
}

// Every t in (0, 1) where the line goes from one side of the plane at `along` to the other
// (a point on the plane counts as above it, as in slice_of_bone).
function crossing_parameters(control_point_alongs: number[], along: number): number[] {
  const parameters: number[] = [];
  let previous_t = 0;
  let previous_is_above = cubic_value(control_point_alongs, 0) >= along;
  for (let step = 1; step <= CROSSING_SAMPLES_PER_LINE; step++) {
    const t = step / CROSSING_SAMPLES_PER_LINE;
    const is_above = cubic_value(control_point_alongs, t) >= along;
    if (is_above !== previous_is_above) {
      let low = previous_t;
      let high = t;
      for (let halving = 0; halving < CROSSING_BISECTION_STEPS; halving++) {
        const middle = (low + high) / 2;
        if ((cubic_value(control_point_alongs, middle) >= along) === previous_is_above) low = middle;
        else high = middle;
      }
      parameters.push((low + high) / 2);
    }
    previous_t = t;
    previous_is_above = is_above;
  }
  return parameters;
}

// What a ring cut at `along` does to the shape: the t where it crosses each line it crosses,
// and the patches it crosses, each with its four lines turned so the two crossed ones are
// lines 1 and 3. `problem` says why the cut cannot be made (null when it can).
type CrossedPatch = { patch: Patch; turned_strokes: StrokeId[] };
type RingCutPlan = { crossing_t_by_stroke: Map<StrokeId, number>; crossed_patches: CrossedPatch[]; problem: string | null };

function shares_a_vertex(first: Stroke, second: Stroke): boolean {
  return first.p0_vertex === second.p0_vertex || first.p0_vertex === second.p3_vertex || first.p3_vertex === second.p0_vertex || first.p3_vertex === second.p3_vertex;
}

function ring_cut_plan(scratch: TabletDocument, line_alongs: LineAlongs[], along: number, minimum_gap: number): RingCutPlan {
  const crossing_t_by_stroke = new Map<StrokeId, number>();
  const crossed_patches: CrossedPatch[] = [];
  const plan_with_problem = (problem: string): RingCutPlan => ({ crossing_t_by_stroke, crossed_patches, problem });
  for (const line of line_alongs) {
    const parameters = crossing_parameters(line.control_point_alongs, along);
    if (parameters.length === 0) continue;
    if (parameters.length > 1) return plan_with_problem(`the plane crosses line ${line.stroke.id} ${parameters.length} times`);
    const start_gap = Math.abs(line.control_point_alongs[0] - along);
    const end_gap = Math.abs(line.control_point_alongs[3] - along);
    if (Math.min(start_gap, end_gap) < minimum_gap) return plan_with_problem(`the plane is ${Math.min(start_gap, end_gap).toFixed(2)} mm from an end of line ${line.stroke.id}, below ${minimum_gap.toFixed(2)} mm`);
    if (scratch.vertex_pins.some((pin) => pin.host_stroke === line.stroke.id)) return plan_with_problem(`line ${line.stroke.id} carries pinned points`);
    crossing_t_by_stroke.set(line.stroke.id, parameters[0]);
  }
  if (crossing_t_by_stroke.size === 0) return plan_with_problem("the plane crosses no line");
  const stroke_of = new Map(scratch.strokes.map((stroke) => [stroke.id, stroke]));
  for (const patch of scratch.patches) {
    const crossed_indices = patch.strokes.map((stroke_id, index) => (crossing_t_by_stroke.has(stroke_id) ? index : -1)).filter((index) => index >= 0);
    if (crossed_indices.length === 0) continue;
    if (patch.strokes.length !== 4 || crossed_indices.length !== 2 || crossed_indices[1] - crossed_indices[0] !== 2) {
      return plan_with_problem(`the plane crosses patch ${patch.id} on ${crossed_indices.length} of its ${patch.strokes.length} lines, not on two opposite lines of four`);
    }
    // Turned so the crossed lines are 1 and 3.
    const turned_strokes = crossed_indices[0] === 1 ? [...patch.strokes] : [patch.strokes[1], patch.strokes[2], patch.strokes[3], patch.strokes[0]];
    for (let side = 0; side < 4; side++) {
      if (!shares_a_vertex(stroke_of.get(turned_strokes[side])!, stroke_of.get(turned_strokes[(side + 1) % 4])!)) return plan_with_problem(`patch ${patch.id}'s lines are not in loop order`);
    }
    crossed_patches.push({ patch, turned_strokes });
  }
  if (crossed_patches.length === 0) return plan_with_problem("the plane crosses no patch");
  return { crossing_t_by_stroke, crossed_patches, problem: null };
}

// One split line: its two halves (the original id keeps the half from its start), the new
// point, and the direction of the ray from the slice middle that put it there.
type SplitLine = { original_start_vertex: VertexId; first_half: StrokeId; second_half: StrokeId; new_vertex: VertexId; new_point: V2; direction: V2 };

// The point of `stroke` at `t` (de Casteljau, as document.ts split_stroke).
function line_point_at(scratch: TabletDocument, stroke: Stroke, t: number): V3 {
  const { p0, p1, p2, p3 } = stroke_control_points(stroke, scratch);
  const p01 = v3_lerp(p0, p1, t);
  const p12 = v3_lerp(p1, p2, t);
  const p23 = v3_lerp(p2, p3, t);
  return v3_lerp(v3_lerp(p01, p12, t), v3_lerp(p12, p23, t), t);
}

// De Casteljau of a scalar profile at `t` (a copy of document.ts split_stroke_widths, which
// is private): the two halves keep the profile the whole line had.
function split_profile(values: StrokeWidths, t: number): { left: StrokeWidths; right: StrokeWidths } {
  const lerp = (a: number, b: number): number => a + (b - a) * t;
  const r01 = lerp(values[0], values[1]);
  const r12 = lerp(values[1], values[2]);
  const r23 = lerp(values[2], values[3]);
  const r012 = lerp(r01, r12);
  const r123 = lerp(r12, r23);
  const knot = lerp(r012, r123);
  return { left: [values[0], r01, r012, knot], right: [knot, r123, r23, values[3]] };
}

// Splits `stroke` at `t` (de Casteljau, as document.ts split_stroke) and moves the new point
// onto the bone's outline in the plane: the farthest crossing of the outline by the ray from
// the slice middle in the direction of the crossing seen from `ray_direction_centre` (the
// mean of the cut's crossings, in the plane's (a, b)). Each half keeps its outer control
// points, and its inner one moves with the point, so the two halves stay on one tangent
// there. The second half carries what split_stroke gives it besides its ends and handles:
// the width and fade profiles (the new point gets the line's width and fade at the cut, each
// half the middle numbers of its half of the profile), and the flags midline, on_surface,
// is_inhibited, is_hidden, is_one_sided, has_one_handle, converted_from_reference_bone,
// is_set_to_no_bone, drawn_whole_facing_within_turns and line_color. Like split_stroke, closes_onto_stroke
// naming the line (and its own) is dropped. Pins are not handled: ring_cut_plan refuses a
// line that hosts pins.
function split_line_onto_bone(scratch: TabletDocument, stroke: Stroke, t: number, frame: BoneFrame, slice: BoneSlice, ray_direction_centre: V2): SplitLine {
  for (const other of scratch.strokes) {
    if (other.id === stroke.id || other.closes_onto_stroke === stroke.id) delete other.closes_onto_stroke;
  }
  // Read before anything changes, as split_stroke does; the profile is cut at the length
  // fraction of the crossing on the line as it was (the new point then moves onto the bone).
  const cut_length_fraction = stroke_length_fraction_at(stroke, scratch, t);
  const width_halves = split_profile(stroke_width_profile(scratch, stroke), cut_length_fraction);
  const fade_halves = split_profile(stroke_fade_profile(scratch, stroke), cut_length_fraction);
  const { p0, p1, p2, p3 } = stroke_control_points(stroke, scratch);
  const p01 = v3_lerp(p0, p1, t);
  const p12 = v3_lerp(p1, p2, t);
  const p23 = v3_lerp(p2, p3, t);
  const p012 = v3_lerp(p01, p12, t);
  const p123 = v3_lerp(p12, p23, t);
  const crossing = v3_lerp(p012, p123, t);
  const crossing_in_plane = bone_frame_point(frame, crossing);
  const away_from_centre = { x: crossing_in_plane.a - ray_direction_centre.x, y: crossing_in_plane.b - ray_direction_centre.y };
  if (Math.hypot(away_from_centre.x, away_from_centre.y) === 0) throw new Error(`bone_shape_patches_with_cut: line ${stroke.id} crosses the plane at the mean of the cut's crossings`);
  const direction = unit_2d(away_from_centre);
  const outline = outline_point_in_direction(slice, direction);
  if (!outline.has_ray_hit) console.log(`bone_shape_patches_with_cut: at ${slice.along.toFixed(2)} mm along the axis the ray through line ${stroke.id} crosses no outline; its new point is the outline point outermost in that direction`);
  const new_position = world_point(frame, slice.along, outline.point.x, outline.point.y);
  const moved_by = v3_sub(new_position, crossing);
  const new_vertex = add_vertex(scratch, new_position, SKULL_BONE_ID);
  const original_start_vertex = stroke.p0_vertex;
  const far_vertex = stroke.p3_vertex;
  const first_half_offsets = handle_offsets(p0, p01, v3_add(p012, moved_by), new_position);
  const second_half_offsets = handle_offsets(new_position, v3_add(p123, moved_by), p23, p3);
  stroke.p3_vertex = new_vertex;
  stroke.d0 = first_half_offsets.d0;
  stroke.d3 = first_half_offsets.d3;
  const second_half = add_stroke(scratch, new_vertex, far_vertex, second_half_offsets.d0, second_half_offsets.d3, stroke.layer);
  const second = scratch.strokes.find((candidate) => candidate.id === second_half)!;
  // What split_stroke carries over, in its order.
  if (stroke.has_one_handle === true) {
    // Both halves of a one-handle line are one-handle lines (d0 equal to d3).
    second.has_one_handle = true;
    average_stroke_handle_offsets(stroke);
    average_stroke_handle_offsets(second);
  }
  if (stroke.midline === true) second.midline = true;
  if (stroke.on_surface === true) second.on_surface = true;
  // The new point gets the width and fade the line had at the cut, each half the middle
  // numbers of its half of the profile (set the point's numbers first: the middles are
  // stored relative to the ends).
  set_vertex_junction_value(scratch, new_vertex, "width", width_halves.left[3]);
  set_vertex_junction_value(scratch, new_vertex, "fade", fade_halves.left[3]);
  store_stroke_middle_values(scratch, stroke, "fade", fade_halves.left[1], fade_halves.left[2]);
  store_stroke_middle_values(scratch, second, "fade", fade_halves.right[1], fade_halves.right[2]);
  if (stroke.is_inhibited === true) {
    // As split_stroke: both halves inhibited, so their middle widths are 0.
    second.is_inhibited = true;
  } else {
    store_stroke_middle_values(scratch, stroke, "width", width_halves.left[1], width_halves.left[2]);
    store_stroke_middle_values(scratch, second, "width", width_halves.right[1], width_halves.right[2]);
  }
  if (stroke.is_hidden === true) second.is_hidden = true;
  if (stroke.is_one_sided === true) second.is_one_sided = true;
  if (stroke.converted_from_reference_bone !== undefined) second.converted_from_reference_bone = stroke.converted_from_reference_bone;
  if (stroke.is_set_to_no_bone === true) second.is_set_to_no_bone = true;
  if (stroke.drawn_whole_facing_within_turns !== undefined) second.drawn_whole_facing_within_turns = stroke.drawn_whole_facing_within_turns;
  if (stroke.line_color !== undefined) second.line_color = { ...stroke.line_color };
  // A knot at the far end now names the second half.
  for (const knot of scratch.smooth_knots) {
    if (knot.vertex !== far_vertex) continue;
    if (knot.stroke_a === stroke.id) knot.stroke_a = second_half;
    if (knot.stroke_b === stroke.id) knot.stroke_b = second_half;
  }
  scratch.smooth_knots.push({ vertex: new_vertex, stroke_a: stroke.id, stroke_b: second_half });
  return { original_start_vertex, first_half: stroke.id, second_half, new_vertex, new_point: outline.point, direction };
}

// A new ring line, with the direction it runs in at each end.
type NewRingLine = { stroke: StrokeId; start_vertex: VertexId; end_vertex: VertexId; start_tangent: V2; end_tangent: V2 };

// The patches after the ring cut `cut` of the bone of `triangle_positions`; `shape` is not
// changed. Throws when the cut cannot be made (ring_cut_plan's problem): the plane crosses no
// patch, crosses a line twice or within RING_CUT_MIN_GAP_FRACTION_OF_LENGTH of the bone's
// length from one of its ends, crosses a line carrying pinned points, or crosses a patch other
// than on two opposite lines of four.
export function bone_shape_patches_with_cut(shape: BoneShapePatches, cut: BoneShapeCut, triangle_positions: V3[]): BoneShapePatches {
  const frame = bone_frame_of_triangle_positions(triangle_positions);
  const triangle_corners = triangle_positions.map((position) => bone_frame_point(frame, position));
  const range = along_range(triangle_corners);
  const along = bone_frame_point(frame, cut.through_point).along;
  const scratch = scratch_document_of_shape(shape);
  const plan = ring_cut_plan(scratch, line_alongs_of_document(scratch, frame), along, RING_CUT_MIN_GAP_FRACTION_OF_LENGTH * range.length);
  if (plan.problem !== null) throw new Error(`bone_shape_patches_with_cut: no ring at ${along.toFixed(2)} mm along the axis: ${plan.problem}`);
  const slice = slice_of_bone(triangle_corners, along);

  // The rays' directions are taken from the mean of all the crossings (read before any line is
  // split), so they go round in ring order even when the slice middle is outside the ring.
  let crossing_sum = { x: 0, y: 0 };
  for (const [stroke_id, t] of plan.crossing_t_by_stroke) {
    const stroke = scratch.strokes.find((candidate) => candidate.id === stroke_id)!;
    const crossing_in_plane = bone_frame_point(frame, line_point_at(scratch, stroke, t));
    crossing_sum = { x: crossing_sum.x + crossing_in_plane.a, y: crossing_sum.y + crossing_in_plane.b };
  }
  const ray_direction_centre = scaled_2d(crossing_sum, 1 / plan.crossing_t_by_stroke.size);

  const split_by_stroke = new Map<StrokeId, SplitLine>();
  for (const [stroke_id, t] of plan.crossing_t_by_stroke) {
    const stroke = scratch.strokes.find((candidate) => candidate.id === stroke_id)!;
    split_by_stroke.set(stroke_id, split_line_onto_bone(scratch, stroke, t, frame, slice, ray_direction_centre));
  }

  const new_ring_lines: NewRingLine[] = [];
  for (const crossed of plan.crossed_patches) {
    const [first_side, crossed_a, , crossed_b] = crossed.turned_strokes;
    const split_a = split_by_stroke.get(crossed_a)!;
    const split_b = split_by_stroke.get(crossed_b)!;
    const handles = ring_line_handles(slice, split_a.direction, split_b.direction, split_a.new_point, split_b.new_point);
    const { d0, d3 } = ring_line_offsets(frame, along, split_a.new_point, split_b.new_point, handles);
    const layer = scratch.strokes.find((stroke) => stroke.id === crossed_a)!.layer;
    const ring_line = add_stroke(scratch, split_a.new_vertex, split_b.new_vertex, d0, d3, layer);
    new_ring_lines.push({ stroke: ring_line, start_vertex: split_a.new_vertex, end_vertex: split_b.new_vertex, start_tangent: handles.start_tangent, end_tangent: handles.end_tangent });
    // The half of each crossed line on the side of the patch's line 0.
    const first_side_stroke = scratch.strokes.find((stroke) => stroke.id === first_side)!;
    const touches_first_side = (vertex: VertexId): boolean => first_side_stroke.p0_vertex === vertex || first_side_stroke.p3_vertex === vertex;
    const near_half_a = touches_first_side(split_a.original_start_vertex) ? split_a.first_half : split_a.second_half;
    const far_half_a = near_half_a === split_a.first_half ? split_a.second_half : split_a.first_half;
    const near_half_b = touches_first_side(split_b.original_start_vertex) ? split_b.first_half : split_b.second_half;
    const far_half_b = near_half_b === split_b.first_half ? split_b.second_half : split_b.first_half;
    const third_side = crossed.turned_strokes[2];
    crossed.patch.strokes = [first_side, near_half_a, ring_line, near_half_b];
    const other_patch_id: PatchId = add_patch(scratch, [ring_line, far_half_a, third_side, far_half_b]);
    const other_patch = scratch.patches.find((patch) => patch.id === other_patch_id)!;
    // The other half keeps what the patch carried besides its lines (its fill colour, ...).
    Object.assign(other_patch, { ...structuredClone(crossed.patch), id: other_patch_id, strokes: other_patch.strokes });
  }

  // A smooth knot between the two new ring lines at each new point, when they run on through
  // it (each line's direction there is across the point's ray, so they are on one tangent).
  for (const split of split_by_stroke.values()) {
    const ring_lines_here = new_ring_lines.filter((line) => line.start_vertex === split.new_vertex || line.end_vertex === split.new_vertex);
    if (ring_lines_here.length !== 2) continue;
    const [arriving, leaving] = ring_lines_here;
    const arriving_direction = arriving.end_vertex === split.new_vertex ? arriving.end_tangent : scaled_2d(arriving.start_tangent, -1);
    const leaving_direction = leaving.start_vertex === split.new_vertex ? leaving.start_tangent : scaled_2d(leaving.end_tangent, -1);
    if (arriving_direction.x * leaving_direction.x + arriving_direction.y * leaving_direction.y <= 0) {
      console.log(`bone_shape_patches_with_cut: at ${along.toFixed(2)} mm along the axis the two new ring lines at point ${split.new_vertex} turn back on each other; no smooth knot there`);
      continue;
    }
    scratch.smooth_knots.push({ vertex: split.new_vertex, stroke_a: arriving.stroke, stroke_b: leaving.stroke });
  }
  return shape_of_document(scratch);
}

// The ring cut the program would make next: through the bone point (vertex or triangle
// centroid, as distances_between_bone_mesh_and_patches measures) furthest from the patches
// whose plane bone_shape_patches_with_cut can cut. Points further than the chosen one whose
// plane cannot be cut are passed over, and logged with the furthest one's reason. Null when no
// bone point's plane can be cut, or when every point is on the patches (distance 0).
export function next_cut_of_bone_shape_patches(shape: BoneShapePatches, triangle_positions: V3[]): BoneShapeCut | null {
  const frame = bone_frame_of_triangle_positions(triangle_positions);
  const range = along_range(triangle_positions.map((position) => bone_frame_point(frame, position)));
  const minimum_gap = RING_CUT_MIN_GAP_FRACTION_OF_LENGTH * range.length;
  const patch_triangles = bounded_triangles(patch_surface_of_shape(shape).triangle_corners);
  const points = bone_mesh_points(triangle_positions);
  const distances = points.map((point) => distance_to_bounded_triangles(point, patch_triangles));
  const furthest_first = points.map((_, index) => index).sort((first, second) => distances[second] - distances[first]);
  const scratch = scratch_document_of_shape(shape);
  const line_alongs = line_alongs_of_document(scratch, frame);
  let first_problem: string | null = null;
  for (let rank = 0; rank < furthest_first.length; rank++) {
    const index = furthest_first[rank];
    if (!(distances[index] > 0)) break;
    const along = bone_frame_point(frame, points[index]).along;
    const plan = ring_cut_plan(scratch, line_alongs, along, minimum_gap);
    if (plan.problem === null) {
      if (rank > 0) console.log(`next_cut_of_bone_shape_patches: passed over the ${rank} bone points further from the patches; the furthest, ${distances[furthest_first[0]].toFixed(2)} mm away at ${(bone_frame_point(frame, points[furthest_first[0]]).along - range.minimum).toFixed(2)} mm along the axis: ${first_problem}`);
      return { kind: "ring", through_point: points[index], distance_mm: distances[index] };
    }
    if (first_problem === null) first_problem = plan.problem;
  }
  console.log(`next_cut_of_bone_shape_patches: no bone point's plane can be cut; the furthest point's reason: ${first_problem}`);
  return null;
}
