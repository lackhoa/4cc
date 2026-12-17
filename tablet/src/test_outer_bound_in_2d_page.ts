// Page test-outer-bound-in-2d, "Curves on a 2D outline": a few closed outlines in 2D, covered
// with cubic curves by Khoa's rule (curves_by_rules_2d) and by his hand, each scored by how far
// the outline is from the curves (Khoa, plans Q15 to Q24; until plan Q24 the page also ran the
// outer bound's cut search in 2D and took hand cuts). The outlines, the rule and the score are in
// outer_bound_in_2d.ts; this file only draws and handles the pointer and keys. Picture units: mm,
// y up.
import { MOUSE_BUTTON_LEFT, attach_right_drag_pan } from "./gestures";
import { V2, V3 } from "./math";
import { MeshTriangles } from "./outline_of_mesh";
import { load_body_skeleton_obj_world } from "./drawing_page_meshes";
import { start_box_of_mesh } from "./first_block_on_mesh";
import { WORLD_PER_MM } from "./reference_skull_view";
import { OuterBoundDistance } from "./outer_bound_by_flat_cuts";
import {
  Curve2d,
  HandCurve,
  OuterBoundProblem2d,
  distance_to_hand_curves_2d,
  hand_curves_segments,
  CurvesByRules,
  RuleSettings,
  curves_by_rules_2d,
  nearest_on_segments,
  outer_bound_problem_2d,
  peanut_curve,
  phalanx_curves,
} from "./outer_bound_in_2d";

const PAGE_NAME = "test-outer-bound-in-2d";
// The same bone as test-first-block-on-mesh, so the 2D numbers sit next to the 3D ones.
const PHALANX_OBJECT_NAME = "Proximal phalanx of second finger of hand.l";
// Hand-curve points: how near (CSS px) a press must be to take an end point or a handle; a curve
// is selected by a press this near it.
const HANDLE_REACH_PX = 12;
const CURVE_REACH_PX = 10;
// Curves by hand (plan Q15): at most this many, drawn in this colour; an end point dropped this
// near (CSS px) another curve's end point snaps onto it.
const HAND_CURVES_LARGEST = 16;
const HAND_CURVE_COLOUR = "#ff963c";
const HAND_CURVE_SNAP_PX = 8;
// The curves by the rule and their breaks.
const RULE_CURVE_COLOUR = "#b98cff";
// Two curve end points (or their copies in storage) closer than this (mm) are one joined point.
const JOINED_MM = 1e-9;

// One outline and its measured points, made the first time it is shown.
type CurveState = { curve: Curve2d; problem: OuterBoundProblem2d };

const canvas = document.getElementById("bound_canvas") as HTMLCanvasElement;
const status_line = document.getElementById("bound_status") as HTMLParagraphElement;
const curve_choice = document.getElementById("curve_choice") as HTMLSelectElement;
const add_hand_curve_button = document.getElementById("add_hand_curve") as HTMLButtonElement;
const delete_hand_curve_button = document.getElementById("delete_hand_curve") as HTMLButtonElement;
const clear_hand_curves_button = document.getElementById("clear_hand_curves") as HTMLButtonElement;
// The rule settings' sliders, each with its number shown beside it.
const rule_sliders = ["rule_corner_limit", "rule_smallest_stroke", "rule_s_limit", "rule_distance_limit"].map((id) => ({
  slider: document.getElementById(id) as HTMLInputElement,
  shown: document.getElementById(`${id}_shown`) as HTMLSpanElement,
}));
// The distance limit slider at its top value turns the distance pass off.
const rule_distance_limit_chosen = (): number => {
  const slider = rule_sliders[3].slider;
  return Number(slider.value) >= Number(slider.max) ? Infinity : Number(slider.value);
};
const rule_settings_chosen = (): RuleSettings => ({
  corner_limit_degrees: Number(rule_sliders[0].slider.value),
  smallest_stroke_mm: Number(rule_sliders[1].slider.value),
  s_limit_degrees: Number(rule_sliders[2].slider.value),
  distance_limit_mm: rule_distance_limit_chosen(),
});
const rules_readout = document.getElementById("rules_readout") as HTMLParagraphElement;
const hand_readout = document.getElementById("hand_readout") as HTMLParagraphElement;

const curves: Curve2d[] = [peanut_curve()];
const curve_states = new Map<string, CurveState>();
let shown: CurveState | null = null;
let hand_curves: HandCurve[] = [];
let selected_hand_curve: number | null = null;
// Set by "add curve": the next drag on the picture makes a curve, from press to release.
let adding_hand_curve = false;
// A drag of curve points: each grabbed point is (curve, point number 0..3) and where it was at the
// press; they all move by the pointer's travel. `new_curve`: the curve being made by the drag, its
// handles kept at thirds of the straight line.
type CurveDrag = { start_point: V2; grabbed: { curve: number; point: number; from: V2 }[]; new_curve: number | null };
let curve_drag: CurveDrag | null = null;
// Curves by the two rules (plan Q18, rules as in Q19 to Q23), kept per curve name and settings
// (milliseconds each); their own state: never stored, never in hand_curves.
const rule_curves_made = new Map<string, CurvesByRules>();
function rule_curves_of(state: CurveState, settings: RuleSettings): CurvesByRules {
  const key = `${state.curve.name} ${settings.corner_limit_degrees} ${settings.smallest_stroke_mm} ${settings.s_limit_degrees} ${settings.distance_limit_mm}`;
  let made = rule_curves_made.get(key);
  if (made === undefined) {
    made = curves_by_rules_2d(state.curve.vertices, settings);
    rule_curves_made.set(key, made);
  }
  return made;
}

// Your joins (the end points of your curves, joined ones once) against the rule joins: how many of
// each, and each of yours to the nearest rule join (mm), in the order drawn. Empty with no curves.
function rule_joins_against_yours(rules: CurvesByRules, curves: HandCurve[]): string {
  const yours: V2[] = [];
  for (const curve of curves) {
    for (const end of [curve.points[0], curve.points[3]]) {
      if (!yours.some((each) => Math.hypot(each.x - end.x, each.y - end.y) <= JOINED_MM)) yours.push(end);
    }
  }
  if (yours.length === 0 || rules.breaks.length === 0) return "";
  const nearest = yours.map((join) => Math.min(...rules.breaks.map((each) => Math.hypot(each.point.x - join.x, each.point.y - join.y))));
  return `   |   your ${yours.length} joins against ${rules.breaks.length} by rules, yours to the nearest: ${nearest.map((d) => d.toFixed(2)).join(", ")} mm`;
}

function set_status(text: string, is_error = false): void {
  status_line.textContent = text;
  status_line.classList.toggle("is_error", is_error);
}

// ---- curves by hand in localStorage, per curve ----
// (Hand cuts and the two-pieces split line, from before plan Q24, are under other keys of this
// page: no longer read, and left in place.)

const hand_curves_storage_key = (curve: Curve2d) => `${PAGE_NAME}:hand-curves:${curve.name}`;

// A stored value that is not a list of curves of 4 finite points falls back to none.
function hand_curves_loaded(curve: Curve2d): HandCurve[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(hand_curves_storage_key(curve)) ?? "[]");
    const is_point = (value: any) => value !== null && typeof value === "object" && Number.isFinite(value.x) && Number.isFinite(value.y);
    const is_curve = (value: any) => value !== null && typeof value === "object" && Array.isArray(value.points) && value.points.length === 4 && value.points.every(is_point);
    if (!Array.isArray(parsed) || !parsed.every(is_curve)) return [];
    return parsed.slice(0, HAND_CURVES_LARGEST).map((value: any) => ({ points: value.points.map((point: V2) => ({ x: point.x, y: point.y })) as HandCurve["points"] }));
  } catch {
    return [];
  }
}

function save_hand_curves(): void {
  if (shown !== null) localStorage.setItem(hand_curves_storage_key(shown.curve), JSON.stringify(hand_curves));
}

// ---- picture frame ----

type PictureFrame = { scale: number; centre_x: number; centre_y: number };
// How far right drags have moved the picture, CSS pixels; a newly shown outline starts at 0.
let pan_pixels: V2 = { x: 0, y: 0 };

// The curve's half diagonal, mm: the size the zoom goes by.
const half_diagonal_mm = (problem: OuterBoundProblem2d) => Math.hypot(problem.half_width, problem.half_height);

function picture_frame(problem: OuterBoundProblem2d): PictureFrame {
  const width = canvas.clientWidth, height = canvas.clientHeight;
  // A circle 1.15 half diagonals round the middle, and a margin, fit both ways (the zoom the page
  // had with the cut handles' ring, kept so the picture does not change size).
  const scale = Math.min(width, height) / (2 * 1.15 * half_diagonal_mm(problem) * 1.12);
  return { scale, centre_x: width / 2 + pan_pixels.x, centre_y: height / 2 + pan_pixels.y };
}

const to_screen = (frame: PictureFrame, point: V2 | V3): V2 => ({ x: frame.centre_x + point.x * frame.scale, y: frame.centre_y - point.y * frame.scale });
const to_mm = (frame: PictureFrame, x: number, y: number): V3 => ({ x: (x - frame.centre_x) / frame.scale, y: (frame.centre_y - y) / frame.scale, z: 0 });

// ---- drawing ----

// The worst measured point (red) and a line to its nearest point on the curves, in `colour`.
function draw_worst_point(context: CanvasRenderingContext2D, frame: PictureFrame, distance: OuterBoundDistance, colour: string): void {
  // No curves: no nearest point to draw to.
  if (!Number.isFinite(distance.largest)) return;
  const from = to_screen(frame, distance.furthest_point), to = to_screen(frame, distance.nearest_bound_point);
  context.strokeStyle = colour;
  context.lineWidth = 2;
  context.beginPath(); context.moveTo(from.x, from.y); context.lineTo(to.x, to.y); context.stroke();
  context.fillStyle = "#ff4f4f";
  context.beginPath(); context.arc(from.x, from.y, 4, 0, 2 * Math.PI); context.fill();
}

function distance_text(distance: OuterBoundDistance): string {
  if (!Number.isFinite(distance.mean)) return "no curves";
  return `mean ${distance.mean.toFixed(3)} / largest ${distance.largest.toFixed(3)} mm`;
}

// The curve, dark with a light edge so it reads on the dark background and under the curves.
function draw_curve(context: CanvasRenderingContext2D, frame: PictureFrame, problem: OuterBoundProblem2d): void {
  context.strokeStyle = "#e8e8e8";
  context.lineWidth = 3;
  context.beginPath();
  problem.curve.vertices.forEach((vertex, i) => { const point = to_screen(frame, vertex); if (i === 0) context.moveTo(point.x, point.y); else context.lineTo(point.x, point.y); });
  context.closePath();
  context.stroke();
  context.strokeStyle = "#111111";
  context.lineWidth = 1.5;
  context.stroke();
}

// Where hand curve `curve`'s points are on the screen.
const hand_curve_screen_points = (frame: PictureFrame, curve: HandCurve) => curve.points.map((point) => to_screen(frame, point));

// The outline and its measured points, the rule's curves under the hand curves, and the readouts.
function draw(): void {
  const context = canvas.getContext("2d")!;
  const device_pixel_ratio = window.devicePixelRatio || 1;
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (canvas.width !== Math.round(width * device_pixel_ratio) || canvas.height !== Math.round(height * device_pixel_ratio)) {
    canvas.width = Math.round(width * device_pixel_ratio);
    canvas.height = Math.round(height * device_pixel_ratio);
  }
  context.setTransform(device_pixel_ratio, 0, 0, device_pixel_ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  if (shown === null) return;
  const state = shown;
  const { problem } = state;
  const frame = picture_frame(problem);
  canvas.classList.toggle("is_adding", adding_hand_curve);

  draw_curve(context, frame, problem);
  // The measured points.
  context.fillStyle = "rgba(160, 160, 160, 0.9)";
  for (const point of problem.measured_points) { const at = to_screen(frame, point); context.fillRect(at.x - 1.5, at.y - 1.5, 3, 3); }

  const hand_distance = distance_to_hand_curves_2d(problem, hand_curves);
  // The curves by the rule, under the hand curves: an S dashed; breaks square (corner), round
  // (S split), a triangle (distance split), a cross for a fallback end (not a rule).
  const rules = rule_curves_of(state, rule_settings_chosen());
  context.strokeStyle = RULE_CURVE_COLOUR;
  context.lineWidth = 2;
  rules.curves.forEach((curve, k) => {
    const [p0, p1, p2, p3] = hand_curve_screen_points(frame, curve);
    context.setLineDash(rules.is_s[k] ? [6, 4] : []);
    context.beginPath(); context.moveTo(p0.x, p0.y); context.bezierCurveTo(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y); context.stroke();
  });
  context.setLineDash([]);
  context.fillStyle = RULE_CURVE_COLOUR;
  for (const each of rules.breaks) {
    const at = to_screen(frame, each.point);
    context.beginPath();
    if (each.rule === "corner") context.rect(at.x - 4, at.y - 4, 8, 8);
    else if (each.rule === "S split") context.arc(at.x, at.y, 4.5, 0, 2 * Math.PI);
    else if (each.rule === "distance split") { context.moveTo(at.x, at.y - 6); context.lineTo(at.x + 5.5, at.y + 4); context.lineTo(at.x - 5.5, at.y + 4); context.closePath(); }
    else { context.moveTo(at.x - 5, at.y - 5); context.lineTo(at.x + 5, at.y + 5); context.moveTo(at.x + 5, at.y - 5); context.lineTo(at.x - 5, at.y + 5); context.stroke(); continue; }
    context.fill();
  }
  // The hand curves, then each end point as a small square; the selected curve's handles round,
  // with thin lines to their end points.
  context.strokeStyle = HAND_CURVE_COLOUR;
  context.lineWidth = 2.5;
  for (const curve of hand_curves) {
    const [p0, p1, p2, p3] = hand_curve_screen_points(frame, curve);
    context.beginPath(); context.moveTo(p0.x, p0.y); context.bezierCurveTo(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y); context.stroke();
  }
  context.fillStyle = "#ffffff";
  context.strokeStyle = "#000000";
  context.lineWidth = 1.5;
  for (const curve of hand_curves) {
    for (const point of [curve.points[0], curve.points[3]]) {
      const at = to_screen(frame, point);
      context.beginPath(); context.rect(at.x - 4, at.y - 4, 8, 8); context.fill(); context.stroke();
    }
  }
  if (selected_hand_curve !== null) {
    const [p0, p1, p2, p3] = hand_curve_screen_points(frame, hand_curves[selected_hand_curve]);
    context.strokeStyle = "rgba(255, 255, 255, 0.6)";
    context.lineWidth = 1;
    context.beginPath(); context.moveTo(p0.x, p0.y); context.lineTo(p1.x, p1.y); context.moveTo(p3.x, p3.y); context.lineTo(p2.x, p2.y); context.stroke();
    context.fillStyle = "#ffffff";
    context.strokeStyle = "#000000";
    context.lineWidth = 1.5;
    for (const handle of [p1, p2]) { context.beginPath(); context.arc(handle.x, handle.y, 6, 0, 2 * Math.PI); context.fill(); context.stroke(); }
    // The selected curve's end points larger, so which curve is selected is seen.
    for (const end of [p0, p3]) { context.beginPath(); context.rect(end.x - 6, end.y - 6, 12, 12); context.fill(); context.stroke(); }
  }
  draw_worst_point(context, frame, hand_distance, HAND_CURVE_COLOUR);

  // A cubic in a chain of joined curves adds 3 points, 6 numbers (its first end point is the last
  // curve's).
  const count = hand_curves.length;
  hand_readout.textContent = count === 0
    ? "by hand, 0 curves: press \"add curve\", then drag on the picture"
    : `by hand, ${count} curves (${6 * count} numbers): ${distance_text(hand_distance)}`;
  const rules_distance = distance_to_hand_curves_2d(problem, rules.curves);
  const count_of = (rule: string) => rules.breaks.filter((each) => each.rule === rule).length;
  const fallbacks = count_of("fallback"), s_count = rules.is_s.filter((is_s) => is_s).length;
  rules_readout.textContent =
    `by rules, ${rules.curves.length} curves (${6 * rules.curves.length} numbers): ${distance_text(rules_distance)} (${count_of("corner")} corners, ${count_of("S split")} S splits, ${count_of("distance split")} distance splits` +
    (fallbacks > 0 ? `, ${fallbacks} fallback ends` : "") + (s_count > 0 ? `; ${s_count} S, dashed` : "") + ")" +
    rule_joins_against_yours(rules, hand_curves);
  delete_hand_curve_button.disabled = selected_hand_curve === null;
  add_hand_curve_button.disabled = hand_curves.length >= HAND_CURVES_LARGEST;
  clear_hand_curves_button.disabled = hand_curves.length === 0;
}

// ---- curves ----

function show_curve(curve: Curve2d): void {
  let state = curve_states.get(curve.name);
  if (state === undefined) {
    state = { curve, problem: outer_bound_problem_2d(curve) };
    curve_states.set(curve.name, state);
  }
  shown = state;
  // A drag in progress belongs to the curve shown before.
  hand_curves = hand_curves_loaded(curve);
  selected_hand_curve = null;
  adding_hand_curve = false;
  curve_drag = null;
  pan_pixels = { x: 0, y: 0 };
  set_status(curve_status(state));
  draw();
}

function curve_status(state: CurveState): string {
  const { curve, problem } = state;
  return `${curve.label}: ${(2 * problem.half_width).toFixed(1)} x ${(2 * problem.half_height).toFixed(1)} mm, ${curve.vertices.length} vertices, ${problem.measured_points.length} measured points`;
}

function fill_curve_choice(): void {
  const chosen = curve_choice.value;
  curve_choice.innerHTML = "";
  for (const curve of curves) {
    const option = document.createElement("option");
    option.value = curve.name;
    option.textContent = curve.label;
    curve_choice.append(option);
  }
  if (curves.some((curve) => curve.name === chosen)) curve_choice.value = chosen;
}

async function phalanx_mesh(): Promise<MeshTriangles | string> {
  const obj_world = await load_body_skeleton_obj_world(PAGE_NAME);
  if (obj_world === null) return "the body skeleton did not load (see the console)";
  const triangle_indices: number[] = [];
  obj_world.triangle_object_names.forEach((object_name, triangle) => {
    if (object_name !== PHALANX_OBJECT_NAME) return;
    triangle_indices.push(obj_world.triangle_indices[3 * triangle], obj_world.triangle_indices[3 * triangle + 1], obj_world.triangle_indices[3 * triangle + 2]);
  });
  if (triangle_indices.length === 0) return `the body skeleton has no object named "${PHALANX_OBJECT_NAME}"`;
  return { positions: obj_world.positions, triangle_indices };
}

// ---- pointer and keys ----

function pointer_mm(event: PointerEvent, frame: PictureFrame): V3 {
  const rectangle = canvas.getBoundingClientRect();
  return to_mm(frame, event.clientX - rectangle.left, event.clientY - rectangle.top);
}

// ---- curves by hand: press, drag, release ----

// Where the hand curve end point nearest `screen` within `reach_px` is, leaving out the end points
// `is_left_out` names (by curve and point number 0 or 3); null if none.
function nearest_end_point(frame: PictureFrame, screen: V2, reach_px: number, is_left_out: (curve: number, point: number) => boolean): V2 | null {
  let nearest: V2 | null = null, nearest_px = reach_px;
  for (let k = 0; k < hand_curves.length; k++) {
    for (const end of [0, 3]) {
      if (is_left_out(k, end)) continue;
      const at = to_screen(frame, hand_curves[k].points[end]);
      const distance_px = Math.hypot(at.x - screen.x, at.y - screen.y);
      if (distance_px <= nearest_px) { nearest = { ...hand_curves[k].points[end] }; nearest_px = distance_px; }
    }
  }
  return nearest;
}

// A new curve's handles at a third and two thirds of the straight line between its end points.
function set_handles_at_thirds(curve: HandCurve): void {
  const [p0, , , p3] = curve.points;
  curve.points[1] = { x: p0.x + (p3.x - p0.x) / 3, y: p0.y + (p3.y - p0.y) / 3 };
  curve.points[2] = { x: p0.x + (2 * (p3.x - p0.x)) / 3, y: p0.y + (2 * (p3.y - p0.y)) / 3 };
}

function curves_pointer_down(event: PointerEvent, frame: PictureFrame, point: V3, screen: V2): void {
  const start_point = { x: point.x, y: point.y };
  const start_curve_drag = (grabbed: CurveDrag["grabbed"], new_curve: number | null) => {
    curve_drag = { start_point, grabbed, new_curve };
    canvas.setPointerCapture(event.pointerId);
    draw();
  };
  // "add curve": the press is the start point (on a nearby end point if there is one), the
  // release the end point.
  if (adding_hand_curve) {
    adding_hand_curve = false;
    if (hand_curves.length >= HAND_CURVES_LARGEST) { draw(); return; }
    const start = nearest_end_point(frame, screen, HAND_CURVE_SNAP_PX, () => false) ?? start_point;
    hand_curves.push({ points: [{ ...start }, { ...start }, { ...start }, { ...start }] });
    selected_hand_curve = hand_curves.length - 1;
    start_curve_drag([{ curve: selected_hand_curve, point: 3, from: { ...start } }], selected_hand_curve);
    return;
  }
  // The selected curve's handles first: they may lie on another curve.
  if (selected_hand_curve !== null) {
    const places = hand_curve_screen_points(frame, hand_curves[selected_hand_curve]);
    for (const handle of [1, 2]) {
      if (Math.hypot(places[handle].x - screen.x, places[handle].y - screen.y) > HANDLE_REACH_PX) continue;
      start_curve_drag([{ curve: selected_hand_curve, point: handle, from: { ...hand_curves[selected_hand_curve].points[handle] } }], null);
      return;
    }
  }
  // An end point: every end point joined to it (at exactly its place) comes along, each with its
  // own handle, so joined curves stay joined and keep their direction at the join.
  const end = nearest_end_point(frame, screen, HANDLE_REACH_PX, () => false);
  if (end !== null) {
    const grabbed: CurveDrag["grabbed"] = [];
    hand_curves.forEach((curve, k) => {
      for (const [end_number, handle_number] of [[0, 1], [3, 2]]) {
        const at = curve.points[end_number];
        if (Math.hypot(at.x - end.x, at.y - end.y) > JOINED_MM) continue;
        grabbed.push({ curve: k, point: end_number, from: { ...at } }, { curve: k, point: handle_number, from: { ...curve.points[handle_number] } });
      }
    });
    // The selected curve stays selected if it is one of them.
    if (!grabbed.some((each) => each.curve === selected_hand_curve)) selected_hand_curve = grabbed[0].curve;
    start_curve_drag(grabbed, null);
    return;
  }
  // Else take the nearest curve, or none.
  let nearest: number | null = null, nearest_px = CURVE_REACH_PX;
  hand_curves.forEach((curve, k) => {
    const distance_px = nearest_on_segments(hand_curves_segments([curve]), point).distance * frame.scale;
    if (distance_px <= nearest_px) { nearest = k; nearest_px = distance_px; }
  });
  selected_hand_curve = nearest;
  draw();
}

function move_curve_drag(frozen: CurveDrag, point: V3): void {
  // A new curve's end point is the pointer itself; its handles stay at thirds.
  if (frozen.new_curve !== null) {
    const curve = hand_curves[frozen.new_curve];
    curve.points[3] = { x: point.x, y: point.y };
    set_handles_at_thirds(curve);
    return;
  }
  const moved = { x: point.x - frozen.start_point.x, y: point.y - frozen.start_point.y };
  for (const each of frozen.grabbed) hand_curves[each.curve].points[each.point] = { x: each.from.x + moved.x, y: each.from.y + moved.y };
}

// At the release: a dropped end point within HAND_CURVE_SNAP_PX of another curve's end point is put
// exactly there, with everything grabbed along with it. A new curve
// with no length (a press with no drag) is dropped.
function end_curve_drag(frozen: CurveDrag): void {
  if (shown === null) return;
  const frame = picture_frame(shown.problem);
  const dropped = frozen.grabbed.find((each) => each.point === 0 || each.point === 3);
  if (dropped !== undefined) {
    // Not onto any end of a curve that moved: a curve never snaps onto its own other end (its ends
    // would be fused for good, and a short new curve would shrink to nothing).
    const is_moved_curve = (curve: number) => frozen.grabbed.some((each) => each.curve === curve);
    const at = hand_curves[dropped.curve].points[dropped.point];
    const target = nearest_end_point(frame, to_screen(frame, at), HAND_CURVE_SNAP_PX, is_moved_curve);
    if (target !== null) {
      const shift = { x: target.x - at.x, y: target.y - at.y };
      for (const each of frozen.grabbed) {
        const point = hand_curves[each.curve].points[each.point];
        hand_curves[each.curve].points[each.point] = { x: point.x + shift.x, y: point.y + shift.y };
      }
      // Exactly the target, not the target give or take rounding.
      hand_curves[dropped.curve].points[dropped.point] = { ...target };
      for (const each of frozen.grabbed) if ((each.point === 0 || each.point === 3) && each !== dropped) hand_curves[each.curve].points[each.point] = { ...target };
    }
  }
  if (frozen.new_curve !== null) {
    const curve = hand_curves[frozen.new_curve];
    const p0 = to_screen(frame, curve.points[0]), p3 = to_screen(frame, curve.points[3]);
    if (Math.hypot(p3.x - p0.x, p3.y - p0.y) < 2) {
      hand_curves.splice(frozen.new_curve, 1);
      selected_hand_curve = null;
    } else set_handles_at_thirds(curve);
  }
  save_hand_curves();
}

function delete_selected_hand_curve(): void {
  if (selected_hand_curve === null) return;
  hand_curves.splice(selected_hand_curve, 1);
  selected_hand_curve = null;
  // A drag in progress holds curve numbers the splice has shifted.
  curve_drag = null;
  save_hand_curves();
  draw();
}

canvas.addEventListener("pointerdown", (event) => {
  if (event.button !== MOUSE_BUTTON_LEFT || shown === null) return;
  canvas.focus();
  const frame = picture_frame(shown.problem);
  const point = pointer_mm(event, frame);
  const rectangle = canvas.getBoundingClientRect();
  const screen = { x: event.clientX - rectangle.left, y: event.clientY - rectangle.top };
  curves_pointer_down(event, frame, point, screen);
});

canvas.addEventListener("pointermove", (event) => {
  if (shown === null || curve_drag === null) return;
  move_curve_drag(curve_drag, pointer_mm(event, picture_frame(shown.problem)));
  draw();
});

function end_drag(): void {
  if (curve_drag === null) return;
  const frozen = curve_drag;
  curve_drag = null;
  end_curve_drag(frozen);
  draw();
}
canvas.addEventListener("pointerup", end_drag);
canvas.addEventListener("pointercancel", end_drag);
attach_right_drag_pan(canvas, (delta_x, delta_y) => {
  pan_pixels = { x: pan_pixels.x + delta_x, y: pan_pixels.y + delta_y };
  draw();
});

document.addEventListener("keydown", (event) => {
  // Not while using another control.
  const target = event.target as HTMLElement;
  if (target instanceof HTMLInputElement || target instanceof HTMLSelectElement) return;
  // Delete the selected curve, or stop adding one.
  if ((event.key === "Delete" || event.key === "Backspace") && selected_hand_curve !== null) {
    event.preventDefault();
    delete_selected_hand_curve();
  } else if (event.key === "Escape") { adding_hand_curve = false; draw(); }
});

add_hand_curve_button.addEventListener("click", () => {
  if (hand_curves.length >= HAND_CURVES_LARGEST) return;
  adding_hand_curve = true;
  canvas.focus();
  draw();
});
delete_hand_curve_button.addEventListener("click", delete_selected_hand_curve);
clear_hand_curves_button.addEventListener("click", () => {
  if (hand_curves.length === 0 || !window.confirm(`Remove all ${hand_curves.length} hand curves of this curve?`)) return;
  hand_curves = [];
  selected_hand_curve = null;
  curve_drag = null;
  save_hand_curves();
  draw();
});

for (const { slider, shown } of rule_sliders) {
  slider.addEventListener("input", () => {
    shown.textContent = slider === rule_sliders[3].slider && rule_distance_limit_chosen() === Infinity ? "off" : slider.value;
    draw();
  });
}

curve_choice.addEventListener("change", () => {
  const curve = curves.find((each) => each.name === curve_choice.value);
  if (curve !== undefined) show_curve(curve);
});
window.addEventListener("resize", draw);

// ---- start ----

async function start(): Promise<void> {
  fill_curve_choice();
  show_curve(curves[0]);
  set_status(`${status_line.textContent} (loading the phalanx mesh ...)`);
  const mesh = await phalanx_mesh();
  if (typeof mesh === "string") {
    set_status(`${shown?.curve.label ?? ""}; the phalanx curves are missing: ${mesh}`, true);
    return;
  }
  const phalanx = phalanx_curves(mesh, start_box_of_mesh(mesh), WORLD_PER_MM);
  curves.unshift(...phalanx);
  fill_curve_choice();
  curve_choice.value = phalanx[0].name;
  show_curve(phalanx[0]);
}

start().catch((error) => {
  console.error(`${PAGE_NAME}: failed`, error);
  set_status(`failed: ${error}`, true);
});
