// Patch fill (plan-tablet-multi-select-patch.md). A patch stores only a set
// of strokes; everything else is derived here every frame, so the fill
// follows edits live. The strokes are chained head-to-tail by their shared
// vertices into a closed loop, the loop is cut into logical *sides* at its
// corners — a corner is a junction with no smooth knot between the two
// strokes meeting there, so a knotted chain reads as one side — and the side
// count picks the fill: 2 sides = ruled loft, 4 sides = Coons, 3 sides =
// Coons with the fourth side collapsed to a corner. Two strokes that don't
// close a loop are the one exception: a plain loft between them.
// 5+ sides: TODO midpoint subdivision (plan Q7), drawn as nothing now.
// Shading is a headlight: brightness from the surface normal vs the camera
// forward, two-sided. The sketchpad's fills carry their base color and unit
// normal per vertex (the `_with_normals` builders) and the shader lights them
// (render.ts), so a camera move needs no new mesh; the CPU-baked builders
// (append_patch_mesh, append_grid_mesh, ...) compute the same colors.

import { OrbitCamera, camera_basis, camera_eye, camera_screen_projector } from "./camera";
import { CrossSection, is_cut_away } from "./cross_section";
import { Layer, Patch, PatchId, SmoothKnot, StartLine, Stroke, StrokeControlPoints, StrokeId, TabletDocument, VertexId, bezier_point, bezier_tangent, bone_is_turned_by_page, pose_key, pose_moves_strokes, enforce_midline, enforce_smooth_knot, fallback_perpendicular, forget_blinked_vertex_positions, mirrored_across_midline, move_vertex, move_vertex_continuing_lines, patch_has_mirrored_picture, patch_layer, pins_on_stroke, set_blinked_vertex_world_position, set_stroke_single_handle_point, set_stroke_world_handle_offsets, smooth_knots_at_vertex, stroke_by_id, stroke_control_points, stroke_drawn_control_points_of_side, surface_pin_by_vertex, unpin_vertices, vertex_by_id, vertex_is_on_midline, vertex_is_pinned, vertex_position } from "./document";
import { V2, V3, v3, v3_add, v3_cross, v3_dot, v3_length, v3_lerp, v3_normalize, v3_scale, v3_sub } from "./math";
import { ray_triangle_distance } from "./reference_skull_view";
import { SURFACE_AMBIENT } from "./render";
import { ONE_LEVEL_SHADED_NORMAL_LENGTH, UNLIT_NORMAL_WITH_DIRECTION_LENGTH, VertexSink, push_shaded_surface_vertex, push_vertex } from "./vertex_sink";

// LOFT_SAMPLES_ALONG_RAILS, COONS_GRID, ON_SURFACE_STROKE_SAMPLES and ribbon.ts RIBBON_SAMPLES were
// halved together for speed (2026-12-25, ~/notes/tasks/autodraw_draw_as_data/plan-lower-res.md; before:
// 24, 16, 24 and 48). Some small shadows and crease lines lose detail.
const LOFT_SAMPLES_ALONG_RAILS = 12;
const LOFT_ROWS_ACROSS = 4;
const COONS_GRID = 8; // grid cells per side

// Level of detail: a small patch is drawn on a coarse grid. Only drawn: what is fitted, stored or
// projected reads the full grid (PatchGeometry `grid`, patch_surface_grid).
const SMALL_PATCH_LONGEST_SIDE = 0.02; // meters: a patch whose longest side is shorter is small
const COARSE_GRID = 4; // grid cells per side of a small patch; COONS_GRID is a multiple of it

// A vertex where the loop may switch from one stroke to another: one of the
// stroke's endpoints (t = 0 / 1) or a vertex pinned to it
// (plan-patch-subcurve-boundary.md Q1).
export type Junction = { vertex: VertexId; t: number };
// The piece of a stroke the loop runs along, from the `start` junction to the
// `end` junction — the whole cubic when both are endpoints, a sub-curve when
// either is a pin. `reversed` = the piece runs against the stroke's own
// direction (end.t < start.t).
export type OrientedStroke = { stroke: Stroke; start: Junction; end: Junction; reversed: boolean };
// One logical side of the loop: a run of strokes between two corners, in
// loop order, each oriented to run forward along the loop.
export type Side = OrientedStroke[];
type Color = { r: number; g: number; b: number };

function oriented_between(stroke: Stroke, start: Junction, end: Junction): OrientedStroke {
  return { stroke, start, end, reversed: end.t < start.t };
}

function whole_stroke(stroke: Stroke, reversed: boolean): OrientedStroke {
  const p0: Junction = { vertex: stroke.p0_vertex, t: 0 };
  const p3: Junction = { vertex: stroke.p3_vertex, t: 1 };
  return reversed ? oriented_between(stroke, p3, p0) : oriented_between(stroke, p0, p3);
}

// Endpoints first so whole strokes are preferred by the search below.
function stroke_junctions(stroke: Stroke, tablet_document: TabletDocument): Junction[] {
  const junctions: Junction[] = [{ vertex: stroke.p0_vertex, t: 0 }, { vertex: stroke.p3_vertex, t: 1 }];
  for (const pin of pins_on_stroke(tablet_document, stroke.id)) junctions.push({ vertex: pin.vertex, t: pin.t });
  return junctions;
}

function start_vertex(oriented: OrientedStroke): VertexId {
  return oriented.start.vertex;
}

function end_vertex(oriented: OrientedStroke): VertexId {
  return oriented.end.vertex;
}

// Chain the strokes head-to-tail by shared vertex ids into a closed loop,
// starting from the first stroke as drawn. A stroke may be entered or left at
// any of its junctions, so a loop can use just the piece of a stroke between two
// of them (Q1); each stroke is used once. Depth-first over (stroke, entry,
// exit) — a patch has a handful of strokes — returning the first closed
// chain, whole strokes tried before sub-curves (Q2). Null if some stroke
// doesn't connect or no chain closes.
export function chain_into_loop(strokes: Stroke[], tablet_document: TabletDocument): OrientedStroke[] | null {
  const search = (loop: OrientedStroke[], remaining: Stroke[]): OrientedStroke[] | null => {
    const loop_end = end_vertex(loop[loop.length - 1]);
    if (remaining.length === 0) return loop_end === start_vertex(loop[0]) ? loop : null;
    for (let i = 0; i < remaining.length; i++) {
      const stroke = remaining[i];
      const junctions = stroke_junctions(stroke, tablet_document);
      const entry = junctions.find((junction) => junction.vertex === loop_end);
      if (entry === undefined) continue;
      const rest = remaining.filter((_, j) => j !== i);
      for (const exit of junctions) {
        if (exit === entry) continue;
        const found = search([...loop, oriented_between(stroke, entry, exit)], rest);
        if (found !== null) return found;
      }
    }
    return null;
  };
  const first = strokes[0];
  const first_junctions = stroke_junctions(first, tablet_document);
  for (const start of first_junctions) {
    for (const end of first_junctions) {
      if (start === end) continue;
      const found = search([oriented_between(first, start, end)], strokes.slice(1));
      if (found !== null) return found;
    }
  }
  return null;
}

// The loop that extrude takes (plan-tablet-extrude-a-loop-of-lines.md Q6, Q7): the lines
// in chain order, each a whole line, or the reason there is none, worded for the status
// line. `stroke_ids` are the selected lines, or the border of the selected patch.
// Whole lines only: every end vertex is used by exactly two of the lines, so a border
// that runs along a piece of a line (between pins) is refused as not closing. A midline
// line or vertex is refused: its copy would be pulled back onto x = 0 (Q7).
export function loop_to_extrude(
  tablet_document: TabletDocument, stroke_ids: readonly StrokeId[],
): { loop: OrientedStroke[] } | { reason: string } {
  if (stroke_ids.length === 0) return { reason: "extrude: select the lines of a closed loop, or a patch" };
  const strokes = stroke_ids.map((id) => stroke_by_id(tablet_document, id));
  if (strokes.some((stroke) => stroke.midline === true)) return { reason: "extrude: a line of the loop is on the midline" };
  const lines_at_vertex = new Map<VertexId, Stroke[]>();
  for (const stroke of strokes) {
    for (const vertex of [stroke.p0_vertex, stroke.p3_vertex]) {
      const lines = lines_at_vertex.get(vertex) ?? [];
      lines.push(stroke);
      lines_at_vertex.set(vertex, lines);
    }
  }
  for (const vertex of lines_at_vertex.keys()) {
    if (vertex_by_id(tablet_document, vertex).midline === true) return { reason: "extrude: a vertex of the loop is on the midline" };
  }
  // A line closed on itself is one line and one vertex: its side patch would have the
  // same joining line twice.
  if (strokes.some((stroke) => stroke.p0_vertex === stroke.p3_vertex)) return { reason: "extrude: a loop of one line cannot be extruded" };
  for (const lines of lines_at_vertex.values()) {
    if (lines.length !== 2) return { reason: "extrude: the lines do not close into a loop" };
  }
  // Every vertex has two lines, so the lines fall into closed rings; walk the first one.
  const reached = new Set<StrokeId>([strokes[0].id]);
  const to_visit: Stroke[] = [strokes[0]];
  while (to_visit.length > 0) {
    const stroke = to_visit.pop()!;
    for (const vertex of [stroke.p0_vertex, stroke.p3_vertex]) {
      for (const next of lines_at_vertex.get(vertex)!) {
        if (reached.has(next.id)) continue;
        reached.add(next.id);
        to_visit.push(next);
      }
    }
  }
  if (reached.size !== strokes.length) return { reason: "extrude: the lines form more than one loop" };
  const loop = chain_into_loop(strokes, tablet_document);
  // With two lines at every vertex the first chain found is of whole lines (endpoints
  // are tried before pins); the check keeps a pin on a line from slipping a piece in.
  const is_whole = (oriented: OrientedStroke): boolean =>
    (oriented.start.t === 0 || oriented.start.t === 1) && (oriented.end.t === 0 || oriented.end.t === 1);
  if (loop === null || !loop.every(is_whole)) return { reason: "extrude: the lines do not close into a loop" };
  return { loop };
}

// The loop normal (Q3): Newell's method over points sampled along every line of the loop,
// walked in chain order. Unit length; its sign follows the chain's direction (right hand).
// For a flat loop it is the plane's normal; for a bent one, a best-fit normal. Null when
// the loop has no area seen from any side (all its points on one line).
export function loop_normal(tablet_document: TabletDocument, loop: readonly OrientedStroke[]): V3 | null {
  const SAMPLES_PER_LINE = 16;
  const points: V3[] = [];
  for (const oriented of loop) {
    const control_points = stroke_control_points(oriented.stroke, tablet_document);
    // The piece's end is the next piece's start: not sampled twice.
    for (let i = 0; i < SAMPLES_PER_LINE; i++) {
      const t = oriented.start.t + (oriented.end.t - oriented.start.t) * (i / SAMPLES_PER_LINE);
      points.push(bezier_point(control_points, t));
    }
  }
  let normal = v3(0, 0, 0);
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    normal = v3_add(normal, v3((a.y - b.y) * (a.z + b.z), (a.z - b.z) * (a.x + b.x), (a.x - b.x) * (a.y + b.y)));
  }
  if (v3_length(normal) < 1e-12) return null;
  return v3_normalize(normal);
}

function strokes_are_smooth_at(tablet_document: TabletDocument, vertex: VertexId, a: Stroke, b: Stroke): boolean {
  return smooth_knots_at_vertex(tablet_document, vertex).some(
    (knot) => (knot.stroke_a === a.id && knot.stroke_b === b.id) || (knot.stroke_a === b.id && knot.stroke_b === a.id),
  );
}

// Cut the loop into sides at its corners. The first side starts at the first
// corner found so no side straddles the array seam. Null if the loop has no
// corner at all (a closed smooth ring has no sides to blend between).
export function cut_loop_into_sides(loop: OrientedStroke[], tablet_document: TabletDocument): Side[] | null {
  const count = loop.length;
  const is_corner_after = (i: number): boolean => {
    const next = loop[(i + 1) % count];
    return !strokes_are_smooth_at(tablet_document, end_vertex(loop[i]), loop[i].stroke, next.stroke);
  };
  let first_corner = -1;
  for (let i = 0; i < count; i++) {
    if (is_corner_after(i)) {
      first_corner = i;
      break;
    }
  }
  if (first_corner === -1) return null;
  const sides: Side[] = [];
  let side: Side = [];
  for (let step = 1; step <= count; step++) {
    const i = (first_corner + step) % count;
    side.push(loop[i]);
    if (is_corner_after(i)) {
      sides.push(side);
      side = [];
    }
  }
  return sides;
}

// Position and forward tangent at parameter u in [0, 1] along a whole side,
// each stroke piece taking an equal share of the parameter range (Q4).
// `points_of` lets a caller that evaluates many points reuse control points
// (fill_surface_function); vertex positions go through bone matrices.
function side_point(
  side: Side, tablet_document: TabletDocument, u: number,
  points_of: (stroke: Stroke) => StrokeControlPoints = (stroke) => stroke_control_points(stroke, tablet_document),
): { position: V3; tangent: V3 } {
  const { oriented, t } = side_piece_at(side, u);
  const points = points_of(oriented.stroke);
  const tangent = bezier_tangent(points, t);
  return { position: bezier_point(points, t), tangent: oriented.reversed ? v3_scale(tangent, -1) : tangent };
}

// The stroke piece of `side` at side parameter u in [0, 1] and the stroke parameter t
// there, as side_point reads them: u = 1 is the end of the last piece, and a u where two
// pieces meet is the start of the later one.
export function side_piece_at(side: Side, u: number): { oriented: OrientedStroke; t: number } {
  const scaled = Math.min(u * side.length, side.length - 1e-9);
  const oriented = side[Math.floor(scaled)];
  const local = scaled - Math.floor(scaled);
  return { oriented, t: oriented.start.t + (oriented.end.t - oriented.start.t) * local };
}

function sample_side(side: Side, tablet_document: TabletDocument, sample_count: number): { position: V3; tangent: V3 }[] {
  const samples = [];
  for (let i = 0; i <= sample_count; i++) samples.push(side_point(side, tablet_document, i / sample_count));
  return samples;
}

function reversed_side(side: Side): Side {
  return side.map((oriented) => oriented_between(oriented.stroke, oriented.end, oriented.start)).reverse();
}

// Two detached rails drawn in opposite directions would twist the loft;
// detect by comparing endpoint pairings and reverse rail B when crossed.
function rails_are_crossed(rail_a: Stroke, rail_b: Stroke, tablet_document: TabletDocument): boolean {
  const a_start = vertex_position(tablet_document, rail_a.p0_vertex);
  const a_end = vertex_position(tablet_document, rail_a.p3_vertex);
  const b_start = vertex_position(tablet_document, rail_b.p0_vertex);
  const b_end = vertex_position(tablet_document, rail_b.p3_vertex);
  const straight = v3_length(v3_sub(a_start, b_start)) + v3_length(v3_sub(a_end, b_end));
  const crossed = v3_length(v3_sub(a_start, b_end)) + v3_length(v3_sub(a_end, b_start));
  return crossed < straight;
}

function brightness_of_normal(cross: V3, camera_forward: V3): number {
  if (v3_length(cross) < 1e-11) return 1;
  return SURFACE_AMBIENT + (1 - SURFACE_AMBIENT) * Math.abs(v3_dot(v3_normalize(cross), camera_forward));
}

function push_shaded_vertex(position: V3, brightness: number, color: Color, out: VertexSink): void {
  push_vertex(out, position, { r: color.r * brightness, g: color.g * brightness, b: color.b * brightness });
}

// Ruled surface P(u, v) = lerp(A(u), B(u), v), both sides running the same
// way — normals from the analytic partials.
function append_loft_mesh(side_a: Side, side_b: Side, tablet_document: TabletDocument, camera: OrbitCamera, color: Color, out: VertexSink): void {
  const rails = sample_loft_rails(side_a, side_b, tablet_document);
  append_loft_mesh_from_rails(rails, camera, color, out);
}

// The two sides of a loft sampled at LOFT_SAMPLES_ALONG_RAILS + 1 points each: all the
// loft mesh and the loft grid are built from.
type RailSample = { position: V3; tangent: V3 };
type LoftRails = { samples_a: RailSample[]; samples_b: RailSample[] };

function sample_loft_rails(side_a: Side, side_b: Side, tablet_document: TabletDocument): LoftRails {
  const samples_a = sample_side(side_a, tablet_document, LOFT_SAMPLES_ALONG_RAILS);
  const samples_b = sample_side(side_b, tablet_document, LOFT_SAMPLES_ALONG_RAILS);
  return { samples_a, samples_b };
}

function append_loft_mesh_from_rails(rails: LoftRails, camera: OrbitCamera, color: Color, out: VertexSink): void {
  const samples_a = rails.samples_a;
  const samples_b = rails.samples_b;
  const camera_forward = camera_basis(camera).forward;
  const shaded = (u: number, v: number): { position: V3; brightness: number } => {
    const a = samples_a[u];
    const b = samples_b[u];
    const t = v / LOFT_ROWS_ACROSS;
    const du = v3_lerp(a.tangent, b.tangent, t);
    const dv = v3_sub(b.position, a.position);
    return { position: v3_lerp(a.position, b.position, t), brightness: brightness_of_normal(v3_cross(du, dv), camera_forward) };
  };
  for (let v = 0; v < LOFT_ROWS_ACROSS; v++) {
    for (let u = 0; u < LOFT_SAMPLES_ALONG_RAILS; u++) {
      const corner_00 = shaded(u, v);
      const corner_10 = shaded(u + 1, v);
      const corner_11 = shaded(u + 1, v + 1);
      const corner_01 = shaded(u, v + 1);
      for (const corner of [corner_00, corner_10, corner_11, corner_00, corner_11, corner_01]) {
        push_shaded_vertex(corner.position, corner.brightness, color, out);
      }
    }
  }
}

// A patch surface sampled on a regular (u, v) grid: positions[i][j] is the
// point at u = i / columns, v = j / rows. Shared by the mesh and the contour
// extraction (contour.ts), so both see the exact same surface.
// `border_normals` (Coons patches of strokes only, plan-shading-seams Q10): the surface's own
// normal at the points of the grid's outer ring, null inside and where it is undefined (a
// collapsed corner). Its sign is arbitrary; the picture view's shading reads it in place of
// the one-sided difference there, so two patches that meet smoothly shade the same at
// their seam.
export type SurfaceGrid = { columns: number; rows: number; positions: V3[][]; border_normals?: (V3 | null)[][] };

// Cubically blended Coons surface over four sides in loop order (plan-shading-seams: the
// cubic blend). Sample-based: each side is presampled on the grid resolution and blended
// directly, so the patch hugs the drawn boundaries exactly at the borders. Sides share
// their corner vertices (chained by id), so the corners are exact.
// Three sides: the left side is a constant point at the bottom-left corner,
// which the blend degenerates into a triangle fan there (zero-area cells,
// normal falls back to flat shading).
function coons_surface_grid(sides: Side[], tablet_document: TabletDocument): SurfaceGrid {
  const cells = COONS_GRID;
  // Loop traversal order: bottom (s 0→1), right (t 0→1), top and left run
  // backwards along the loop, so index from the far end when reading them.
  const samples = (side: Side) => sample_side(side, tablet_document, cells);
  const bottom = samples(sides[0]);
  const right = samples(sides[1]);
  const top_backwards = samples(sides[2]);
  const left_backwards = sides.length === 4 ? samples(sides[3]) : null;
  const frame = coons_frame(sides, tablet_document);
  const left_position = (j: number): V3 => (left_backwards === null ? frame.corner_00 : left_backwards[cells - j].position);
  // The crossing directions depend on u only (bottom and top) or on v only (left and right):
  // computed once per column and row, not at every grid point.
  const across_bottom_top = Array.from({ length: cells + 1 }, (_, i) => crossing_direction_at_u(frame, i / cells));
  const across_left_right = Array.from({ length: cells + 1 }, (_, j) => crossing_direction_at_v(frame, j / cells));
  const positions: V3[][] = [];
  for (let i = 0; i <= cells; i++) {
    const column: V3[] = [];
    for (let j = 0; j <= cells; j++) {
      column.push(cubic_coons_point(frame, bottom[i].position, top_backwards[cells - i].position, left_position(j), right[j].position, across_bottom_top[i], across_left_right[j], i / cells, j / cells));
    }
    positions.push(column);
  }
  // The normal at the border: the side's own direction there crossed with the direction in
  // which the surface crosses it (exactly `crossing_direction`, see cubic_coons_point).
  const normal = (along: V3, across: V3): V3 | null => {
    const cross = v3_cross(along, across);
    return v3_length(cross) < 1e-11 ? null : cross;
  };
  const border_normals: (V3 | null)[][] = [];
  for (let i = 0; i <= cells; i++) {
    const column: (V3 | null)[] = new Array<V3 | null>(cells + 1).fill(null);
    column[0] = normal(bottom[i].tangent, across_bottom_top[i].bottom);
    column[cells] = normal(top_backwards[cells - i].tangent, across_bottom_top[i].top);
    border_normals.push(column);
  }
  for (let j = 1; j < cells; j++) {
    border_normals[0][j] = left_backwards === null ? null : normal(across_left_right[j].left, left_backwards[cells - j].tangent);
    border_normals[cells][j] = normal(across_left_right[j].right, right[j].tangent);
  }
  return { columns: cells, rows: cells, positions, border_normals };
}

// What the cubic blend reads besides the sides' positions: the four corners, and the
// derivative d/du of each side at its two ends, in the blend's directions (bottom and top run
// with u, left and right with v).
type CoonsFrame = {
  corner_00: V3; corner_10: V3; corner_11: V3; corner_01: V3;
  derivatives: {
    bottom_start: V3; bottom_end: V3; top_start: V3; top_end: V3;
    left_start: V3; left_end: V3; right_start: V3; right_end: V3;
  };
};

function coons_frame(
  sides: Side[], tablet_document: TabletDocument,
  points_of: (stroke: Stroke) => StrokeControlPoints = (stroke) => stroke_control_points(stroke, tablet_document),
): CoonsFrame {
  const at_start = (side: Side): V3 => side_derivative(side, points_of, true);
  const at_end = (side: Side): V3 => side_derivative(side, points_of, false);
  const zero = v3(0, 0, 0);
  // Top and left run backwards along the loop, hence their swapped ends and minus signs.
  const derivatives = {
    bottom_start: at_start(sides[0]), bottom_end: at_end(sides[0]),
    right_start: at_start(sides[1]), right_end: at_end(sides[1]),
    top_start: v3_scale(at_end(sides[2]), -1), top_end: v3_scale(at_start(sides[2]), -1),
    left_start: sides.length === 4 ? v3_scale(at_end(sides[3]), -1) : zero,
    left_end: sides.length === 4 ? v3_scale(at_start(sides[3]), -1) : zero,
  };
  const corner = (side: Side, at_side_start: boolean): V3 => side_point(side, tablet_document, at_side_start ? 0 : 1, points_of).position;
  return { corner_00: corner(sides[0], true), corner_10: corner(sides[0], false), corner_11: corner(sides[1], false), corner_01: corner(sides[2], false), derivatives };
}

// d/du of a side at its start (u = 0) or end (u = 1), in the side's own parameter: each piece
// takes 1 / side.length of u (side_piece_at), so the stroke's dB/dt is multiplied by the
// piece's t range and by the piece count (facts F14 of plan-shading-seams).
function side_derivative(side: Side, points_of: (stroke: Stroke) => StrokeControlPoints, at_side_start: boolean): V3 {
  const oriented = at_side_start ? side[0] : side[side.length - 1];
  const points = points_of(oriented.stroke);
  const t = at_side_start ? oriented.start.t : oriented.end.t;
  return v3_scale(bezier_tangent(points, t), (oriented.end.t - oriented.start.t) * side.length);
}

// The cubic (Hermite) weights of a point and a direction at each end, at t in [0, 1].
function hermite_weights(t: number): { p0: number; p1: number; d0: number; d1: number } {
  return { p0: 2 * t * t * t - 3 * t * t + 1, p1: -2 * t * t * t + 3 * t * t, d0: t * t * t - 2 * t * t + t, d1: t * t * t - t * t };
}

// The direction in which the surface crosses one side, at parameter t along that side: the two
// corners' directions (unit vectors) and their lengths, each mixed with the cubic weights. Mixed
// apart so that two patches whose crossing strokes are G1 continuous agree on the line,
// whatever the handle lengths.
function crossing_direction(direction_at_start: V3, direction_at_end: V3, t: number): V3 {
  const weights = hermite_weights(t);
  const unit = (a: V3): V3 => (v3_length(a) === 0 ? a : v3_scale(a, 1 / v3_length(a)));
  const direction = v3_add(v3_scale(unit(direction_at_start), weights.p0), v3_scale(unit(direction_at_end), weights.p1));
  const size = v3_length(direction_at_start) * weights.p0 + v3_length(direction_at_end) * weights.p1;
  return v3_scale(direction, size);
}

// The directions in which the surface crosses its bottom and top side at u (they depend on u
// only), and its left and right side at v (on v only).
type CrossingDirectionAtU = { bottom: V3; top: V3 };
type CrossingDirectionAtV = { left: V3; right: V3 };

function crossing_direction_at_u(frame: CoonsFrame, u: number): CrossingDirectionAtU {
  const d = frame.derivatives;
  return { bottom: crossing_direction(d.left_start, d.right_start, u), top: crossing_direction(d.left_end, d.right_end, u) };
}

function crossing_direction_at_v(frame: CoonsFrame, v: number): CrossingDirectionAtV {
  const d = frame.derivatives;
  return { left: crossing_direction(d.bottom_start, d.top_start, v), right: crossing_direction(d.bottom_end, d.top_end, v) };
}

// The cubic blend at (u, v), from the four sides' points there: a Coons patch with cubic
// blending and no twist at the corners (cubic_blend in
// ~/notes/tasks/autodraw_shading_seams/figure-seam-new-blend.html). The one blend of a patch:
// the grid and fill_surface_function both call it. At the bottom border its derivative across
// is exactly crossing_direction(left_start, right_start, u), and likewise at the other three.
// The four crossing directions come in from the caller (crossing_direction_at_u,
// crossing_direction_at_v), so the grid computes them once per column and row.
function cubic_coons_point(
  frame: CoonsFrame, bottom: V3, top: V3, left: V3, right: V3,
  across_bottom_top: CrossingDirectionAtU, across_left_right: CrossingDirectionAtV, u: number, v: number,
): V3 {
  const d = frame.derivatives;
  const hu = hermite_weights(u), hv = hermite_weights(v);
  const combine = (a: V3, wa: number, b: V3, wb: number, c: V3, wc: number, e: V3, we: number): V3 =>
    v3_add(v3_add(v3_scale(a, wa), v3_scale(b, wb)), v3_add(v3_scale(c, wc), v3_scale(e, we)));
  // Across u: between the left and the right side.
  const across_u = combine(left, hu.p0, right, hu.p1, across_left_right.left, hu.d0, across_left_right.right, hu.d1);
  // Across v: between the bottom and the top side.
  const across_v = combine(bottom, hv.p0, top, hv.p1, across_bottom_top.bottom, hv.d0, across_bottom_top.top, hv.d1);
  // What the two have in common, taken off once: the corners and their directions.
  const column = (corner_low: V3, corner_high: V3, along_low: V3, along_high: V3): V3 =>
    combine(corner_low, hv.p0, corner_high, hv.p1, along_low, hv.d0, along_high, hv.d1);
  const common = combine(
    column(frame.corner_00, frame.corner_01, d.left_start, d.left_end), hu.p0,
    column(frame.corner_10, frame.corner_11, d.right_start, d.right_end), hu.p1,
    v3_add(v3_scale(d.bottom_start, hv.p0), v3_scale(d.top_start, hv.p1)), hu.d0,
    v3_add(v3_scale(d.bottom_end, hv.p0), v3_scale(d.top_end, hv.p1)), hu.d1,
  );
  return v3_sub(v3_add(across_u, across_v), common);
}

// The blend of coons_surface_grid from its four sides already sampled at `cells` + 1 points
// each, in loop order (bottom, right, top backwards, left backwards). Split out of
// coons_surface_grid unchanged (2026-12-07) so first_block_on_mesh.ts fills its block's patches
// the same way from curves that are not strokes of a document.
// Since plan-shading-seams (2026-12-20) this is the straight (bilinear) blend, kept only for
// first_block_on_mesh.ts: its curves have no strokes to take the directions of the cubic blend from.
export function coons_grid_from_side_samples(bottom: V3[], right: V3[], top_backwards: V3[], left_backwards: V3[], cells: number): SurfaceGrid {
  const top = (i: number): V3 => top_backwards[cells - i];
  const left = (j: number): V3 => left_backwards[cells - j];
  const corner_00 = bottom[0];
  const corner_10 = bottom[cells];
  const corner_11 = right[cells];
  const corner_01 = top(0);

  const surface_point = (i: number, j: number): V3 => {
    const s = i / cells;
    const t = j / cells;
    const ruled = v3_add(v3_lerp(bottom[i], top(i), t), v3_lerp(left(j), right[j], s));
    const bilinear = v3_add(
      v3_add(v3_scale(corner_00, (1 - s) * (1 - t)), v3_scale(corner_10, s * (1 - t))),
      v3_add(v3_scale(corner_01, (1 - s) * t), v3_scale(corner_11, s * t)),
    );
    return v3_sub(ruled, bilinear);
  };

  const grid_positions: V3[][] = [];
  for (let i = 0; i <= cells; i++) {
    const column: V3[] = [];
    for (let j = 0; j <= cells; j++) column.push(surface_point(i, j));
    grid_positions.push(column);
  }
  return { columns: cells, rows: cells, positions: grid_positions };
}

// The loft as a grid: rows are the lerp steps between the two rails.
function loft_surface_grid(side_a: Side, side_b: Side, tablet_document: TabletDocument): SurfaceGrid {
  return loft_surface_grid_from_rails(sample_loft_rails(side_a, side_b, tablet_document));
}

function loft_surface_grid_from_rails(rails: LoftRails): SurfaceGrid {
  const samples_a = rails.samples_a;
  const samples_b = rails.samples_b;
  const grid_positions: V3[][] = [];
  for (let u = 0; u <= LOFT_SAMPLES_ALONG_RAILS; u++) {
    const column: V3[] = [];
    for (let v = 0; v <= LOFT_ROWS_ACROSS; v++) column.push(v3_lerp(samples_a[u].position, samples_b[u].position, v / LOFT_ROWS_ACROSS));
    grid_positions.push(column);
  }
  return { columns: LOFT_SAMPLES_ALONG_RAILS, rows: LOFT_ROWS_ACROSS, positions: grid_positions };
}

export function append_grid_mesh(grid: SurfaceGrid, camera: OrbitCamera, color: Color, out: VertexSink): void {
  const camera_forward = camera_basis(camera).forward;
  const push_triangle = (a: V3, b: V3, c: V3) => {
    const brightness = brightness_of_normal(v3_cross(v3_sub(b, a), v3_sub(c, a)), camera_forward);
    for (const vertex of [a, b, c]) push_shaded_vertex(vertex, brightness, color, out);
  };
  for (let j = 0; j < grid.rows; j++) {
    for (let i = 0; i < grid.columns; i++) {
      const point_00 = grid.positions[i][j];
      const point_10 = grid.positions[i + 1][j];
      const point_11 = grid.positions[i + 1][j + 1];
      const point_01 = grid.positions[i][j + 1];
      push_triangle(point_00, point_10, point_11);
      push_triangle(point_00, point_11, point_01);
    }
  }
}

// The normal the shader lights (render.ts SHADED_SURFACE_VERTEX_SHADER): the unit
// `cross`, or zero (unlit) where brightness_of_normal falls back to brightness 1.
const UNLIT_NORMAL: V3 = { x: 0, y: 0, z: 0 };

function shading_normal(cross: V3): V3 {
  if (v3_length(cross) < 1e-11) return UNLIT_NORMAL;
  return v3_normalize(cross);
}

// The base color of each point of a surface grid, by its place [i][j] in `positions`.
type ColorOfGridPoint = (i: number, j: number) => Color;

// append_loft_mesh_from_rails in the shaded-surface layout: same vertices, the base
// color and the per-vertex normal in place of the baked color.
function append_loft_mesh_from_rails_with_normals(rails: LoftRails, color_of_point: ColorOfGridPoint, out: VertexSink): void {
  const samples_a = rails.samples_a;
  const samples_b = rails.samples_b;
  // NOTE: corner (u, v) is at loft_surface_grid_from_rails's positions[u][v], so a color
  // per point of the patch's grid is the color of the corner.
  const corner = (u: number, v: number): { position: V3; normal: V3; color: Color } => {
    const a = samples_a[u];
    const b = samples_b[u];
    const t = v / LOFT_ROWS_ACROSS;
    const du = v3_lerp(a.tangent, b.tangent, t);
    const dv = v3_sub(b.position, a.position);
    return { position: v3_lerp(a.position, b.position, t), normal: shading_normal(v3_cross(du, dv)), color: color_of_point(u, v) };
  };
  for (let v = 0; v < LOFT_ROWS_ACROSS; v++) {
    for (let u = 0; u < LOFT_SAMPLES_ALONG_RAILS; u++) {
      const corner_00 = corner(u, v);
      const corner_10 = corner(u + 1, v);
      const corner_11 = corner(u + 1, v + 1);
      const corner_01 = corner(u, v + 1);
      for (const vertex of [corner_00, corner_10, corner_11, corner_00, corner_11, corner_01]) {
        push_shaded_surface_vertex(out, vertex.position, vertex.color, vertex.normal);
      }
    }
  }
}

// append_grid_mesh in the shaded-surface layout: one normal per triangle.
export function append_grid_mesh_with_normals(grid: SurfaceGrid, color: Color, out: VertexSink): void {
  append_grid_mesh_with_normals_and_point_colors(grid, () => color, out);
}

// append_grid_mesh_with_normals with a base color per grid point (difference shading).
export function append_grid_mesh_with_normals_and_point_colors(grid: SurfaceGrid, color_of_point: ColorOfGridPoint, out: VertexSink): void {
  const push_triangle = (a: V3, color_a: Color, b: V3, color_b: Color, c: V3, color_c: Color) => {
    const normal = shading_normal(v3_cross(v3_sub(b, a), v3_sub(c, a)));
    push_shaded_surface_vertex(out, a, color_a, normal);
    push_shaded_surface_vertex(out, b, color_b, normal);
    push_shaded_surface_vertex(out, c, color_c, normal);
  };
  for (let j = 0; j < grid.rows; j++) {
    for (let i = 0; i < grid.columns; i++) {
      const point_00 = grid.positions[i][j];
      const point_10 = grid.positions[i + 1][j];
      const point_11 = grid.positions[i + 1][j + 1];
      const point_01 = grid.positions[i][j + 1];
      const color_00 = color_of_point(i, j);
      const color_10 = color_of_point(i + 1, j);
      const color_11 = color_of_point(i + 1, j + 1);
      const color_01 = color_of_point(i, j + 1);
      push_triangle(point_00, color_00, point_10, color_10, point_11, color_11);
      push_triangle(point_00, color_00, point_11, color_11, point_01, color_01);
    }
  }
}

// append_flat_grid_mesh in the shaded-surface layout: one normal per triangle, of length
// UNLIT_NORMAL_WITH_DIRECTION_LENGTH, so the color is drawn as is.
export function append_flat_grid_mesh_with_normals(grid: SurfaceGrid, color: Color, out: VertexSink): void {
  const push_triangle = (a: V3, b: V3, c: V3) => {
    const normal = v3_scale(shading_normal(v3_cross(v3_sub(b, a), v3_sub(c, a))), UNLIT_NORMAL_WITH_DIRECTION_LENGTH);
    for (const vertex of [a, b, c]) push_shaded_surface_vertex(out, vertex, color, normal);
  };
  for (let j = 0; j < grid.rows; j++) {
    for (let i = 0; i < grid.columns; i++) {
      const point_00 = grid.positions[i][j];
      const point_10 = grid.positions[i + 1][j];
      const point_11 = grid.positions[i + 1][j + 1];
      const point_01 = grid.positions[i][j + 1];
      push_triangle(point_00, point_10, point_11);
      push_triangle(point_00, point_11, point_01);
    }
  }
}

// append_flat_grid_mesh_with_normals for the picture view's one-level shading: a normal per
// grid point (the cross of the grid's two directions there, one-sided at the rims), of length
// ONE_LEVEL_SHADED_NORMAL_LENGTH, so the shader's light test runs on a normal that turns
// smoothly across the triangles. Its sign follows the triangles' (b - a) x (c - a).
// `is_indexed`: each grid point is written once, column by column, for the triangles of
// write_grid_indices; otherwise the mesh is a triangle list.
export function append_one_level_shaded_grid_mesh(grid: SurfaceGrid, color: Color, is_indexed: boolean, out: VertexSink): void {
  const positions = grid.positions;
  const normals: V3[][] = [];
  for (let i = 0; i <= grid.columns; i++) {
    const column: V3[] = [];
    for (let j = 0; j <= grid.rows; j++) {
      const along_i = v3_sub(positions[Math.min(i + 1, grid.columns)][j], positions[Math.max(i - 1, 0)][j]);
      const along_j = v3_sub(positions[i][Math.min(j + 1, grid.rows)], positions[i][Math.max(j - 1, 0)]);
      const from_grid = v3_cross(along_i, along_j);
      // At the border the surface's own normal, turned to the grid's side (plan-shading-seams Q10).
      const exact = grid.border_normals?.[i][j] ?? null;
      const cross = exact === null ? from_grid : v3_dot(exact, from_grid) < 0 ? v3_scale(exact, -1) : exact;
      column.push(v3_scale(shading_normal(cross), ONE_LEVEL_SHADED_NORMAL_LENGTH));
    }
    normals.push(column);
  }
  const push_corner = (i: number, j: number) => push_shaded_surface_vertex(out, positions[i][j], color, normals[i][j]);
  if (is_indexed) {
    for (let i = 0; i <= grid.columns; i++) {
      for (let j = 0; j <= grid.rows; j++) push_corner(i, j);
    }
    return;
  }
  for (let j = 0; j < grid.rows; j++) {
    for (let i = 0; i < grid.columns; i++) {
      push_corner(i, j); push_corner(i + 1, j); push_corner(i + 1, j + 1);
      push_corner(i, j); push_corner(i + 1, j + 1); push_corner(i, j + 1);
    }
  }
}

// Writes the triangles of a grid whose points are vertices `first_vertex` on, column by column
// (append_one_level_shaded_grid_mesh), into `indices` from place `at`: two per cell, in the
// triangle list's order.
export function write_grid_indices(grid: SurfaceGrid, first_vertex: number, indices: Uint32Array, at: number): void {
  const vertex_of = (i: number, j: number): number => first_vertex + i * (grid.rows + 1) + j;
  let cursor = at;
  for (let j = 0; j < grid.rows; j++) {
    for (let i = 0; i < grid.columns; i++) {
      indices[cursor++] = vertex_of(i, j);
      indices[cursor++] = vertex_of(i + 1, j);
      indices[cursor++] = vertex_of(i + 1, j + 1);
      indices[cursor++] = vertex_of(i, j);
      indices[cursor++] = vertex_of(i + 1, j + 1);
      indices[cursor++] = vertex_of(i, j + 1);
    }
  }
}

// The fill a patch resolves to right now; null = nothing drawable (loop
// doesn't close, a ring with fewer than two corners). Exported for the node check.
export type PatchFill = { kind: "loft"; side_a: Side; side_b: Side } | { kind: "coons"; sides: Side[] };

export function resolve_patch_fill(patch: Patch, tablet_document: TabletDocument): PatchFill | null {
  const strokes = patch.strokes.map((id) => stroke_by_id(tablet_document, id));
  const loop = chain_into_loop(strokes, tablet_document);
  if (loop === null) {
    // Detached rails: whole strokes only, there is no shared vertex to say
    // where a sub-curve would start (Q5).
    if (strokes.length !== 2) return null;
    const crossed = rails_are_crossed(strokes[0], strokes[1], tablet_document);
    return { kind: "loft", side_a: [whole_stroke(strokes[0], false)], side_b: [whole_stroke(strokes[1], crossed)] };
  }
  const sides = cut_loop_into_sides(loop, tablet_document);
  if (sides === null || sides.length < 2) return null;
  // A lens: both sides run corner A → corner B once the second is reversed.
  if (sides.length === 2) return { kind: "loft", side_a: sides[0], side_b: reversed_side(sides[1]) };
  if (sides.length === 3 || sides.length === 4) return { kind: "coons", sides };
  return { kind: "coons", sides: sides_with_bends(sides, tablet_document) };
}

// Five or more sides (plan-five-sided-patch-surface Q1 A, Q2 A): the corner where the border
// turns least becomes a bend, and the two sides that meet there are read as one side, until
// four sides are left. Worked out on every resolve, nothing stored. Two corners that turn the
// same: the first in the loop's order, so the result does not depend on chance.
export function sides_with_bends(sides: Side[], tablet_document: TabletDocument): Side[] {
  const result = sides.slice();
  while (result.length > 4) {
    let least_index = 0;
    let least_turn = Infinity;
    for (let i = 0; i < result.length; i++) {
      const turn = turn_between_sides(result[i], result[(i + 1) % result.length], tablet_document);
      if (turn < least_turn) {
        least_turn = turn;
        least_index = i;
      }
    }
    if (least_index === result.length - 1) {
      // The bend is between the last side and the first: the joined side takes the first's place.
      result[0] = result[result.length - 1].concat(result[0]);
      result.pop();
    } else {
      result.splice(least_index, 2, result[least_index].concat(result[least_index + 1]));
    }
  }
  return result;
}

// The turn, in radians, at the corner where `arriving` ends and `leaving` starts: the angle
// between the direction the border arrives with and the one it leaves with (0 = straight on).
export function turn_between_sides(arriving: Side, leaving: Side, tablet_document: TabletDocument): number {
  const arrive = side_point(arriving, tablet_document, 1).tangent;
  const leave = side_point(leaving, tablet_document, 0).tangent;
  const lengths = Math.hypot(arrive.x, arrive.y, arrive.z) * Math.hypot(leave.x, leave.y, leave.z);
  if (lengths < 1e-12) return Math.PI;
  const cosine = (arrive.x * leave.x + arrive.y * leave.y + arrive.z * leave.z) / lengths;
  return Math.acos(Math.max(-1, Math.min(1, cosine)));
}

// The fill's surface as a function of (u, v) in [0, 1]²: the same blends the
// grids sample (coons_surface_grid, loft_surface_grid), evaluated anywhere, so
// a grid node and the point at its (u, v) coincide.
// Control points are read once: the function is meant for one burst of
// evaluations (a projection, a pin resolve) against an unchanging document.
function fill_surface_function(fill: PatchFill, tablet_document: TabletDocument): (u: number, v: number) => V3 {
  const control_points = new Map<Stroke, StrokeControlPoints>();
  const points_of = (stroke: Stroke): StrokeControlPoints => {
    let points = control_points.get(stroke);
    if (points === undefined) {
      points = stroke_control_points(stroke, tablet_document);
      control_points.set(stroke, points);
    }
    return points;
  };
  const at = (side: Side, u: number): V3 => side_point(side, tablet_document, u, points_of).position;
  if (fill.kind === "loft") return (u, v) => v3_lerp(at(fill.side_a, u), at(fill.side_b, u), v);
  // The same cubic blend as coons_surface_grid, at any (s, t).
  // The frame is made at the first call, not here: layer_surfaces makes this function for
  // every patch of a layer and project_onto_surface calls only a few of them.
  const sides = fill.sides;
  let frame_made: CoonsFrame | null = null;
  const frame = (): CoonsFrame => (frame_made ??= coons_frame(sides, tablet_document, points_of));
  const bottom = (s: number): V3 => at(sides[0], s);
  const right = (t: number): V3 => at(sides[1], t);
  const top = (s: number): V3 => at(sides[2], 1 - s);
  const left = sides.length === 4 ? (t: number): V3 => at(sides[3], 1 - t) : (): V3 => frame().corner_00;
  return (s, t) => cubic_coons_point(frame(), bottom(s), top(s), left(t), right(t), crossing_direction_at_u(frame(), s), crossing_direction_at_v(frame(), t), s, t);
}

// The point at (u, v) on the patch's current surface (plan-hairline-drawn-on-surface
// Q5: a vertex surface pin rides it); null when the patch has no fill.
export function patch_point(patch: Patch, tablet_document: TabletDocument, u: number, v: number): V3 | null {
  const fill = resolve_patch_fill(patch, tablet_document);
  return fill === null ? null : fill_surface_function(fill, tablet_document)(u, v);
}

// Points of the straight segment from `from` to `to` (both on the patch's border), at each
// of `fractions`, lifted onto the patch's surface (plan-shape-over-patches.md, a dividing
// line curves like the patch it divides). Each point is matched to the surface point at
// the same fraction of the way across in (u, v) between the two ends, and moved only
// along that point's surface normal: on a flat patch the segment stays straight where
// it was drawn, on a bulging one it rises onto the bulge. Rough on purpose: only the
// feel matters. Null when the patch has no fill.
export function segment_lifted_onto_patch(patch: Patch, tablet_document: TabletDocument, from: V3, to: V3, fractions: number[]): V3[] | null {
  const fill = resolve_patch_fill(patch, tablet_document);
  if (fill === null) return null;
  const surface = fill_surface_function(fill, tablet_document);
  const grid = surface_sample_grid(surface, 16);
  const start = nearest_on_surface(surface, grid, from);
  const end = nearest_on_surface(surface, grid, to);
  const h = 1e-3;
  const clamp = (x: number) => Math.max(0, Math.min(1, x));
  return fractions.map((fraction) => {
    const chord_point = v3_lerp(from, to, fraction);
    const u = start.u + (end.u - start.u) * fraction, v = start.v + (end.v - start.v) * fraction;
    const on_surface = surface(u, v);
    const du = v3_sub(surface(clamp(u + h), v), surface(clamp(u - h), v));
    const dv = v3_sub(surface(u, clamp(v + h)), surface(u, clamp(v - h)));
    const normal = v3_cross(du, dv);
    if (v3_length(normal) < 1e-12) return on_surface; // a degenerate corner: take the surface point
    const unit = v3_normalize(normal);
    return v3_add(chord_point, v3_scale(unit, v3_dot(v3_sub(on_surface, chord_point), unit)));
  });
}

// The surface sampled on a (cells + 1)² grid, the start nearest_on_surface needs.
function surface_sample_grid(surface: (u: number, v: number) => V3, cells: number): SurfaceGrid {
  const positions: V3[][] = [];
  for (let i = 0; i <= cells; i++) {
    const column: V3[] = [];
    for (let j = 0; j <= cells; j++) column.push(surface(i / cells, j / cells));
    positions.push(column);
  }
  return { columns: cells, rows: cells, positions };
}

// Nearest point to `target` on one surface: start at the nearest grid node,
// then Gauss-Newton on (u, v) with central-difference partials, clamped to
// the unit square (so off the patch it lands on the rim).
function nearest_on_surface(surface: (u: number, v: number) => V3, grid: SurfaceGrid, target: V3): { u: number; v: number; position: V3 } {
  let u = 0, v = 0, best = Infinity;
  for (let i = 0; i <= grid.columns; i++) {
    for (let j = 0; j <= grid.rows; j++) {
      const distance = v3_length(v3_sub(grid.positions[i][j], target));
      if (distance < best) {
        best = distance;
        u = i / grid.columns;
        v = j / grid.rows;
      }
    }
  }
  const h = 1e-4;
  const clamp = (x: number) => Math.max(0, Math.min(1, x));
  for (let iteration = 0; iteration < 8; iteration++) {
    const position = surface(u, v);
    // One-sided at the rim: side_point is only defined on [0, 1].
    const u_lo = clamp(u - h), u_hi = clamp(u + h), v_lo = clamp(v - h), v_hi = clamp(v + h);
    const du = v3_scale(v3_sub(surface(u_hi, v), surface(u_lo, v)), 1 / (u_hi - u_lo));
    const dv = v3_scale(v3_sub(surface(u, v_hi), surface(u, v_lo)), 1 / (v_hi - v_lo));
    const residual = v3_sub(target, position);
    const a = v3_dot(du, du), b = v3_dot(du, dv), c = v3_dot(dv, dv);
    const det = a * c - b * b;
    if (Math.abs(det) < 1e-22) break;
    const gu = v3_dot(du, residual), gv = v3_dot(dv, residual);
    const next_u = clamp(u + (c * gu - b * gv) / det);
    const next_v = clamp(v + (a * gv - b * gu) / det);
    const converged = Math.abs(next_u - u) + Math.abs(next_v - v) < 1e-7;
    u = next_u;
    v = next_v;
    if (converged) break;
  }
  return { u, v, position: surface(u, v) };
}

// How many patches (nearest by grid node) get the Gauss-Newton refinement: a
// point near a seam can be nearest to the neighbour's rim.
const PROJECTION_CANDIDATE_PATCHES = 3;
// A box is skipped only when its squared distance exceeds the cutoff's by this factor:
// far above rounding, so a skipped surface is strictly farther, never a tie.
const PROJECTION_PRUNE_MARGIN = 1 + 1e-6;

// The axis-aligned box around a grid's nodes, kept per grid object (a cached grid is
// never changed in place; a rebuilt patch has a new grid).
type GridBounds = { min: V3; max: V3 };
const grid_bounds_by_grid = new WeakMap<SurfaceGrid, GridBounds>();

function cached_grid_bounds(grid: SurfaceGrid): GridBounds {
  const cached = grid_bounds_by_grid.get(grid);
  if (cached !== undefined) return cached;
  const min = v3(Infinity, Infinity, Infinity);
  const max = v3(-Infinity, -Infinity, -Infinity);
  for (const column of grid.positions) {
    for (const position of column) {
      min.x = Math.min(min.x, position.x);
      min.y = Math.min(min.y, position.y);
      min.z = Math.min(min.z, position.z);
      max.x = Math.max(max.x, position.x);
      max.y = Math.max(max.y, position.y);
      max.z = Math.max(max.z, position.z);
    }
  }
  const bounds = { min, max };
  grid_bounds_by_grid.set(grid, bounds);
  return bounds;
}

// No node in the box is nearer than this (squared), computed with the same subtractions
// a node's distance uses, so rounding can't make it larger than a node's.
function squared_distance_to_bounds(bounds: GridBounds, point: V3): number {
  const dx = Math.max(bounds.min.x - point.x, 0, point.x - bounds.max.x);
  const dy = Math.max(bounds.min.y - point.y, 0, point.y - bounds.max.y);
  const dz = Math.max(bounds.min.z - point.z, 0, point.z - bounds.max.z);
  return dx * dx + dy * dy + dz * dz;
}

// One surface a point can be moved onto: the patch, its fill as a function of
// (u, v), and its grid.
type LayerSurface = { patch: Patch; surface: (u: number, v: number) => V3; grid: SurfaceGrid };

// The surfaces project_onto_surface moves points onto: the `layer` patches that
// have a fill, except the patches `excluded_stroke` bounds.
function layer_surfaces(
  tablet_document: TabletDocument, layer: Layer, excluded_stroke: StrokeId | null, checked_surfaces: CheckedLayerSurfaces | null = null,
): LayerSurface[] {
  const surfaces: LayerSurface[] = [];
  // Called while the pin pass moves vertices: every patch is compared with the document now.
  // Not while a frame is drawn: the document does not change then, so once a check pass will do.
  const geometry_cache = document_patch_geometry_cache(tablet_document);
  const { is_trusted } = on_surface_trust(tablet_document);
  for (const patch of tablet_document.patches) {
    if (patch_layer(patch, tablet_document) !== layer) continue;
    if (excluded_stroke !== null && patch.strokes.includes(excluded_stroke)) continue;
    const checked_surface = checked_surfaces?.get(patch);
    if (checked_surface !== undefined) {
      if (checked_surface !== null) surfaces.push(checked_surface);
      continue;
    }
    let geometry: PatchGeometry | null;
    if (is_trusted) geometry = cached_patch_geometry(geometry_cache, patch, tablet_document);
    else geometry = checked_patch_geometry(geometry_cache, patch, tablet_document);
    let layer_surface: LayerSurface | null = null;
    if (geometry !== null) layer_surface = { patch, surface: fill_surface_function(geometry.fill, tablet_document), grid: geometry.grid };
    checked_surfaces?.set(patch, layer_surface);
    if (layer_surface !== null) surfaces.push(layer_surface);
  }
  return surfaces;
}

// The surfaces already compared with the document (null = the patch has no fill), for a caller that
// projects many points one after the other. The caller empties it whenever it changes the document.
type CheckedLayerSurfaces = Map<Patch, LayerSurface | null>;

// Each point moved to the nearest point on the `layer` patches' surfaces
// (plan-hairline-drawn-on-surface Q4: an on-surface stroke's ribbon). Patches
// `excluded_stroke` bounds are skipped (Q17: an on-surface stroke used as a side
// would otherwise project onto its own patch). Points come back unchanged when
// no patch qualifies.
// `checked_surfaces`: see CheckedLayerSurfaces.
export function project_onto_surface(
  tablet_document: TabletDocument, points: V3[], layer: Layer, excluded_stroke: StrokeId | null, checked_surfaces: CheckedLayerSurfaces | null = null,
): V3[] {
  const surfaces = layer_surfaces(tablet_document, layer, excluded_stroke, checked_surfaces);
  if (surfaces.length === 0) return points;
  const bounds_of_surfaces = surfaces.map((entry) => cached_grid_bounds(entry.grid));
  return points.map((point) => {
    // The distance to the grid's nearest node; the squares are compared and one root
    // taken, the same number as the least v3_length(v3_sub(node, point)).
    const node_distance = (grid: SurfaceGrid): number => {
      let best_squared = Infinity;
      for (const column of grid.positions) {
        for (const position of column) {
          const dx = position.x - point.x;
          const dy = position.y - point.y;
          const dz = position.z - point.z;
          const squared = dx * dx + dy * dy + dz * dz;
          if (squared < best_squared) best_squared = squared;
        }
      }
      return Math.sqrt(best_squared);
    };
    // The PROJECTION_CANDIDATE_PATCHES surfaces with the nearest nodes, ties in surface
    // order. Surfaces are scanned nearest bounding box first; once a box is farther than
    // the third nearest node so far (with a margin, so even a rounded tie can't be lost),
    // it and every box after it are skipped: none of their nodes could be in the three.
    const by_lower_bound = surfaces
      .map((entry, index) => ({ entry, index, lower_bound_squared: squared_distance_to_bounds(bounds_of_surfaces[index], point) }))
      .sort((a, b) => a.lower_bound_squared - b.lower_bound_squared);
    const scanned: { entry: (typeof surfaces)[number]; index: number; distance: number }[] = [];
    let cutoff_squared = Infinity;
    for (const candidate of by_lower_bound) {
      if (candidate.lower_bound_squared > cutoff_squared * PROJECTION_PRUNE_MARGIN) break;
      scanned.push({ entry: candidate.entry, index: candidate.index, distance: node_distance(candidate.entry.grid) });
      if (scanned.length < PROJECTION_CANDIDATE_PATCHES) continue;
      const nearest_distances = scanned.map((entry) => entry.distance).sort((a, b) => a - b);
      const cutoff = nearest_distances[PROJECTION_CANDIDATE_PATCHES - 1];
      cutoff_squared = cutoff * cutoff;
    }
    const candidates = scanned
      .sort((a, b) => a.distance - b.distance || a.index - b.index)
      .slice(0, PROJECTION_CANDIDATE_PATCHES);
    let best = point, best_distance = Infinity;
    for (const { entry } of candidates) {
      const nearest = nearest_on_surface(entry.surface, entry.grid, point).position;
      const distance = v3_length(v3_sub(nearest, point));
      if (distance < best_distance) {
        best_distance = distance;
        best = nearest;
      }
    }
    return best;
  });
}

// Samples of an on-surface stroke (t = i / ON_SURFACE_STROKE_SAMPLES); its ribbon is drawn
// through them. The fits of lines to a surface or a mesh use this count too.
export const ON_SURFACE_STROKE_SAMPLES = 12;

// Projected samples per stroke, with the signature of everything they were
// projected from (Q9: reprojected only when the stroke or its layer's patches
// change). Per document: ids repeat across documents.
// `checked_in_version`: the document's OnSurfaceTrust version the signature was last
// checked in (null = not while trusted).
// `samples_by_pose`: the samples of each pose (pose_key) the loops have shown since the edit of
// version `poses_after_edit`: a loop comes back to the same few poses, and projecting is slow.
type OnSurfaceCacheEntry = { signature: OnSurfaceSignature | null; samples: V3[]; checked_in_version: number | null; samples_by_pose: Map<string, V3[]>; poses_after_edit: number };
const on_surface_cache = new WeakMap<TabletDocument, Map<StrokeId, OnSurfaceCacheEntry>>();

// Building the signature walks every patch of the layer (~1.3 ms on character-1, 12 calls a
// frame). While `is_trusted` (the drawing of a frame, set_on_surface_samples_trusted) an
// entry checked in the current `version` is used without building it again; the version
// goes up with every patch geometry check pass (begin_patch_geometry_check_pass), which a
// full or pose request runs after its pin pass, as the patch geometry cache trusts it.
// Anything read outside a frame (picks, edits, the pin pass) still builds the signature.
// `version_of_last_edit`: the version of the last pass that may have followed an edit. The passes
// since then only followed a new pose of the playing loops (DocumentChange).
type OnSurfaceTrust = { version: number; version_of_last_edit: number; is_trusted: boolean };
// One count for all documents: the page draws posed copies in turn, and what it keeps per stroke
// id (card_stroke_ribbons.ts) must not take one copy's version for another's.
let next_document_version = 1;
const on_surface_trust_by_document = new WeakMap<TabletDocument, OnSurfaceTrust>();

function on_surface_trust(tablet_document: TabletDocument): OnSurfaceTrust {
  let trust = on_surface_trust_by_document.get(tablet_document);
  if (trust === undefined) {
    trust = { version: 0, version_of_last_edit: 0, is_trusted: false };
    on_surface_trust_by_document.set(tablet_document, trust);
  }
  return trust;
}

// On while a frame is drawn (the document does not change then), off after it.
export function set_on_surface_samples_trusted(tablet_document: TabletDocument, is_trusted: boolean): void {
  on_surface_trust(tablet_document).is_trusted = is_trusted;
}

// The document's version while a frame is drawn, null outside one, for what does not depend on
// the pose. For the other caches of what a frame reads from the document: an entry checked in
// this version needs no check again, so a camera move costs them nothing.
export function trusted_version_of_last_edit(tablet_document: TabletDocument): number | null {
  const trust = on_surface_trust(tablet_document);
  if (!trust.is_trusted) return null;
  return trust.version_of_last_edit;
}

// The same for what is read from these strokes alone (their points, widths and fades): a new pose changes only the strokes that follow it, so the others keep the version of
// the last edit and are not checked again while the loops play.
export function trusted_version_of_strokes(tablet_document: TabletDocument, strokes: readonly Stroke[]): number | null {
  const trust = on_surface_trust(tablet_document);
  if (!trust.is_trusted) return null;
  if (trust.version !== trust.version_of_last_edit) {
    const followers = pose_followers(tablet_document);
    if (strokes.some((stroke) => followers.strokes.has(stroke.id))) return trust.version;
  }
  // The same number in every copy that shares these lines: what was read for one holds for all.
  const shared_versions = shared_stroke_versions_by_document.get(tablet_document);
  if (shared_versions === undefined) return trust.version_of_last_edit;
  // Of lines from several documents, the newest: that document has the older ones' lines too.
  let newest_version = -1;
  for (const stroke of strokes) {
    const version = shared_versions.get(stroke);
    if (version === undefined) return trust.version_of_last_edit;
    newest_version = Math.max(newest_version, version);
  }
  if (newest_version === -1) return trust.version_of_last_edit;
  return newest_version;
}

// The stroke objects a copy of a document shares with it, where the points, widths and fades read
// the same in both, and the version of the document they come from: a copy made from a copy keeps
// the versions of the first document's lines.
const shared_stroke_versions_by_document = new WeakMap<TabletDocument, ReadonlyMap<Stroke, number>>();

// Call after both documents' check pass; an edit of either ends the sharing.
export function set_shared_strokes(copy: TabletDocument, source: TabletDocument, strokes: ReadonlySet<Stroke>): void {
  const version_of_source = on_surface_trust(source).version_of_last_edit;
  const versions_in_source = shared_stroke_versions_by_document.get(source);
  const versions = new Map<Stroke, number>();
  for (const stroke of strokes) versions.set(stroke, versions_in_source?.get(stroke) ?? version_of_source);
  shared_stroke_versions_by_document.set(copy, versions);
}

// The copy starts with the patch surfaces built for `source_of_patch`. Each is used only after its inputs
// (patch_geometry_inputs: the stroke objects, points, pins and knots) compare equal in the copy.
export function take_built_patch_geometries(copy: TabletDocument, source_of_patch: (patch: Patch) => TabletDocument): void {
  const copy_cache = document_patch_geometry_cache(copy);
  for (const patch of copy.patches) {
    const entry = document_patch_geometry_cache(source_of_patch(patch)).entry_by_patch.get(patch);
    if (entry !== undefined) copy_cache.entry_by_patch.set(patch, { ...entry, checked_in_pass: NOT_CHECKED_IN_ANY_PASS });
  }
}
const NOT_CHECKED_IN_ANY_PASS = -1;

// The turned copy (turned_copy.ts) starts with the finished surfaces of `rest`, and with `turned_grids` in the
// place of those that a pose moves. Its points are moved already, so nothing is compared, except what a
// blink, the moved shape or a bone turn may change later.
export function take_turned_patch_grids(copy: TabletDocument, rest: TabletDocument, turned_grids: ReadonlyMap<Patch, { fill: PatchFill; grid: SurfaceGrid }>): void {
  const copy_cache = document_patch_geometry_cache(copy);
  begin_patch_geometry_check_pass(copy_cache, copy);
  set_stored_document_of_copy(copy, rest);
  const followers = pose_followers(rest).patches;
  const NOT_COMPARED: PatchGeometryInputs = { strokes: [], numbers: [] };
  for (const patch of copy.patches) {
    const entry_at_rest = document_patch_geometry_cache(rest).entry_by_patch.get(patch);
    if (entry_at_rest === undefined) throw new Error(`patch ${patch.id} is not built at rest`);
    const turned = turned_grids.get(patch);
    let geometry = entry_at_rest.geometry;
    if (turned !== undefined) geometry = { fill: turned.fill, grid: turned.grid, drawn_grid: turned.grid, loft_rails: null, mirrored_grid: null };
    const inputs = followers.has(patch) ? patch_geometry_inputs(patch, copy) : NOT_COMPARED;
    copy_cache.entry_by_patch.set(patch, { inputs, geometry, checked_in_pass: copy_cache.pass });
  }
}

// The lines of a turned copy that bend or lie on a surface, as points at evenly spaced t.
const turned_line_samples_by_document = new WeakMap<TabletDocument, ReadonlyMap<StrokeId, V3[]>>();

export function set_turned_line_samples(copy: TabletDocument, samples_by_stroke: ReadonlyMap<StrokeId, V3[]>): void {
  turned_line_samples_by_document.set(copy, samples_by_stroke);
}

// The curve's direction at each of a bending line's samples, by the samples' array.
const turned_line_tangents_by_samples = new WeakMap<V3[], V3[]>();

export function set_turned_line_tangents(samples: V3[], tangents: V3[]): void {
  turned_line_tangents_by_samples.set(samples, tangents);
}

// Null: none are known, as for an on-surface line.
export function turned_line_tangents(samples: V3[]): V3[] | null {
  return turned_line_tangents_by_samples.get(samples) ?? null;
}

// The points a line is drawn through when it is not drawn as its cubic: an on-surface line, or one that
// bends in a turned copy. Null: it is its cubic. The same array while the line does not change.
export function line_samples_if_not_cubic(stroke: Stroke, tablet_document: TabletDocument): V3[] | null {
  if (stroke.on_surface === true) return on_surface_stroke_samples(stroke, tablet_document);
  return turned_line_samples_by_document.get(tablet_document)?.get(stroke.id) ?? null;
}

// What can look different in another pose (blink, moved shape, bone turns), whatever the pose is
// now; everything else in the document draws the same in every pose.
type PoseFollowers = { version_of_edit: number; strokes: Set<StrokeId>; patches: Set<Patch> };
const pose_followers_by_document = new WeakMap<TabletDocument, PoseFollowers>();

// Worked out once per edit, by the first new pose after it.
function pose_followers(tablet_document: TabletDocument): PoseFollowers {
  const version_of_edit = on_surface_trust(tablet_document).version_of_last_edit;
  const kept = pose_followers_by_document.get(tablet_document);
  if (kept !== undefined && kept.version_of_edit === version_of_edit) return kept;
  const followers = find_pose_followers(tablet_document, version_of_edit);
  pose_followers_by_document.set(tablet_document, followers);
  return followers;
}

function find_pose_followers(tablet_document: TabletDocument, version_of_edit: number): PoseFollowers {
  const vertices = new Set<VertexId>();
  const strokes = new Set<StrokeId>();
  const patches = new Set<Patch>();
  const layers = new Set<Layer>(); // of the patches found: an on-surface line lies on any of them
  // What moves by itself.
  for (const vertex of tablet_document.vertices) {
    if (vertex.moved_shape_offset !== undefined || bone_is_turned_by_page(tablet_document, vertex.bone_id)) vertices.add(vertex.id);
  }
  for (const stroke of tablet_document.strokes) {
    if (stroke.moved_shape_handle_offsets !== undefined || stroke.closes_onto_stroke !== undefined) strokes.add(stroke.id);
  }
  // What is carried along: lines on those vertices, patches with those lines, vertices pinned on
  // either, and so on until nothing is added.
  let found_count = -1;
  while (found_count !== vertices.size + strokes.size + patches.size) {
    found_count = vertices.size + strokes.size + patches.size;
    for (const stroke of tablet_document.strokes) {
      const has_moving_end = vertices.has(stroke.p0_vertex) || vertices.has(stroke.p3_vertex);
      const lies_on_moving_surface = stroke.on_surface === true && layers.has(stroke.layer);
      if (has_moving_end || lies_on_moving_surface) strokes.add(stroke.id);
    }
    for (const patch of tablet_document.patches) {
      if (!patch.strokes.some((id) => strokes.has(id))) continue;
      patches.add(patch);
      layers.add(patch_layer(patch, tablet_document));
    }
    for (const pin of tablet_document.vertex_pins) if (strokes.has(pin.host_stroke)) vertices.add(pin.vertex);
    for (const pin of tablet_document.vertex_surface_pins) {
      const host = patch_by_id(tablet_document, pin.patch);
      if (host !== null && patches.has(host)) vertices.add(pin.vertex);
    }
  }
  return { version_of_edit, strokes, patches };
}

// The geometry the projection depends on: the stroke's control points, and the
// strokes + pins + knots of the layer's patches (pins and knots decide where the
// sides run).
function on_surface_signature(stroke: Stroke, tablet_document: TabletDocument): OnSurfaceSignature {
  const numbers: number[] = [];
  push_control_point_numbers(stroke, tablet_document, numbers);
  return { of_stroke: numbers.join(","), of_layer: kept_layer_signature(stroke.layer, tablet_document) };
}
type OnSurfaceSignature = { of_stroke: string; of_layer: string };

function push_control_point_numbers(stroke: Stroke, tablet_document: TabletDocument, numbers: number[]): void {
  const points = stroke_control_points(stroke, tablet_document);
  for (const point of [points.p0, points.p1, points.p2, points.p3]) numbers.push(point.x, point.y, point.z);
}

// The layer's half is the same for every on-surface stroke of the layer, so while a frame is drawn
// it is built once per version (OnSurfaceTrust). Outside a frame it is built on every call.
type LayerSignatures = { version: number; signature_by_layer: Map<Layer, string> };
const layer_signatures_by_document = new WeakMap<TabletDocument, LayerSignatures>();

function kept_layer_signature(layer: Layer, tablet_document: TabletDocument): string {
  const { is_trusted, version } = on_surface_trust(tablet_document);
  if (!is_trusted) return layer_signature(layer, tablet_document);
  let kept = layer_signatures_by_document.get(tablet_document);
  if (kept === undefined || kept.version !== version) {
    kept = { version, signature_by_layer: new Map() };
    layer_signatures_by_document.set(tablet_document, kept);
  }
  let signature = kept.signature_by_layer.get(layer);
  if (signature === undefined) {
    signature = layer_signature(layer, tablet_document);
    kept.signature_by_layer.set(layer, signature);
  }
  return signature;
}

function layer_signature(layer: Layer, tablet_document: TabletDocument): string {
  const numbers: number[] = [];
  for (const patch of tablet_document.patches) {
    if (patch_layer(patch, tablet_document) !== layer) continue;
    numbers.push(NaN, patch.id); // NaN separates patches
    for (const id of patch.strokes) {
      push_control_point_numbers(stroke_by_id(tablet_document, id), tablet_document, numbers);
      for (const pin of pins_on_stroke(tablet_document, id)) numbers.push(pin.vertex, pin.t);
    }
  }
  const knots = tablet_document.smooth_knots.map((knot) => `${knot.vertex}:${knot.stroke_a}:${knot.stroke_b}`).join(",");
  return numbers.join(",") + "|" + knots;
}

// The stroke's cubic sampled at ON_SURFACE_STROKE_SAMPLES + 1 points and each
// moved onto the nearest patch of its layer, skipping patches it bounds (Q17).
export function on_surface_stroke_samples(stroke: Stroke, tablet_document: TabletDocument): V3[] {
  // In a turned copy they are those at rest, turned.
  const turned_samples = turned_line_samples_by_document.get(tablet_document)?.get(stroke.id);
  if (turned_samples !== undefined) return turned_samples;
  let cache = on_surface_cache.get(tablet_document);
  if (cache === undefined) {
    cache = new Map();
    on_surface_cache.set(tablet_document, cache);
  }
  const trust = on_surface_trust(tablet_document);
  const cached = cache.get(stroke.id);
  const checked_in_version = trusted_version_of_strokes(tablet_document, [stroke]);
  if (checked_in_version !== null && cached !== undefined && cached.checked_in_version === checked_in_version) return cached.samples;
  // The loops play: this pose may have been shown before.
  const only_the_pose_changed = trust.is_trusted && trust.version !== trust.version_of_last_edit;
  if (only_the_pose_changed && cached !== undefined) {
    if (cached.poses_after_edit !== trust.version_of_last_edit) {
      cached.samples_by_pose.clear();
      cached.poses_after_edit = trust.version_of_last_edit;
    }
    const samples_of_pose = cached.samples_by_pose.get(pose_key(tablet_document));
    if (samples_of_pose !== undefined) {
      cached.samples = samples_of_pose;
      cached.signature = null; // not worked out for this pose: a reader outside a frame does it
      cached.checked_in_version = checked_in_version;
      return cached.samples;
    }
  }
  const signature = on_surface_signature(stroke, tablet_document);
  if (cached !== undefined && cached.signature !== null && cached.signature.of_stroke === signature.of_stroke && cached.signature.of_layer === signature.of_layer) {
    cached.checked_in_version = checked_in_version;
    if (only_the_pose_changed) cached.samples_by_pose.set(pose_key(tablet_document), cached.samples);
    return cached.samples;
  }
  const points = stroke_control_points(stroke, tablet_document);
  const along: V3[] = [];
  for (let i = 0; i <= ON_SURFACE_STROKE_SAMPLES; i++) along.push(bezier_point(points, i / ON_SURFACE_STROKE_SAMPLES));
  const samples = project_onto_surface(tablet_document, along, stroke.layer, stroke.id);
  const samples_by_pose = cached?.samples_by_pose ?? new Map<string, V3[]>();
  if (only_the_pose_changed) samples_by_pose.set(pose_key(tablet_document), samples);
  const poses_after_edit = cached?.poses_after_edit ?? trust.version_of_last_edit;
  cache.set(stroke.id, { signature, samples, checked_in_version, samples_by_pose, poses_after_edit });
  return samples;
}

// The point at t on the line as drawn: the cubic, or for an on-surface stroke
// the polyline through its projected samples (Q14 — picking and the pin t
// search follow what is on screen, without projecting again).
export function stroke_drawn_point(stroke: Stroke, tablet_document: TabletDocument, t: number): V3 {
  if (stroke.on_surface !== true) return bezier_point(stroke_control_points(stroke, tablet_document), t);
  const samples = on_surface_stroke_samples(stroke, tablet_document);
  const along = Math.max(0, Math.min(1, t)) * ON_SURFACE_STROKE_SAMPLES;
  const index = Math.min(Math.floor(along), ON_SURFACE_STROKE_SAMPLES - 1);
  return v3_lerp(samples[index], samples[index + 1], along - index);
}

// The drawn line as a polyline: the projected samples of an on-surface
// stroke, else the cubic at planar_samples + 1 points.
export function stroke_drawn_polyline(stroke: Stroke, tablet_document: TabletDocument, planar_samples: number): V3[] {
  return stroke_drawn_polyline_of_side(stroke, tablet_document, planar_samples, false);
}

// stroke_drawn_polyline on one side: with `is_mirrored_side` the mirrored picture where it
// is drawn (append_stroke_ribbon), the on-surface samples mirrored, else the cubic of the
// mirrored side's own points, mirrored.
export function stroke_drawn_polyline_of_side(stroke: Stroke, tablet_document: TabletDocument, planar_samples: number, is_mirrored_side: boolean): V3[] {
  if (stroke.on_surface === true) {
    const samples = on_surface_stroke_samples(stroke, tablet_document);
    if (!is_mirrored_side) return samples;
    return samples.map(mirrored_across_midline);
  }
  const points = stroke_drawn_control_points_of_side(stroke, tablet_document, is_mirrored_side);
  const polyline: V3[] = [];
  for (let i = 0; i <= planar_samples; i++) polyline.push(bezier_point(points, i / planar_samples));
  return polyline;
}

// Null when the patch has no drawable fill.
export function patch_surface_grid(patch: Patch, tablet_document: TabletDocument): SurfaceGrid | null {
  const fill = resolve_patch_fill(patch, tablet_document);
  if (fill === null) return null;
  if (fill.kind === "loft") return loft_surface_grid(fill.side_a, fill.side_b, tablet_document);
  return coons_surface_grid(fill.sides, tablet_document);
}

export function append_patch_mesh(patch: Patch, tablet_document: TabletDocument, camera: OrbitCamera, color: Color, out: VertexSink): void {
  const fill = resolve_patch_fill(patch, tablet_document);
  if (fill === null) return;
  // The loft keeps its analytic-partial shading; Coons shades per triangle.
  if (fill.kind === "loft") append_loft_mesh(fill.side_a, fill.side_b, tablet_document, camera, color, out);
  else append_grid_mesh(coons_surface_grid(fill.sides, tablet_document), camera, color, out);
}

// The grid's mirror image across the midline (x negated).
export function mirrored_surface_grid(grid: SurfaceGrid): SurfaceGrid {
  const positions = grid.positions.map((column) => column.map((position) => v3(-position.x, position.y, position.z)));
  const border_normals = grid.border_normals?.map((column) => column.map((normal) => (normal === null ? null : v3(-normal.x, normal.y, normal.z))));
  return { columns: grid.columns, rows: grid.rows, positions, border_normals };
}

// The patch's fill in one flat color: no headlight shading (a patch with `fill_color`).
// With `is_mirrored_side` it is the fill's mirror image across the midline.
export function append_flat_patch_mesh(patch: Patch, tablet_document: TabletDocument, color: Color, is_mirrored_side: boolean, out: VertexSink): void {
  let grid = patch_surface_grid(patch, tablet_document);
  if (grid === null) return;
  if (is_mirrored_side) grid = mirrored_surface_grid(grid);
  append_flat_grid_mesh(grid, color, out);
}

// A grid in one flat color, no shading.
export function append_flat_grid_mesh(grid: SurfaceGrid, color: Color, out: VertexSink): void {
  for (let j = 0; j < grid.rows; j++) {
    for (let i = 0; i < grid.columns; i++) {
      const point_00 = grid.positions[i][j];
      const point_10 = grid.positions[i + 1][j];
      const point_11 = grid.positions[i + 1][j + 1];
      const point_01 = grid.positions[i][j + 1];
      for (const point of [point_00, point_10, point_11, point_00, point_11, point_01]) push_vertex(out, point, color);
    }
  }
}

// The shaded fill's mirror image across the midline, shaded per triangle.
export function append_mirrored_patch_mesh(patch: Patch, tablet_document: TabletDocument, camera: OrbitCamera, color: Color, out: VertexSink): void {
  const grid = patch_surface_grid(patch, tablet_document);
  if (grid === null) return;
  append_grid_mesh(mirrored_surface_grid(grid), camera, color, out);
}

// What a patch's fill looks like apart from the camera: its surface grid, the loft
// rails its shaded mesh is built from (null for a Coons fill), and the grid's mirror
// image, made the first time it is asked for. Same arithmetic as patch_surface_grid,
// append_patch_mesh and append_mirrored_patch_mesh, so the meshes come out the same.
// `fill` is the resolved fill the grid was sampled from (project_onto_surface evaluates
// it between the grid nodes).
// `drawn_grid`: what is drawn and picked, the coarse grid for a small patch, else `grid` itself;
// `mirrored_grid` is its mirror image.
export type PatchGeometry = { fill: PatchFill; grid: SurfaceGrid; drawn_grid: SurfaceGrid; loft_rails: LoftRails | null; mirrored_grid: SurfaceGrid | null };

// Everything resolve_patch_fill and the grid builders read from the document for one
// patch: the stroke objects it lists (an undo or a reload makes new ones), and as numbers
// each stroke's id, end vertex ids and control points (the vertex positions with d0/d3;
// rails_are_crossed reads the same end positions), the pins riding it in document order,
// and every smooth knot touching one of its strokes.
type PatchGeometryInputs = { strokes: Stroke[]; numbers: number[] };

function patch_geometry_inputs(patch: Patch, tablet_document: TabletDocument): PatchGeometryInputs {
  const strokes = patch.strokes.map((id) => stroke_by_id(tablet_document, id));
  const numbers: number[] = [];
  for (const stroke of strokes) {
    numbers.push(stroke.id, stroke.p0_vertex, stroke.p3_vertex);
    const points = stroke_control_points(stroke, tablet_document);
    for (const point of [points.p0, points.p1, points.p2, points.p3]) numbers.push(point.x, point.y, point.z);
    const pins = pins_on_stroke(tablet_document, stroke.id);
    numbers.push(pins.length);
    for (const pin of pins) numbers.push(pin.vertex, pin.t);
  }
  for (const knot of tablet_document.smooth_knots) {
    if (!patch.strokes.includes(knot.stroke_a) && !patch.strokes.includes(knot.stroke_b)) continue;
    numbers.push(knot.vertex, knot.stroke_a, knot.stroke_b);
  }
  return { strokes, numbers };
}

function patch_geometry_inputs_equal(a: PatchGeometryInputs, b: PatchGeometryInputs): boolean {
  if (a.strokes.length !== b.strokes.length || a.numbers.length !== b.numbers.length) return false;
  for (let i = 0; i < a.strokes.length; i++) if (a.strokes[i] !== b.strokes[i]) return false;
  for (let i = 0; i < a.numbers.length; i++) if (!Object.is(a.numbers[i], b.numbers[i])) return false;
  return true;
}

// One patch's cached geometry, the inputs it was built from, and the check pass in which
// those inputs were last compared with the document.
type PatchGeometryCacheEntry = { inputs: PatchGeometryInputs; geometry: PatchGeometry | null; checked_in_pass: number };

// The PatchGeometry of each patch, built on first use and rebuilt only when the patch's
// inputs changed, so an edit rebuilds just the patches it touched. Comparing the inputs
// costs a little, so cached_patch_geometry compares them once per check pass: its owner
// begins a pass whenever the document may have changed (the sketchpad on every full render
// request, after the pin pass), and frames that follow the camera or the hovering pen
// alone stay in the pass. checked_patch_geometry compares on every call, for code that
// runs while the document changes (the pin pass). Keyed by the patch object, so a patch
// added or deleted is never matched to another one's geometry.
// `pass_of_last_edit`: as OnSurfaceTrust version_of_last_edit.
export type PatchGeometryCache = { entry_by_patch: Map<Patch, PatchGeometryCacheEntry>; pass: number; pass_of_last_edit: number };

export function create_patch_geometry_cache(): PatchGeometryCache {
  return { entry_by_patch: new Map(), pass: 0, pass_of_last_edit: 0 };
}

// Forget every patch: all are built again on next use.
export function invalidate_patch_geometry_cache(cache: PatchGeometryCache): void {
  cache.entry_by_patch.clear();
}

// What may have changed since the last check pass: anything, or only the pose the playing loops
// show (the document itself is the same, as is everything that does not follow the pose).
export type DocumentChange = "anything" | "only_the_pose";

// The next lookup of each patch compares its inputs with the document again (after a new pose,
// of each patch that follows the pose). Entries of
// patches no longer in the document are dropped here (the map would otherwise keep them).
export function begin_patch_geometry_check_pass(cache: PatchGeometryCache, tablet_document: TabletDocument, change: DocumentChange = "anything"): void {
  const trust = on_surface_trust(tablet_document);
  cache.pass++;
  trust.version = next_document_version++;
  if (change === "anything") {
    cache.pass_of_last_edit = cache.pass;
    trust.version_of_last_edit = trust.version;
    shared_stroke_versions_by_document.delete(tablet_document);
  }
  if (cache.entry_by_patch.size <= tablet_document.patches.length) return;
  const live_patches = new Set(tablet_document.patches);
  for (const patch of [...cache.entry_by_patch.keys()]) if (!live_patches.has(patch)) cache.entry_by_patch.delete(patch);
}

// Null when the patch has no drawable fill (as patch_surface_grid).
export function cached_patch_geometry(cache: PatchGeometryCache, patch: Patch, tablet_document: TabletDocument): PatchGeometry | null {
  const entry = cache.entry_by_patch.get(patch);
  if (entry !== undefined && entry.checked_in_pass === cache.pass) return entry.geometry;
  const is_checked_since_last_edit = entry !== undefined && entry.checked_in_pass >= cache.pass_of_last_edit;
  if (is_checked_since_last_edit && !pose_followers(tablet_document).patches.has(patch)) return entry.geometry;
  return checked_patch_geometry(cache, patch, tablet_document);
}

// cached_patch_geometry, comparing the inputs with the document now whatever the pass.
export function checked_patch_geometry(cache: PatchGeometryCache, patch: Patch, tablet_document: TabletDocument): PatchGeometry | null {
  const inputs = patch_geometry_inputs(patch, tablet_document);
  const entry = cache.entry_by_patch.get(patch);
  if (entry !== undefined && patch_geometry_inputs_equal(entry.inputs, inputs)) {
    entry.checked_in_pass = cache.pass;
    return entry.geometry;
  }
  const geometry = patch_geometry(patch, tablet_document);
  cache.entry_by_patch.set(patch, { inputs, geometry, checked_in_pass: cache.pass });
  return geometry;
}

// The cache patch.ts itself uses (project_onto_surface), one per document; the sketchpad
// shares it, so the grids its frames build serve the pin pass and the on-surface strokes.
const patch_geometry_cache_by_document = new WeakMap<TabletDocument, PatchGeometryCache>();

export function document_patch_geometry_cache(tablet_document: TabletDocument): PatchGeometryCache {
  let cache = patch_geometry_cache_by_document.get(tablet_document);
  if (cache === undefined) {
    cache = create_patch_geometry_cache();
    patch_geometry_cache_by_document.set(tablet_document, cache);
  }
  return cache;
}

function patch_geometry(patch: Patch, tablet_document: TabletDocument): PatchGeometry | null {
  const fill = resolve_patch_fill(patch, tablet_document);
  if (fill === null) return null;
  if (fill.kind === "loft") {
    const loft_rails = sample_loft_rails(fill.side_a, fill.side_b, tablet_document);
    const loft_grid = loft_surface_grid_from_rails(loft_rails);
    return { fill, grid: loft_grid, drawn_grid: loft_grid, loft_rails, mirrored_grid: null };
  }
  const grid = coons_surface_grid(fill.sides, tablet_document);
  let drawn_grid = grid;
  if (small_patches_have_coarse_grid && patch_is_small(patch, tablet_document)) drawn_grid = coarse_grid_of(grid);
  return { fill, grid, drawn_grid, loft_rails: null, mirrored_grid: null };
}

// For comparing the two looks (debug_set_coarse_grid); the caller forgets what was built before.
let small_patches_have_coarse_grid = true;
export function set_small_patches_have_coarse_grid(is_on: boolean): void {
  small_patches_have_coarse_grid = is_on;
}

// The document as stored that a copy in another shape or pose was made from.
const stored_document_of_copy = new WeakMap<TabletDocument, TabletDocument>();

// The copy's patches are small when they are small in `source` as stored.
export function set_stored_document_of_copy(copy: TabletDocument, source: TabletDocument): void {
  stored_document_of_copy.set(copy, stored_document_of_copy.get(source) ?? source);
}

// Measured as stored, so that a blink, the moved shape or a pose never switches a patch's grid.
function patch_is_small(patch: Patch, tablet_document: TabletDocument): boolean {
  // NOTE: the pose is kept per document object (blink, moved shape, bone turns), so this new object has none.
  const as_stored: TabletDocument = { ...(stored_document_of_copy.get(tablet_document) ?? tablet_document) };
  const fill = resolve_patch_fill(patch, as_stored);
  if (fill === null || fill.kind === "loft") return false;
  return fill.sides.every((side) => {
    const samples = sample_side(side, as_stored, COONS_GRID);
    let length = 0;
    for (let i = 1; i < samples.length; i++) length += v3_length(v3_sub(samples[i].position, samples[i - 1].position));
    return length < SMALL_PATCH_LONGEST_SIDE;
  });
}

// Every so many points of a full Coons grid: the points a grid of COARSE_GRID cells samples.
function coarse_grid_of(grid: SurfaceGrid): SurfaceGrid {
  const step = COONS_GRID / COARSE_GRID;
  const is_kept = (_: unknown, index: number): boolean => index % step === 0;
  const positions = grid.positions.filter(is_kept).map((column) => column.filter(is_kept));
  const border_normals = grid.border_normals?.filter(is_kept).map((column) => column.filter(is_kept));
  return { columns: COARSE_GRID, rows: COARSE_GRID, positions, border_normals };
}

export function cached_mirrored_grid(geometry: PatchGeometry): SurfaceGrid {
  if (geometry.mirrored_grid === null) geometry.mirrored_grid = mirrored_surface_grid(geometry.drawn_grid);
  return geometry.mirrored_grid;
}

// append_patch_mesh from the cached geometry.
export function append_patch_geometry_mesh(geometry: PatchGeometry, camera: OrbitCamera, color: Color, out: VertexSink): void {
  // The loft keeps its analytic-partial shading; Coons shades per triangle.
  if (geometry.loft_rails !== null) append_loft_mesh_from_rails(geometry.loft_rails, camera, color, out);
  else append_grid_mesh(geometry.drawn_grid, camera, color, out);
}

// append_patch_geometry_mesh in the shaded-surface layout (no camera: the shader lights it).
export function append_patch_geometry_mesh_with_normals(geometry: PatchGeometry, color: Color, out: VertexSink): void {
  append_patch_geometry_mesh_with_normals_and_point_colors(geometry, () => color, out);
}

// append_patch_geometry_mesh_with_normals with a base color per point of geometry.drawn_grid
// (difference shading).
export function append_patch_geometry_mesh_with_normals_and_point_colors(geometry: PatchGeometry, color_of_point: (i: number, j: number) => Color, out: VertexSink): void {
  if (geometry.loft_rails !== null) append_loft_mesh_from_rails_with_normals(geometry.loft_rails, color_of_point, out);
  else append_grid_mesh_with_normals_and_point_colors(geometry.drawn_grid, color_of_point, out);
}

// Locks (plan-patch-subcurve-boundary.md Q3/Q7): a patch owns its boundary.
// While a patch lists a stroke, the stroke can't be deleted or merged; while
// the resolved loop passes through a pinned vertex, that vertex can't be
// unpinned (the sub-curve would lose its end). Both derived per query, never
// stored: delete the patch and the lock is gone.

// The vertices at the ends of every stroke piece the fill uses (the loop's
// junctions; a detached loft's rail endpoints); empty when the patch has no fill.
export function patch_junction_vertices(patch: Patch, tablet_document: TabletDocument): VertexId[] {
  const fill = resolve_patch_fill(patch, tablet_document);
  if (fill === null) return [];
  const sides = fill.kind === "loft" ? [fill.side_a, fill.side_b] : fill.sides;
  const vertices: VertexId[] = [];
  for (const side of sides) for (const oriented of side) vertices.push(oriented.start.vertex, oriented.end.vertex);
  return vertices;
}

// The patches (in document order) whose patch_junction_vertices include `vertex`, without
// resolving every patch's fill (step 7g: the lock buttons ask on every drag move, ~15 ms on
// ~950 patches). Every junction of a fill is an end vertex of one of the patch's strokes or
// a vertex pinned to one (stroke_junctions, whole_stroke), so only patches listing such a
// stroke can have it; just those are resolved, and the answer is patch_junction_vertices'.
export function patches_with_junction_at_vertex(tablet_document: TabletDocument, vertex: VertexId): Patch[] {
  const stroke_ids = new Set<StrokeId>();
  for (const stroke of tablet_document.strokes) {
    if (stroke.p0_vertex === vertex || stroke.p3_vertex === vertex) stroke_ids.add(stroke.id);
  }
  for (const pin of tablet_document.vertex_pins) if (pin.vertex === vertex) stroke_ids.add(pin.host_stroke);
  return tablet_document.patches.filter((patch) => (
    patch.strokes.some((stroke_id) => stroke_ids.has(stroke_id)) && patch_junction_vertices(patch, tablet_document).includes(vertex)
  ));
}

// A patch without a fill locks nothing: it can't be seen or tapped, so the
// lock could never be lifted. Deleting or merging its stroke removes it.
export function stroke_bounds_a_patch(tablet_document: TabletDocument, stroke_id: StrokeId): boolean {
  return tablet_document.patches.some((patch) => patch.strokes.includes(stroke_id) && resolve_patch_fill(patch, tablet_document) !== null);
}

// A patch that has no fill, but whose strokes close into a filled loop once
// one stroke is left out, loses that stroke. This is the state a split leaves
// behind when the patch used only one side of the cut (its sub-curve ended at
// a pin): split_stroke hands the patch both halves, the loop needs one.
// Returns how many patches were repaired.
export function drop_unused_patch_strokes(tablet_document: TabletDocument): number {
  let repaired_count = 0;
  for (const patch of tablet_document.patches) {
    if (resolve_patch_fill(patch, tablet_document) !== null) continue;
    for (const unused of patch.strokes) {
      const candidate: Patch = { id: patch.id, strokes: patch.strokes.filter((id) => id !== unused) };
      // Loops only: a detached loft left with two of its strokes would fill too, as the wrong surface.
      const closes = chain_into_loop(candidate.strokes.map((id) => stroke_by_id(tablet_document, id)), tablet_document) !== null;
      if (!closes || resolve_patch_fill(candidate, tablet_document) === null) continue;
      patch.strokes = candidate.strokes;
      repaired_count++;
      break;
    }
  }
  return repaired_count;
}

// Whether some patch's patch_junction_vertices include `vertex` (asked by the pin buttons on
// every render request; patches_with_junction_at_vertex resolves only the candidate fills).
export function pin_is_locked(tablet_document: TabletDocument, vertex: VertexId): boolean {
  return patches_with_junction_at_vertex(tablet_document, vertex).length > 0;
}

export function patch_by_id(tablet_document: TabletDocument, patch_id: PatchId): Patch | null {
  return tablet_document.patches.find((patch) => patch.id === patch_id) ?? null;
}

// Meters under which a recomputed pin position counts as unmoved.
const UNMOVED_PIN_EPSILON = 1e-10;

// Re-derive every pinned vertex's position. Called once per frame before
// tessellation, so any host reshape (handle/vertex drags, undo/redo, merges)
// carries its riders along — and, through move_vertex, the strokes ending on
// those riders. Stroke pins first: bezier_point(host, t), moved onto the
// surface when the host is an on-surface stroke (plan-hairline-drawn-on-surface
// Q12). Then surface pins: patch_point(patch, u, v) (Q5).
// A pin whose recomputed position equals the stored one is skipped: move_vertex
// re-aims the smooth knots around it with stroke_a leading, and doing that every
// frame for unmoved pins silently undid edits of the other stroke
// (plan-smooth-knot-wrong-handle.md Q3). Not an exact compare: the vertex is
// stored in its bone's space, so reading it back after a move is off by rounding.
// While the blink or the moved shape moves a line (pose_moves_strokes, plan-native-head-blink.md Q4) the same
// positions are kept beside the document instead (update_blinked_vertex_positions): nothing
// is written, whatever the weight.
// Returns whether a stored vertex was moved.
export function update_pinned_vertex_positions(tablet_document: TabletDocument): boolean {
  if (pose_moves_strokes(tablet_document)) {
    update_blinked_vertex_positions(tablet_document);
    return false;
  }
  forget_blinked_vertex_positions(tablet_document, null);
  let vertex_was_moved = false;
  const move_if_changed = (vertex: VertexId, point: V3): boolean => {
    if (v3_length(v3_sub(vertex_position(tablet_document, vertex), point)) < UNMOVED_PIN_EPSILON) return false;
    move_vertex(tablet_document, vertex, point);
    vertex_was_moved = true;
    return true;
  };
  place_pinned_vertices(tablet_document, move_if_changed);
  return vertex_was_moved;
}

// More than any drag of the main model needs (29).
const SETTLE_ROUNDS_AT_MOST = 64;

// The end of a drag made with move_vertex_continuing_lines, called at pen-up with that drag's
// start lines and leading line, before they are forgotten. A frame shapes the dragged lines
// first and then moves their pinned far ends along with their hosts, so a line is shaped for
// where its far end was one frame before. The next frame puts that right, but after the last
// one there is none: here the last frame is done again, at the place where the vertex is, until
// the pin pass moves nothing.
// Does nothing when no far end is pinned (nothing is late then), or when the dragged vertex is
// itself pinned (it slid on its host, the start lines were not used).
// Returns whether the lines settled. When they did not, they are left as the last round made
// them: still good lines, and a throw would lose the drag's history step.
export function settle_lines_after_vertex_drag(
  tablet_document: TabletDocument, vertex_id: VertexId, start_lines: readonly StartLine[], leading_stroke: StrokeId | null,
): boolean {
  if (vertex_is_pinned(tablet_document, vertex_id)) return true;
  if (!start_lines.some((line) => vertex_is_pinned(tablet_document, line.staying_vertex))) return true;
  for (let round = 1; round <= SETTLE_ROUNDS_AT_MOST; round++) {
    move_vertex_continuing_lines(tablet_document, vertex_id, vertex_position(tablet_document, vertex_id), start_lines, leading_stroke);
    enforce_midline(tablet_document);
    if (!update_pinned_vertex_positions(tablet_document)) return true;
  }
  console.warn(`the lines on vertex ${vertex_id} did not settle after its drag in ${SETTLE_ROUNDS_AT_MOST} rounds`);
  return false;
}

// Each pinned vertex's position from its host, handed to `place` in document order: stroke
// pins first (the host's bezier_point, moved onto the surface for an on-surface host), then
// surface pins. A vertex placed early is read at its new place by the pins after it.
// `place` returns whether it moved the vertex.
function place_pinned_vertices(tablet_document: TabletDocument, place: (vertex: VertexId, point: V3) => boolean): void {
  // Only `place` changes the document here, so a patch checked since the last move needs no new check.
  const surfaces_since_last_move: CheckedLayerSurfaces = new Map();
  for (const pin of tablet_document.vertex_pins) {
    const host = stroke_by_id(tablet_document, pin.host_stroke);
    let point = bezier_point(stroke_control_points(host, tablet_document), pin.t);
    if (host.on_surface === true) point = project_onto_surface(tablet_document, [point], host.layer, host.id, surfaces_since_last_move)[0];
    const vertex_was_moved = place(pin.vertex, point);
    if (vertex_was_moved) surfaces_since_last_move.clear();
  }
  for (const pin of tablet_document.vertex_surface_pins) {
    const patch = patch_by_id(tablet_document, pin.patch);
    const point = patch === null ? null : patch_point(patch, tablet_document, pin.u, pin.v);
    if (point !== null) place(pin.vertex, point);
  }
}

// At most this many sweeps over the pins while the blink is on, for a chain of pins (a host
// ending on a vertex pinned further down the list). The written pass settles a chain over
// frames, as each frame starts where the last one left the document; the blinked positions
// start from the last frame's too, so a frame that changed nothing ends after one sweep.
const BLINKED_PIN_SWEEPS_AT_MOST = 8;

// update_pinned_vertex_positions with the blink on: every pinned vertex's position is read
// from its host as drawn blinked and kept as its blinked position
// (set_blinked_vertex_world_position), where vertex_position and the strokes ending on it
// read it. The document is not changed. Sweeps until no pin moves, at most
// BLINKED_PIN_SWEEPS_AT_MOST times.
function update_blinked_vertex_positions(tablet_document: TabletDocument): void {
  const pinned_vertices = new Set<VertexId>();
  for (const pin of tablet_document.vertex_pins) pinned_vertices.add(pin.vertex);
  for (const pin of tablet_document.vertex_surface_pins) pinned_vertices.add(pin.vertex);
  forget_blinked_vertex_positions(tablet_document, pinned_vertices);
  let some_pin_moved = true;
  for (let sweep = 0; sweep < BLINKED_PIN_SWEEPS_AT_MOST && some_pin_moved; sweep++) {
    some_pin_moved = false;
    place_pinned_vertices(tablet_document, (vertex, point) => {
      if (v3_length(v3_sub(vertex_position(tablet_document, vertex), point)) < UNMOVED_PIN_EPSILON) return false;
      set_blinked_vertex_world_position(tablet_document, vertex, point);
      some_pin_moved = true;
      return true;
    });
  }
}

// Whether a vertex may be held on this patch: not one of its corners or side
// pins — the patch would depend on itself (Q5).
export function vertex_can_pin_to_surface(tablet_document: TabletDocument, vertex: VertexId, patch: Patch): boolean {
  for (const stroke_id of patch.strokes) {
    const stroke = stroke_by_id(tablet_document, stroke_id);
    if (stroke.p0_vertex === vertex || stroke.p3_vertex === vertex) return false;
    if (pins_on_stroke(tablet_document, stroke_id).some((pin) => pin.vertex === vertex)) return false;
  }
  return true;
}

// Hold a vertex at patch_point(patch, u, v), replacing any pin it had. The
// vertex jumps there. Call only when vertex_can_pin_to_surface.
export function pin_vertex_to_surface(tablet_document: TabletDocument, vertex: VertexId, patch: Patch, u: number, v: number): void {
  unpin_vertices(tablet_document, [vertex]);
  delete vertex_by_id(tablet_document, vertex).midline;
  tablet_document.vertex_surface_pins.push({ vertex, patch: patch.id, u, v });
  const point = patch_point(patch, tablet_document, u, v);
  if (point !== null) move_vertex(tablet_document, vertex, point);
}

// The nearest point of one patch's surface to a world point, at any distance
// (plan-sketchpad-pin-vertex-to-selected-surface.md Q4: where `pin to surface`
// puts the vertex); on the rim when the target is off the patch. Null when the
// patch has no fill.
export function nearest_point_on_patch(tablet_document: TabletDocument, patch: Patch, target: V3): { u: number; v: number; position: V3 } | null {
  const fill = resolve_patch_fill(patch, tablet_document);
  const grid = patch_surface_grid(patch, tablet_document);
  if (fill === null || grid === null) return null;
  return nearest_on_surface(fill_surface_function(fill, tablet_document), grid, target);
}

// Whether the `pin to surface` button may pin this vertex to this patch
// (plan-sketchpad-pin-vertex-to-selected-surface.md Q5). Refused: the vertex
// bounds the patch (vertex_can_pin_to_surface), it already rides this patch, a
// midline stroke holds it on the midline, or the patch has no fill to land on.
// The patch may be on any layer, also one that is not active.
export function vertex_can_pin_to_selected_surface(tablet_document: TabletDocument, vertex: VertexId, patch: Patch): boolean {
  if (!vertex_can_pin_to_surface(tablet_document, vertex, patch)) return false;
  if (surface_pin_by_vertex(tablet_document, vertex)?.patch === patch.id) return false;
  if (resolve_patch_fill(patch, tablet_document) === null) return false;
  return !tablet_document.strokes.some(
    (stroke) => stroke.midline === true && (stroke.p0_vertex === vertex || stroke.p3_vertex === vertex),
  );
}

// Drag of a surface-pinned vertex: (patch, u, v) follows the surface under the
// pen on the pin's layer, switching patch at a seam; a miss, or a patch the
// vertex may not sit on, leaves it where it was (Q5). What `cross_section` cuts away
// is not landed on; like `camera` and `screen`, it is of the dragged side (cross_section_of_side).
export function drag_surface_pin(
  tablet_document: TabletDocument, vertex: VertexId, camera: OrbitCamera, screen: V2, canvas: HTMLCanvasElement,
  cross_section: CrossSection | null,
): void {
  const pin = surface_pin_by_vertex(tablet_document, vertex);
  const patch = pin === null ? null : patch_by_id(tablet_document, pin.patch);
  if (pin === null || patch === null) return;
  const hit = pick_surface_point(tablet_document, camera, screen, canvas, new Set([patch_layer(patch, tablet_document)]), cross_section);
  if (hit === null || !vertex_can_pin_to_surface(tablet_document, vertex, hit.patch)) return;
  pin.patch = hit.patch.id;
  pin.u = hit.u;
  pin.v = hit.v;
  move_vertex(tablet_document, vertex, hit.position);
}

// On-surface stroke refit: after an edit of an on-surface stroke, its stored cubic
// is fitted to its own projected samples, so the handles sit where the drawn line
// runs. The ends stay fixed; the fit moves only the handles, keeping d0, d3 and the
// chord coplanar.

// A handle shorter than this has no direction (matches document.ts COLLINEAR_EPSILON).
const REFIT_DIRECTION_EPSILON = 1e-10;
// The sine of the angle between a unit direction and the chord below which they count
// as parallel.
const PARALLEL_TO_CHORD_EPSILON = 1e-9;

// The cubic in offset form is C(t) = (1 - t) p0 + t p3 + weight_d0(t) d0 + weight_d3(t) d3:
// with d0 = d3 = 0 it runs along the chord at uniform speed, so the handles enter linearly.
type HandleWeights = { weight_d0: number; weight_d3: number };

function handle_weights(t: number): HandleWeights {
  const s = 1 - t;
  return { weight_d0: 3 * s * s * t, weight_d3: 3 * s * t * t };
}

// What one stroke is fitted to: its ends (vertex positions, fixed), and per sample
// the projected sample minus the chord point at the same t, with the handle weights there.
type RefitTarget = {
  stroke: Stroke;
  p0: V3;
  p3: V3;
  chord_direction: V3; // unit; a fixed axis when the ends coincide
  residuals: V3[];
  weights: HandleWeights[];
};
// A RefitTarget without its stroke: all planar_handle_fit reads.
type HandleFitSamples = Omit<RefitTarget, "stroke">;

function refit_target(tablet_document: TabletDocument, stroke: Stroke): RefitTarget {
  const points = stroke_control_points(stroke, tablet_document);
  const along: V3[] = [];
  for (let i = 0; i <= ON_SURFACE_STROKE_SAMPLES; i++) along.push(bezier_point(points, i / ON_SURFACE_STROKE_SAMPLES));
  const projected = project_onto_surface(tablet_document, along, stroke.layer, stroke.id);
  return { stroke, ...handle_fit_samples(points.p0, points.p3, projected) };
}

// The fit's samples for ends `p0`, `p3` and `projected`, the projected points of samples taken
// at evenly spaced t from 0 to 1 (ends included): each minus the chord point at the same t.
// Split out of refit_target unchanged (2026-12-07).
function handle_fit_samples(p0: V3, p3: V3, projected: V3[]): HandleFitSamples {
  const residuals: V3[] = [];
  const weights: HandleWeights[] = [];
  const last = projected.length - 1;
  for (let i = 0; i <= last; i++) {
    const t = i / last;
    residuals.push(v3_sub(projected[i], v3_lerp(p0, p3, t)));
    weights.push(handle_weights(t));
  }
  const chord = v3_sub(p3, p0);
  const chord_direction = v3_length(chord) > REFIT_DIRECTION_EPSILON ? v3_normalize(chord) : v3(1, 0, 0);
  return { p0, p3, chord_direction, residuals, weights };
}

// The handles an on-surface stroke from `p0` to `p3` would be refitted to
// (refit_on_surface_stroke_control_points, two handles) when its evenly spaced samples
// project to `projected` (ends included, ON_SURFACE_STROKE_SAMPLES + 1 of them there): the
// same planar least-squares fit, for curves that are not strokes of a document
// (first_block_on_mesh.ts projects onto a mesh instead of a patch). Returns the control points
// p1, p2.
export function planar_fitted_handles_through_projected_samples(p0: V3, p3: V3, projected: V3[]): { p1: V3; p2: V3 } {
  const fit = planar_handle_fit(handle_fit_samples(p0, p3, projected));
  const chord_third = v3_scale(v3_sub(p3, p0), 1 / 3);
  return { p1: v3_add(v3_add(p0, chord_third), fit.d0), p2: v3_add(v3_sub(p3, chord_third), fit.d3) };
}

// Fitted handle offsets, plus the unit direction perpendicular to the chord that,
// with the chord, spans the stroke's plane.
type HandleFit = { d0: V3; d3: V3; plane_perpendicular: V3 };

// Least-squares d0, d3 in one plane through the chord. The free fit solves per
// coordinate with the 2x2 Gram matrix G of the weights. The along-chord parts are the
// free fit's (the least squares decouples per orthonormal direction). In the
// perpendicular frame (frame_a, frame_b), with Y the free perpendicular solution
// (rows d0, d3), restricting both to one unit direction n gives y = Y n and lowers
// the residual by n^T (Y^T G Y) n, so n is the top eigenvector of that 2x2.
function planar_handle_fit(target: HandleFitSamples): HandleFit {
  let gram_d0_d0 = 0;
  let gram_d0_d3 = 0;
  let gram_d3_d3 = 0;
  let moment_d0 = v3(0, 0, 0);
  let moment_d3 = v3(0, 0, 0);
  for (let i = 0; i < target.residuals.length; i++) {
    const weights = target.weights[i];
    gram_d0_d0 += weights.weight_d0 * weights.weight_d0;
    gram_d0_d3 += weights.weight_d0 * weights.weight_d3;
    gram_d3_d3 += weights.weight_d3 * weights.weight_d3;
    moment_d0 = v3_add(moment_d0, v3_scale(target.residuals[i], weights.weight_d0));
    moment_d3 = v3_add(moment_d3, v3_scale(target.residuals[i], weights.weight_d3));
  }
  const determinant = gram_d0_d0 * gram_d3_d3 - gram_d0_d3 * gram_d0_d3;
  const free_d0 = v3_scale(v3_sub(v3_scale(moment_d0, gram_d3_d3), v3_scale(moment_d3, gram_d0_d3)), 1 / determinant);
  const free_d3 = v3_scale(v3_sub(v3_scale(moment_d3, gram_d0_d0), v3_scale(moment_d0, gram_d0_d3)), 1 / determinant);
  const chord_direction = target.chord_direction;
  const frame_a = fallback_perpendicular(chord_direction);
  const frame_b = v3_cross(chord_direction, frame_a);
  const d0_a = v3_dot(free_d0, frame_a);
  const d0_b = v3_dot(free_d0, frame_b);
  const d3_a = v3_dot(free_d3, frame_a);
  const d3_b = v3_dot(free_d3, frame_b);
  // Y^T G Y
  const moment_aa = gram_d0_d0 * d0_a * d0_a + 2 * gram_d0_d3 * d0_a * d3_a + gram_d3_d3 * d3_a * d3_a;
  const moment_ab = gram_d0_d0 * d0_a * d0_b + gram_d0_d3 * (d0_a * d3_b + d3_a * d0_b) + gram_d3_d3 * d3_a * d3_b;
  const moment_bb = gram_d0_d0 * d0_b * d0_b + 2 * gram_d0_d3 * d0_b * d3_b + gram_d3_d3 * d3_b * d3_b;
  // Top eigenvector angle of [[moment_aa, moment_ab], [moment_ab, moment_bb]].
  const angle = 0.5 * Math.atan2(2 * moment_ab, moment_aa - moment_bb);
  const plane_perpendicular = v3_add(v3_scale(frame_a, Math.cos(angle)), v3_scale(frame_b, Math.sin(angle)));
  const d0 = v3_add(v3_scale(chord_direction, v3_dot(free_d0, chord_direction)), v3_scale(plane_perpendicular, v3_dot(free_d0, plane_perpendicular)));
  const d3 = v3_add(v3_scale(chord_direction, v3_dot(free_d3, chord_direction)), v3_scale(plane_perpendicular, v3_dot(free_d3, plane_perpendicular)));
  return { d0, d3, plane_perpendicular };
}

// As planar_fitted_handles_through_projected_samples, but the curve bends one way only (no
// S-curve): the planar fit where that already does, else the closest one-way curve.
// In the curve's plane put p0 at (0, 0), p3 at (chord_length, 0), p1 at (x1, y1) and p2 at
// (x2, y2). The curvature keeps its sign along the whole curve when it has the same sign at
// both ends, which for y1, y2 >= 0 (bending towards +y) and x1 <= x2 reads
//   y1 x2 >= y2 x1                                       (at p0)
//   y2 (chord_length - x1) >= y1 (chord_length - x2)     (at p3)
// So with x1, x2 kept from the planar fit, the allowed (y1, y2) lie between two rays from
// (0, 0), and the closest curve to a fit outside them lies on one of the rays: the handles'
// perpendicular parts are then one unknown vector times the ray's two numbers.
export function one_way_handles_through_projected_samples(p0: V3, p3: V3, projected: V3[]): { p1: V3; p2: V3 } {
  const target = handle_fit_samples(p0, p3, projected);
  const fit = planar_handle_fit(target);
  const { chord_direction } = target;
  const chord_length = v3_length(v3_sub(p3, p0));
  let x1 = chord_length / 3 + v3_dot(fit.d0, chord_direction);
  let x2 = 2 * chord_length / 3 + v3_dot(fit.d3, chord_direction);
  let y1 = v3_dot(fit.d0, fit.plane_perpendicular);
  let y2 = v3_dot(fit.d3, fit.plane_perpendicular);
  if (y1 + y2 < 0) {
    y1 = -y1;
    y2 = -y2;
  }
  const bends_one_way = y1 >= 0 && y2 >= 0 && x1 <= x2
    && y1 * x2 >= y2 * x1 && y2 * (chord_length - x1) >= y1 * (chord_length - x2);
  // Ends that coincide: a closed loop has no chord to bend to one side of.
  if (bends_one_way || chord_length <= REFIT_DIRECTION_EPSILON) return planar_fitted_handles_through_projected_samples(p0, p3, projected);

  // Handles that cross along the chord leave no room between the rays: both go to their middle.
  if (x1 > x2) x1 = x2 = (x1 + x2) / 2;
  const rays = [
    { y1: Math.max(x1, 0), y2: x2 },
    { y1: chord_length - x1, y2: Math.max(chord_length - x2, 0) },
  ];
  let perpendicular_1 = v3(0, 0, 0);
  let perpendicular_2 = v3(0, 0, 0);
  let most_error_removed = 0; // against the straight line, summed over the samples, squared
  for (const ray of rays) {
    if (ray.y1 < 0 || ray.y2 < 0) continue; // both handles past the same end
    let moment = v3(0, 0, 0);
    let weight_squares = 0;
    for (let i = 0; i < target.residuals.length; i++) {
      const weight = ray.y1 * target.weights[i].weight_d0 + ray.y2 * target.weights[i].weight_d3;
      moment = v3_add(moment, v3_scale(target.residuals[i], weight));
      weight_squares += weight * weight;
    }
    if (weight_squares === 0) continue;
    moment = v3_sub(moment, v3_scale(chord_direction, v3_dot(moment, chord_direction)));
    const error_removed = v3_dot(moment, moment) / weight_squares;
    if (error_removed <= most_error_removed) continue;
    most_error_removed = error_removed;
    perpendicular_1 = v3_scale(moment, ray.y1 / weight_squares);
    perpendicular_2 = v3_scale(moment, ray.y2 / weight_squares);
  }
  return {
    p1: v3_add(v3_add(p0, v3_scale(chord_direction, x1)), perpendicular_1),
    p2: v3_add(v3_add(p0, v3_scale(chord_direction, x2)), perpendicular_2),
  };
}

// Least-squares fit of a one-handle stroke: d0 = d3 = d, a single unknown offset,
// so it is planar by construction.
function one_handle_fit(target: RefitTarget): HandleFit {
  let weighted_sum = v3(0, 0, 0);
  let weight_squares = 0;
  for (let i = 0; i < target.residuals.length; i++) {
    const weight = target.weights[i].weight_d0 + target.weights[i].weight_d3;
    weighted_sum = v3_add(weighted_sum, v3_scale(target.residuals[i], weight));
    weight_squares += weight * weight;
  }
  const offset = v3_scale(weighted_sum, 1 / weight_squares);
  const perpendicular = v3_sub(offset, v3_scale(target.chord_direction, v3_dot(offset, target.chord_direction)));
  const plane_perpendicular = v3_length(perpendicular) > REFIT_DIRECTION_EPSILON ? v3_normalize(perpendicular) : fallback_perpendicular(target.chord_direction);
  return { d0: offset, d3: { ...offset }, plane_perpendicular };
}

function independent_handle_fit(target: RefitTarget): HandleFit {
  if (target.stroke.has_one_handle === true) return one_handle_fit(target);
  return planar_handle_fit(target);
}

// Coefficients x minimizing the sum over samples of |targets[i] - sum_k x[k] columns[k][i]|²,
// through the normal equations, solved by Gaussian elimination with partial pivoting
// (three unknowns at most here).
function least_squares_coefficients(columns: V3[][], targets: V3[]): number[] {
  const unknown_count = columns.length;
  const normal_matrix: number[][] = [];
  for (let row = 0; row < unknown_count; row++) {
    const matrix_row: number[] = [];
    for (let column = 0; column < unknown_count; column++) {
      let sum = 0;
      for (let i = 0; i < targets.length; i++) sum += v3_dot(columns[row][i], columns[column][i]);
      matrix_row.push(sum);
    }
    let right_side = 0;
    for (let i = 0; i < targets.length; i++) right_side += v3_dot(columns[row][i], targets[i]);
    matrix_row.push(right_side);
    normal_matrix.push(matrix_row);
  }
  for (let pivot = 0; pivot < unknown_count; pivot++) {
    let best_row = pivot;
    for (let row = pivot + 1; row < unknown_count; row++) {
      if (Math.abs(normal_matrix[row][pivot]) > Math.abs(normal_matrix[best_row][pivot])) best_row = row;
    }
    [normal_matrix[pivot], normal_matrix[best_row]] = [normal_matrix[best_row], normal_matrix[pivot]];
    for (let row = pivot + 1; row < unknown_count; row++) {
      const factor = normal_matrix[row][pivot] / normal_matrix[pivot][pivot];
      for (let column = pivot; column <= unknown_count; column++) normal_matrix[row][column] -= factor * normal_matrix[pivot][column];
    }
  }
  const solution = new Array<number>(unknown_count).fill(0);
  for (let row = unknown_count - 1; row >= 0; row--) {
    let sum = normal_matrix[row][unknown_count];
    for (let column = row + 1; column < unknown_count; column++) sum -= normal_matrix[row][column] * solution[column];
    solution[row] = sum / normal_matrix[row][row];
  }
  return solution;
}

// The handle at `knot_vertex` minus the vertex, from fitted offsets: p1 - p0 or p2 - p3.
function handle_outward_at_vertex(target: RefitTarget, fit: { d0: V3; d3: V3 }, knot_vertex: VertexId): V3 {
  const chord_third = v3_scale(v3_sub(target.p3, target.p0), 1 / 3);
  if (target.stroke.p0_vertex === knot_vertex) return v3_add(chord_third, fit.d0);
  return v3_sub(fit.d3, chord_third);
}

// Refit with the handle at `knot_vertex` held on the ray from the knot along the unit
// `direction`; one unknown length. A two-handle stroke's plane is span(chord,
// direction) (or the independent fit's plane when the direction runs along the chord)
// and its far handle is free in that plane. A one-handle stroke's single handle lies
// on that ray. A fitted length at or below zero would flip the handle and break the
// knot: the handle then keeps its current length and only the far handle is fitted.
function handle_fit_with_fixed_direction(
  target: RefitTarget, independent_fit: HandleFit, knot_vertex: VertexId, direction: V3, current_outward_length: number,
): HandleFit {
  const knot_at_p0 = target.stroke.p0_vertex === knot_vertex;
  const knot_position = knot_at_p0 ? target.p0 : target.p3;
  const chord_direction = target.chord_direction;
  const along_chord = v3_dot(direction, chord_direction);
  const direction_perpendicular = v3_sub(direction, v3_scale(chord_direction, along_chord));
  const plane_perpendicular = v3_length(direction_perpendicular) > PARALLEL_TO_CHORD_EPSILON
    ? v3_normalize(direction_perpendicular)
    : independent_fit.plane_perpendicular;
  if (target.stroke.has_one_handle === true) {
    // Single handle point H = knot + length * direction, and d = 2/3 (H - chord midpoint).
    const chord_midpoint = v3_lerp(target.p0, target.p3, 0.5);
    const fixed_offset = v3_scale(v3_sub(knot_position, chord_midpoint), 2 / 3);
    const offset_per_length = v3_scale(direction, 2 / 3);
    const targets: V3[] = [];
    const length_column: V3[] = [];
    for (let i = 0; i < target.residuals.length; i++) {
      const weight = target.weights[i].weight_d0 + target.weights[i].weight_d3;
      targets.push(v3_sub(target.residuals[i], v3_scale(fixed_offset, weight)));
      length_column.push(v3_scale(offset_per_length, weight));
    }
    let single_handle_length = least_squares_coefficients([length_column], targets)[0];
    if (single_handle_length <= 0) single_handle_length = current_outward_length * 1.5;
    const offset = v3_add(fixed_offset, v3_scale(offset_per_length, single_handle_length));
    return { d0: offset, d3: { ...offset }, plane_perpendicular };
  }
  // Knot handle offset = fixed part + length * direction: d0 = length * direction - chord / 3
  // at p0, d3 = length * direction + chord / 3 at p3.
  const chord_third = v3_scale(v3_sub(target.p3, target.p0), 1 / 3);
  const knot_fixed_offset = knot_at_p0 ? v3_scale(chord_third, -1) : chord_third;
  const targets: V3[] = [];
  const length_column: V3[] = [];
  const far_along_column: V3[] = [];
  const far_perpendicular_column: V3[] = [];
  for (let i = 0; i < target.residuals.length; i++) {
    const knot_weight = knot_at_p0 ? target.weights[i].weight_d0 : target.weights[i].weight_d3;
    const far_weight = knot_at_p0 ? target.weights[i].weight_d3 : target.weights[i].weight_d0;
    targets.push(v3_sub(target.residuals[i], v3_scale(knot_fixed_offset, knot_weight)));
    length_column.push(v3_scale(direction, knot_weight));
    far_along_column.push(v3_scale(chord_direction, far_weight));
    far_perpendicular_column.push(v3_scale(plane_perpendicular, far_weight));
  }
  const coefficients = least_squares_coefficients([length_column, far_along_column, far_perpendicular_column], targets);
  let knot_handle_length = coefficients[0];
  let far_along = coefficients[1];
  let far_perpendicular = coefficients[2];
  if (knot_handle_length <= 0) {
    knot_handle_length = current_outward_length;
    const far_targets = targets.map((residual, i) => v3_sub(residual, v3_scale(length_column[i], knot_handle_length)));
    const far_coefficients = least_squares_coefficients([far_along_column, far_perpendicular_column], far_targets);
    far_along = far_coefficients[0];
    far_perpendicular = far_coefficients[1];
  }
  const knot_offset = v3_add(knot_fixed_offset, v3_scale(direction, knot_handle_length));
  const far_offset = v3_add(v3_scale(chord_direction, far_along), v3_scale(plane_perpendicular, far_perpendicular));
  return {
    d0: knot_at_p0 ? knot_offset : far_offset,
    d3: knot_at_p0 ? far_offset : knot_offset,
    plane_perpendicular,
  };
}

// Unit normal of the nearest of `surfaces` at its point nearest to `point`, from
// central differences in (u, v) as nearest_on_surface takes them; null when the
// partials are parallel there.
function surface_normal_nearest(surfaces: LayerSurface[], point: V3): V3 | null {
  let best_entry = surfaces[0];
  let best_nearest = nearest_on_surface(best_entry.surface, best_entry.grid, point);
  for (const entry of surfaces) {
    const nearest = nearest_on_surface(entry.surface, entry.grid, point);
    if (v3_length(v3_sub(nearest.position, point)) < v3_length(v3_sub(best_nearest.position, point))) {
      best_entry = entry;
      best_nearest = nearest;
    }
  }
  const h = 1e-4;
  const clamp = (x: number) => Math.max(0, Math.min(1, x));
  const u_lo = clamp(best_nearest.u - h), u_hi = clamp(best_nearest.u + h);
  const v_lo = clamp(best_nearest.v - h), v_hi = clamp(best_nearest.v + h);
  const du = v3_sub(best_entry.surface(u_hi, best_nearest.v), best_entry.surface(u_lo, best_nearest.v));
  const dv = v3_sub(best_entry.surface(best_nearest.u, v_hi), best_entry.surface(best_nearest.u, v_lo));
  const normal = v3_cross(du, dv);
  if (v3_length(normal) < REFIT_DIRECTION_EPSILON * REFIT_DIRECTION_EPSILON) return null;
  return v3_normalize(normal);
}

// Whether the refit may pin this end of an on-surface stroke on `layer` to the
// surface: it has no pin of any kind, it is not on the midline, and no stroke of
// that layer bounding a patch (stroke_bounds_a_patch: a patch with a fill) ends on it.
function stroke_end_may_pin_to_surface(tablet_document: TabletDocument, layer: Layer, vertex: VertexId): boolean {
  if (vertex_is_pinned(tablet_document, vertex)) return false;
  if (vertex_is_on_midline(tablet_document, vertex)) return false;
  return !tablet_document.strokes.some(
    (stroke) => (stroke.p0_vertex === vertex || stroke.p3_vertex === vertex) && stroke.layer === layer && stroke_bounds_a_patch(tablet_document, stroke.id),
  );
}

// Pin the end to the nearest point of the surfaces the stroke projects onto. The
// vertex moves there, and every stroke ending on it follows (move_vertex).
function pin_stroke_end_to_nearest_surface(tablet_document: TabletDocument, stroke: Stroke, vertex: VertexId): void {
  const position = vertex_position(tablet_document, vertex);
  let best: { patch: Patch; u: number; v: number } | null = null;
  let best_distance = Infinity;
  for (const entry of layer_surfaces(tablet_document, stroke.layer, stroke.id)) {
    const nearest = nearest_on_surface(entry.surface, entry.grid, position);
    const distance = v3_length(v3_sub(nearest.position, position));
    if (distance < best_distance) {
      best_distance = distance;
      best = { patch: entry.patch, u: nearest.u, v: nearest.v };
    }
  }
  if (best === null) return;
  pin_vertex_to_surface(tablet_document, vertex, best.patch, best.u, best.v);
}

function write_handle_fit(tablet_document: TabletDocument, target: RefitTarget, fit: HandleFit): void {
  if (target.stroke.has_one_handle === true) {
    const handle_point = v3_add(v3_lerp(target.p0, target.p3, 0.5), v3_scale(fit.d0, 1.5));
    set_stroke_single_handle_point(target.stroke, tablet_document, handle_point);
    return;
  }
  set_stroke_world_handle_offsets(target.stroke, tablet_document, { d0: fit.d0, d3: fit.d3 });
}

// Refit the handles of the on-surface strokes among `strokes`, the strokes of one
// edit, to their projected samples. Strokes not on the surface, or on a layer with
// no patch to project onto, are left alone. In phases over the whole list, so no
// step undoes an earlier stroke's fit:
// 1. Each free end (stroke_end_may_pin_to_surface) is pinned to the nearest surface
//    point; a midline end is left exactly as it is.
// 2. Each stroke is sampled at ON_SURFACE_STROKE_SAMPLES + 1 points, projected, and
//    fitted with its ends fixed: both handles in one plane through the chord, or
//    the single handle of a one-handle stroke.
// 3. Two listed strokes sharing a smooth knot are fitted jointly: the shared tangent
//    is the normalized average of their two fits' tangents there (signs opposite),
//    moved into the surface's tangent plane at the knot, and each stroke is refitted
//    with its knot handle on that direction (handle_fit_with_fixed_direction). A
//    stroke takes part in one joint fit at most, the first of its knots in
//    smooth_knots order.
// 4. The fits are written.
// 5. Every other knot of a refitted stroke is enforced: a knot between two refitted
//    strokes first, led by the one in a joint fit, else by the one listed first;
//    then each knot with a stroke not listed, led by the refitted stroke (that stroke
//    is only re-aimed, never refitted).
// The projected-sample cache needs nothing: its signature holds the control points.
export function refit_on_surface_stroke_control_points(tablet_document: TabletDocument, strokes: StrokeId[]): void {
  const refitted: Stroke[] = [];
  for (const stroke_id of strokes) {
    const stroke = stroke_by_id(tablet_document, stroke_id);
    if (stroke.on_surface !== true || refitted.includes(stroke)) continue;
    if (layer_surfaces(tablet_document, stroke.layer, stroke.id).length === 0) continue;
    refitted.push(stroke);
  }
  for (const stroke of refitted) {
    for (const vertex of [stroke.p0_vertex, stroke.p3_vertex]) {
      if (stroke_end_may_pin_to_surface(tablet_document, stroke.layer, vertex)) pin_stroke_end_to_nearest_surface(tablet_document, stroke, vertex);
    }
  }
  const targets = refitted.map((stroke) => refit_target(tablet_document, stroke));
  const fits = targets.map((target) => independent_handle_fit(target));
  const joint_knots: SmoothKnot[] = [];
  const strokes_in_joint_fit = new Set<StrokeId>();
  for (const knot of tablet_document.smooth_knots) {
    const index_a = refitted.findIndex((stroke) => stroke.id === knot.stroke_a);
    const index_b = refitted.findIndex((stroke) => stroke.id === knot.stroke_b);
    if (index_a < 0 || index_b < 0) continue;
    if (strokes_in_joint_fit.has(knot.stroke_a) || strokes_in_joint_fit.has(knot.stroke_b)) continue;
    const outward_a = handle_outward_at_vertex(targets[index_a], fits[index_a], knot.vertex);
    const outward_b = handle_outward_at_vertex(targets[index_b], fits[index_b], knot.vertex);
    let shared_direction = v3_normalize(v3_sub(v3_normalize(outward_a), v3_normalize(outward_b)));
    const knot_surfaces = layer_surfaces(tablet_document, refitted[index_a].layer, null)
      .filter((entry) => !entry.patch.strokes.includes(knot.stroke_a) && !entry.patch.strokes.includes(knot.stroke_b));
    const knot_position = vertex_position(tablet_document, knot.vertex);
    const surface_normal = knot_surfaces.length === 0 ? null : surface_normal_nearest(knot_surfaces, knot_position);
    if (surface_normal !== null) {
      shared_direction = v3_normalize(v3_sub(shared_direction, v3_scale(surface_normal, v3_dot(shared_direction, surface_normal))));
    }
    if (v3_length(shared_direction) < 0.5) continue; // the two fits cancel (or point along the normal): fitted alone
    const current_length_a = v3_length(handle_outward_at_vertex(targets[index_a], refitted[index_a], knot.vertex));
    const current_length_b = v3_length(handle_outward_at_vertex(targets[index_b], refitted[index_b], knot.vertex));
    fits[index_a] = handle_fit_with_fixed_direction(targets[index_a], fits[index_a], knot.vertex, shared_direction, current_length_a);
    fits[index_b] = handle_fit_with_fixed_direction(targets[index_b], fits[index_b], knot.vertex, v3_scale(shared_direction, -1), current_length_b);
    joint_knots.push(knot);
    strokes_in_joint_fit.add(knot.stroke_a);
    strokes_in_joint_fit.add(knot.stroke_b);
  }
  for (let i = 0; i < targets.length; i++) write_handle_fit(tablet_document, targets[i], fits[i]);
  const refitted_ids = refitted.map((stroke) => stroke.id);
  for (const knot of tablet_document.smooth_knots) {
    if (joint_knots.includes(knot)) continue;
    const index_a = refitted_ids.indexOf(knot.stroke_a);
    const index_b = refitted_ids.indexOf(knot.stroke_b);
    if (index_a < 0 || index_b < 0) continue;
    const a_in_joint_fit = strokes_in_joint_fit.has(knot.stroke_a);
    const b_in_joint_fit = strokes_in_joint_fit.has(knot.stroke_b);
    let leader = index_a < index_b ? knot.stroke_a : knot.stroke_b;
    if (a_in_joint_fit !== b_in_joint_fit) leader = a_in_joint_fit ? knot.stroke_a : knot.stroke_b;
    enforce_smooth_knot(tablet_document, knot, leader);
  }
  for (const stroke of refitted) {
    for (const knot of tablet_document.smooth_knots) {
      if (knot.stroke_a !== stroke.id && knot.stroke_b !== stroke.id) continue;
      const other = knot.stroke_a === stroke.id ? knot.stroke_b : knot.stroke_a;
      if (refitted_ids.includes(other)) continue;
      enforce_smooth_knot(tablet_document, knot, stroke.id);
    }
  }
}

// Fill hit test (Q10): the index of the patch whose surface is under the tap,
// nearest to the eye when several overlap, or null. Every triangle of the
// per-frame surface grid is projected and tested in 2D, so what you see is
// what you pick. Callers try vertices and strokes first.
// Only patches on `layers` count.
// `grid_of_patch` gives each patch's grid (the sketchpad passes its cached ones).
// With `mirrored_grid_of_patch`, the mirrored picture of each patch that has one
// (patch_has_mirrored_picture) is tested too, after the stored one: on an equal distance
// the stored side wins. The hit says which picture it was.
export type PatchPick = { patch: number; is_mirrored_side: boolean }; // patch: index into tablet_document.patches
// With `projected_grid_of`, each grid's projected points come from it (the sketchpad keeps
// them while the camera and the canvas size stay, step 7g) and a grid whose screen box the
// tap is outside of is skipped (see ProjectedGrid); the pick is the same.
// What `cross_section` cuts away is not hit: the surface behind it is.
export function pick_patch(
  tablet_document: TabletDocument, camera: OrbitCamera, screen: V2, canvas: HTMLCanvasElement, layers: ReadonlySet<Layer>,
  grid_of_patch: (patch: Patch) => SurfaceGrid | null = (patch) => patch_surface_grid(patch, tablet_document),
  mirrored_grid_of_patch: ((patch: Patch) => SurfaceGrid | null) | null = null,
  projected_grid_of: ((grid: SurfaceGrid) => ProjectedGrid) | null = null,
  cross_section: CrossSection | null = null,
): PatchPick | null {
  const project = camera_screen_projector(camera, canvas.clientWidth, canvas.clientHeight);
  const hit = pick_patch_grid_triangle(tablet_document, project, camera_eye(camera), screen, layers, grid_of_patch, mirrored_grid_of_patch, projected_grid_of, cross_section);
  if (hit === null) return null;
  return { patch: hit.index, is_mirrored_side: hit.is_mirrored_side };
}

// A grid's points as `project` maps them (null = not projectable), and the box around the
// projectable ones, padded so that no rounding in pick_patch_grid_triangle's inside test
// can take a tap outside the box as inside a triangle. A triangle with (nearly) no area
// lies along a line, and its inside test can pass anywhere near that line, far outside the
// box: a grid with one is never skipped (`may_skip` false), and neither is one with a
// point that is not a finite number.
export type ProjectedGrid = {
  positions: (V2 | null)[][];
  may_skip: boolean;
  min_x: number; min_y: number; max_x: number; max_y: number;
};

// Sine of the smallest angle below which a triangle counts as having no area: its two longer
// sides' cross product is at most this times the longest side squared.
const PROJECTED_TRIANGLE_MIN_SINE = 1e-6;

export function project_grid(grid: SurfaceGrid, project: (world: V3) => V2 | null): ProjectedGrid {
  const positions = grid.positions.map((column) => column.map((position) => project(position)));
  let min_x = Infinity, min_y = Infinity, max_x = -Infinity, max_y = -Infinity;
  let may_skip = true;
  for (const column of positions) {
    for (const point of column) {
      if (point === null) continue;
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) may_skip = false;
      min_x = Math.min(min_x, point.x); max_x = Math.max(max_x, point.x);
      min_y = Math.min(min_y, point.y); max_y = Math.max(max_y, point.y);
    }
  }
  // The triangles pick_patch_grid_triangle tests, each with all three corners projectable.
  const check = (a: V2 | null, b: V2 | null, c: V2 | null): void => {
    if (a === null || b === null || c === null) return;
    const abx = b.x - a.x, aby = b.y - a.y, acx = c.x - a.x, acy = c.y - a.y, bcx = c.x - b.x, bcy = c.y - b.y;
    const cross = Math.abs(abx * acy - aby * acx);
    const longest_squared = Math.max(abx * abx + aby * aby, acx * acx + acy * acy, bcx * bcx + bcy * bcy);
    if (!(cross > PROJECTED_TRIANGLE_MIN_SINE * longest_squared)) may_skip = false;
  };
  for (let j = 0; j < grid.rows && may_skip; j++) {
    for (let i = 0; i < grid.columns; i++) {
      check(positions[i][j], positions[i + 1][j], positions[i + 1][j + 1]);
      check(positions[i][j], positions[i + 1][j + 1], positions[i][j + 1]);
    }
  }
  // A millipixel, more far out where rounding is coarser.
  const pad = 1e-3 + 1e-6 * Math.max(Math.abs(min_x), Math.abs(max_x), Math.abs(min_y), Math.abs(max_y));
  return { positions, may_skip, min_x: min_x - pad, min_y: min_y - pad, max_x: max_x + pad, max_y: max_y + pad };
}

// The point of the surface under the tap (plan-hairline-drawn-on-surface Q5/Q8:
// placing or dragging a vertex on the surface), or null on a miss. (u, v) is
// interpolated across the hit grid triangle in screen space, then the position
// re-evaluated on the true surface, so the point is exactly patch_point(u, v).
// What `cross_section` cuts away is not hit: the surface behind it is.
export function pick_surface_point(
  tablet_document: TabletDocument, camera: OrbitCamera, screen: V2, canvas: HTMLCanvasElement, layers: ReadonlySet<Layer>,
  cross_section: CrossSection | null,
): { patch: Patch; u: number; v: number; position: V3 } | null {
  const eye = camera_eye(camera);
  const project = camera_screen_projector(camera, canvas.clientWidth, canvas.clientHeight);
  return pick_surface_point_projected(tablet_document, project, eye, screen, layers, cross_section);
}

// pick_surface_point under any projection: `project` maps world to the 2D space
// `screen` is given in (null = not projectable), `eye` orders the candidate triangles
// (nearest wins). A page with an orthographic view can cast through it this way
// (no page does now), where the sketchpad's perspective projector would
// land the pick elsewhere.
export function pick_surface_point_projected(
  tablet_document: TabletDocument, project: (world: V3) => V2 | null, eye: V3, screen: V2, layers: ReadonlySet<Layer>,
  cross_section: CrossSection | null,
): { patch: Patch; u: number; v: number; position: V3 } | null {
  const hit = pick_patch_grid_triangle(
    tablet_document, project, eye, screen, layers, (patch) => patch_surface_grid(patch, tablet_document), null, /* projected_grid_of */ null, cross_section,
  );
  if (hit === null) return null;
  const patch = tablet_document.patches[hit.index];
  const position = patch_point(patch, tablet_document, hit.u, hit.v);
  // The flat triangle hit and the true surface may lie on two sides of a cut.
  if (position === null || is_cut_away(cross_section, position)) return null;
  return { patch, u: hit.u, v: hit.v, position };
}

// Shared by pick_patch / pick_surface_point: the patch index and (u, v) of the
// nearest-to-eye grid triangle containing the tap, and whether it is on the mirrored
// picture (only with `mirrored_grid_of_patch`, see pick_patch).
function pick_patch_grid_triangle(
  tablet_document: TabletDocument, project: (world: V3) => V2 | null, eye: V3, screen: V2, layers: ReadonlySet<Layer>,
  grid_of_patch: (patch: Patch) => SurfaceGrid | null,
  mirrored_grid_of_patch: ((patch: Patch) => SurfaceGrid | null) | null,
  // pick_patch's: the caller's projections of the grids, made with `project`.
  projected_grid_of: ((grid: SurfaceGrid) => ProjectedGrid) | null = null,
  // What it cuts away is not hit.
  cross_section: CrossSection | null = null,
): { index: number; u: number; v: number; is_mirrored_side: boolean } | null {
  const side = (a: V2, b: V2): number => (b.x - a.x) * (screen.y - a.y) - (b.y - a.y) * (screen.x - a.x);
  let best: { index: number; u: number; v: number; is_mirrored_side: boolean } | null = null;
  let best_distance = Infinity;
  const test_grid = (grid: SurfaceGrid, index: number, is_mirrored_side: boolean): void => {
    // Each grid point projected once, not once per triangle it is a corner of (up to six):
    // `project` is a pure function of the point, so the results are the same.
    let projected_positions: (V2 | null)[][];
    if (projected_grid_of === null) {
      projected_positions = grid.positions.map((column) => column.map((position) => project(position)));
    } else {
      // The same points, projected by the caller under the same camera; no triangle of a grid
      // whose box the tap is outside of passes the inside test, so it is skipped.
      const projected = projected_grid_of(grid);
      if (projected.may_skip && (screen.x < projected.min_x || screen.x > projected.max_x || screen.y < projected.min_y || screen.y > projected.max_y)) return;
      projected_positions = projected.positions;
    }
    // Corners as grid indices (i, j); the weights of the tap are the opposite
    // edges' signed areas, normalized.
    const test = (i0: number, j0: number, i1: number, j1: number, i2: number, j2: number): void => {
      const p = grid.positions[i0][j0], q = grid.positions[i1][j1], r = grid.positions[i2][j2];
      const a = projected_positions[i0][j0], b = projected_positions[i1][j1], c = projected_positions[i2][j2];
      if (a === null || b === null || c === null) return;
      const ab = side(a, b), bc = side(b, c), ca = side(c, a);
      const inside = (ab >= 0 && bc >= 0 && ca >= 0) || (ab <= 0 && bc <= 0 && ca <= 0);
      if (!inside) return;
      const distance = v3_length(v3_sub(v3_scale(v3_add(v3_add(p, q), r), 1 / 3), eye));
      if (distance >= best_distance) return;
      const total = ab + bc + ca;
      // Degenerate (zero-area) triangle: take its first corner.
      const [wa, wb, wc] = Math.abs(total) < 1e-12 ? [1, 0, 0] : [bc / total, ca / total, ab / total];
      if (cross_section !== null) {
        // The weights are the screen's, so the point is a little off under perspective;
        // the triangles are small.
        const hit_point = v3_add(v3_add(v3_scale(p, wa), v3_scale(q, wb)), v3_scale(r, wc));
        if (is_cut_away(cross_section, hit_point)) return;
      }
      best_distance = distance;
      best = {
        index,
        u: (wa * i0 + wb * i1 + wc * i2) / grid.columns,
        v: (wa * j0 + wb * j1 + wc * j2) / grid.rows,
        is_mirrored_side,
      };
    };
    for (let j = 0; j < grid.rows; j++) {
      for (let i = 0; i < grid.columns; i++) {
        test(i, j, i + 1, j, i + 1, j + 1);
        test(i, j, i + 1, j + 1, i, j + 1);
      }
    }
  };
  tablet_document.patches.forEach((patch, index) => {
    if (!layers.has(patch_layer(patch, tablet_document))) return;
    const grid = grid_of_patch(patch);
    if (grid !== null) test_grid(grid, index, false);
    // The mirrored picture after the stored one: a triangle only replaces a strictly
    // nearer one, so on an equal distance the stored side stays.
    if (mirrored_grid_of_patch === null) return;
    if (!patch_has_mirrored_picture(patch, tablet_document)) return;
    const mirrored_grid = mirrored_grid_of_patch(patch);
    if (mirrored_grid !== null) test_grid(mirrored_grid, index, true);
  });
  return best;
}

// Meters (2 mm): how much nearer to the eye than a
// point a fill must be to hide it (plan-tablet-pick-ignores-hidden-vertices Q3).
// A vertex on a fill's rim, or on the fill itself, lies on the fill, and the flat
// grid triangles sit off the true surface by a little. 2 mm on a head about
// 200 mm tall, so a visible rim vertex seen at a grazing angle stays visible.
export const HIDDEN_BEHIND_SURFACE_DEPTH_MARGIN = 0.002;

// True when no grid triangle of `surface_grids` lies on the segment from the eye
// to `point` nearer to the eye than the point by more than the margin. The
// caller passes the fills that are drawn (both mirror halves), built once per
// pick, so the grids are not rebuilt for every point tested. A triangle of
// `inside_only_grids` hides only when it faces the eye ((b - a) x (c - a) toward it), as
// render.ts draws them (set_inside_only_surface_ranges). What `cross_section` cuts away
// hides nothing.
export function point_is_visible_past_surfaces(
  surface_grids: readonly SurfaceGrid[], eye: V3, point: V3, inside_only_grids: readonly SurfaceGrid[] = [],
  cross_section: CrossSection | null = null,
): boolean {
  const eye_to_point = v3_sub(point, eye);
  const point_distance = v3_length(eye_to_point);
  // ray_triangle_distance measures t in lengths of `eye_to_point`: t = 1 is the point.
  const hiding_t_limit = 1 - HIDDEN_BEHIND_SURFACE_DEPTH_MARGIN / point_distance;
  const hides = (a: V3, b: V3, c: V3): boolean => {
    const t = ray_triangle_distance(eye, eye_to_point, a, b, c);
    if (t === null || t >= hiding_t_limit) return false;
    return cross_section === null || !is_cut_away(cross_section, v3_add(eye, v3_scale(eye_to_point, t)));
  };
  const hides_facing_eye = (a: V3, b: V3, c: V3): boolean => {
    if (v3_dot(v3_cross(v3_sub(b, a), v3_sub(c, a)), eye_to_point) >= 0) return false;
    return hides(a, b, c);
  };
  for (const grid of inside_only_grids) {
    for (let j = 0; j < grid.rows; j++) {
      for (let i = 0; i < grid.columns; i++) {
        const point_00 = grid.positions[i][j];
        const point_10 = grid.positions[i + 1][j];
        const point_11 = grid.positions[i + 1][j + 1];
        const point_01 = grid.positions[i][j + 1];
        if (hides_facing_eye(point_00, point_10, point_11)) return false;
        if (hides_facing_eye(point_00, point_11, point_01)) return false;
      }
    }
  }
  for (const grid of surface_grids) {
    for (let j = 0; j < grid.rows; j++) {
      for (let i = 0; i < grid.columns; i++) {
        const point_00 = grid.positions[i][j];
        const point_10 = grid.positions[i + 1][j];
        const point_11 = grid.positions[i + 1][j + 1];
        const point_01 = grid.positions[i][j + 1];
        if (hides(point_00, point_10, point_11)) return false;
        if (hides(point_00, point_11, point_01)) return false;
      }
    }
  }
  return true;
}
