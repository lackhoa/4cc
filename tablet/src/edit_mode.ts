// Edit mode: pen-tap a stroke to select it. Dragging one of its four control
// points reshapes it — vertices (p0/p3) move in the camera plane and carry
// every attached stroke with them, each continued along its own curve from its
// shape at pen-down (move_vertex_continuing_lines,
// ~/notes/tasks/autodraw_keep_line_shape/plan-keep-line-shape.md); the p1/p2 handles slide inside the
// stroke's plane (pen ray ∩ plane, plan-tablet-planar-handle-drags.html Q4),
// so the other handle never moves. One experimental mode (HandleMode):
// "swing" keeps picking, but a dragged handle follows the pen in the camera
// plane and the other handle swings into the new plane
// (plan-tablet-free-handles-coplanar.md Q2/Q3). Releasing a vertex drag only lets go:
// nothing merges or pins on release since 2026-10-04 (merging is the merge button,
// pinning the pin button). Pinned vertices (vertex_pins) only
// ever slide along their host curve, whichever way they're grabbed.
// A drag starting on the body of a selected line moves every selected line in
// the camera plane (MovingLines). A drag starting anywhere else (empty space,
// a line that is not selected) is NOT consumed — the caller orbits the camera
// instead (Q35).

import { OrbitCamera, Ray, camera_basis, camera_pen_ray, camera_screen_projector, camera_world_to_screen, camera_world_units_per_pixel, camera_world_units_per_pixel_at_position } from "./camera";
import { CrossSection, cross_section_of_side, drawn_part_of_segment, is_cut_away } from "./cross_section";
import { Layer, SmoothKnot, Stroke, StrokeId, TabletDocument, VertexId, bezier_point, enforce_smooth_knot, move_vertex, move_vertex_continuing_lines, StartLine, start_lines_at_vertex, pin_by_vertex, set_vertex_junction_value, vertex_junction_value, smooth_knots_at_vertex, surface_pin_by_vertex, vertex_is_pinned, set_stroke_single_handle_point, set_stroke_world_handle_offsets, stroke_world_handle_offsets, stroke_by_id, stroke_control_points, stroke_drawn_control_points_of_side, stroke_drawn_single_handle_point_of_side, stroke_has_mirrored_picture, mirrored_across_midline, stroke_plane_normal, stroke_single_handle_point, swing_offset_into_plane, translate_vertices, unpin_vertices, vertex_by_id, vertex_is_on_layers,vertex_is_on_layers_check, vertex_position, vertex_world_position } from "./document";
import { V2, V3, v3_add, v3_dot, v3_length, v3_lerp, v3_normalize, v3_scale, v3_sub } from "./math";
import { drag_surface_pin, stroke_drawn_point, stroke_drawn_polyline_of_side } from "./patch";

// NOTE: tap = max displacement from the pen-down point, NOT accumulated path
// length — a real Apple Pencil tap jitters through many sub-pixel moves whose
// path sum easily exceeds any threshold. A tap only selects: the sketchpad
// calls edit_pen_move only once the pen has travelled past this.
export const TAP_MAX_MOVEMENT_PIXELS = 12;

// Pen/mouse-sized, not finger-sized (fingers never pick). CSS pixels.
export const STROKE_PICK_RADIUS_PIXELS = 10;
export const CONTROL_POINT_PICK_RADIUS_PIXELS = 10;
const PICK_SAMPLES_PER_STROKE = 16;
const PIN_SLIDE_SAMPLES = 128; // t resolution when sliding a pinned vertex
// Below this |cos| between the pen ray and the stroke plane's normal (plane
// within ~9° of edge-on) the ray∩plane hit runs off to infinity: the handle
// stays put instead (Q5).
const EDGE_ON_PLANE_COSINE = 0.15;
// Below this sine of the angle between the pen ray and the loop normal (looking within
// ~9° of along the normal) the nearest point on the normal line runs off to infinity: the
// extrude drag does not move (plan-tablet-extrude-a-loop-of-lines.md Q5).
const ALONG_NORMAL_SINE = 0.15;

// How p1/p2 handle drags behave — see the header comment.
export type HandleMode = "plane" | "swing";

export type StrokePointKey = "p0" | "p1" | "p2" | "p3";

// Pins are addressed by their vertex id (a vertex is pinned at most once).
export type EditState = {
  stroke_id: StrokeId;
  dragging: StrokePointKey | null; // pen is down on a control point
  dragging_pin: VertexId | null; // pen is down on a pinned vertex
  selected_handle: "p1" | "p2" | null; // the handle the nudge keys move, set by a tap on it; survives pen-up
  last_screen: V2 | null; // previous pen position while a drag is active
  moving_lines: MovingLines | null; // pen is down on the body of a selected line
  // While p0/p3 is dragged: the strokes ending on it as they were at pen-down, with the t of
  // every point pinned on them (move_vertex_continuing_lines).
  start_lines: StartLine[] | null;
  // While a handle (p1/p2) is dragged or nudged: the points pinned on the lines it reshapes, as
  // they were when it began (PinAnchor). Null between drags.
  pin_anchors: PinAnchor[] | null;
};

// A point pinned on a line a handle edit reshapes, taken when the edit begins. After each step
// of the edit its pin's t is picked again: the point of the new curve nearest `position`, with t
// inside (`low_t`, `high_t`), the t of its neighbours on the line (an end or another pin) at the
// start, so pins never pass each other or reach an end (Khoa, 2026-12-14: the t is arbitrary,
// so a pinned point has no reason to move when the line is reshaped).
type PinAnchor = { vertex: VertexId; host_stroke: StrokeId; position: V3; low_t: number; high_t: number };

// A drag that started on the body of a selected line: it moves every selected line.
// `vertices`: the end vertices of the selected lines, each once, without the pinned
// ones (a pin places its vertex on its host line or surface).
// `is_mirrored_side`: the pen landed on the line's mirrored picture (see camera_of_side).
export type MovingLines = {
  vertices: VertexId[];
  is_mirrored_side: boolean;
};

export function begin_edit_state(stroke_id: StrokeId): EditState {
  return {
    stroke_id, dragging: null, dragging_pin: null, selected_handle: null, last_screen: null, moving_lines: null, start_lines: null, pin_anchors: null,
  };
}

// The point of segment a→b nearest `point`: its parameter t in [0, 1] (0 at a)
// and its distance to `point`.
export function nearest_point_on_segment(point: V2, a: V2, b: V2): { t: number; distance: number } {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const length_squared = abx * abx + aby * aby;
  const t = length_squared < 1e-12 ? 0 : Math.max(0, Math.min(1, ((point.x - a.x) * abx + (point.y - a.y) * aby) / length_squared));
  return { t, distance: Math.hypot(point.x - (a.x + abx * t), point.y - (a.y + aby * t)) };
}

// The point of a world polyline nearest a screen position: its screen distance and
// where it is in world space, or null when no sample projects. Distance is to the
// projected segments, not the sample points, so a long or zoomed-in polyline has no
// dead zones between samples.
function polyline_point_nearest_screen(
  polyline: V3[], project: (world: V3) => V2 | null, screen: V2,
): { distance: number; world: V3 } | null {
  let best: { distance: number; world: V3 } | null = null;
  let previous: { screen: V2; world: V3 } | null = null;
  for (const world of polyline) {
    const projected = project(world);
    if (projected === null) {
      previous = null;
      continue;
    }
    let distance: number;
    let nearest_world: V3;
    if (previous === null) {
      distance = Math.hypot(projected.x - screen.x, projected.y - screen.y);
      nearest_world = world;
    } else {
      // NOTE: t is a screen-space parameter, so lerping the world samples
      // with it is only approximate under perspective; fine at pick scale.
      const nearest = nearest_point_on_segment(screen, previous.screen, projected);
      distance = nearest.distance;
      nearest_world = v3_lerp(previous.world, world, nearest.t);
    }
    if (best === null || distance < best.distance) best = { distance, world: nearest_world };
    previous = { screen: projected, world };
  }
  return best;
}

// polyline_point_nearest_screen over the drawn part of the polyline only.
function drawn_polyline_point_nearest_screen(
  polyline: V3[], project: (world: V3) => V2 | null, screen: V2, cross_section: CrossSection,
): { distance: number; world: V3 } | null {
  let best: { distance: number; world: V3 } | null = null;
  for (let index = 1; index < polyline.length; index++) {
    const start = polyline[index - 1];
    const end = polyline[index];
    const drawn_part = drawn_part_of_segment(cross_section, start, end);
    if (drawn_part === null) continue;
    const drawn_segment = [v3_lerp(start, end, drawn_part.from), v3_lerp(start, end, drawn_part.to)];
    const nearest = polyline_point_nearest_screen(drawn_segment, project, screen);
    if (nearest !== null && (best === null || nearest.distance < best.distance)) best = nearest;
  }
  return best;
}

// What pick_stroke hit: the stored stroke, and whether the tap was on its mirrored picture.
export type StrokePick = { stroke_id: StrokeId; is_mirrored_side: boolean };

// Nearest stroke within pick range of a screen tap, or null. Distance is to
// the projected polyline's segments (polyline_point_nearest_screen). Only strokes
// on `layers` count.
// With `tests_mirrored_side`, the mirrored picture of each stroke that has one
// (stroke_has_mirrored_picture) is a candidate too, as drawn, after the stored one:
// a candidate replaces the best only when strictly nearer, so on an equal distance
// the stored side wins.
// With `is_point_visible`, a candidate whose point nearest the pen it rejects is
// skipped and the next nearest wins; it is asked only for candidates within range
// and nearer than the best so far, once per candidate.
// With `stroke_is_candidate`, only the strokes it accepts count.
// Of a line that a cut of `cross_section` crosses, only the drawn part counts.
export function pick_stroke(
  tablet_document: TabletDocument, camera: OrbitCamera, screen: V2, canvas: HTMLCanvasElement, layers: ReadonlySet<Layer>,
  tests_mirrored_side: boolean, cross_section: CrossSection | null, is_point_visible?: (world_position: V3) => boolean,
  stroke_is_candidate?: (stroke: Stroke) => boolean,
): StrokePick | null {
  let best: StrokePick | null = null;
  let best_distance = STROKE_PICK_RADIUS_PIXELS;
  const project = camera_screen_projector(camera, canvas.clientWidth, canvas.clientHeight);
  const test_side = (stroke: Stroke, is_mirrored_side: boolean): void => {
    const polyline = stroke_drawn_polyline_of_side(stroke, tablet_document, PICK_SAMPLES_PER_STROKE, is_mirrored_side);
    let nearest = polyline_point_nearest_screen(polyline, project, screen);
    if (nearest === null || nearest.distance >= best_distance) return;
    if (cross_section !== null && is_cut_away(cross_section, nearest.world)) {
      nearest = drawn_polyline_point_nearest_screen(polyline, project, screen, cross_section);
      if (nearest === null || nearest.distance >= best_distance) return;
    }
    if (is_point_visible !== undefined && !is_point_visible(nearest.world)) return;
    best_distance = nearest.distance;
    best = { stroke_id: stroke.id, is_mirrored_side };
  };
  for (const stroke of tablet_document.strokes) {
    if (!layers.has(stroke.layer)) continue;
    if (stroke.is_hidden === true) continue;
    if (stroke_is_candidate !== undefined && !stroke_is_candidate(stroke)) continue;
    test_side(stroke, false);
    if (tests_mirrored_side && stroke_has_mirrored_picture(stroke, tablet_document)) test_side(stroke, true);
  }
  return best;
}

// Nearest vertex/handle of the edited stroke within pick range, or null, on the
// picture of `is_mirrored_side` (the stored one when false).
export function pick_stroke_point(
  stroke: Stroke, tablet_document: TabletDocument, camera: OrbitCamera, screen: V2, canvas: HTMLCanvasElement,
  is_mirrored_side: boolean,
): StrokePointKey | null {
  const points = stroke_drawn_control_points_of_side(stroke, tablet_document, is_mirrored_side);
  let candidates: { key: StrokePointKey; world: V3 }[];
  if (stroke.has_one_handle === true) {
    // The single handle answers to "p1"; there is no "p2" to pick.
    candidates = [
      { key: "p0", world: points.p0 },
      { key: "p1", world: stroke_drawn_single_handle_point_of_side(stroke, tablet_document, is_mirrored_side) },
      { key: "p3", world: points.p3 },
    ];
  } else {
    candidates = [
      { key: "p0", world: points.p0 },
      { key: "p1", world: points.p1 },
      { key: "p2", world: points.p2 },
      { key: "p3", world: points.p3 },
    ];
  }
  let best: StrokePointKey | null = null;
  let best_distance = CONTROL_POINT_PICK_RADIUS_PIXELS;
  for (const { key, world } of candidates) {
    const projected = camera_world_to_screen(camera, world, canvas.clientWidth, canvas.clientHeight);
    if (projected === null) continue;
    const distance = Math.hypot(projected.x - screen.x, projected.y - screen.y);
    if (distance < best_distance) {
      best_distance = distance;
      best = key;
    }
  }
  return best;
}

// The t on a stroke's curve whose point projects nearest to a screen position,
// with that nearest screen distance in pixels. Used to place a new pin (caller
// checks the distance against the stroke pick radius) and to slide an existing
// one (distance ignored — the nearest point wins wherever the pen is). With `cross_section`
// the points it cuts away do not count; the distance is Infinity when none is left.
export function nearest_t_on_stroke_screen(
  tablet_document: TabletDocument, stroke_id: StrokeId, camera: OrbitCamera, screen: V2, canvas: HTMLCanvasElement,
  cross_section: CrossSection | null = null,
): { t: number; distance: number } {
  const stroke = stroke_by_id(tablet_document, stroke_id);
  let best_t = 0;
  let best_distance = Infinity;
  for (let i = 0; i <= PIN_SLIDE_SAMPLES; i++) {
    const t = i / PIN_SLIDE_SAMPLES;
    const point = stroke_drawn_point(stroke, tablet_document, t);
    if (is_cut_away(cross_section, point)) continue;
    const projected = camera_world_to_screen(camera, point, canvas.clientWidth, canvas.clientHeight);
    if (projected === null) continue;
    const distance = Math.hypot(projected.x - screen.x, projected.y - screen.y);
    if (distance < best_distance) {
      best_distance = distance;
      best_t = t;
    }
  }
  return { t: best_t, distance: best_distance };
}

// Nearest pinned vertex riding the edited stroke within pick range (its
// vertex id), or null. A vertex with lines on none of `layers` is skipped, and so is one
// that `cross_section` cuts away on the side of `is_mirrored_side` (`camera` is that side's).
function pick_pin_on_stroke(
  tablet_document: TabletDocument, stroke_id: StrokeId, camera: OrbitCamera, screen: V2, canvas: HTMLCanvasElement,
  layers: ReadonlySet<Layer>, is_mirrored_side: boolean, cross_section: CrossSection | null,
): VertexId | null {
  let best: VertexId | null = null;
  let best_distance = CONTROL_POINT_PICK_RADIUS_PIXELS;
  for (const pin of tablet_document.vertex_pins) {
    if (pin.host_stroke !== stroke_id) continue;
    const position = vertex_position(tablet_document, pin.vertex);
    if (is_cut_away(cross_section, is_mirrored_side ? mirrored_across_midline(position) : position)) continue;
    const projected = camera_world_to_screen(camera, position, canvas.clientWidth, canvas.clientHeight);
    if (projected === null) continue;
    const distance = Math.hypot(projected.x - screen.x, projected.y - screen.y);
    if (distance < best_distance && vertex_is_on_layers(tablet_document, pin.vertex, layers)) {
      best_distance = distance;
      best = pin.vertex;
    }
  }
  return best;
}

// NOTE: the mirrored side is edited through a mirrored camera. camera_of_side(camera, true)
// is the real camera mirrored across the midline (pivot x and yaw negated); a stored point
// seen through it lands where its mirrored picture lands through the real camera, flipped
// left to right on the canvas (screen_of_side). So a pen position flipped with
// screen_of_side, read through that camera, picks and drags the stored item with every
// stored-side rule (camera-plane drag, pen ray ∩ stroke plane, pin slides, surface pins),
// and the stored item moves the mirrored way: its mirrored picture stays under the pen.
// A step in screen pixels flips with it: its x is negated.
// The bone turns are the stored side's: with the eye turned, an eye-bone item's mirrored
// picture is a little off the mirror image of the stored one, and the pen with it.
export function camera_of_side(camera: OrbitCamera, is_mirrored_side: boolean): OrbitCamera {
  if (!is_mirrored_side) return camera;
  return { ...camera, pivot: mirrored_across_midline(camera.pivot), yaw: -camera.yaw };
}

// A screen position in the frame of camera_of_side: flipped left to right on the mirrored
// side. Its own inverse.
export function screen_of_side(screen: V2, canvas: HTMLCanvasElement, is_mirrored_side: boolean): V2 {
  if (!is_mirrored_side) return screen;
  return { x: canvas.clientWidth - screen.x, y: screen.y };
}

// Runs a pick on the layers the sketchpad allows, in its order (sketchpad.ts pick_active_layer_first).
type PickOnLayers = <Picked>(pick: (layers: ReadonlySet<Layer>) => Picked | null) => Picked | null;

// Returns false when the pen landed on no control point or pin of the stroke, nor on
// its move handle — the caller should treat the drag as a camera orbit.
// `is_mirrored_side`: the pen is on the stroke's mirrored picture (see camera_of_side).
// The move handle (move_handle_position) is picked last, on the side the stroke is shown;
// its drag moves all of `selected_stroke_ids` (the edited stroke and the other selected
// lines, MovingLines), on that picture.
export function edit_pen_down(
  state: EditState, tablet_document: TabletDocument, real_camera: OrbitCamera, real_screen: V2, canvas: HTMLCanvasElement,
  is_mirrored_side: boolean, selected_stroke_ids: readonly StrokeId[], pick_on_layers: PickOnLayers,
  cross_section: CrossSection | null,
): boolean {
  const camera = camera_of_side(real_camera, is_mirrored_side);
  const screen = screen_of_side(real_screen, canvas, is_mirrored_side);
  const stroke = stroke_by_id(tablet_document, state.stroke_id);
  // A handle (p1/p2) is checked first, the same order a tap picks in
  // (sketchpad.ts pick_tap_target). Then the pins, before the endpoints: a pin
  // can sit right next to an endpoint (it rides the curve), and the endpoint is
  // still grabbable a bit further out.
  state.dragging_pin = null;
  // The stored points through the side's camera: on the mirrored side that is the
  // mirrored picture already, so the stored side is asked for.
  state.dragging = pick_stroke_point(stroke, tablet_document, camera, screen, canvas, false);
  if (state.dragging !== "p1" && state.dragging !== "p2") {
    const pinned_vertex = pick_on_layers((layers) => pick_pin_on_stroke(tablet_document, state.stroke_id, camera, screen, canvas, layers, is_mirrored_side, cross_section));
    if (pinned_vertex !== null) {
      state.dragging = null;
      state.dragging_pin = pinned_vertex;
    }
  }
  if (state.dragging === "p0" || state.dragging === "p3") {
    // A pinned vertex grabbed as another stroke's endpoint still slides on
    // its host curve — the pin owns the vertex's motion.
    const vertex_id = state.dragging === "p0" ? stroke.p0_vertex : stroke.p3_vertex;
    if (vertex_is_pinned(tablet_document, vertex_id)) {
      state.dragging = null;
      state.dragging_pin = vertex_id;
    }
  }
  // An end drag measures every step on the lines as they are now.
  state.start_lines = null;
  state.pin_anchors = null; // taken by the first step of a handle drag (move_handle)
  // TOUR keep-line-shape/pen-down
  // Pen-down of an end drag of the selected line. Taken after the pick: a grabbed end that is
  // pinned has just turned into a pin drag (it slides on its host), and that one keeps no
  // start lines. Every line on the vertex gets them, not only the selected one (Q2).
  if (state.dragging === "p0" || state.dragging === "p3") {
    state.start_lines = start_lines_at_vertex(tablet_document, state.dragging === "p0" ? stroke.p0_vertex : stroke.p3_vertex);
  }
  state.moving_lines = null;
  // Only the move handle moves the lines, not the body: a press on the body was too easy to
  // land by mistake (Khoa, 2026-12-13).
  if (state.dragging === null && state.dragging_pin === null && pen_is_on_move_handle(stroke, tablet_document, real_camera, real_screen, canvas, is_mirrored_side)) {
    state.moving_lines = {
      vertices: unpinned_end_vertices_of_strokes(tablet_document, selected_stroke_ids),
      is_mirrored_side,
    };
  }
  const grabbed_something = state.dragging !== null || state.dragging_pin !== null || state.moving_lines !== null;
  state.last_screen = grabbed_something ? real_screen : null;
  return grabbed_something;
}

// The move handle of the selected line: a marker this many pixels off the middle of the
// drawn line, across it on the screen (on its upper side), so a press on the line itself
// never grabs it. Dragging it moves every selected line (MovingLines).
export const MOVE_HANDLE_OFFSET_PIXELS = 28;

// Where the move handle of `stroke` is drawn, on the picture of `is_mirrored_side`, through
// the real camera; and the middle of the line it hangs off. Null when the middle does not
// project. The offset is measured at the line's own depth, so it is MOVE_HANDLE_OFFSET_PIXELS
// on screen near and far; the draw and the pick both use this point, so they agree.
export function move_handle_position(
  stroke: Stroke, tablet_document: TabletDocument, camera: OrbitCamera, canvas: HTMLCanvasElement, is_mirrored_side: boolean,
): { handle: V3; line_middle: V3 } | null {
  const polyline = stroke_drawn_polyline_of_side(stroke, tablet_document, PICK_SAMPLES_PER_STROKE, is_mirrored_side);
  const middle_index = Math.floor(polyline.length / 2);
  const line_middle = polyline[middle_index];
  const project = camera_screen_projector(camera, canvas.clientWidth, canvas.clientHeight);
  const before = project(polyline[Math.max(0, middle_index - 1)]);
  const after = project(polyline[Math.min(polyline.length - 1, middle_index + 1)]);
  if (project(line_middle) === null) return null;
  // Across the line on the screen, pointing up; straight up when the line is seen end-on.
  let across = { x: 0, y: -1 };
  if (before !== null && after !== null) {
    const length = Math.hypot(after.x - before.x, after.y - before.y);
    if (length > 1e-6) {
      across = { x: -(after.y - before.y) / length, y: (after.x - before.x) / length };
      if (across.y > 0) across = { x: -across.x, y: -across.y };
    }
  }
  const step = MOVE_HANDLE_OFFSET_PIXELS * camera_world_units_per_pixel_at_position(camera, line_middle, canvas.clientHeight);
  const basis = camera_basis(camera);
  const handle = v3_add(line_middle, v3_add(v3_scale(basis.right, across.x * step), v3_scale(basis.up, -across.y * step)));
  return { handle, line_middle };
}

// Whether the pen (real screen pixels) is on the move handle of `stroke` on the side it is shown.
export function pen_is_on_move_handle(
  stroke: Stroke, tablet_document: TabletDocument, camera: OrbitCamera, screen: V2, canvas: HTMLCanvasElement, is_mirrored_side: boolean,
): boolean {
  const position = move_handle_position(stroke, tablet_document, camera, canvas, is_mirrored_side);
  if (position === null) return false;
  const projected = camera_world_to_screen(camera, position.handle, canvas.clientWidth, canvas.clientHeight);
  if (projected === null) return false;
  return Math.hypot(projected.x - screen.x, projected.y - screen.y) < CONTROL_POINT_PICK_RADIUS_PIXELS;
}

// The end vertices of the strokes, each once (two lines can share one), without the
// pinned ones.
function unpinned_end_vertices_of_strokes(tablet_document: TabletDocument, stroke_ids: readonly StrokeId[]): VertexId[] {
  const vertices = new Set<VertexId>();
  for (const stroke_id of stroke_ids) {
    const stroke = stroke_by_id(tablet_document, stroke_id);
    vertices.add(stroke.p0_vertex);
    vertices.add(stroke.p3_vertex);
  }
  return [...vertices].filter((vertex) => !vertex_is_pinned(tablet_document, vertex));
}

// Where each vertex with a mirrored picture is drawn on the mirrored side: the end of a
// stroke that is drawn mirrored (stroke_has_mirrored_picture), at that stroke's mirrored
// control point, so with the eye turned the vertex sits where its lines end on that side.
// A vertex on the centre plane (vertex_is_on_midline) is the same point on both sides
// and has none; nor has a vertex no mirrored stroke ends on (a landmark, an end of
// one-sided lines only). Empty when the document is not mirrored.
export function mirrored_vertex_positions(tablet_document: TabletDocument): Map<VertexId, V3> {
  const positions = new Map<VertexId, V3>();
  if (tablet_document.is_mirrored_across_midline !== true) return positions;
  const vertices_on_midline_strokes = new Set<VertexId>();
  for (const stroke of tablet_document.strokes) {
    if (stroke.midline === true) {
      vertices_on_midline_strokes.add(stroke.p0_vertex);
      vertices_on_midline_strokes.add(stroke.p3_vertex);
    }
    if (!stroke_has_mirrored_picture(stroke, tablet_document)) continue;
    const points = stroke_drawn_control_points_of_side(stroke, tablet_document, true);
    if (!positions.has(stroke.p0_vertex)) positions.set(stroke.p0_vertex, points.p0);
    if (!positions.has(stroke.p3_vertex)) positions.set(stroke.p3_vertex, points.p3);
  }
  for (const vertex of tablet_document.vertices) {
    if (vertex.midline === true || vertices_on_midline_strokes.has(vertex.id)) positions.delete(vertex.id);
  }
  return positions;
}

// What pick_vertex hit: the stored vertex, and whether the tap was on its mirrored picture.
export type VertexPick = { vertex: VertexId; is_mirrored_side: boolean };

// Nearest document vertex within control-point pick range, or null. Any vertex
// (a stroke endpoint or a landmark) — sketchpad.ts checks it before the strokes so
// a tap on a vertex selects the vertex. Only vertices on `layers` count.
// With `mirrored_positions` (mirrored_vertex_positions), a vertex in it is a candidate
// at its mirrored position too, after the stored one: a candidate replaces the best
// only when strictly nearer, so on an equal distance the stored side wins.
// With `is_vertex_visible`, a candidate it rejects is skipped and the next nearest
// wins; it is asked only for candidates within range and nearer than the best so far,
// with the position and the side of the candidate.
export function pick_vertex(
  tablet_document: TabletDocument, camera: OrbitCamera, screen: V2, canvas: HTMLCanvasElement, layers: ReadonlySet<Layer>,
  mirrored_positions: ReadonlyMap<VertexId, V3> | null,
  is_vertex_visible?: (world_position: V3, vertex_id: VertexId, is_mirrored_side: boolean) => boolean,
): VertexPick | null {
  let best: VertexPick | null = null;
  let best_distance = CONTROL_POINT_PICK_RADIUS_PIXELS;
  const project = camera_screen_projector(camera, canvas.clientWidth, canvas.clientHeight);
  const test_position = (vertex_id: VertexId, world_position: V3, is_mirrored_side: boolean): void => {
    const projected = project(world_position);
    if (projected === null) return;
    const distance = Math.hypot(projected.x - screen.x, projected.y - screen.y);
    if (distance >= best_distance) return;
    if (is_vertex_visible !== undefined && !is_vertex_visible(world_position, vertex_id, is_mirrored_side)) return;
    best_distance = distance;
    best = { vertex: vertex_id, is_mirrored_side };
  };
  const vertex_is_on_layers = vertex_is_on_layers_check(tablet_document, layers);
  for (const vertex of tablet_document.vertices) {
    if (!vertex_is_on_layers(vertex.id)) continue;
    test_position(vertex.id, vertex_world_position(tablet_document, vertex), false);
    const mirrored_position = mirrored_positions?.get(vertex.id);
    if (mirrored_position !== undefined) test_position(vertex.id, mirrored_position, true);
  }
  return best;
}

// The extrude drag (plan-tablet-extrude-a-loop-of-lines.md Q4, Q5): the signed distance,
// along `unit_normal` from `point_on_line`, of the point on the normal line nearest to the
// pen ray (the closest points of two lines). Null when the ray is close to parallel to the
// normal. The caller subtracts the value at pen-down, so the new loop does not jump.
export function distance_along_loop_normal(ray: Ray, point_on_line: V3, unit_normal: V3): number | null {
  const direction = v3_normalize(ray.direction);
  const cosine = v3_dot(unit_normal, direction);
  if (1 - cosine * cosine < ALONG_NORMAL_SINE * ALONG_NORMAL_SINE) return null;
  // Line point + s n against ray origin + t d, both unit: s = (n·w − (n·d)(d·w)) / (1 − (n·d)²)
  // with w = origin − point.
  const w = v3_sub(ray.origin, point_on_line);
  return (v3_dot(unit_normal, w) - cosine * v3_dot(direction, w)) / (1 - cosine * cosine);
}

// Screen-space pen delta mapped into the camera plane at pivot depth. All
// drags share this 1:1-with-the-pen feel (parallax off pivot depth accepted).
export function camera_plane_drag(
  camera: OrbitCamera, from_screen: V2, to_screen: V2, canvas: HTMLCanvasElement,
): V3 {
  const units_per_pixel = camera_world_units_per_pixel(camera, canvas.clientHeight);
  const basis = camera_basis(camera);
  return v3_add(
    v3_scale(basis.right, (to_screen.x - from_screen.x) * units_per_pixel),
    v3_scale(basis.up, -(to_screen.y - from_screen.y) * units_per_pixel),
  );
}

// `is_mirrored_side`: the drag is on the stroke's mirrored picture (see camera_of_side).
// A move of the selected lines (MovingLines) is on the picture its pen-down landed on instead.
// state.last_screen stays in real screen pixels. A pinned vertex does not go onto what
// `cross_section` cuts away.
export function edit_pen_move(
  state: EditState, tablet_document: TabletDocument, real_camera: OrbitCamera, real_screen: V2, canvas: HTMLCanvasElement,
  handle_mode: HandleMode, is_mirrored_side: boolean, cross_section: CrossSection | null,
): void {
  if (state.last_screen === null) return;
  let drag_is_on_mirrored_side = is_mirrored_side;
  if (state.moving_lines !== null) drag_is_on_mirrored_side = state.moving_lines.is_mirrored_side;
  const camera = camera_of_side(real_camera, drag_is_on_mirrored_side);
  const screen = screen_of_side(real_screen, canvas, drag_is_on_mirrored_side);
  const last_screen = screen_of_side(state.last_screen, canvas, drag_is_on_mirrored_side);
  const world_delta = camera_plane_drag(camera, last_screen, screen, canvas);
  state.last_screen = real_screen;
  if (state.moving_lines !== null) {
    // d0/d3 are translation-invariant; moving both vertices moves the stroke (and drags any
    // strokes sharing those vertices — vertices connect). Through translate_vertices, so
    // those other strokes' offsets rotate with their chords and a selected stroke keeps
    // its shape exactly. A pinned end stays where its pin places it, so a line with one
    // turns and stretches from there; a pinned vertex riding a moved line moves with it.
    // A vertex on the midline is pulled back onto it (enforce_midline): it moves only
    // within the midline plane.
    translate_vertices(tablet_document, state.moving_lines.vertices, world_delta);
    return;
  }
  const stroke = stroke_by_id(tablet_document, state.stroke_id);
  if (state.dragging_pin !== null && surface_pin_by_vertex(tablet_document, state.dragging_pin) !== null) {
    // A point on surface slides over its layer's surface.
    drag_surface_pin(tablet_document, state.dragging_pin, camera, screen, canvas, cross_section_of_side(cross_section, drag_is_on_mirrored_side));
    return;
  }
  if (state.dragging_pin !== null) {
    // A pinned vertex only slides along its host curve (Q8): move t to the
    // curve point nearest the pen on screen, and place the vertex there.
    const pin = pin_by_vertex(tablet_document, state.dragging_pin)!;
    const nearest = nearest_t_on_stroke_screen(tablet_document, pin.host_stroke, camera, screen, canvas, cross_section_of_side(cross_section, drag_is_on_mirrored_side));
    if (nearest.distance === Infinity) return; // nothing of the curve is drawn: the vertex stays
    pin.t = nearest.t;
    const points = stroke_control_points(stroke_by_id(tablet_document, pin.host_stroke), tablet_document);
    move_vertex(tablet_document, pin.vertex, bezier_point(points, pin.t));
    return;
  }
  if (state.dragging === "p0" || state.dragging === "p3") {
    const vertex_id = state.dragging === "p0" ? stroke.p0_vertex : stroke.p3_vertex;
    const new_position = v3_add(vertex_position(tablet_document, vertex_id), world_delta);
    // Each line on the vertex keeps its shape: continued from its start line. The selected
    // line leads its smooth knots (plan-keep-line-shape.md Q4).
    // TOUR keep-line-shape/each-pen-move
    // Each pen move hands the whole new position to the move, not the step: the move works
    // from the start lines, so it needs where the pen is, not how it got there. The selected
    // line is passed as the leading line. A point selected alone (sketchpad.ts) passes none.
    //
    // After this the page's render runs its passes, as for any move: the midline pass, then
    // the pin pass (update_pinned_vertex_positions), which carries the points pinned on these
    // lines to the t the move gave them.
    if (state.start_lines === null) move_vertex(tablet_document, vertex_id, new_position);
    else move_vertex_continuing_lines(tablet_document, vertex_id, new_position, state.start_lines, stroke.id);
    return;
  }
  if (state.dragging === "p1" || state.dragging === "p2") {
    move_handle(state, stroke, tablet_document, () => {
      drag_handle(state, stroke, tablet_document, camera, screen, canvas, handle_mode, world_delta);
    });
  }
}

// Run `apply_move` (which moves the dragged handle, p1 or p2), then make the
// smooth knots at both ends of the stroke follow, this stroke leading.
function move_handle(
  state: EditState, stroke: Stroke, tablet_document: TabletDocument, apply_move: () => void,
): void {
  // A handle drag at a smooth knot leads the neighbour: its handle is re-aimed
  // opposite the dragged one and keeps its own length.
  const knot_vertex = state.dragging === "p1" ? stroke.p0_vertex : stroke.p3_vertex;
  const other_vertex = state.dragging === "p1" ? stroke.p3_vertex : stroke.p0_vertex;
  const knots_of_stroke_at = (vertex: VertexId): SmoothKnot[] => smooth_knots_at_vertex(tablet_document, vertex)
    .filter((knot) => knot.stroke_a === stroke.id || knot.stroke_b === stroke.id);
  const knots = knots_of_stroke_at(knot_vertex);
  const other_end_knots = knots_of_stroke_at(other_vertex);
  // The lines this edit reshapes: the stroke and its smooth-knot neighbours, whose handles
  // follow. Their pinned points are anchored at the edit's first step.
  if (state.pin_anchors === null) {
    const reshaped = new Set<StrokeId>([stroke.id]);
    for (const knot of [...knots, ...other_end_knots]) {
      reshaped.add(knot.stroke_a);
      reshaped.add(knot.stroke_b);
    }
    state.pin_anchors = pin_anchors_of_strokes(tablet_document, [...reshaped]);
  }
  apply_move();
  for (const knot of knots) enforce_smooth_knot(tablet_document, knot, stroke.id);
  // A swing also turns the handle at the other end (into the new plane): the
  // edited stroke leads there too, lengths kept, and only the direct neighbour
  // turns (plan-smooth-knot-wrong-handle.md Q2, Q4). In plane mode the other
  // handle did not move and this is a no-op on a smooth knot.
  for (const knot of other_end_knots) enforce_smooth_knot(tablet_document, knot, stroke.id);
  // Only pin.t is written; the pin pass (update_pinned_vertex_positions) puts the points there
  // on the next render, as after an end drag.
  for (const anchor of state.pin_anchors) {
    const pin = pin_by_vertex(tablet_document, anchor.vertex);
    if (pin === null || pin.host_stroke !== anchor.host_stroke) continue;
    pin.t = nearest_t_on_stroke_between(stroke_by_id(tablet_document, anchor.host_stroke), tablet_document, anchor.position, anchor.low_t, anchor.high_t);
  }
}

// The PinAnchors of the points pinned on `stroke_ids`, as they are now. For an on-surface line
// the position is the point on the surface, near enough the curve's own (the pass refits it).
function pin_anchors_of_strokes(tablet_document: TabletDocument, stroke_ids: readonly StrokeId[]): PinAnchor[] {
  const anchors: PinAnchor[] = [];
  for (const stroke_id of stroke_ids) {
    const pins = tablet_document.vertex_pins.filter((pin) => pin.host_stroke === stroke_id).sort((a, b) => a.t - b.t);
    pins.forEach((pin, index) => {
      anchors.push({
        vertex: pin.vertex, host_stroke: stroke_id, position: vertex_position(tablet_document, pin.vertex),
        low_t: index === 0 ? 0 : pins[index - 1].t,
        high_t: index === pins.length - 1 ? 1 : pins[index + 1].t,
      });
    });
  }
  return anchors;
}

// The t inside (low_t, high_t) of the curve point nearest `point`: a sweep, then a ternary
// refinement around the best sample. Kept a little inside the bounds, so a pin never lands on
// its neighbour or an end.
const PIN_ANCHOR_SAMPLES = 64;
function nearest_t_on_stroke_between(stroke: Stroke, tablet_document: TabletDocument, point: V3, low_t: number, high_t: number): number {
  const margin = (high_t - low_t) * 1e-3;
  const low = low_t + margin;
  const high = high_t - margin;
  const points = stroke_control_points(stroke, tablet_document);
  const distance_at = (t: number) => v3_length(v3_sub(bezier_point(points, t), point));
  const step = (high - low) / PIN_ANCHOR_SAMPLES;
  let best_t = low;
  let best_distance = Infinity;
  for (let i = 0; i <= PIN_ANCHOR_SAMPLES; i++) {
    const t = low + i * step;
    const distance = distance_at(t);
    if (distance < best_distance) {
      best_distance = distance;
      best_t = t;
    }
  }
  let a = Math.max(low, best_t - step);
  let b = Math.min(high, best_t + step);
  for (let i = 0; i < 30; i++) {
    const t1 = a + (b - a) / 3;
    const t2 = b - (b - a) / 3;
    if (distance_at(t1) < distance_at(t2)) b = t2; else a = t1;
  }
  return (a + b) / 2;
}

// Keyboard move of a handle (p1/p2) of the edited stroke, through the same
// path as a pen drag of it, so every rule of a drag holds (stroke plane, swing,
// smooth neighbours). `screen_step` is in pixels from where the handle shows on
// screen. `forward_distance` is world units along the camera's forward: in
// plane mode it is projected into the stroke's plane (a plane facing the camera
// gives no move), in swing mode it applies freely.
// `is_mirrored_side`: the handle is shown on the mirrored side. `screen_step` is still in
// real screen pixels (left moves the mirrored picture left), and forward is the real
// camera's: the stored handle moves the mirrored way (camera_of_side).
export function edit_nudge_handle(
  state: EditState, tablet_document: TabletDocument, real_camera: OrbitCamera, canvas: HTMLCanvasElement,
  handle: "p1" | "p2", screen_step: V2, forward_distance: number, handle_mode: HandleMode, is_mirrored_side: boolean,
): void {
  const camera = camera_of_side(real_camera, is_mirrored_side);
  const stroke = stroke_by_id(tablet_document, state.stroke_id);
  let handle_world = stroke_control_points(stroke, tablet_document)[handle];
  if (stroke.has_one_handle === true) handle_world = stroke_single_handle_point(stroke, tablet_document);
  const handle_side_screen = camera_world_to_screen(camera, handle_world, canvas.clientWidth, canvas.clientHeight);
  if (handle_side_screen === null) return; // behind the eye: no screen position to step from
  const handle_screen = screen_of_side(handle_side_screen, canvas, is_mirrored_side);
  state.dragging = handle;
  state.dragging_pin = null;
  state.moving_lines = null;
  state.pin_anchors = null; // each nudge anchors the pins where they are now
  if (screen_step.x !== 0 || screen_step.y !== 0) {
    state.last_screen = handle_screen;
    edit_pen_move(
      state, tablet_document, real_camera, { x: handle_screen.x + screen_step.x, y: handle_screen.y + screen_step.y }, canvas, handle_mode,
      is_mirrored_side, /* cross_section */ null,
    );
  }
  if (forward_distance !== 0) {
    const forward = camera_basis(camera).forward;
    move_handle(state, stroke, tablet_document, () => {
      const world_delta = v3_scale(forward, forward_distance);
      if (handle_mode === "swing") {
        swing_dragged_handle(state, stroke, tablet_document, world_delta);
        return;
      }
      const normal = stroke_plane_normal(stroke, tablet_document, forward);
      if (stroke.has_one_handle === true) {
        const in_plane_delta = v3_sub(world_delta, v3_scale(normal, v3_dot(world_delta, normal)));
        set_stroke_single_handle_point(stroke, tablet_document, v3_add(stroke_single_handle_point(stroke, tablet_document), in_plane_delta));
        return;
      }
      const dragged_key = handle === "p1" ? "d0" : "d3";
      const world_offsets = { ...stroke_world_handle_offsets(stroke, tablet_document) };
      world_offsets[dragged_key] = v3_add(world_offsets[dragged_key], v3_sub(world_delta, v3_scale(normal, v3_dot(world_delta, normal))));
      set_stroke_world_handle_offsets(stroke, tablet_document, world_offsets);
    });
  }
  state.dragging = null;
  state.last_screen = null;
  state.pin_anchors = null;
}

// Move the dragged interior handle with the pen — see the header comment for
// the HandleModes.
function drag_handle(
  state: EditState, stroke: Stroke, tablet_document: TabletDocument, camera: OrbitCamera, screen: V2,
  canvas: HTMLCanvasElement, handle_mode: HandleMode, world_delta: V3,
): void {
  {
    const dragged_key = state.dragging === "p1" ? "d0" : "d3";
    if (handle_mode === "swing") {
      swing_dragged_handle(state, stroke, tablet_document, world_delta);
      return;
    }
    // The handle goes where the pen ray pierces the stroke's plane: glued to
    // the pen on screen, the plane and the other handle untouched (Q4).
    const p0 = vertex_position(tablet_document, stroke.p0_vertex);
    const p3 = vertex_position(tablet_document, stroke.p3_vertex);
    const normal = stroke_plane_normal(stroke, tablet_document, camera_basis(camera).forward);
    const ray = camera_pen_ray(camera, screen, canvas.clientWidth, canvas.clientHeight);
    const cosine = v3_dot(ray.direction, normal);
    if (Math.abs(cosine) < EDGE_ON_PLANE_COSINE) return;
    const distance_along_ray = v3_dot(v3_sub(p0, ray.origin), normal) / cosine;
    if (distance_along_ray <= 0) return; // plane behind the eye
    const hit = v3_add(ray.origin, v3_scale(ray.direction, distance_along_ray));
    if (stroke.has_one_handle === true) {
      set_stroke_single_handle_point(stroke, tablet_document, hit);
      return;
    }
    const third_point = state.dragging === "p1"
      ? v3_scale(v3_add(v3_scale(p0, 2), p3), 1 / 3)
      : v3_scale(v3_add(p0, v3_scale(p3, 2)), 1 / 3);
    const world_offsets = { ...stroke_world_handle_offsets(stroke, tablet_document) };
    world_offsets[dragged_key] = v3_sub(hit, third_point);
    set_stroke_world_handle_offsets(stroke, tablet_document, world_offsets);
  }
}

// Swing mode: the dragged handle moves freely by `world_delta`; the other one
// swings into the plane the dragged handle now spans with the chord (Q2).
function swing_dragged_handle(state: EditState, stroke: Stroke, tablet_document: TabletDocument, world_delta: V3): void {
  if (stroke.has_one_handle === true) {
    // One handle: it moves freely, and the plane is wherever it is now.
    set_stroke_single_handle_point(stroke, tablet_document, v3_add(stroke_single_handle_point(stroke, tablet_document), world_delta));
    return;
  }
  const dragged_key = state.dragging === "p1" ? "d0" : "d3";
  const other_key = state.dragging === "p1" ? "d3" : "d0";
  const world_offsets = { ...stroke_world_handle_offsets(stroke, tablet_document) };
  world_offsets[dragged_key] = v3_add(world_offsets[dragged_key], world_delta);
  const chord = v3_sub(vertex_position(tablet_document, stroke.p3_vertex), vertex_position(tablet_document, stroke.p0_vertex));
  // No chord, no plane to keep: only the dragged handle moves.
  if (v3_length(chord) >= 1e-10) {
    world_offsets[other_key] = swing_offset_into_plane(v3_normalize(chord), world_offsets[dragged_key], world_offsets[other_key]);
  }
  set_stroke_world_handle_offsets(stroke, tablet_document, world_offsets);
}

// Whether `vertex` may be merged into `target_vertex`: not when a stroke would
// end up with both endpoints on the same vertex, and not when a pinned vertex
// would become an endpoint of its own host stroke (the constraint would chase
// its own curve). A pinned `vertex` may be merged: the merge drops its pin first
// (Khoa, 2026-12-12), so it can go onto the end of the very line it was pinned to.
export function vertex_can_merge_into(tablet_document: TabletDocument, vertex: VertexId, target_vertex: VertexId): boolean {
  if (vertex === target_vertex) return false;
  const remap = (other: VertexId) => (other === vertex ? target_vertex : other);
  for (const stroke of tablet_document.strokes) {
    if (remap(stroke.p0_vertex) === remap(stroke.p3_vertex)) return false;
  }
  for (const pin of tablet_document.vertex_pins) {
    const host = stroke_by_id(tablet_document, pin.host_stroke);
    if (remap(host.p0_vertex) === pin.vertex || remap(host.p3_vertex) === pin.vertex) return false;
  }
  return true;
}

// Merge `vertex` into `target_vertex` (the merge button on two points): every stroke end on it
// is rewired to the target, which does not move, and the vertex is removed.
// Call only when vertex_can_merge_into.
export function merge_vertex_into(tablet_document: TabletDocument, vertex: VertexId, target_vertex: VertexId): void {
  // A pinned vertex is unpinned first, as the unpin button does: it keeps the width and
  // fade it read from its host, and the pin goes with it instead of pointing at nothing.
  unpin_vertices(tablet_document, [vertex]);
  // The survivor's width and fade are the larger of the two junctions'
  // (as a v5 file's disagreeing ends load, persistence.ts); a target pinned to a stroke keeps
  // reading its host's (set_vertex_junction_value). The rewired strokes keep their middle
  // offsets, so their middle numbers move with the straight run to the new end.
  const merged_width = Math.max(
    vertex_junction_value(tablet_document, vertex, "width"), vertex_junction_value(tablet_document, target_vertex, "width"),
  );
  const merged_fade = Math.max(
    vertex_junction_value(tablet_document, vertex, "fade"), vertex_junction_value(tablet_document, target_vertex, "fade"),
  );
  set_vertex_junction_value(tablet_document, target_vertex, "width", merged_width);
  set_vertex_junction_value(tablet_document, target_vertex, "fade", merged_fade);
  // Move first so the strokes ending on the vertex rotate their offsets with
  // the chord change (Q4), then rewire them to the target.
  move_vertex(tablet_document, vertex, vertex_position(tablet_document, target_vertex));
  // A rewired stroke can change handle space (the target may be on another bone,
  // stroke_handle_bone_id): its offsets are carried over in world space, so it keeps its shape.
  const rewired_strokes = tablet_document.strokes.filter((stroke) => stroke.p0_vertex === vertex || stroke.p3_vertex === vertex);
  const world_offsets_of_rewired_strokes = rewired_strokes.map((stroke) => stroke_world_handle_offsets(stroke, tablet_document));
  const remap = (other: VertexId) => (other === vertex ? target_vertex : other);
  for (const stroke of tablet_document.strokes) {
    stroke.p0_vertex = remap(stroke.p0_vertex);
    stroke.p3_vertex = remap(stroke.p3_vertex);
  }
  for (let index = 0; index < rewired_strokes.length; index++) {
    set_stroke_world_handle_offsets(rewired_strokes[index], tablet_document, world_offsets_of_rewired_strokes[index]);
  }
  // A knot at the vertex rides along (a crossing = two knots, Q4).
  for (const knot of tablet_document.smooth_knots) knot.vertex = remap(knot.vertex);
  // A sphere centred on the vertex moves to the target with it.
  for (const sphere of tablet_document.spheres) sphere.center_vertex = remap(sphere.center_vertex);
  // The survivor is on the midline if either was (plan-sketchpad-midline.md Q75).
  if (vertex_by_id(tablet_document, vertex).midline === true) {
    vertex_by_id(tablet_document, target_vertex).midline = true;
  }
  // A landmark's name survives the merge: an unnamed survivor takes the removed
  // vertex's name (a named survivor keeps its own).
  const removed_vertex_name = vertex_by_id(tablet_document, vertex).name;
  if (removed_vertex_name !== undefined && vertex_by_id(tablet_document, target_vertex).name === undefined) {
    vertex_by_id(tablet_document, target_vertex).name = removed_vertex_name;
  }
  tablet_document.vertices = tablet_document.vertices.filter((other) => other.id !== vertex);
}

// Nothing snaps on release: a drag only moves (merging points is the merge button).
export function edit_pen_up(state: EditState): void {
  state.dragging = null;
  state.dragging_pin = null;
  state.last_screen = null;
  state.moving_lines = null;
  // TOUR keep-line-shape/pen-up
  // Pen-up forgets the start lines. The next drag must measure from the lines as they are
  // then, which include this drag and anything done in between (undo, the buttons).
  state.start_lines = null;
  state.pin_anchors = null;
}
