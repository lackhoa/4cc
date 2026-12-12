// Where an on-surface line crosses the borders of the patches it lies on
// (plan-five-sided-patch-surface.md step 4, Q14 A, Q15 A, Q16 A). Changes nothing: the
// "split patches" button (step 5) pins, cuts and divides at the places found here.
// No camera is used: everything is worked out on the surfaces.

import { Patch, PatchId, StrokeId, TabletDocument, VertexId, bezier_point, nearest_point_on_stroke_world, pin_by_vertex, pins_on_stroke, stroke_by_id, stroke_control_points, vertex_position } from "./document";
import { V3, v3_length, v3_sub } from "./math";
import { layer_surfaces, nearest_layer_surface_point, nearest_point_on_patch, patch_point } from "./patch";

// A place on a patch border: a vertex that is there already (a corner of a border, a point
// pinned on a border line, or the line's own end when it is one of those), or a place on a
// border line where a point is still to be pinned.
export type BorderPlace =
  | { kind: "vertex"; vertex: VertexId }
  | { kind: "line"; stroke: StrokeId; t: number };

// One place where the on-surface line meets a border, in order along the line.
// `line_t` is the place on the on-surface line (the cubic's t). `before` and `after` are
// the patches the line is on just before and just after it (null: off the surface, or
// past the line's end). `run_on`: the line's end was inside a patch, and this is where it
// arrives when run straight on in that patch's grid (Q15 A); `line_t` is then 0 or 1.
export type SplitCrossing = {
  line_t: number;
  position: V3;
  border: BorderPlace;
  before: PatchId | null;
  after: PatchId | null;
  run_on: boolean;
};

// Samples along the line: dense, so a patch narrower than a step is rarely stepped over
// (Q14: the drawn line's 25 samples could).
const SPLIT_SEARCH_SAMPLES = 256;
// Bisection steps for a crossing between two samples: the place is found to 1 / (256 * 2^24) in t.
const SPLIT_BISECTION_STEPS = 24;
// A place this close to a border line's end, in t, is that end (split_stroke refuses closer than 0.02).
const SPLIT_SNAP_T = 0.02;
// A place this close to a pinned point on the border line, in t, is that point.
const SPLIT_SNAP_PIN_T = 0.02;
// (u, v) closer than this to 0 or 1 is on the rim (nearest_on_surface clamps to exactly 0 or 1).
const RIM_EPSILON = 1e-9;

type Sample = { t: number; patch: Patch | null; u: number; v: number; position: V3; on_rim: boolean };

// The crossings of an on-surface line, in order along it; empty when the line is not on
// surface or its layer has no surface to lie on.
export function on_surface_line_crossings(tablet_document: TabletDocument, line_id: StrokeId): SplitCrossing[] {
  const line = stroke_by_id(tablet_document, line_id);
  if (line.on_surface !== true) return [];
  const surfaces = layer_surfaces(tablet_document, line.layer, line.id);
  if (surfaces.length === 0) return [];
  const points = stroke_control_points(line, tablet_document);
  const sample_at = (t: number): Sample => {
    const position = bezier_point(points, t);
    const nearest = nearest_layer_surface_point(surfaces, position);
    if (nearest === null) return { t, patch: null, u: 0, v: 0, position, on_rim: false };
    const on_rim = nearest.u < RIM_EPSILON || nearest.u > 1 - RIM_EPSILON || nearest.v < RIM_EPSILON || nearest.v > 1 - RIM_EPSILON;
    return { t, patch: nearest.entry.patch, u: nearest.u, v: nearest.v, position: nearest.position, on_rim };
  };
  const samples: Sample[] = [];
  for (let i = 0; i <= SPLIT_SEARCH_SAMPLES; i++) samples.push(sample_at(i / SPLIT_SEARCH_SAMPLES));

  // Past the rim of the whole surface, a sample lands on the rim; so does a sample on a
  // seam between two patches, but only an end of the line is taken as off the surface: the
  // run of rim samples at each end. The line lies on the surface between `first` and `last`.
  let first = 0;
  while (first < samples.length && samples[first].on_rim) first++;
  let last = samples.length - 1;
  while (last >= 0 && samples[last].on_rim) last--;
  if (first > last) return []; // the whole line is on the rim

  const crossings: SplitCrossing[] = [];
  crossings.push(end_crossing(tablet_document, line_id, "start", samples, first, sample_at));
  for (let i = first; i < last; i++) {
    const a = samples[i], b = samples[i + 1];
    if (a.patch === b.patch) continue;
    // Bisect for the place where the nearest patch changes.
    let lo = a, hi = b;
    for (let step = 0; step < SPLIT_BISECTION_STEPS; step++) {
      const middle = sample_at((lo.t + hi.t) / 2);
      if (middle.patch === a.patch) lo = middle;
      else hi = middle;
    }
    const position = hi.position;
    const shared = a.patch!.strokes.filter((id) => b.patch!.strokes.includes(id));
    const candidates = shared.length > 0 ? shared : [...a.patch!.strokes, ...b.patch!.strokes];
    crossings.push({
      line_t: hi.t, position, border: border_place_near(tablet_document, candidates, position),
      before: a.patch!.id, after: hi.patch === null ? null : hi.patch.id, run_on: false,
    });
  }
  crossings.push(end_crossing(tablet_document, line_id, "end", samples, last, sample_at));
  return crossings;
}

// The crossing at one end of the line. `inner` is the index of the outermost sample inside
// a patch (not on the rim) at that end.
function end_crossing(
  tablet_document: TabletDocument, line_id: StrokeId, end: "start" | "end", samples: Sample[], inner: number,
  sample_at: (t: number) => Sample,
): SplitCrossing {
  const line = stroke_by_id(tablet_document, line_id);
  const at_start = end === "start";
  const end_index = at_start ? 0 : samples.length - 1;
  const inside = samples[inner];
  const patch = inside.patch!;
  const crossing = (line_t: number, position: V3, border: BorderPlace, run_on: boolean): SplitCrossing => ({
    line_t, position, border, before: at_start ? null : patch.id, after: at_start ? patch.id : null, run_on,
  });
  // An end that already is on a border of the patch: a corner of it, or a point pinned on one of its lines.
  const end_vertex = at_start ? line.p0_vertex : line.p3_vertex;
  if (vertex_is_on_border(tablet_document, end_vertex, patch)) {
    return crossing(at_start ? 0 : 1, vertex_position(tablet_document, end_vertex), { kind: "vertex", vertex: end_vertex }, false);
  }
  if (inner !== end_index) {
    // The line runs past the rim: bisect for where it reaches it.
    let lo = inside, hi = samples[inner + (at_start ? -1 : 1)];
    for (let step = 0; step < SPLIT_BISECTION_STEPS; step++) {
      const middle = sample_at((lo.t + hi.t) / 2);
      if (!middle.on_rim) lo = middle;
      else hi = middle;
    }
    // The rim point of the patch the line is in (a seam sample may belong to the neighbour).
    const on_patch = nearest_point_on_patch(tablet_document, patch, hi.position) ?? hi;
    return crossing(hi.t, on_patch.position, border_place_near(tablet_document, patch.strokes, on_patch.position), false);
  }
  // The end is inside the patch: run straight on in the patch's grid (Q15 A), the
  // direction the line arrives with, until the edge of the grid.
  const step = 1 / SPLIT_SEARCH_SAMPLES;
  const end_point = bezier_point(stroke_control_points(line, tablet_document), at_start ? 0 : 1);
  const before_point = bezier_point(stroke_control_points(line, tablet_document), at_start ? step : 1 - step);
  const here = nearest_point_on_patch(tablet_document, patch, end_point);
  const behind = nearest_point_on_patch(tablet_document, patch, before_point);
  const fallback = crossing(at_start ? 0 : 1, inside.position, border_place_near(tablet_document, patch.strokes, inside.position), true);
  if (here === null || behind === null) return fallback;
  const du = here.u - behind.u, dv = here.v - behind.v;
  if (Math.hypot(du, dv) < 1e-12) return fallback;
  const reach = (from: number, d: number): number => (d > 0 ? (1 - from) / d : d < 0 ? -from / d : Infinity);
  const s = Math.min(reach(here.u, du), reach(here.v, dv));
  const u = Math.max(0, Math.min(1, here.u + s * du)), v = Math.max(0, Math.min(1, here.v + s * dv));
  const arrived = patch_point(patch, tablet_document, u, v);
  if (arrived === null) return fallback;
  return crossing(at_start ? 0 : 1, arrived, border_place_near(tablet_document, patch.strokes, arrived), true);
}

// Whether a vertex is on the patch's border: an end of one of its lines, or pinned on one.
function vertex_is_on_border(tablet_document: TabletDocument, vertex: VertexId, patch: Patch): boolean {
  for (const id of patch.strokes) {
    const stroke = stroke_by_id(tablet_document, id);
    if (stroke.p0_vertex === vertex || stroke.p3_vertex === vertex) return true;
  }
  const pin = pin_by_vertex(tablet_document, vertex);
  return pin !== null && patch.strokes.includes(pin.host_stroke);
}

// The place on the nearest of `strokes` to `position`. Near a line's end it is that end's
// vertex; near a point already pinned on the line, that point.
function border_place_near(tablet_document: TabletDocument, strokes: StrokeId[], position: V3): BorderPlace {
  let best: { stroke: StrokeId; t: number; distance: number } | null = null;
  for (const id of strokes) {
    const nearest = nearest_point_on_stroke_world(stroke_by_id(tablet_document, id), tablet_document, position);
    if (best === null || nearest.distance < best.distance) best = { stroke: id, ...nearest };
  }
  if (best === null) throw new Error("border_place_near: no border lines");
  const stroke = stroke_by_id(tablet_document, best.stroke);
  if (best.t < SPLIT_SNAP_T) return { kind: "vertex", vertex: stroke.p0_vertex };
  if (best.t > 1 - SPLIT_SNAP_T) return { kind: "vertex", vertex: stroke.p3_vertex };
  const pinned = pins_on_stroke(tablet_document, best.stroke)
    .filter((pin) => Math.abs(pin.t - best!.t) < SPLIT_SNAP_PIN_T)
    .sort((a, b) => Math.abs(a.t - best!.t) - Math.abs(b.t - best!.t))[0];
  if (pinned !== undefined) return { kind: "vertex", vertex: pinned.vertex };
  return { kind: "line", stroke: best.stroke, t: best.t };
}

// Where a border place is: the vertex, or the place on the border line.
export function border_place_position(tablet_document: TabletDocument, place: BorderPlace): V3 {
  if (place.kind === "vertex") return vertex_position(tablet_document, place.vertex);
  return bezier_point(stroke_control_points(stroke_by_id(tablet_document, place.stroke), tablet_document), place.t);
}

// Whether a border place is on the patch's own border. A crossing between two patches
// that share no border line there is on one patch's border only (Q21 A).
export function border_place_is_on_patch_border(tablet_document: TabletDocument, place: BorderPlace, patch: Patch): boolean {
  if (place.kind === "vertex") return vertex_is_on_border(tablet_document, place.vertex, patch);
  return patch.strokes.includes(place.stroke);
}

// One part of the line between two crossings next to each other, and the patch it is on.
export type SplitPart = { patch: PatchId; from: SplitCrossing; to: SplitCrossing };

// The parts of the line, one per patch it lies on between two crossings (Q22 A: every
// crossing cuts, also where the line dips into a neighbour and back).
export function split_parts(crossings: SplitCrossing[]): SplitPart[] {
  const parts: SplitPart[] = [];
  for (let i = 0; i + 1 < crossings.length; i++) {
    const patch = crossings[i].after;
    if (patch !== null) parts.push({ patch, from: crossings[i], to: crossings[i + 1] });
  }
  return parts;
}

// Why the divide would refuse a part before looking at its pieces, with patch_divide's
// own words; null when its two ends are on two places of its patch's border. Only these
// two rules can be read before the points are pinned and the line is cut (step 5).
export function split_part_refusal(tablet_document: TabletDocument, part: SplitPart): string | null {
  const patch = tablet_document.patches.find((p) => p.id === part.patch);
  if (patch === undefined) return "no such patch";
  const from = part.from.border, to = part.to.border;
  if (!border_place_is_on_patch_border(tablet_document, from, patch) || !border_place_is_on_patch_border(tablet_document, to, patch)) {
    return "an end of the line is not on the patch's border";
  }
  if (from.kind === "line" && to.kind === "line" && from.stroke === to.stroke) return "both ends of the line are on one border line";
  return null;
}

// For the step 4 report: how far the line's curve between two places on it is from a
// patch's surface, the largest of `count` samples.
export function line_part_distance_from_patch(
  tablet_document: TabletDocument, line_id: StrokeId, patch: Patch, from_t: number, to_t: number, count: number,
): number {
  const points = stroke_control_points(stroke_by_id(tablet_document, line_id), tablet_document);
  let largest = 0;
  for (let i = 0; i <= count; i++) {
    const point = bezier_point(points, from_t + ((to_t - from_t) * i) / count);
    const nearest = nearest_point_on_patch(tablet_document, patch, point);
    if (nearest !== null) largest = Math.max(largest, v3_length(v3_sub(nearest.position, point)));
  }
  return largest;
}
