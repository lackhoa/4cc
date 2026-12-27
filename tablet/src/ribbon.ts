// Stroke tessellation, matching the desktop renderer (draw_bezier_inner in
// game/framework_draw.cpp): each sample is offset perpendicular to the curve
// tangent IN CAMERA SPACE (billboard), so a stroke never vanishes edge-on.
// Radius is world-space (thins with distance): half of the stroke's width profile, a full
// width in meters (document.ts stroke_width_profile, edited in the sketchpad's style panel;
// nothing stored = DEFAULT_STROKE_WIDTHS, a plain constant-width line), read by length
// fraction along the drawn line, not by the curve parameter. Mesh depends on
// the camera — rebuild it whenever the camera moves.

import { OrbitCamera, camera_basis, camera_eye } from "./camera";
import {
  DEFAULT_STROKE_WIDTHS, Stroke, StrokeControlPoints, StrokeWidths, TabletDocument,
  bezier_point, mirrored_across_midline, stroke_control_points, stroke_control_points_of_side, stroke_width_at, stroke_width_influence_at,
} from "./document";
import { DEFAULT_LINE_HALF_WIDTH, LINE_DEPTH_STEEPEST_PUSHED_TILT_DEGREES, OUTLINE_LINE_DEPTH_PULL } from "./line_depth";
import { V3, v3_lerp } from "./math";
import { line_samples_if_not_cubic, turned_line_tangents } from "./patch";
import { BACKGROUND_COLOR, CARD_RIBBON_BORDER_SLOTS, CARD_RIBBON_FLOATS_PER_VERTEX } from "./render";
import { Rgb, VertexSink, push_vertex_components } from "./vertex_sink";

// Straight pieces a planar stroke's ribbon is drawn with. A line that bounds a curved patch
// cuts under it between its points; at 3 times COONS_GRID (patch.ts) the cut is no deeper than
// the patch's own grid allows.
const RIBBON_SAMPLES = 24;
// Straight pieces of the polyline drawn_stroke_points returns for a planar stroke.
const DRAWN_STROKE_POINT_SAMPLES = 24;
const ROUND_CAP_SEGMENTS = 12; // triangles in the disc at each capped ribbon end

// Which ends of a ribbon get a round cap. A drawn stroke caps both; a contour chain
// caps only the start of its first cubic and the end of its last.
export type RibbonEndCaps = { at_start: boolean; at_end: boolean };
export const BOTH_ENDS_CAPPED: RibbonEndCaps = { at_start: true, at_end: true };

export type { Rgb };

// Mixes `color` into a ribbon along its length, by how strongly width number `width_index`
// acts there (stroke_width_influence_at at the sample's taper t): full `color` where that
// number sets the width alone, none where it has no effect. The sketchpad's width drag
// shows with it which part of the line the grabbed number changes.
export type RibbonTint = { color: Rgb; width_index: number };

// Where the time of building ribbons goes, in milliseconds summed since the page loaded;
// the sketchpad reads how much each grew over its loop over strokes (debug_frame_timings,
// `strokes.ribbon.*`). `points`: a stroke's control points on its side (bones, mirror),
// or an on-surface stroke's samples; `samples`: centers, widths, colors, outline pull and
// offsets of each sample; `triangles`: the band and the caps pushed into the sink.
// Stamped per ribbon, never per sample, so it is cheap enough to leave in. `samples` and
// `triangles` also grow for contour ribbons (append_polyline_ribbon is shared).
export const ribbon_milliseconds = { points: 0, samples: 0, triangles: 0 };

// Appends interleaved [x,y,z, r,g,b] triangle vertices to out.
// An on-surface stroke (plan-hairline-drawn-on-surface Q4) draws its projected
// samples, tangents by finite differences between them.
// `widths` is the width profile it is drawn with (the stroke's stroke_width_profile, or one
// the caller changed). `fades` (the stroke's stroke_fade_profile, or null
// for a flat color) mixes the color toward the paper along the line, and `tint` (or null) is mixed in on top. With `is_mirrored_side` the ribbon is
// the stroke's mirror image across the midline (x negated), built for the same camera; a
// stroke on a turned bone is mirrored from the mirrored side's own turn
// (stroke_control_points_of_side), so both eyes look the same way.
// `outline_pull_borders`: the pieces of drawn patch sides along the stroke on this side
// (boundary_contour.ts outline_pull_borders_of_stroke), which pull the ribbon nearer the
// camera where it lies on their outline; null or empty draws it without that pull.
// Without `has_depth_pull` the ribbon gets neither the wide-line pull nor the outline pull:
// every vertex at its own depth on the line (the eyeball lines' real depth, render.ts).
// TOUR pen-stroke-to-ribbon/one-ribbon-per-stroke
export function append_stroke_ribbon(
  stroke: Stroke, tablet_document: TabletDocument, camera: OrbitCamera, color: Rgb, widths: StrokeWidths,
  fades: StrokeWidths | null, tint: RibbonTint | null, is_mirrored_side: boolean, out: VertexSink,
  outline_pull_borders: OutlinePullBorder[] | null = null, has_depth_pull: boolean = true,
): void {
  const points_started_ms = performance.now();
  const line_samples = line_samples_if_not_cubic(stroke, tablet_document);
  if (line_samples !== null) {
    let centers = line_samples;
    if (is_mirrored_side) centers = centers.map(mirrored_across_midline);
    ribbon_milliseconds.points += performance.now() - points_started_ms;
    // On-surface sample i is at t = i / (count - 1) (drawn_stroke_points).
    let outline_pull = NO_OUTLINE_PULL;
    if (outline_pull_borders !== null && outline_pull_borders.length > 0) {
      outline_pull = { kind: "along_borders", borders: outline_pull_borders, sample_t: evenly_spaced_sample_t(0, 1, centers.length) };
    }
    append_sampled_ribbon(centers, widths, camera, color, out, fades, BOTH_ENDS_CAPPED, tint, WHOLE_TAPER_WINDOW, outline_pull, has_depth_pull);
    return;
  }
  // The mirrored side's own points (its bones turned the other way), then mirrored.
  let points = stroke_control_points_of_side(stroke, tablet_document, is_mirrored_side);
  if (is_mirrored_side) {
    points = {
      p0: mirrored_across_midline(points.p0), p1: mirrored_across_midline(points.p1),
      p2: mirrored_across_midline(points.p2), p3: mirrored_across_midline(points.p3),
    };
  }
  ribbon_milliseconds.points += performance.now() - points_started_ms;
  let outline_pull = NO_OUTLINE_PULL;
  if (outline_pull_borders !== null && outline_pull_borders.length > 0) {
    outline_pull = { kind: "along_borders", borders: outline_pull_borders, sample_t: evenly_spaced_sample_t(0, 1, RIBBON_SAMPLES + 1) };
  }
  append_bezier_ribbon(points, widths, { start: 0, end: 1 }, camera, color, out, fades, BOTH_ENDS_CAPPED, tint, outline_pull, has_depth_pull);
}

// What a ribbon needs of its camera: the screen plane (right, up) its band lies in, and the
// view rays (forward, eye, is_orthographic) its wide parts are pulled along, and the pixel
// limit of its width (OrbitCamera line_half_width_limit_per_depth, null = none).
type CameraBasis = { right: V3; up: V3; forward: V3; eye: V3; is_orthographic: boolean; line_half_width_limit_per_depth: number | null };

function ribbon_camera_basis(camera: OrbitCamera): CameraBasis {
  const { right, up, forward } = camera_basis(camera);
  return {
    right, up, forward, eye: camera_eye(camera), is_orthographic: camera.is_orthographic === true,
    line_half_width_limit_per_depth: camera.line_half_width_limit_per_depth ?? null,
  };
}

// `half_width` at the line point (x, y, z), cut to the camera's pixel limit there. A point
// behind the eye, which is not seen, gets 0.
function half_width_within_pixel_limit(half_width: number, x: number, y: number, z: number, basis: CameraBasis): number {
  if (basis.line_half_width_limit_per_depth === null) return half_width;
  const { forward, eye } = basis;
  const view_depth = (x - eye.x) * forward.x + (y - eye.y) * forward.y + (z - eye.z) * forward.z;
  const largest_half_width = basis.line_half_width_limit_per_depth * Math.max(0, view_depth);
  return Math.min(half_width, largest_half_width);
}

// The steepest tilt the patch fills' own push covers (line_depth.ts), and its tangent: how far
// a patch at that tilt rises in front of a band's edge per unit of half-width.
const STEEPEST_PUSHED_TILT_RADIANS = (LINE_DEPTH_STEEPEST_PUSHED_TILT_DEGREES * Math.PI) / 180;
const COSINE_OF_STEEPEST_PUSHED_TILT = Math.cos(STEEPEST_PUSHED_TILT_RADIANS);
const TANGENT_OF_STEEPEST_PUSHED_TILT = Math.tan(STEEPEST_PUSHED_TILT_RADIANS);

// The wide-line pull (line_depth.ts): a wider line's edge reaches further up a tilted surface
// than the patch fills' push covers, so the part of a ribbon wider than
// DEFAULT_LINE_HALF_WIDTH is drawn nearer the camera by
// (half-width - DEFAULT_LINE_HALF_WIDTH) * TANGENT_OF_STEEPEST_PUSHED_TILT, each vertex moved
// along its own view ray, so nothing moves on screen. A line of the default width or
// thinner is not moved.
function wide_line_depth_pull(half_width: number): number {
  return Math.max(0, half_width - DEFAULT_LINE_HALF_WIDTH) * TANGENT_OF_STEEPEST_PUSHED_TILT;
}

// Pushes the vertex at (x, y, z) moved `depth_pull` world units of view depth toward the
// camera along its view ray: against the forward for an orthographic camera, toward the eye
// for a perspective one.
function push_vertex_pulled_toward_camera(out: VertexSink, x: number, y: number, z: number, depth_pull: number, color: Rgb, basis: CameraBasis): void {
  if (depth_pull === 0) {
    push_vertex_components(out, x, y, z, color);
    return;
  }
  const { forward, eye } = basis;
  if (basis.is_orthographic) {
    push_vertex_components(out, x - forward.x * depth_pull, y - forward.y * depth_pull, z - forward.z * depth_pull, color);
    return;
  }
  const from_eye_x = x - eye.x, from_eye_y = y - eye.y, from_eye_z = z - eye.z;
  const view_depth = from_eye_x * forward.x + from_eye_y * forward.y + from_eye_z * forward.z;
  const kept = 1 - depth_pull / view_depth;
  push_vertex_components(out, eye.x + from_eye_x * kept, eye.y + from_eye_y * kept, eye.z + from_eye_z * kept, color);
}

// The outline pull (plan-line-not-hidden-by-own-patch). Where a line lies on the outline of a
// patch it bounds, the patch bulges toward the camera just inside the outline, further than
// the patch's own push covers, and hides the inner part of the band. There the ribbon is
// drawn nearer the camera, on top of the wide-line pull and along the same view rays, by
//   half-width * (tan(tilt) - TANGENT_OF_STEEPEST_PUSHED_TILT),
// tilt the angle between the patch's normal at that place and the view ray, and never by
// more than OUTLINE_LINE_DEPTH_PULL * sqrt(half-width / DEFAULT_LINE_HALF_WIDTH): a
// default line at most OUTLINE_LINE_DEPTH_PULL, a wider one more, as the bulge in front of
// the band's edge grows with the square root of the width. Up to the steepest pushed tilt
// the patch's own push keeps the band clear: no pull.
// The fills are two-sided and a patch's normal points to either side, so "the patch faces
// away" is read from where the patch goes: it counts only where it rises toward the camera
// from the line (the grid corner next in from the border is nearer the eye). A patch that
// runs away from the camera there lies behind the band and does not hide it.
// The tangent of the tilt is computed from a cosine no smaller than this, so a patch seen
// exactly edge-on gives a large finite pull that the largest pull then holds, never Infinity.
const SMALLEST_OUTLINE_TILT_COSINE = 1e-6;

// The most a band of `half_width` is pulled on an outline: all of it, for a contour chain.
function outline_line_largest_depth_pull(half_width: number): number {
  return OUTLINE_LINE_DEPTH_PULL * Math.sqrt(half_width / DEFAULT_LINE_HALF_WIDTH);
}

// The outline pull of a band of `half_width` (0 or more) on a patch tilted from the view ray
// by the angle whose cosine is `tilt_cosine` (0 to 1).
function outline_line_depth_pull(half_width: number, tilt_cosine: number): number {
  if (tilt_cosine >= COSINE_OF_STEEPEST_PUSHED_TILT) return 0;
  const cosine = Math.max(tilt_cosine, SMALLEST_OUTLINE_TILT_COSINE);
  const tilt_tangent = Math.sqrt(1 - cosine * cosine) / cosine;
  const pull = half_width * (tilt_tangent - TANGENT_OF_STEEPEST_PUSHED_TILT);
  return Math.min(pull, outline_line_largest_depth_pull(half_width));
}

// One piece of a patch side along a stroke, as the outline pull reads it (built by
// boundary_contour.ts outline_pull_borders_of): knot k at stroke parameter knot_t[k]
// (monotone in k, rising or falling), and there, x, y, z at 3k, the patch's unit normal and
// the unit direction from the border into the patch. On the mirrored side, the mirrored
// patch's. t_low and t_high are the smaller and the larger end of knot_t.
export type OutlinePullBorder = {
  t_low: number;
  t_high: number;
  knot_t: Float64Array;
  knot_normals: Float64Array;
  knot_inward_directions: Float64Array;
};

// How a ribbon's samples are pulled nearer the camera where they lie on an outline:
// - none: not at all;
// - along_borders: sample i, at stroke parameter sample_t[i], by the pieces of patch sides
//   along the stroke there (outline_pull_along_borders);
// - full: every sample by the largest pull for its width (a contour chain inside a patch,
//   which lies on the patch's outline by definition).
export type RibbonOutlinePull =
  | { kind: "none" }
  | { kind: "along_borders"; borders: OutlinePullBorder[]; sample_t: Float64Array }
  | { kind: "full" };
export const NO_OUTLINE_PULL: RibbonOutlinePull = { kind: "none" };
export const FULL_OUTLINE_PULL: RibbonOutlinePull = { kind: "full" };

// The stroke parameters of a ribbon's samples for an along_borders pull, reused by every
// ribbon (one is built at a time).
let outline_pull_sample_t = new Float64Array(RIBBON_SAMPLES + 1);

function outline_pull_sample_t_with_room(sample_count: number): Float64Array {
  if (outline_pull_sample_t.length < sample_count) outline_pull_sample_t = new Float64Array(sample_count);
  return outline_pull_sample_t;
}

// `sample_count` stroke parameters evenly spaced from t_start to t_end: the samples of a
// cubic, or of the part of one between t_start and t_end (cubic_between keeps the parameter
// linear), or of an on-surface stroke's whole sample list.
function evenly_spaced_sample_t(t_start: number, t_end: number, sample_count: number): Float64Array {
  const sample_t = outline_pull_sample_t_with_room(sample_count);
  const last = sample_count - 1;
  for (let i = 0; i <= last; i++) sample_t[i] = t_start + ((t_end - t_start) * i) / last;
  return sample_t;
}

// The stroke parameters of the samples samples_between takes from a list of `sample_count`
// samples at evenly spaced t: t_start, each sample strictly between, t_end.
function samples_between_sample_t(sample_count: number, t_start: number, t_end: number): Float64Array {
  const last = sample_count - 1;
  const sample_t = outline_pull_sample_t_with_room(sample_count + 2);
  let part_count = 0;
  sample_t[part_count++] = t_start;
  for (let i = Math.floor(t_start * last) + 1; i < t_end * last; i++) sample_t[part_count++] = i / last;
  sample_t[part_count++] = t_end;
  return sample_t;
}

// The outline pull of the band of `half_width` around the center (x, y, z), at stroke
// parameter t: the largest pull of the pieces in `borders` that reach t.
function outline_pull_along_borders(
  borders: OutlinePullBorder[], t: number, x: number, y: number, z: number, half_width: number, basis: CameraBasis,
): number {
  let largest_pull = 0;
  for (const border of borders) {
    if (t < border.t_low || t > border.t_high) continue;
    const pull = outline_pull_of_border_at(border, t, x, y, z, half_width, basis);
    if (pull > largest_pull) largest_pull = pull;
  }
  return largest_pull;
}

// One piece's outline pull at stroke parameter t inside its range: its normal and inward
// direction linear between the two knots around t, the view ray through the center (x, y, z)
// as push_vertex_pulled_toward_camera moves it.
function outline_pull_of_border_at(
  border: OutlinePullBorder, t: number, x: number, y: number, z: number, half_width: number, basis: CameraBasis,
): number {
  const normal_and_inward = border_normal_and_inward;
  border_normal_and_inward_at(border, t, normal_and_inward, 0);
  const normal_x = normal_and_inward[0], normal_y = normal_and_inward[1], normal_z = normal_and_inward[2];
  const inward_x = normal_and_inward[3], inward_y = normal_and_inward[4], inward_z = normal_and_inward[5];
  // Toward the camera along the view ray: against the forward, or toward the eye.
  let toward_eye_x = -basis.forward.x;
  let toward_eye_y = -basis.forward.y;
  let toward_eye_z = -basis.forward.z;
  if (!basis.is_orthographic) {
    toward_eye_x = basis.eye.x - x;
    toward_eye_y = basis.eye.y - y;
    toward_eye_z = basis.eye.z - z;
  }
  const rise_toward_eye = inward_x * toward_eye_x + inward_y * toward_eye_y + inward_z * toward_eye_z;
  if (rise_toward_eye <= 0) return 0;
  const normal_length = Math.sqrt(normal_x * normal_x + normal_y * normal_y + normal_z * normal_z);
  // Two knot normals pointing exactly opposite would interpolate to nothing: no tilt to read.
  if (normal_length === 0) return 0;
  const toward_eye_length = Math.sqrt(toward_eye_x * toward_eye_x + toward_eye_y * toward_eye_y + toward_eye_z * toward_eye_z);
  const normal_along_view = normal_x * toward_eye_x + normal_y * toward_eye_y + normal_z * toward_eye_z;
  const tilt_cosine = Math.abs(normal_along_view) / (normal_length * toward_eye_length);
  return outline_line_depth_pull(half_width, tilt_cosine);
}

// The piece's normal and inward direction at stroke parameter t inside its range, linear
// between the two knots around t, written to out[at .. at + 6) as normal x, y, z, inward x, y, z.
const border_normal_and_inward = new Float64Array(6);
export function border_normal_and_inward_at(border: OutlinePullBorder, t: number, out: Float64Array | Float32Array, at: number): void {
  const knot_t = border.knot_t;
  let knot_from = knot_t.length - 2;
  let fraction = 1;
  for (let knot = 0; knot + 1 < knot_t.length; knot++) {
    const t_from = knot_t[knot];
    const t_to = knot_t[knot + 1];
    if ((t - t_from) * (t - t_to) > 0) continue;
    knot_from = knot;
    fraction = 0;
    if (t_to !== t_from) fraction = (t - t_from) / (t_to - t_from);
    break;
  }
  const k = 3 * knot_from;
  const normals = border.knot_normals;
  const inward = border.knot_inward_directions;
  out[at] = normals[k] + (normals[k + 3] - normals[k]) * fraction;
  out[at + 1] = normals[k + 1] + (normals[k + 4] - normals[k + 1]) * fraction;
  out[at + 2] = normals[k + 2] + (normals[k + 5] - normals[k + 2]) * fraction;
  out[at + 3] = inward[k] + (inward[k + 3] - inward[k]) * fraction;
  out[at + 4] = inward[k + 1] + (inward[k + 4] - inward[k + 1]) * fraction;
  out[at + 5] = inward[k + 2] + (inward[k + 5] - inward[k + 2]) * fraction;
}

// The outline pull of ribbon sample `sample` (its center in ribbon_samples.centers), whose
// band has `half_width`.
function sample_outline_pull(outline_pull: RibbonOutlinePull, sample: number, half_width: number, basis: CameraBasis): number {
  if (outline_pull.kind === "none") return 0;
  if (outline_pull.kind === "full") return outline_line_largest_depth_pull(half_width);
  const centers = ribbon_samples.centers;
  const x = centers[3 * sample];
  const y = centers[3 * sample + 1];
  const z = centers[3 * sample + 2];
  return outline_pull_along_borders(outline_pull.borders, outline_pull.sample_t[sample], x, y, z, half_width, basis);
}

// One ribbon's samples, in flat arrays reused by every ribbon (one is built at a time, and
// nothing outside this file sees them): x, y, z per sample for centers, tangents and
// offsets; radius, color, length fraction and outline pull per sample.
type RibbonSamples = {
  centers: Float64Array; tangents: Float64Array; offsets: Float64Array; radii: Float64Array; colors: Rgb[]; length_fractions: Float64Array;
  outline_pulls: Float64Array;
};
const ribbon_samples: RibbonSamples = {
  centers: new Float64Array(3 * (RIBBON_SAMPLES + 1)),
  tangents: new Float64Array(3 * (RIBBON_SAMPLES + 1)),
  offsets: new Float64Array(3 * (RIBBON_SAMPLES + 1)),
  radii: new Float64Array(RIBBON_SAMPLES + 1),
  colors: [],
  length_fractions: new Float64Array(RIBBON_SAMPLES + 1),
  outline_pulls: new Float64Array(RIBBON_SAMPLES + 1),
};

function ensure_ribbon_sample_room(sample_count: number): void {
  if (ribbon_samples.radii.length >= sample_count) return;
  ribbon_samples.centers = new Float64Array(3 * sample_count);
  ribbon_samples.tangents = new Float64Array(3 * sample_count);
  ribbon_samples.offsets = new Float64Array(3 * sample_count);
  ribbon_samples.radii = new Float64Array(sample_count);
  ribbon_samples.length_fractions = new Float64Array(sample_count);
  ribbon_samples.outline_pulls = new Float64Array(sample_count);
}

// Writes into `fractions` how far along the polyline each of the first `point_count` points
// of `points` (x, y, z per point) is: the length of the polyline up to the point over its
// whole length, 0 at the first point, 1 at the last. The stroke's width and fade values
// are read at these fractions, so they run evenly along the drawn line whatever the speed
// of the curve parameter. A polyline of zero length falls back to evenly spaced i / (n - 1).
// Returns the polyline's whole length.
export function polyline_length_fractions(points: Float64Array, point_count: number, fractions: Float64Array): number {
  fractions[0] = 0;
  for (let i = 1; i < point_count; i++) {
    const dx = points[3 * i] - points[3 * (i - 1)];
    const dy = points[3 * i + 1] - points[3 * (i - 1) + 1];
    const dz = points[3 * i + 2] - points[3 * (i - 1) + 2];
    fractions[i] = fractions[i - 1] + Math.sqrt(dx * dx + dy * dy + dz * dz);
  }
  const total_length = fractions[point_count - 1];
  for (let i = 0; i < point_count; i++) {
    fractions[i] = total_length === 0 ? i / (point_count - 1) : fractions[i] / total_length;
  }
  return total_length;
}

// A stroke's line as its ribbon draws it, from p0 to p3, x, y, z per point: an on-surface
// stroke's projected samples, otherwise the cubic at DRAWN_STROKE_POINT_SAMPLES + 1 evenly spaced t.
// Either way point i is at t = i / (point count - 1). The mirrored side has the same lengths.
export function drawn_stroke_points(stroke: Stroke, tablet_document: TabletDocument): Float64Array {
  let centers = line_samples_if_not_cubic(stroke, tablet_document);
  if (centers === null) {
    const points = stroke_control_points(stroke, tablet_document);
    centers = Array.from({ length: DRAWN_STROKE_POINT_SAMPLES + 1 }, (_, i) =>
      bezier_point(points, i / DRAWN_STROKE_POINT_SAMPLES),
    );
  }
  return Float64Array.from(centers.flatMap((center) => [center.x, center.y, center.z]));
}

// How far along the stroke's drawn line (drawn_stroke_points) the point at curve parameter t
// is, as a fraction of the line's length: interpolated in t between the two drawn points
// around it.
export function stroke_length_fraction_at(stroke: Stroke, tablet_document: TabletDocument, t: number): number {
  return length_fraction_at(stroke_length_fractions(stroke, tablet_document), t);
}

// The length fraction (polyline_length_fractions) of each point of the stroke's drawn line
// (drawn_stroke_points), for a caller that reads it at many t (length_fraction_at).
// Host measuring is kept per stroke (a pinned end reads its host's fraction thousands of
// times a frame) and redone when what the drawn line comes from changed: the control points,
// or for an on-surface stroke the samples array (on_surface_stroke_samples hands back the
// same array until its own signature changes). Callers must not write into the result.
export function stroke_length_fractions(stroke: Stroke, tablet_document: TabletDocument): Float64Array {
  // A line of a turned copy keeps the fractions it has at rest, as the outlines' widths do.
  const at_rest = strokes_at_rest_of_copy.get(tablet_document)?.get(stroke.id);
  if (at_rest !== undefined) return kept_length_fractions_at_rest(at_rest.stroke, at_rest.rest);
  let cache = length_fractions_cache.get(tablet_document);
  if (cache === undefined) {
    cache = new Map();
    length_fractions_cache.set(tablet_document, cache);
  }
  const key = length_fractions_key(stroke, tablet_document);
  const cached = cache.get(stroke.id);
  if (cached !== undefined && length_fractions_keys_equal(cached.key, key)) return cached.fractions;
  const fractions = measured_stroke_length_fractions(stroke, tablet_document);
  cache.set(stroke.id, { key, fractions });
  return fractions;
}

// A line as finished at rest, and the document at rest it was finished in, for each line of a turned
// copy (turned_copy.ts).
export type StrokeAtRest = { stroke: Stroke; rest: TabletDocument };
const strokes_at_rest_of_copy = new WeakMap<TabletDocument, Map<Stroke["id"], StrokeAtRest>>();

export function set_strokes_at_rest_of_copy(copy: TabletDocument, stroke_at_rest_by_id: Map<Stroke["id"], StrokeAtRest>): void {
  strokes_at_rest_of_copy.set(copy, stroke_at_rest_by_id);
}

// Without a look at the line's points: an edit makes a new document at rest.
const length_fractions_at_rest = new WeakMap<TabletDocument, Map<Stroke, Float64Array>>();

function kept_length_fractions_at_rest(stroke: Stroke, rest: TabletDocument): Float64Array {
  let fractions_of_rest = length_fractions_at_rest.get(rest);
  if (fractions_of_rest === undefined) {
    fractions_of_rest = new Map();
    length_fractions_at_rest.set(rest, fractions_of_rest);
  }
  let fractions = fractions_of_rest.get(stroke);
  if (fractions === undefined) {
    fractions = stroke_length_fractions(stroke, rest);
    fractions_of_rest.set(stroke, fractions);
  }
  return fractions;
}

// What a stroke's drawn line (drawn_stroke_points) is made from: the projected samples of
// an on-surface stroke, else the 12 numbers of its control points.
type LengthFractionsKey = { on_surface_samples: V3[] | null; control_numbers: number[] };
type LengthFractionsCacheEntry = { key: LengthFractionsKey; fractions: Float64Array };
// Per document: stroke ids repeat across documents.
const length_fractions_cache = new WeakMap<TabletDocument, Map<Stroke["id"], LengthFractionsCacheEntry>>();

function length_fractions_key(stroke: Stroke, tablet_document: TabletDocument): LengthFractionsKey {
  const line_samples = line_samples_if_not_cubic(stroke, tablet_document);
  if (line_samples !== null) return { on_surface_samples: line_samples, control_numbers: [] };
  const { p0, p1, p2, p3 } = stroke_control_points(stroke, tablet_document);
  return { on_surface_samples: null, control_numbers: [p0.x, p0.y, p0.z, p1.x, p1.y, p1.z, p2.x, p2.y, p2.z, p3.x, p3.y, p3.z] };
}

function length_fractions_keys_equal(a: LengthFractionsKey, b: LengthFractionsKey): boolean {
  if (a.on_surface_samples !== b.on_surface_samples) return false;
  if (a.control_numbers.length !== b.control_numbers.length) return false;
  for (let i = 0; i < a.control_numbers.length; i++) if (a.control_numbers[i] !== b.control_numbers[i]) return false;
  return true;
}

// stroke_length_fractions measured from zero.
function measured_stroke_length_fractions(stroke: Stroke, tablet_document: TabletDocument): Float64Array {
  const points = drawn_stroke_points(stroke, tablet_document);
  const point_count = points.length / 3;
  const fractions = new Float64Array(point_count);
  polyline_length_fractions(points, point_count, fractions);
  return fractions;
}

// stroke_length_fraction_at from the stroke's stroke_length_fractions.
export function length_fraction_at(fractions: Float64Array, t: number): number {
  const point_count = fractions.length;
  const position = t * (point_count - 1);
  const before = Math.min(Math.floor(position), point_count - 2);
  return fractions[before] + (fractions[before + 1] - fractions[before]) * (position - before);
}

// The part of `stroke` between curve parameters t_start < t_end, drawn as that part of the
// stroke's whole ribbon (append_stroke_ribbon) is: the width and the fade are read
// through a taper window running between the part's two length fractions in
// `length_fractions` (stroke_length_fractions), `widths` and `fades` being the
// whole stroke's profiles. Both ends are capped. With
// `is_mirrored_side` it is the part's mirror image across the midline. `outline_pull_borders`
// as in append_stroke_ribbon.
export function append_stroke_part_ribbon(
  stroke: Stroke, tablet_document: TabletDocument, length_fractions: Float64Array, t_start: number, t_end: number,
  camera: OrbitCamera, color: Rgb, widths: StrokeWidths, fades: StrokeWidths | null, is_mirrored_side: boolean, out: VertexSink,
  outline_pull_borders: OutlinePullBorder[] | null = null,
): void {
  const taper_window: TaperWindow = { start: length_fraction_at(length_fractions, t_start), end: length_fraction_at(length_fractions, t_end) };
  const has_outline_pull = outline_pull_borders !== null && outline_pull_borders.length > 0;
  const all_centers = line_samples_if_not_cubic(stroke, tablet_document);
  if (all_centers !== null) {
    let centers = samples_between(all_centers, t_start, t_end);
    if (is_mirrored_side) centers = centers.map(mirrored_across_midline);
    let outline_pull = NO_OUTLINE_PULL;
    if (has_outline_pull) {
      outline_pull = { kind: "along_borders", borders: outline_pull_borders, sample_t: samples_between_sample_t(all_centers.length, t_start, t_end) };
    }
    append_sampled_ribbon(centers, widths, camera, color, out, fades, BOTH_ENDS_CAPPED, null, taper_window, outline_pull);
    return;
  }
  let points = cubic_between(stroke_control_points_of_side(stroke, tablet_document, is_mirrored_side), t_start, t_end);
  if (is_mirrored_side) {
    points = {
      p0: mirrored_across_midline(points.p0), p1: mirrored_across_midline(points.p1),
      p2: mirrored_across_midline(points.p2), p3: mirrored_across_midline(points.p3),
    };
  }
  let outline_pull = NO_OUTLINE_PULL;
  if (has_outline_pull) {
    outline_pull = { kind: "along_borders", borders: outline_pull_borders, sample_t: evenly_spaced_sample_t(t_start, t_end, RIBBON_SAMPLES + 1) };
  }
  append_bezier_ribbon(points, widths, taper_window, camera, color, out, fades, BOTH_ENDS_CAPPED, null, outline_pull);
}

// The cubic's two halves at t, by de Casteljau: together they are the same curve.
function cubic_halves(points: StrokeControlPoints, t: number): { left: StrokeControlPoints; right: StrokeControlPoints } {
  const { p0, p1, p2, p3 } = points;
  const p01 = v3_lerp(p0, p1, t), p12 = v3_lerp(p1, p2, t), p23 = v3_lerp(p2, p3, t);
  const p012 = v3_lerp(p01, p12, t), p123 = v3_lerp(p12, p23, t);
  const knot = v3_lerp(p012, p123, t);
  return { left: { p0, p1: p01, p2: p012, p3: knot }, right: { p0: knot, p1: p123, p2: p23, p3 } };
}

// The cubic's part between t_start < t_end, as a cubic of its own.
function cubic_between(points: StrokeControlPoints, t_start: number, t_end: number): StrokeControlPoints {
  const up_to_end = cubic_halves(points, t_end).left;
  return cubic_halves(up_to_end, t_start / t_end).right;
}

// The part between t_start < t_end of a line sampled at evenly spaced t (sample i at
// t = i / (count - 1)): the points at the two ends, interpolated between their samples,
// and every sample between them.
function samples_between(samples: V3[], t_start: number, t_end: number): V3[] {
  const last = samples.length - 1;
  const point_at = (t: number): V3 => {
    const position = t * last;
    const before = Math.min(Math.floor(position), last - 1);
    return v3_lerp(samples[before], samples[before + 1], position - before);
  };
  const part = [point_at(t_start)];
  for (let i = Math.floor(t_start * last) + 1; i < t_end * last; i++) part.push(samples[i]);
  part.push(point_at(t_end));
  return part;
}

// The cubic's Bernstein weights for bezier_point and its derivative weights for
// bezier_tangent at each of the RIBBON_SAMPLES + 1 evenly spaced t, computed as those
// functions do.
type BezierSampleWeights = { point: Float64Array; tangent: Float64Array };
const bezier_sample_weights: BezierSampleWeights = ((): BezierSampleWeights => {
  const point = new Float64Array(4 * (RIBBON_SAMPLES + 1));
  const tangent = new Float64Array(3 * (RIBBON_SAMPLES + 1));
  for (let i = 0; i <= RIBBON_SAMPLES; i++) {
    const t = i / RIBBON_SAMPLES;
    const s = 1 - t;
    point[4 * i] = s * s * s;
    point[4 * i + 1] = 3 * s * s * t;
    point[4 * i + 2] = 3 * s * t * t;
    point[4 * i + 3] = t * t * t;
    tangent[3 * i] = 3 * s * s;
    tangent[3 * i + 1] = 6 * s * t;
    tangent[3 * i + 2] = 3 * t * t;
  }
  return { point, tangent };
})();

// cos and sin of the round cap's rim angles, segment 0 through ROUND_CAP_SEGMENTS (the last
// is the full turn, not angle 0 again).
type RoundCapRim = { cosines: Float64Array; sines: Float64Array };
const round_cap_rim: RoundCapRim = ((): RoundCapRim => {
  const cosines = new Float64Array(ROUND_CAP_SEGMENTS + 1);
  const sines = new Float64Array(ROUND_CAP_SEGMENTS + 1);
  for (let segment = 0; segment <= ROUND_CAP_SEGMENTS; segment++) {
    const angle = (segment / ROUND_CAP_SEGMENTS) * 2 * Math.PI;
    cosines[segment] = Math.cos(angle);
    sines[segment] = Math.sin(angle);
  }
  return { cosines, sines };
})();

// A ribbon through sample points already on the curve (an on-surface stroke's projected
// samples), tangents by finite differences between them.
export function append_sampled_ribbon(
  centers: V3[], widths: StrokeWidths, camera: OrbitCamera, color: Rgb, out: VertexSink, fades: StrokeWidths | null = null,
  end_caps: RibbonEndCaps = BOTH_ENDS_CAPPED, tint: RibbonTint | null = null, taper_window: TaperWindow = WHOLE_TAPER_WINDOW,
  outline_pull: RibbonOutlinePull = NO_OUTLINE_PULL, has_depth_pull: boolean = true,
): void {
  if (centers.length < 2) return;
  fill_sampled_ribbon_samples(centers);
  append_polyline_ribbon(centers.length, widths, taper_window, ribbon_camera_basis(camera), color, fades, end_caps, tint, outline_pull, has_depth_pull, out);
}

// ribbon_samples.centers / .tangents from sample points on the curve: tangents by finite
// differences between them, unless the samples have their own.
function fill_sampled_ribbon_samples(centers: V3[]): void {
  ensure_ribbon_sample_room(centers.length);
  const sample_centers = ribbon_samples.centers;
  const sample_tangents = ribbon_samples.tangents;
  const last = centers.length - 1;
  for (let i = 0; i <= last; i++) {
    const center = centers[i];
    const ahead = centers[Math.min(i + 1, last)];
    const behind = centers[Math.max(i - 1, 0)];
    sample_centers[3 * i] = center.x;
    sample_centers[3 * i + 1] = center.y;
    sample_centers[3 * i + 2] = center.z;
    sample_tangents[3 * i] = ahead.x - behind.x;
    sample_tangents[3 * i + 1] = ahead.y - behind.y;
    sample_tangents[3 * i + 2] = ahead.z - behind.z;
  }
  const own_tangents = turned_line_tangents(centers);
  if (own_tangents === null) return;
  own_tangents.forEach((tangent, i) => {
    sample_tangents[3 * i] = tangent.x;
    sample_tangents[3 * i + 1] = tangent.y;
    sample_tangents[3 * i + 2] = tangent.z;
  });
}

function linear_from_srgb(value: number): number {
  if (value <= 0.04045) return value / 12.92;
  return Math.pow((value + 0.055) / 1.055, 2.4);
}

function srgb_from_linear(value: number): number {
  if (value <= 0.0031308) return value * 12.92;
  return Math.pow(value, 1 / 2.4) * 1.055 - 0.055;
}

// `color` mixed toward the paper (render.ts BACKGROUND_COLOR) by `fade`, per channel in
// linear light: 0 = the line color, 1 = the paper. Fade outside 0..1 is clamped.
// The sRGB -> linear conversions (pow) are done once: the paper's here, the line color's for
// the last color seen (a ribbon calls this at every sample with the same color object).
// Same numbers as converting at every call.
function color_faded_toward_paper(color: Rgb, fade: number): Rgb {
  const amount = Math.max(0, Math.min(1, fade));
  if (color !== linear_color_of) {
    linear_color_of = color;
    linear_color = { r: linear_from_srgb(color.r), g: linear_from_srgb(color.g), b: linear_from_srgb(color.b) };
    last_faded_amount = null;
  }
  // Most lines have one fade along their whole length (0), so the last result serves again.
  if (amount === last_faded_amount) return last_faded_color;
  const line = linear_color;
  last_faded_amount = amount;
  last_faded_color = {
    r: srgb_from_linear(line.r + (PAPER_LINEAR.r - line.r) * amount),
    g: srgb_from_linear(line.g + (PAPER_LINEAR.g - line.g) * amount),
    b: srgb_from_linear(line.b + (PAPER_LINEAR.b - line.b) * amount),
  };
  return last_faded_color;
}
// The last result for linear_color_of, and the amount it is for. Callers only read the color.
let last_faded_amount: number | null = null;
let last_faded_color: Rgb = { r: 0, g: 0, b: 0 };
const PAPER_LINEAR: Rgb = { r: linear_from_srgb(BACKGROUND_COLOR.r), g: linear_from_srgb(BACKGROUND_COLOR.g), b: linear_from_srgb(BACKGROUND_COLOR.b) };
// color_faded_toward_paper's last line color (by object) and its linear-light channels.
let linear_color_of: Rgb | null = null;
let linear_color: Rgb = { r: 0, g: 0, b: 0 };

// `color` moved toward `toward` by `amount` (0 = color, 1 = toward), per channel.
export function mixed_color(color: Rgb, toward: Rgb, amount: number): Rgb {
  return {
    r: color.r + (toward.r - color.r) * amount,
    g: color.g + (toward.g - color.g) * amount,
    b: color.b + (toward.b - color.b) * amount,
  };
}

// Where this cubic sits in the taper of the whole curve it belongs to, as a
// fraction range: a drawn stroke is one cubic covering 0..1; a computed
// contour chain spreads one taper over all its cubics by chord length, and
// inside each cubic by its length fraction.
export type TaperWindow = { start: number; end: number };
export const WHOLE_TAPER_WINDOW: TaperWindow = { start: 0, end: 1 };

// `outline_pull` along_borders: sample_t holds the stroke parameter of each of the
// RIBBON_SAMPLES + 1 samples.
export function append_bezier_ribbon(
  points: StrokeControlPoints, widths: StrokeWidths, taper_window: TaperWindow, camera: OrbitCamera, color: Rgb, out: VertexSink,
  fades: StrokeWidths | null = null, end_caps: RibbonEndCaps = BOTH_ENDS_CAPPED, tint: RibbonTint | null = null,
  outline_pull: RibbonOutlinePull = NO_OUTLINE_PULL, has_depth_pull: boolean = true,
): void {
  append_cubic_ribbon(points, widths, taper_window, ribbon_camera_basis(camera), color, fades, end_caps, tint, RIBBON_SAMPLES, outline_pull, has_depth_pull, out);
}

// The cubic sampled at piece_count + 1 evenly spaced t: bezier_point and bezier_tangent
// written out per coordinate, the same arithmetic in the same order. piece_count must
// divide RIBBON_SAMPLES (the weight table is read with that stride).
function append_cubic_ribbon(
  points: StrokeControlPoints, widths: StrokeWidths, taper_window: TaperWindow, basis: CameraBasis, color: Rgb,
  fades: StrokeWidths | null, end_caps: RibbonEndCaps, tint: RibbonTint | null, piece_count: number,
  outline_pull: RibbonOutlinePull, has_depth_pull: boolean, out: VertexSink,
): void {
  fill_cubic_ribbon_samples(points, piece_count);
  append_polyline_ribbon(piece_count + 1, widths, taper_window, basis, color, fades, end_caps, tint, outline_pull, has_depth_pull, out);
}

// ribbon_samples.centers / .tangents from the cubic at piece_count + 1 evenly spaced t
// (append_cubic_ribbon).
function fill_cubic_ribbon_samples(points: StrokeControlPoints, piece_count: number): void {
  const { p0, p1, p2, p3 } = points;
  const point_weights = bezier_sample_weights.point;
  const tangent_weights = bezier_sample_weights.tangent;
  const centers = ribbon_samples.centers;
  const tangents = ribbon_samples.tangents;
  const weight_stride = RIBBON_SAMPLES / piece_count;
  for (let i = 0; i <= piece_count; i++) {
    const weight_index = i * weight_stride;
    const b0 = point_weights[4 * weight_index], b1 = point_weights[4 * weight_index + 1], b2 = point_weights[4 * weight_index + 2], b3 = point_weights[4 * weight_index + 3];
    centers[3 * i] = (p0.x * b0 + p1.x * b1) + (p2.x * b2 + p3.x * b3);
    centers[3 * i + 1] = (p0.y * b0 + p1.y * b1) + (p2.y * b2 + p3.y * b3);
    centers[3 * i + 2] = (p0.z * b0 + p1.z * b1) + (p2.z * b2 + p3.z * b3);
    const w0 = tangent_weights[3 * weight_index], w1 = tangent_weights[3 * weight_index + 1], w2 = tangent_weights[3 * weight_index + 2];
    tangents[3 * i] = ((p1.x - p0.x) * w0 + (p2.x - p1.x) * w1) + (p3.x - p2.x) * w2;
    tangents[3 * i + 1] = ((p1.y - p0.y) * w0 + (p2.y - p1.y) * w1) + (p3.y - p2.y) * w2;
    tangents[3 * i + 2] = ((p1.z - p0.z) * w0 + (p2.z - p1.z) * w1) + (p3.z - p2.z) * w2;
  }
}

// The first `sample_count` samples in ribbon_samples.centers / .tangents. The taper and the
// fade are read at each sample's length fraction along this polyline
// (polyline_length_fractions), both mapped into `taper_window`. The part of the line
// whose width is zero or below is not drawn. The tint (if any) is read at the taper's t,
// the same t the width is.
// Each end named in `end_caps` gets a round cap: a filled disc in the camera's screen
// plane, centred on the end sample with that sample's radius and color, so two strokes
// meeting at an angle leave no wedge gap at the corner. An end whose radius is zero
// (a tapered point) gets no cap.
// Each sample, its cap included, is pulled nearer the camera by the wide-line pull and by its
// outline pull (`outline_pull`); without `has_depth_pull` by neither. The camera's pixel limit
// cuts the half-width before all of these read it.
function append_polyline_ribbon(
  sample_count: number, widths: StrokeWidths, taper_window: TaperWindow, basis: CameraBasis, color: Rgb,
  fades: StrokeWidths | null, end_caps: RibbonEndCaps, tint: RibbonTint | null, outline_pull: RibbonOutlinePull,
  has_depth_pull: boolean, out: VertexSink,
): void {
  const samples_started_ms = performance.now();
  const { centers, tangents, offsets, radii: sample_radii, colors, length_fractions, outline_pulls } = ribbon_samples;
  const { right, up } = basis;
  polyline_length_fractions(centers, sample_count, length_fractions);
  for (let i = 0; i < sample_count; i++) {
    const length_fraction = length_fractions[i];
    const tangent_x = tangents[3 * i], tangent_y = tangents[3 * i + 1], tangent_z = tangents[3 * i + 2];
    // Project onto the camera's screen plane, take the 2D perpendicular there.
    const screen_x = tangent_x * right.x + tangent_y * right.y + tangent_z * right.z;
    const screen_y = tangent_x * up.x + tangent_y * up.y + tangent_z * up.z;
    const len = Math.hypot(screen_x, screen_y);
    const taper_t = taper_window.start + (taper_window.end - taper_window.start) * length_fraction;
    const own_radius = sample_radius_at(widths, taper_t);
    const radius = half_width_within_pixel_limit(own_radius, centers[3 * i], centers[3 * i + 1], centers[3 * i + 2], basis);
    sample_radii[i] = radius;
    outline_pulls[i] = sample_outline_pull(outline_pull, i, radius, basis);
    colors[i] = sample_color_at(color, fades, tint, taper_t);
    if (len < 1e-10) {
      // Tangent points straight at the camera; fall back to screen-right.
      offsets[3 * i] = right.x * radius;
      offsets[3 * i + 1] = right.y * radius;
      offsets[3 * i + 2] = right.z * radius;
    } else {
      const along_right = (-screen_y / len) * radius;
      const along_up = (screen_x / len) * radius;
      offsets[3 * i] = right.x * along_right + up.x * along_up;
      offsets[3 * i + 1] = right.y * along_right + up.y * along_up;
      offsets[3 * i + 2] = right.z * along_right + up.z * along_up;
    }
  }
  const triangles_started_ms = performance.now();
  ribbon_milliseconds.samples += triangles_started_ms - samples_started_ms;
  for (let i = 0; i + 1 < sample_count; i++) {
    if (sample_radii[i] === 0 && sample_radii[i + 1] === 0) continue;
    const c0 = 3 * i;
    const c1 = 3 * (i + 1);
    // a = center + offset, b = center − offset, at sample i (0) and i + 1 (1).
    const a0_x = centers[c0] + offsets[c0], a0_y = centers[c0 + 1] + offsets[c0 + 1], a0_z = centers[c0 + 2] + offsets[c0 + 2];
    const b0_x = centers[c0] - offsets[c0], b0_y = centers[c0 + 1] - offsets[c0 + 1], b0_z = centers[c0 + 2] - offsets[c0 + 2];
    const a1_x = centers[c1] + offsets[c1], a1_y = centers[c1 + 1] + offsets[c1 + 1], a1_z = centers[c1 + 2] + offsets[c1 + 2];
    const b1_x = centers[c1] - offsets[c1], b1_y = centers[c1 + 1] - offsets[c1 + 1], b1_z = centers[c1 + 2] - offsets[c1 + 2];
    const pull0 = has_depth_pull ? wide_line_depth_pull(sample_radii[i]) + outline_pulls[i] : 0;
    const pull1 = has_depth_pull ? wide_line_depth_pull(sample_radii[i + 1]) + outline_pulls[i + 1] : 0;
    push_vertex_pulled_toward_camera(out, a0_x, a0_y, a0_z, pull0, colors[i], basis);
    push_vertex_pulled_toward_camera(out, b0_x, b0_y, b0_z, pull0, colors[i], basis);
    push_vertex_pulled_toward_camera(out, a1_x, a1_y, a1_z, pull1, colors[i + 1], basis);
    push_vertex_pulled_toward_camera(out, a1_x, a1_y, a1_z, pull1, colors[i + 1], basis);
    push_vertex_pulled_toward_camera(out, b0_x, b0_y, b0_z, pull0, colors[i], basis);
    push_vertex_pulled_toward_camera(out, b1_x, b1_y, b1_z, pull1, colors[i + 1], basis);
  }
  const last = sample_count - 1;
  if (end_caps.at_start) append_round_cap(0, sample_radii[0], colors[0], basis, has_depth_pull, out);
  if (end_caps.at_end) append_round_cap(last, sample_radii[last], colors[last], basis, has_depth_pull, out);
  ribbon_milliseconds.triangles += performance.now() - triangles_started_ms;
}

// A ribbon sample's half-width at taper t: half the width profile there, never below 0.
function sample_radius_at(widths: StrokeWidths, taper_t: number): number {
  return Math.max(0, stroke_width_at(widths, taper_t) / 2);
}

// A ribbon sample's color at taper t: `color` faded toward the paper by `fades` (if any),
// then the tint (if any) mixed in by how strongly its width number acts there.
function sample_color_at(color: Rgb, fades: StrokeWidths | null, tint: RibbonTint | null, taper_t: number): Rgb {
  const own_color = fades === null ? color : color_faded_toward_paper(color, stroke_width_at(fades, taper_t));
  if (tint === null) return own_color;
  return mixed_color(own_color, tint.color, stroke_width_influence_at(tint.width_index, taper_t));
}

// A filled disc around center sample `sample` in the camera's screen plane, as a triangle
// fan pushed as a triangle list, pulled as its sample is. Nothing for a zero radius.
function append_round_cap(sample: number, radius: number, color: Rgb, basis: CameraBasis, has_depth_pull: boolean, out: VertexSink): void {
  if (radius <= 0) return;
  const { right, up } = basis;
  const { cosines, sines } = round_cap_rim;
  const center_x = ribbon_samples.centers[3 * sample];
  const center_y = ribbon_samples.centers[3 * sample + 1];
  const center_z = ribbon_samples.centers[3 * sample + 2];
  const depth_pull = has_depth_pull ? wide_line_depth_pull(radius) + ribbon_samples.outline_pulls[sample] : 0;
  const push_rim_vertex = (rim_segment: number): void => {
    const along_right = cosines[rim_segment] * radius;
    const along_up = sines[rim_segment] * radius;
    push_vertex_pulled_toward_camera(
      out,
      center_x + (right.x * along_right + up.x * along_up),
      center_y + (right.y * along_right + up.y * along_up),
      center_z + (right.z * along_right + up.z * along_up),
      depth_pull,
      color,
      basis,
    );
  };
  for (let segment = 0; segment < ROUND_CAP_SEGMENTS; segment++) {
    push_vertex_pulled_toward_camera(out, center_x, center_y, center_z, depth_pull, color, basis);
    push_rim_vertex(segment);
    push_rim_vertex(segment + 1);
  }
}

function chord_length(points: StrokeControlPoints): number {
  const x = points.p3.x - points.p0.x;
  const y = points.p3.y - points.p0.y;
  const z = points.p3.z - points.p0.z;
  return Math.sqrt(x * x + y * y + z * z);
}

// Pieces per cubic of a chain. Must divide RIBBON_SAMPLES.
const CHAIN_CUBIC_PIECES = 4;

// A chain of cubics rendered as one stroke: a single flat profile (default
// width unless given) spread over the chain by chord length (cubics here are
// short cell segments, chord ≈ arc).
export function append_chain_ribbon(
  chain: StrokeControlPoints[], camera: OrbitCamera, color: Rgb, out: VertexSink, widths: StrokeWidths = DEFAULT_STROKE_WIDTHS,
): void {
  let total = 0;
  for (const points of chain) total += chord_length(points);
  if (total < 1e-10) return;
  const basis = ribbon_camera_basis(camera);
  let covered = 0;
  const last_index = chain.length - 1;
  for (let index = 0; index <= last_index; index++) {
    const points = chain[index];
    const start = covered / total;
    covered += chord_length(points);
    // Caps only at the two ends of the whole chain, not at the seams between cubics.
    const end_caps: RibbonEndCaps = { at_start: index === 0, at_end: index === last_index };
    // A chain cubic spans one patch grid cell, a short and nearly straight piece of line.
    append_cubic_ribbon(points, widths, { start, end: covered / total }, basis, color, null, end_caps, null, CHAIN_CUBIC_PIECES, NO_OUTLINE_PULL, /* has_depth_pull */ true, out);
  }
}

// The width profile running linearly from `start_value` to `end_value`: a cubic
// Bernstein sum with evenly spaced control values is the straight line between them.
function linear_profile(start_value: number, end_value: number, profile: StrokeWidths): StrokeWidths {
  profile[0] = start_value;
  profile[1] = start_value + (end_value - start_value) / 3;
  profile[2] = start_value + (2 * (end_value - start_value)) / 3;
  profile[3] = end_value;
  return profile;
}
const chain_cubic_widths: StrokeWidths = [0, 0, 0, 0];
const chain_cubic_fades: StrokeWidths = [0, 0, 0, 0];

// A contour chain whose width and fade are given at its knots (plan Q8): cubic k runs
// from knot k to knot k + 1 of `knot_widths` (stroke width values, as in stroke_width_profile) and
// `knot_fades` (null: the flat color), each linear in length along the
// cubic between its two knots. Caps only at the two ends of the whole chain.
// With `has_outline_pull` the whole chain is drawn nearer the camera by the largest outline
// pull for its width (outline_line_largest_depth_pull): a contour chain inside a patch lies
// on the patch's outline by definition.
export function append_chain_ribbon_with_knot_values(
  chain: StrokeControlPoints[], knot_widths: Float64Array, knot_fades: Float64Array | null,
  camera: OrbitCamera, color: Rgb, out: VertexSink, has_outline_pull: boolean = false,
): void {
  const basis = ribbon_camera_basis(camera);
  let outline_pull = NO_OUTLINE_PULL;
  if (has_outline_pull) outline_pull = FULL_OUTLINE_PULL;
  const last_index = chain.length - 1;
  for (let index = 0; index <= last_index; index++) {
    const widths = linear_profile(knot_widths[index], knot_widths[index + 1], chain_cubic_widths);
    const fades = knot_fades === null
      ? null
      : linear_profile(knot_fades[index], knot_fades[index + 1], chain_cubic_fades);
    const end_caps: RibbonEndCaps = { at_start: index === 0, at_end: index === last_index };
    append_cubic_ribbon(chain[index], widths, { start: 0, end: 1 }, basis, color, fades, end_caps, null, CHAIN_CUBIC_PIECES, outline_pull, /* has_depth_pull */ true, out);
  }
}

// ---------------------------------------------------------------------------------------
// Ribbons finished on the graphics card (card_stroke_ribbons.ts, render.ts
// CARD_RIBBON_VERTEX_SHADER). A drawn stroke's ribbon is append_stroke_ribbon's, split in
// two: what does not depend on the camera (each sample's center, tangent, half-width and
// color, and the patch sides along it there) is written here once per change of the stroke,
// and the shader does the rest every frame (the pixel limit, the band's offset in the screen
// plane, the round caps' rims, the wide-line pull and the outline pull), with the same formulas.
// Vertex layout, CARD_RIBBON_FLOATS_PER_VERTEX floats, all of one sample:
//   0..2   center
//   3..5   tangent
//   6..9   shape: a band vertex (side, 0, 0, half-width), side +1 for center + offset and
//          -1 for center - offset; a cap vertex (cos, sin, 1, half-width), its rim angle's
//          cosine and sine, both 0 for the cap's center
//   10..21 two patch sides along the stroke at the sample (outline pull), each its normal
//          and its direction into the patch (border_normal_and_inward_at); a slot no side
//          fills is all zero, which pulls nothing
// and the color, 3 floats per vertex, in an array of its own.
// Vertices of a stroke side of S samples: 2i and 2i + 1 the band at sample i (side +1, -1),
// then the start cap (its center, then rim segments 0..ROUND_CAP_SEGMENTS) and the end cap.
// Nothing is left out: a band piece or a cap of zero half-width is triangles of no area.
const CARD_RIBBON_CAP_VERTICES = ROUND_CAP_SEGMENTS + 2;

export function card_ribbon_vertex_count(sample_count: number): number {
  return 2 * sample_count + 2 * CARD_RIBBON_CAP_VERTICES;
}

export function card_ribbon_index_count(sample_count: number): number {
  return 6 * (sample_count - 1) + 2 * 3 * ROUND_CAP_SEGMENTS;
}

export type { CameraBasis };
export { ribbon_camera_basis };

// A stroke side's line, as the card ribbon is built from it: a planar stroke's control
// points on that side (mirrored on the mirrored side), or an on-surface stroke's projected
// samples (line_samples_if_not_cubic, the same array while they do not change), not mirrored.
export type CardRibbonShape = { kind: "cubic"; points: StrokeControlPoints } | { kind: "sampled"; samples: V3[] };

export function card_ribbon_shape(stroke: Stroke, tablet_document: TabletDocument, is_mirrored_side: boolean): CardRibbonShape {
  const line_samples = line_samples_if_not_cubic(stroke, tablet_document);
  if (line_samples !== null) return { kind: "sampled", samples: line_samples };
  // As append_stroke_ribbon: the mirrored side's own points, then mirrored.
  let points = stroke_control_points_of_side(stroke, tablet_document, is_mirrored_side);
  if (is_mirrored_side) {
    points = {
      p0: mirrored_across_midline(points.p0), p1: mirrored_across_midline(points.p1),
      p2: mirrored_across_midline(points.p2), p3: mirrored_across_midline(points.p3),
    };
  }
  return { kind: "cubic", points };
}

// Fills the CARD_RIBBON_BORDER_SLOTS slots (6 floats each, from `at`) of a
// border line side at stroke parameter t with what the card cuts it by (boundary_contour.ts
// fill_card_cut_slots); false where the card cannot (more than 2 uses there).
export type CardCutSlots = (t: number, out: Float64Array, at: number) => boolean;

// The patch sides' normals and inward directions of the samples prepare_card_ribbon
// prepared, 6 * CARD_RIBBON_BORDER_SLOTS per sample.
let card_border_slots = new Float64Array(6 * CARD_RIBBON_BORDER_SLOTS * (RIBBON_SAMPLES + 1));

// Fills ribbon_samples with the camera-free half of the stroke side's ribbon, as
// append_stroke_ribbon builds it: centers, tangents, length fractions, half-widths and
// colors, and card_border_slots. Returns the sample count, or null where the card cannot
// draw it: fewer than 2 samples, or a sample that more than CARD_RIBBON_BORDER_SLOTS patch
// sides reach (the caller draws that side with append_stroke_ribbon).
export function prepare_card_ribbon(
  shape: CardRibbonShape, is_mirrored_side: boolean, color: Rgb, widths: StrokeWidths, fades: StrokeWidths | null,
  tint: RibbonTint | null, outline_pull_borders: OutlinePullBorder[] | null, cut_slots: CardCutSlots | null = null,
): number | null {
  let sample_count = RIBBON_SAMPLES + 1;
  if (shape.kind === "sampled") {
    let centers = shape.samples;
    if (is_mirrored_side) centers = centers.map(mirrored_across_midline);
    if (centers.length < 2) return null;
    fill_sampled_ribbon_samples(centers);
    sample_count = centers.length;
  } else {
    fill_cubic_ribbon_samples(shape.points, RIBBON_SAMPLES);
  }
  const slot_floats = 6 * CARD_RIBBON_BORDER_SLOTS;
  if (card_border_slots.length < slot_floats * sample_count) card_border_slots = new Float64Array(slot_floats * sample_count);
  card_border_slots.fill(0, 0, slot_floats * sample_count);
  if (cut_slots !== null) {
    // A border line side: its slots carry the uses the card cuts it by, not the outline pull borders.
    const sample_t = evenly_spaced_sample_t(0, 1, sample_count);
    for (let i = 0; i < sample_count; i++) {
      if (!cut_slots(sample_t[i], card_border_slots, slot_floats * i)) return null;
    }
  } else if (outline_pull_borders !== null && outline_pull_borders.length > 0) {
    const sample_t = evenly_spaced_sample_t(0, 1, sample_count);
    for (let i = 0; i < sample_count; i++) {
      const t = sample_t[i];
      let filled_slots = 0;
      for (const border of outline_pull_borders) {
        if (t < border.t_low || t > border.t_high) continue;
        if (filled_slots === CARD_RIBBON_BORDER_SLOTS) return null;
        border_normal_and_inward_at(border, t, card_border_slots, slot_floats * i + 6 * filled_slots);
        filled_slots++;
      }
    }
  }
  const { centers, radii, colors, length_fractions } = ribbon_samples;
  polyline_length_fractions(centers, sample_count, length_fractions);
  const taper_window = WHOLE_TAPER_WINDOW;
  for (let i = 0; i < sample_count; i++) {
    const taper_t = taper_window.start + (taper_window.end - taper_window.start) * length_fractions[i];
    radii[i] = sample_radius_at(widths, taper_t);
    colors[i] = sample_color_at(color, fades, tint, taper_t);
  }
  return sample_count;
}

// Writes the ribbon prepare_card_ribbon prepared (`sample_count` samples) as vertices
// first_vertex onward: CARD_RIBBON_FLOATS_PER_VERTEX floats each into `geometry`, 3 into
// `vertex_colors`.
export function write_card_ribbon_vertices(sample_count: number, geometry: Float32Array, vertex_colors: Float32Array, first_vertex: number): void {
  const { centers, tangents, radii, colors } = ribbon_samples;
  const slot_floats = 6 * CARD_RIBBON_BORDER_SLOTS;
  const write_vertex = (vertex: number, sample: number, shape_a: number, shape_b: number, is_cap: number): void => {
    let at = vertex * CARD_RIBBON_FLOATS_PER_VERTEX;
    geometry[at++] = centers[3 * sample];
    geometry[at++] = centers[3 * sample + 1];
    geometry[at++] = centers[3 * sample + 2];
    geometry[at++] = tangents[3 * sample];
    geometry[at++] = tangents[3 * sample + 1];
    geometry[at++] = tangents[3 * sample + 2];
    geometry[at++] = shape_a;
    geometry[at++] = shape_b;
    geometry[at++] = is_cap;
    geometry[at++] = radii[sample];
    for (let slot = 0; slot < slot_floats; slot++) geometry[at++] = card_border_slots[slot_floats * sample + slot];
    const color = colors[sample];
    vertex_colors[3 * vertex] = color.r;
    vertex_colors[3 * vertex + 1] = color.g;
    vertex_colors[3 * vertex + 2] = color.b;
  };
  for (let i = 0; i < sample_count; i++) {
    write_vertex(first_vertex + 2 * i, i, 1, 0, 0);
    write_vertex(first_vertex + 2 * i + 1, i, -1, 0, 0);
  }
  const { cosines, sines } = round_cap_rim;
  const write_cap = (cap_first: number, sample: number): void => {
    write_vertex(cap_first, sample, 0, 0, 1);
    for (let segment = 0; segment <= ROUND_CAP_SEGMENTS; segment++) write_vertex(cap_first + 1 + segment, sample, cosines[segment], sines[segment], 1);
  };
  write_cap(first_vertex + 2 * sample_count, 0);
  write_cap(first_vertex + 2 * sample_count + CARD_RIBBON_CAP_VERTICES, sample_count - 1);
}

// A contour chain (append_chain_ribbon_with_knot_values) for the graphics card to widen
// as one card ribbon. Each cubic is sampled as there (CHAIN_CUBIC_PIECES pieces), width and
// fade linear in length along the cubic between its knots; the samples of the cubics are
// joined into one polyline (a join sample takes the later cubic's tangent), caps only at the
// chain's ends. Every sample's first border slot holds CARD_FULL_OUTLINE_PULL_FLAG as its
// normal: the shader pulls it by the largest outline pull for its width. Returns the sample count.
export const CARD_FULL_OUTLINE_PULL_FLAG = 2; // a normal of this length, inward 0
let chain_centers = new Float64Array(0);
let chain_tangents = new Float64Array(0);
let chain_radii = new Float64Array(0);
let chain_colors: Rgb[] = [];
const chain_piece_fractions = new Float64Array(CHAIN_CUBIC_PIECES + 1);
export function prepare_card_chain_ribbon(
  chain: StrokeControlPoints[], knot_widths: Float64Array, knot_fades: Float64Array | null, color: Rgb,
): number {
  const sample_count = CHAIN_CUBIC_PIECES * chain.length + 1;
  if (chain_radii.length < sample_count) {
    chain_centers = new Float64Array(3 * 2 * sample_count);
    chain_tangents = new Float64Array(3 * 2 * sample_count);
    chain_radii = new Float64Array(2 * sample_count);
  }
  chain_colors.length = sample_count;
  for (let index = 0; index < chain.length; index++) {
    const widths = linear_profile(knot_widths[index], knot_widths[index + 1], chain_cubic_widths);
    const fades = knot_fades === null ? null : linear_profile(knot_fades[index], knot_fades[index + 1], chain_cubic_fades);
    fill_cubic_ribbon_samples(chain[index], CHAIN_CUBIC_PIECES);
    polyline_length_fractions(ribbon_samples.centers, CHAIN_CUBIC_PIECES + 1, chain_piece_fractions);
    for (let i = 0; i <= CHAIN_CUBIC_PIECES; i++) {
      const sample = CHAIN_CUBIC_PIECES * index + i;
      for (let c = 0; c < 3; c++) {
        chain_centers[3 * sample + c] = ribbon_samples.centers[3 * i + c];
        chain_tangents[3 * sample + c] = ribbon_samples.tangents[3 * i + c];
      }
      chain_radii[sample] = sample_radius_at(widths, chain_piece_fractions[i]);
      chain_colors[sample] = sample_color_at(color, fades, null, chain_piece_fractions[i]);
    }
  }
  ensure_ribbon_sample_room(sample_count);
  ribbon_samples.centers.set(chain_centers.subarray(0, 3 * sample_count));
  ribbon_samples.tangents.set(chain_tangents.subarray(0, 3 * sample_count));
  ribbon_samples.radii.set(chain_radii.subarray(0, sample_count));
  for (let i = 0; i < sample_count; i++) ribbon_samples.colors[i] = chain_colors[i];
  const slot_floats = 6 * CARD_RIBBON_BORDER_SLOTS;
  if (card_border_slots.length < slot_floats * sample_count) card_border_slots = new Float64Array(slot_floats * sample_count);
  card_border_slots.fill(0, 0, slot_floats * sample_count);
  for (let i = 0; i < sample_count; i++) card_border_slots[slot_floats * i] = CARD_FULL_OUTLINE_PULL_FLAG;
  return sample_count;
}

// Writes the triangles of a card ribbon of `sample_count` samples whose vertices start at
// first_vertex into `indices` from `at`, in append_polyline_ribbon's order: the band's
// pieces, then the start cap's fan, then the end cap's. Returns the index after the last.
export function write_card_ribbon_indices(sample_count: number, first_vertex: number, indices: Uint32Array, at: number): number {
  let cursor = at;
  for (let i = 0; i + 1 < sample_count; i++) {
    const a0 = first_vertex + 2 * i;
    const b0 = a0 + 1, a1 = a0 + 2, b1 = a0 + 3;
    indices[cursor++] = a0;
    indices[cursor++] = b0;
    indices[cursor++] = a1;
    indices[cursor++] = a1;
    indices[cursor++] = b0;
    indices[cursor++] = b1;
  }
  for (let cap = 0; cap < 2; cap++) {
    const center = first_vertex + 2 * sample_count + cap * CARD_RIBBON_CAP_VERTICES;
    for (let segment = 0; segment < ROUND_CAP_SEGMENTS; segment++) {
      indices[cursor++] = center;
      indices[cursor++] = center + 1 + segment;
      indices[cursor++] = center + 2 + segment;
    }
  }
  return cursor;
}
