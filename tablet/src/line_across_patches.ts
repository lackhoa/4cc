// One drawn line across several patches (plan-shape-over-patches.md Q12, step 11).
// Walking along the drag on screen, the drag leaves the patch it is over where it passes
// over one of that patch's border lines: there the line gets a joint, put onto that border
// line at its depth, as an end is (Q8). Only border lines of the patch under the drag
// count, so lines behind it (the far side of a tube) are passed over.

import { Patch, StrokeId, TabletDocument, VertexId, bezier_point, stroke_by_id, stroke_control_points, vertex_position } from "./document";
import { V2, V3 } from "./math";

// Where a joint of the line goes: an existing point (a corner of the border, or a point
// already pinned on the border line), or a new point pinned on `stroke` at `t`.
export type LineJoint = { kind: "vertex"; vertex: VertexId } | { kind: "stroke"; stroke: StrokeId; t: number };

const BORDER_SAMPLES = 64;
// How far past a joint, along the drag, the patch under the drag is looked up.
const PROBE_PIXELS = 6;
// A crossing this close after the last joint is the border line that joint is on.
const SAME_CROSSING_PIXELS = 3;

// The joints along the drag from `from` to `to` (screen points), in order. `patch_under`
// gives the patch drawn at a screen point (front-most), or null. `reach_pixels`: a joint
// lands on an existing point of its border line within this distance, and no joint is
// made this close to the drag's end (the end lands by itself, Q8).
export function line_joints_across_patches(
  tablet_document: TabletDocument, project: (world: V3) => V2 | null, from: V2, to: V2,
  patch_under: (screen: V2) => Patch | null, reach_pixels: number,
): LineJoint[] {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  if (length < 1) return [];
  const at = (u: number): V2 => ({ x: from.x + (to.x - from.x) * u, y: from.y + (to.y - from.y) * u });
  const joints: LineJoint[] = [];
  let u = 0;
  for (let guard = 0; guard < 256; guard++) {
    const probe_u = u + PROBE_PIXELS / length;
    if (probe_u >= 1) break;
    const patch = patch_under(at(probe_u));
    if (patch === null) break;
    const crossing = first_crossing(tablet_document, project, from, to, patch.strokes, u + SAME_CROSSING_PIXELS / length);
    if (crossing === null) break;
    if ((1 - crossing.u) * length < reach_pixels) break;
    joints.push(joint_at(tablet_document, project, crossing, reach_pixels));
    u = crossing.u;
  }
  return joints;
}

type Crossing = { u: number; stroke: StrokeId; t: number; screen: V2 };

// The first place after `after_u` where the drag passes over one of `stroke_ids` on screen.
function first_crossing(
  tablet_document: TabletDocument, project: (world: V3) => V2 | null, from: V2, to: V2,
  stroke_ids: readonly StrokeId[], after_u: number,
): Crossing | null {
  let best: Crossing | null = null;
  for (const stroke_id of stroke_ids) {
    const points = stroke_control_points(stroke_by_id(tablet_document, stroke_id), tablet_document);
    let previous: V2 | null = null;
    for (let index = 0; index <= BORDER_SAMPLES; index++) {
      const current = project(bezier_point(points, index / BORDER_SAMPLES));
      if (previous !== null && current !== null) {
        const hit = segments_cross(from, to, previous, current);
        if (hit !== null && hit.u > after_u && hit.u < 1 && (best === null || hit.u < best.u)) {
          best = { u: hit.u, stroke: stroke_id, t: (index - 1 + hit.s) / BORDER_SAMPLES, screen: { x: from.x + (to.x - from.x) * hit.u, y: from.y + (to.y - from.y) * hit.u } };
        }
      }
      previous = current;
    }
  }
  return best;
}

// Where segment a0-a1 crosses segment b0-b1: u along a, s along b, both in [0, 1].
function segments_cross(a0: V2, a1: V2, b0: V2, b1: V2): { u: number; s: number } | null {
  const ax = a1.x - a0.x, ay = a1.y - a0.y;
  const bx = b1.x - b0.x, by = b1.y - b0.y;
  const denominator = ax * by - ay * bx;
  if (Math.abs(denominator) < 1e-12) return null;
  const cx = b0.x - a0.x, cy = b0.y - a0.y;
  const u = (cx * by - cy * bx) / denominator;
  const s = (cx * ay - cy * ax) / denominator;
  if (u < 0 || u > 1 || s < 0 || s > 1) return null;
  return { u, s };
}

// The crossing as a joint: the nearest existing point of the border line within reach on
// screen (its ends, or a point pinned on it), else a new point pinned at the crossing.
function joint_at(tablet_document: TabletDocument, project: (world: V3) => V2 | null, crossing: Crossing, reach_pixels: number): LineJoint {
  const stroke = stroke_by_id(tablet_document, crossing.stroke);
  const candidates: VertexId[] = [stroke.p0_vertex, stroke.p3_vertex];
  for (const pin of tablet_document.vertex_pins) if (pin.host_stroke === stroke.id) candidates.push(pin.vertex);
  let nearest: { vertex: VertexId; distance: number } | null = null;
  for (const vertex of candidates) {
    const screen = project(vertex_position(tablet_document, vertex));
    if (screen === null) continue;
    const distance = Math.hypot(screen.x - crossing.screen.x, screen.y - crossing.screen.y);
    if (distance <= reach_pixels && (nearest === null || distance < nearest.distance)) nearest = { vertex, distance };
  }
  if (nearest !== null) return { kind: "vertex", vertex: nearest.vertex };
  return { kind: "stroke", stroke: crossing.stroke, t: crossing.t };
}
