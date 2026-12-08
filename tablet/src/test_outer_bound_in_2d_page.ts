// Page test-outer-bound-in-2d: the outer bound's cut search on a few closed curves in 2D, and
// cuts placed by hand to try to beat it (Khoa, plan Q12). The search, the resting of hand cuts
// and the score are in outer_bound_in_2d.ts, which runs the SHIPPED 3D search with the curve laid
// in z = 0; this file only draws and handles the pointer and keys. Picture units: mm, y up.
import { V2, V3, v3_dot } from "./math";
import { MeshTriangles } from "./outline_of_mesh";
import { load_body_skeleton_obj_world } from "./drawing_page_meshes";
import { start_box_of_mesh } from "./first_block_on_mesh";
import { WORLD_PER_MM } from "./reference_skull_view";
import { OuterBoundDistance } from "./outer_bound_by_flat_cuts";
import { CUTS_COMPUTED, CurvedCut, distance_to_curved_cut, room_below_curved_cut } from "./outer_bound_by_curved_cuts";
import {
  Curve2d,
  HAND_CUT_BEND_LARGEST_PER_MM,
  HandCut,
  HandCurve,
  KeptRegionDistance,
  OuterBoundProblem2d,
  SplitLine,
  TWO_PIECES_CHOSEN_AT_CUTS,
  TWO_PIECES_FEWEST_POINTS,
  TwoPiecesProgram,
  TwoPiecesSearch,
  TwoPiecesSearchProgress,
  distance_to_bound_2d,
  distance_to_hand_curves_2d,
  distance_to_kept_region_2d,
  hand_curves_segments,
  CurvesByRules,
  RuleSettings,
  curves_by_rules_2d,
  hand_cut_as_curved_cut,
  is_inside_union,
  largest_vertex_beyond_cuts,
  nearest_on_segments,
  outer_bound_problem_2d,
  peanut_curve,
  phalanx_curves,
  piece_of_point,
  program_cuts_2d,
  program_cuts_going_in_2d,
  split_line_normal,
  two_pieces_cuts_after,
  two_pieces_program,
  two_pieces_search_steps,
} from "./outer_bound_in_2d";

const PAGE_NAME = "test-outer-bound-in-2d";
// The same bone as test-first-block-on-mesh, so the 2D numbers sit next to the 3D ones.
const PHALANX_OBJECT_NAME = "Proximal phalanx of second finger of hand.l";
const HAND_CUTS_LARGEST = 16;
const PROGRAM_TABLE_CUT_COUNTS = [1, 2, 4, 8, 16];
// Each cut's colour, by its number (1 = first), repeating.
const CUT_COLOURS = ["#4fa3ff", "#59d38c", "#ffd34f", "#ff8a4f", "#c77dff", "#4fe0e0", "#ff6fae", "#b8e04f"];
const PROGRAM_REGION_RGBA = [79, 163, 255, 60];
const HAND_REGION_RGBA = [255, 150, 60, 60];
// Hand-cut handles: how near (CSS px) a press must be to take one; a cut is taken by a press
// this near its sheet.
const HANDLE_REACH_PX = 12;
const CUT_REACH_PX = 10;
// Arrow-key steps, shift times 10.
const NUDGE_ANGLE_DEGREES = 0.25;
const NUDGE_DEEPEST_LINE_MM = 0.05;
const NUDGE_BEND_PER_MM = 0.0005;
const NUDGE_IN_FROM_RESTING_MM = 0.01;
// The curve is drawn red where it is this far (mm) outside what the cuts keep: resting cuts touch
// it, a rounding error beyond.
const CUT_OFF_TOLERANCE_MM = 1e-6;
const CUT_OFF_COLOUR = "#ff3b3b";
// The bend handle sits this share of the curve's half diagonal along the cut from its deepest
// point, far enough that its height k s² is seen.
const BEND_HANDLE_SHARE = 0.3;
// A drag of the bend handle nearer than this (mm, along the cut) to the deepest point is ignored:
// k = height / s² is wild there.
const BEND_HANDLE_NEAREST_MM = 1;
// A hand cut is checked to leave every curve vertex inside; beyond by more than this (mm) is a bug.
const VERTEX_BEYOND_TOLERANCE_MM = 1e-9;
// Two pieces (plan Q14): each piece's colour (its cuts, its points) and tint, piece 0 first; the
// program's line in blue and green, the hand line's in orange and pink.
const PROGRAM_PIECE_COLOURS = ["#4fa3ff", "#59d38c"];
const PROGRAM_PIECE_RGBA = [[79, 163, 255, 60], [89, 211, 140, 60]];
const HAND_PIECE_COLOURS = ["#ff963c", "#ff6fae"];
const HAND_PIECE_RGBA = [[255, 150, 60, 60], [255, 111, 174, 60]];
// The line search runs in slices of about this long (ms), so the page stays live while it runs
// (about 70-90 s per curve in node; one line takes longer than a slice, so a slice is one line).
const TWO_PIECES_SLICE_MS = 120;
// The hand line before one is stored: across the middle, upright.
const HAND_LINE_FIRST: SplitLine = { angle_degrees: 0, offset_mm: 0 };
// Curves by hand (plan Q15): at most this many, drawn in this colour; an end point dropped this
// near (CSS px) another curve's end point snaps onto it.
const HAND_CURVES_LARGEST = 16;
const HAND_CURVE_COLOUR = "#ff963c";
const HAND_CURVE_SNAP_PX = 8;
// The curves by the two rules and their breaks.
const RULE_CURVE_COLOUR = "#b98cff";
// Two curve end points (or their copies in storage) closer than this (mm) are one joined point.
const JOINED_MM = 1e-9;

type ViewChoice = "program" | "hand" | "both";
// "in_from_resting": the cut itself dragged across, only with "cuts may go into the curve".
type HandHandle = "angle" | "deepest_line" | "bend" | "in_from_resting";
type Program = { cuts: CurvedCut[]; distance_after_cuts: OuterBoundDistance[] };
type GoingInProgram = { cuts: CurvedCut[]; distance_after_cuts: KeptRegionDistance[]; milliseconds: number };
// Two pieces on one curve: the line search, run in slices while this curve is shown with the box
// ticked (`progress` the last slice's; `search` once it has ended, then kept; `milliseconds` the
// time spent in it; `slice_waiting` a slice is queued, so a second chain is never started), and
// the hand line with its program (null: too few points on a side; `hand_computing` the line has
// moved and its program is not yet computed, about half a second, after the drag ends).
type TwoPiecesState = {
  steps: Generator<TwoPiecesSearchProgress, TwoPiecesSearch | null>;
  progress: TwoPiecesSearchProgress | null;
  search: TwoPiecesSearch | null;
  search_ended: boolean;
  slice_waiting: boolean;
  milliseconds: number;
  hand_line: SplitLine;
  hand_program: TwoPiecesProgram | null;
  hand_computing: boolean;
};
// `going_in`: the program with cuts that may go in, computed the first time the box is ticked
// with this curve shown (a few seconds), then kept. `two_pieces`: made the first time "two
// pieces" is ticked with this curve shown. `program_longer`: the resting program to
// 2 HAND_CURVES_LARGEST cuts, made the first time more than 8 hand curves ask for 2N cuts.
type CurveState = { curve: Curve2d; problem: OuterBoundProblem2d; program: Program; going_in: GoingInProgram | null; two_pieces: TwoPiecesState | null; program_longer: Program | null };

const canvas = document.getElementById("bound_canvas") as HTMLCanvasElement;
const status_line = document.getElementById("bound_status") as HTMLParagraphElement;
const curve_choice = document.getElementById("curve_choice") as HTMLSelectElement;
const view_choice = document.getElementById("view_choice") as HTMLSelectElement;
const program_cut_count_slider = document.getElementById("program_cut_count") as HTMLInputElement;
const program_cut_count_shown = document.getElementById("program_cut_count_shown") as HTMLSpanElement;
const add_hand_cut_button = document.getElementById("add_hand_cut") as HTMLButtonElement;
const delete_hand_cut_button = document.getElementById("delete_hand_cut") as HTMLButtonElement;
const clear_hand_cuts_button = document.getElementById("clear_hand_cuts") as HTMLButtonElement;
const hand_bend_slider = document.getElementById("hand_bend_slider") as HTMLInputElement;
const hand_bend_number = document.getElementById("hand_bend_number") as HTMLInputElement;
const may_go_in_box = document.getElementById("may_go_in") as HTMLInputElement;
const two_pieces_box = document.getElementById("two_pieces") as HTMLInputElement;
const hand_cut_controls = document.getElementById("hand_cut_controls") as HTMLParagraphElement;
const hand_mode_label = document.getElementById("hand_mode_label") as HTMLLabelElement;
const hand_mode = document.getElementById("hand_mode") as HTMLSelectElement;
const hand_curve_controls = document.getElementById("hand_curve_controls") as HTMLParagraphElement;
const add_hand_curve_button = document.getElementById("add_hand_curve") as HTMLButtonElement;
const delete_hand_curve_button = document.getElementById("delete_hand_curve") as HTMLButtonElement;
const clear_hand_curves_button = document.getElementById("clear_hand_curves") as HTMLButtonElement;
const show_rule_curves_box = document.getElementById("show_rule_curves") as HTMLInputElement;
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
const hand_in_label = document.getElementById("hand_in_label") as HTMLLabelElement;
const hand_in_slider = document.getElementById("hand_in_slider") as HTMLInputElement;
const hand_in_number = document.getElementById("hand_in_number") as HTMLInputElement;
const program_readout = document.getElementById("program_readout") as HTMLParagraphElement;
const hand_readout = document.getElementById("hand_readout") as HTMLParagraphElement;
const hand_check = document.getElementById("hand_check") as HTMLParagraphElement;
const program_table = document.getElementById("program_table") as HTMLTableElement;

const curves: Curve2d[] = [peanut_curve()];
// Each curve's problem and program, made the first time it is shown (about 0.3 s each).
const curve_states = new Map<string, CurveState>();
let shown: CurveState | null = null;
let hand_cuts: HandCut[] = [];
let selected_hand_cut: number | null = null;
// What the arrow keys move: the handle dragged last.
let nudged_handle: HandHandle = "angle";
// Set by "add cut": the next press on the picture makes a cut.
let adding_hand_cut = false;
// `start_point` and `start_in_from_resting`: where the press was and the cut's depth then, for
// a drag of the cut itself across (in_from_resting).
type Drag = { handle: HandHandle; frozen_deepest_point: V3; frozen_normal: V3; frozen_bend_direction: V3; start_point: V3; start_in_from_resting: number };
let drag: Drag | null = null;
// The "cuts may go into the curve" box, ticked, and the going-in program of the shown curve
// computed. Until computed (a few seconds, after the box is ticked) the page stays resting. Never
// with "two pieces": that trial's cuts rest.
const may_go_in = () => may_go_in_box.checked && !two_pieces_box.checked && shown !== null && shown.going_in !== null;
// What the split line's handles are: "position" the square (the line's point nearest the middle),
// "angle" the round one on the ring (the line's normal). `frozen_point`: the square's place when
// the drag began, which a turn keeps the line through.
type LineDrag = { handle: "position" | "angle"; frozen_point: V2 };
let line_drag: LineDrag | null = null;
// Curves by hand (plan Q15), on with "by hand: curves" and never with "two pieces".
const curves_mode = () => hand_mode.value === "curves" && !two_pieces_box.checked;
let hand_curves: HandCurve[] = [];
let selected_hand_curve: number | null = null;
// Set by "add curve": the next drag on the picture makes a curve, from press to release.
let adding_hand_curve = false;
// A drag of curve points: each grabbed point is (curve, point number 0..3) and where it was at the
// press; they all move by the pointer's travel. `new_curve`: the curve being made by the drag, its
// handles kept at thirds of the straight line.
type CurveDrag = { start_point: V2; grabbed: { curve: number; point: number; from: V2 }[]; new_curve: number | null };
let curve_drag: CurveDrag | null = null;
// Curves by the two rules (plan Q18, rules as in Q19 to Q22), kept per curve name and settings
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

// ---- hand cuts in localStorage, per curve ----

const hand_cuts_storage_key = (curve: Curve2d) => `${PAGE_NAME}:hand-cuts:${curve.name}`;

function hand_cuts_loaded(curve: Curve2d): HandCut[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(hand_cuts_storage_key(curve)) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    const is_number = (value: unknown) => typeof value === "number" && Number.isFinite(value);
    return parsed
      .filter((item) => item !== null && typeof item === "object" && is_number(item.angle_degrees) && is_number(item.deepest_line_mm) && is_number(item.bend_per_mm))
      .slice(0, HAND_CUTS_LARGEST)
      // Cuts stored before the going-in trial have no depth: resting, 0.
      .map((item) => ({ angle_degrees: item.angle_degrees, deepest_line_mm: item.deepest_line_mm, bend_per_mm: item.bend_per_mm, in_from_resting_mm: is_number(item.in_from_resting_mm) ? Math.max(0, item.in_from_resting_mm) : 0 }));
  } catch {
    return [];
  }
}

function save_hand_cuts(): void {
  if (shown !== null) localStorage.setItem(hand_cuts_storage_key(shown.curve), JSON.stringify(hand_cuts));
}

// ---- the hand split line in localStorage, per curve ----

const split_line_storage_key = (curve: Curve2d) => `${PAGE_NAME}:split-line:${curve.name}`;

function split_line_loaded(curve: Curve2d): SplitLine {
  try {
    const parsed = JSON.parse(localStorage.getItem(split_line_storage_key(curve)) ?? "null");
    if (parsed !== null && typeof parsed === "object" && Number.isFinite(parsed.angle_degrees) && Number.isFinite(parsed.offset_mm)) return { angle_degrees: parsed.angle_degrees, offset_mm: parsed.offset_mm };
  } catch {
    // Not JSON: as if none were stored.
  }
  return { ...HAND_LINE_FIRST };
}

function save_split_line(state: CurveState): void {
  if (state.two_pieces !== null) localStorage.setItem(split_line_storage_key(state.curve), JSON.stringify(state.two_pieces.hand_line));
}

// ---- curves by hand in localStorage, per curve ----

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

type PictureFrame = { scale: number; centre_x: number; centre_y: number; ring_radius_mm: number };

// The curve's half diagonal, mm: the size the ring, the handles and the zoom go by.
const half_diagonal_mm = (problem: OuterBoundProblem2d) => Math.hypot(problem.half_width, problem.half_height);

function picture_frame(problem: OuterBoundProblem2d): PictureFrame {
  const width = canvas.clientWidth, height = canvas.clientHeight;
  const ring_radius_mm = 1.15 * half_diagonal_mm(problem);
  // The ring (where the direction handle runs) and a margin fit both ways.
  const scale = Math.min(width, height) / (2 * ring_radius_mm * 1.12);
  return { scale, centre_x: width / 2, centre_y: height / 2, ring_radius_mm };
}

const to_screen = (frame: PictureFrame, point: V2 | V3): V2 => ({ x: frame.centre_x + point.x * frame.scale, y: frame.centre_y - point.y * frame.scale });
const to_mm = (frame: PictureFrame, x: number, y: number): V3 => ({ x: (x - frame.centre_x) / frame.scale, y: (frame.centre_y - y) / frame.scale, z: 0 });

// ---- drawing ----

// With the box off, every hand cut rests, whatever depth it has stored.
function hand_cuts_curved(problem: OuterBoundProblem2d): CurvedCut[] {
  return hand_cuts.map((hand_cut) => hand_cut_as_curved_cut(problem, hand_cut, may_go_in()));
}

// The program shown: the going-in one once the box is ticked and it is computed.
function program_shown(state: CurveState): Program {
  return may_go_in() && state.going_in !== null ? state.going_in : state.program;
}

function is_inside_bound(problem: OuterBoundProblem2d, cuts: CurvedCut[], point: V3, tolerance: number, skipped_cut = -1): boolean {
  for (const plane of problem.side_planes) if (v3_dot(plane.normal, point) > plane.offset + tolerance) return false;
  for (let k = 0; k < cuts.length; k++) if (k !== skipped_cut && room_below_curved_cut(cuts[k], point) < -tolerance) return false;
  return true;
}

// The point of `cut` at `along` (mm along the cut from its deepest point).
function point_on_cut(cut: CurvedCut, along: number): V3 {
  const height = cut.offset + cut.bend * along * along;
  const across = cut.deepest_line + along;
  return { x: cut.bend_direction.x * across + cut.normal.x * height, y: cut.bend_direction.y * across + cut.normal.y * height, z: 0 };
}

// The bound's region as a see-through fill, half resolution (fast enough to redraw on every move).
// Each set has its own rectangle (`sides`): the curve's, or with two pieces a piece's.
type RegionSet = { sides: OuterBoundProblem2d; cuts: CurvedCut[]; rgba: number[] };
function fill_region(context: CanvasRenderingContext2D, frame: PictureFrame, region_sets: RegionSet[]): void {
  const step = 2;
  const width = Math.ceil(canvas.clientWidth / step), height = Math.ceil(canvas.clientHeight / step);
  const image = context.createImageData(width, height);
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const point = to_mm(frame, (column + 0.5) * step, (row + 0.5) * step);
      // Where both regions are, their colours mixed and a little less see-through.
      let red = 0, green = 0, blue = 0, alpha = 0, inside_count = 0;
      for (const set of region_sets) {
        if (!is_inside_bound(set.sides, set.cuts, point, 0)) continue;
        red += set.rgba[0]; green += set.rgba[1]; blue += set.rgba[2]; alpha += set.rgba[3]; inside_count++;
      }
      if (inside_count === 0) continue;
      const at = 4 * (row * width + column);
      image.data[at] = red / inside_count; image.data[at + 1] = green / inside_count; image.data[at + 2] = blue / inside_count; image.data[at + 3] = Math.min(255, alpha);
    }
  }
  // putImageData ignores the transform: draw through a small canvas, scaled up.
  const small = document.createElement("canvas");
  small.width = width; small.height = height;
  small.getContext("2d")!.putImageData(image, 0, 0);
  context.imageSmoothingEnabled = true;
  context.drawImage(small, 0, 0, width * step, height * step);
}

// With two pieces (plan Q14), a piece's border: in its piece's colour, numbered in the order
// placed, and hidden where it is inside the two together (`is_hidden`).
type BorderLook = { colour_of_cut: (k: number) => string; label_of_cut: (k: number) => string; is_hidden: (point: V3) => boolean };

// The bound's border made by each cut (its own colour, numbered) and by the rectangle's sides
// (grey): the points of each that are inside all the others. The rectangle's corners come from
// `problem.side_planes` (+x, -x, +y, -y), so a piece's rectangle is drawn where it is.
function draw_bound_border(context: CanvasRenderingContext2D, frame: PictureFrame, problem: OuterBoundProblem2d, cuts: CurvedCut[], line_width: number, dash: number[], label_prefix: string, look: Partial<BorderLook> = {}): void {
  const reach_mm = 2.5 * half_diagonal_mm(problem), step_mm = 1 / frame.scale;
  const tolerance = 1e-6;
  const is_hidden = look.is_hidden ?? (() => false);
  context.setLineDash(dash);
  cuts.forEach((cut, k) => {
    const runs: V2[][] = [];
    let run: V2[] = [];
    for (let along = -reach_mm; along <= reach_mm; along += step_mm) {
      const point = point_on_cut(cut, along);
      if (is_inside_bound(problem, cuts, point, tolerance, k) && !is_hidden(point)) run.push(to_screen(frame, point));
      else if (run.length > 0) { runs.push(run); run = []; }
    }
    if (run.length > 0) runs.push(run);
    context.strokeStyle = look.colour_of_cut?.(k) ?? CUT_COLOURS[k % CUT_COLOURS.length];
    context.lineWidth = line_width;
    for (const each of runs) {
      context.beginPath();
      each.forEach((point, i) => (i === 0 ? context.moveTo(point.x, point.y) : context.lineTo(point.x, point.y)));
      context.stroke();
    }
    const longest = runs.reduce<V2[]>((best, each) => (each.length > best.length ? each : best), []);
    if (longest.length === 0) return;
    // The number just outside the middle of the cut's longest visible run.
    const middle = longest[Math.floor(longest.length / 2)];
    context.fillStyle = context.strokeStyle;
    context.font = "12px sans-serif";
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(`${label_prefix}${look.label_of_cut?.(k) ?? k + 1}`, middle.x + cut.normal.x * 11, middle.y - cut.normal.y * 11);
  });
  const [right, left, top, bottom] = problem.side_planes.map((plane) => plane.offset);
  const corners: V3[] = [{ x: -left, y: -bottom, z: 0 }, { x: right, y: -bottom, z: 0 }, { x: right, y: top, z: 0 }, { x: -left, y: top, z: 0 }];
  context.strokeStyle = "rgba(200, 200, 200, 0.8)";
  context.lineWidth = line_width;
  corners.forEach((from, k) => {
    const to = corners[(k + 1) % 4];
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    let run: V2[] = [];
    const flush = () => {
      if (run.length > 1) { context.beginPath(); run.forEach((point, i) => (i === 0 ? context.moveTo(point.x, point.y) : context.lineTo(point.x, point.y))); context.stroke(); }
      run = [];
    };
    for (let along = 0; along <= length; along += step_mm) {
      const point = { x: from.x + ((to.x - from.x) * along) / length, y: from.y + ((to.y - from.y) * along) / length, z: 0 };
      if (cuts.every((cut) => room_below_curved_cut(cut, point) >= -tolerance) && !is_hidden(point)) run.push(to_screen(frame, point));
      else flush();
    }
    flush();
  });
  context.setLineDash([]);
}

// The worst measured point (red) and a line to its nearest point of the bound, in `colour`.
function draw_worst_point(context: CanvasRenderingContext2D, frame: PictureFrame, distance: OuterBoundDistance, colour: string): void {
  // Nothing kept (a cut gone in past the far side): no nearest point to draw to.
  if (!Number.isFinite(distance.largest)) return;
  const from = to_screen(frame, distance.furthest_point), to = to_screen(frame, distance.nearest_bound_point);
  context.strokeStyle = colour;
  context.lineWidth = 2;
  context.beginPath(); context.moveTo(from.x, from.y); context.lineTo(to.x, to.y); context.stroke();
  context.fillStyle = "#ff4f4f";
  context.beginPath(); context.arc(from.x, from.y, 4, 0, 2 * Math.PI); context.fill();
}

type HandHandlePlaces = { angle: V2; deepest_line: V2; bend: V2 };

// Where the selected hand cut's three handles are drawn, screen px.
function hand_handle_places(frame: PictureFrame, problem: OuterBoundProblem2d, cut: CurvedCut): HandHandlePlaces {
  return {
    angle: to_screen(frame, { x: cut.normal.x * frame.ring_radius_mm, y: cut.normal.y * frame.ring_radius_mm }),
    deepest_line: to_screen(frame, point_on_cut(cut, 0)),
    bend: to_screen(frame, point_on_cut(cut, BEND_HANDLE_SHARE * half_diagonal_mm(problem))),
  };
}

function draw_hand_handles(context: CanvasRenderingContext2D, frame: PictureFrame, problem: OuterBoundProblem2d, cut: CurvedCut): void {
  // The ring the direction handle runs on, and the line from the middle to it.
  context.strokeStyle = "rgba(255, 255, 255, 0.18)";
  context.lineWidth = 1;
  context.beginPath(); context.arc(frame.centre_x, frame.centre_y, frame.ring_radius_mm * frame.scale, 0, 2 * Math.PI); context.stroke();
  const places = hand_handle_places(frame, problem, cut);
  context.setLineDash([3, 4]);
  context.beginPath(); context.moveTo(frame.centre_x, frame.centre_y); context.lineTo(places.angle.x, places.angle.y); context.stroke();
  context.setLineDash([]);
  // The selected cut's whole sheet, faint, so where it goes outside the bound is seen too.
  const reach_mm = 2.5 * half_diagonal_mm(problem);
  context.strokeStyle = "rgba(255, 255, 255, 0.35)";
  context.beginPath();
  for (let along = -reach_mm, first = true; along <= reach_mm; along += 2 / frame.scale, first = false) {
    const point = to_screen(frame, point_on_cut(cut, along));
    if (first) context.moveTo(point.x, point.y); else context.lineTo(point.x, point.y);
  }
  context.stroke();
  context.fillStyle = "#ffffff";
  context.strokeStyle = "#000000";
  context.lineWidth = 1.5;
  context.beginPath(); context.arc(places.angle.x, places.angle.y, 7, 0, 2 * Math.PI); context.fill(); context.stroke();
  context.beginPath(); context.rect(places.deepest_line.x - 6, places.deepest_line.y - 6, 12, 12); context.fill(); context.stroke();
  context.beginPath();
  context.moveTo(places.bend.x, places.bend.y - 8); context.lineTo(places.bend.x + 8, places.bend.y); context.lineTo(places.bend.x, places.bend.y + 8); context.lineTo(places.bend.x - 8, places.bend.y);
  context.closePath(); context.fill(); context.stroke();
}

// With cuts that may go in, also how many measured points are cut off and the deepest of them.
function distance_text(distance: OuterBoundDistance | KeptRegionDistance): string {
  if (!Number.isFinite(distance.mean)) return "nothing is kept";
  const text = `mean ${distance.mean.toFixed(3)} / largest ${distance.largest.toFixed(3)} mm`;
  if (!may_go_in() || !("outside_count" in distance)) return text;
  return `${text}, ${distance.outside_count} points cut off, deepest ${distance.deepest_outside.toFixed(3)} mm`;
}

// The curve red where it is outside what `cuts` keep: an edge is red if its middle is.
function draw_cut_off_curve(context: CanvasRenderingContext2D, frame: PictureFrame, problem: OuterBoundProblem2d, cuts: CurvedCut[]): void {
  const vertices = problem.curve.vertices;
  context.strokeStyle = CUT_OFF_COLOUR;
  context.lineWidth = 3;
  context.beginPath();
  vertices.forEach((vertex, k) => {
    const next = vertices[(k + 1) % vertices.length];
    const middle = { x: (vertex.x + next.x) / 2, y: (vertex.y + next.y) / 2, z: 0 };
    if (is_inside_bound(problem, cuts, middle, CUT_OFF_TOLERANCE_MM)) return;
    const from = to_screen(frame, vertex), to = to_screen(frame, next);
    context.moveTo(from.x, from.y);
    context.lineTo(to.x, to.y);
  });
  context.stroke();
}

// The curve, dark with a light edge so it reads on both fills.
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

// ---- two pieces (plan Q14) ----

// The program's two pieces shown: the search's line once it has ended, else the best so far (to
// TWO_PIECES_CHOSEN_AT_CUTS cuts only); null before any line has worked.
const two_pieces_program_shown = (two: TwoPiecesState): TwoPiecesProgram | null => two.search?.program ?? two.progress?.best_so_far ?? null;

// The cut count asked for, but no more than `program` has (the best so far has 4).
const two_pieces_count = (program: TwoPiecesProgram) => Math.min(Number(program_cut_count_slider.value), program.piece_of_cut.length);

const split_line_text = (line: SplitLine) => `${(((line.angle_degrees % 360) + 360) % 360).toFixed(1)}° / ${line.offset_mm.toFixed(2)} mm`;

function two_pieces_distance_text(distance: KeptRegionDistance): string {
  if (!Number.isFinite(distance.mean)) return "nothing is kept";
  return `mean ${distance.mean.toFixed(3)} / largest ${distance.largest.toFixed(3)} mm, ${distance.outside_count} points outside`;
}

// Where the hand line's handles are, screen px: the square at the line's point nearest the middle,
// the round one on the ring along the line's normal.
function split_line_handle_places(frame: PictureFrame, line: SplitLine): { position: V2; angle: V2 } {
  const normal = split_line_normal(line);
  return {
    position: to_screen(frame, { x: normal.x * line.offset_mm, y: normal.y * line.offset_mm }),
    angle: to_screen(frame, { x: normal.x * frame.ring_radius_mm, y: normal.y * frame.ring_radius_mm }),
  };
}

// The split line, thin and dashed, across the whole ring.
function draw_split_line(context: CanvasRenderingContext2D, frame: PictureFrame, line: SplitLine, colour: string): void {
  const normal = split_line_normal(line), reach = 2 * frame.ring_radius_mm;
  const base = { x: normal.x * line.offset_mm, y: normal.y * line.offset_mm };
  const from = to_screen(frame, { x: base.x + normal.y * reach, y: base.y - normal.x * reach });
  const to = to_screen(frame, { x: base.x - normal.y * reach, y: base.y + normal.x * reach });
  context.strokeStyle = colour;
  context.lineWidth = 1;
  context.setLineDash([6, 5]);
  context.beginPath(); context.moveTo(from.x, from.y); context.lineTo(to.x, to.y); context.stroke();
  context.setLineDash([]);
}

function draw_split_line_handles(context: CanvasRenderingContext2D, frame: PictureFrame, line: SplitLine): void {
  context.strokeStyle = "rgba(255, 255, 255, 0.18)";
  context.lineWidth = 1;
  context.beginPath(); context.arc(frame.centre_x, frame.centre_y, frame.ring_radius_mm * frame.scale, 0, 2 * Math.PI); context.stroke();
  const places = split_line_handle_places(frame, line);
  context.fillStyle = "#ffffff";
  context.strokeStyle = "#000000";
  context.lineWidth = 1.5;
  context.beginPath(); context.arc(places.angle.x, places.angle.y, 7, 0, 2 * Math.PI); context.fill(); context.stroke();
  context.beginPath(); context.rect(places.position.x - 6, places.position.y - 6, 12, 12); context.fill(); context.stroke();
}

// One line's two pieces after `count` cuts: each piece's rectangle faintly, then the union's border
// (each piece's border where it is not inside the union), its cuts in the piece's colour and
// numbered in the order placed (`label_prefix` before the number).
function draw_two_pieces_border(context: CanvasRenderingContext2D, frame: PictureFrame, program: TwoPiecesProgram, count: number, colours: string[], dash: number[], label_prefix: string): void {
  const cuts = two_pieces_cuts_after(program, count);
  context.strokeStyle = "rgba(200, 200, 200, 0.25)";
  context.lineWidth = 1;
  context.setLineDash([2, 3]);
  for (const piece of program.pieces) {
    const [right, left, top, bottom] = piece.side_planes.map((plane) => plane.offset);
    const corner = to_screen(frame, { x: -left, y: top }), far_corner = to_screen(frame, { x: right, y: -bottom });
    context.strokeRect(corner.x, corner.y, far_corner.x - corner.x, far_corner.y - corner.y);
  }
  context.setLineDash([]);
  program.pieces.forEach((piece, i) => {
    // The k-th cut of piece i was placed (k+1)-th among piece i's in piece_of_cut.
    const placed_at = program.piece_of_cut.map((each, m) => (each === i ? m : -1)).filter((m) => m >= 0);
    draw_bound_border(context, frame, piece, cuts[i], 2, dash, label_prefix, {
      colour_of_cut: () => colours[i],
      label_of_cut: (k) => String(placed_at[k] + 1),
      is_hidden: (point) => is_inside_union(program.pieces, cuts, i, point.x, point.y),
    });
  });
}

// The page with "two pieces" ticked: the program's line (blue and green) and the hand line (orange
// and pink), each as the view choice says; no going-in, no hand cuts.
function draw_two_pieces(context: CanvasRenderingContext2D, state: CurveState, two: TwoPiecesState): void {
  const { problem } = state;
  const frame = picture_frame(problem);
  const view = view_choice.value as ViewChoice;
  const shows_program = view !== "hand", shows_hand = view !== "program";
  const program = two_pieces_program_shown(two);
  // While the hand line is dragged or computing, only the line: its old pieces would mislead.
  const hand_program = two.hand_computing ? null : two.hand_program;

  const region_sets: RegionSet[] = [];
  if (shows_program && program !== null) {
    const cuts = two_pieces_cuts_after(program, two_pieces_count(program));
    program.pieces.forEach((piece, i) => region_sets.push({ sides: piece, cuts: cuts[i], rgba: PROGRAM_PIECE_RGBA[i] }));
  }
  if (shows_hand && hand_program !== null) {
    const cuts = two_pieces_cuts_after(hand_program, two_pieces_count(hand_program));
    hand_program.pieces.forEach((piece, i) => region_sets.push({ sides: piece, cuts: cuts[i], rgba: HAND_PIECE_RGBA[i] }));
  }
  fill_region(context, frame, region_sets);
  if (shows_program && program !== null) draw_two_pieces_border(context, frame, program, two_pieces_count(program), PROGRAM_PIECE_COLOURS, view === "both" ? [6, 4] : [], "");
  if (shows_hand && hand_program !== null) draw_two_pieces_border(context, frame, hand_program, two_pieces_count(hand_program), HAND_PIECE_COLOURS, [], view === "both" ? "h" : "");
  draw_curve(context, frame, problem);
  if (shows_program && program !== null) draw_split_line(context, frame, program.line, "rgba(120, 190, 255, 0.9)");
  if (shows_hand) draw_split_line(context, frame, two.hand_line, "rgba(255, 170, 90, 0.9)");

  // The measured points in their piece's colour: by the program's line, or the hand line's when
  // only that is shown.
  const points_line = shows_program && program !== null ? program.line : shows_hand ? two.hand_line : null;
  const point_colours = shows_program && program !== null ? PROGRAM_PIECE_COLOURS : HAND_PIECE_COLOURS;
  for (const point of problem.measured_points) {
    const at = to_screen(frame, point);
    context.fillStyle = points_line === null ? "rgba(160, 160, 160, 0.9)" : point_colours[piece_of_point(points_line, point)];
    context.fillRect(at.x - 1.5, at.y - 1.5, 3, 3);
  }
  if (shows_program && program !== null) draw_worst_point(context, frame, program.distance_after_cuts[two_pieces_count(program)], PROGRAM_PIECE_COLOURS[0]);
  if (shows_hand && hand_program !== null) draw_worst_point(context, frame, hand_program.distance_after_cuts[two_pieces_count(hand_program)], HAND_PIECE_COLOURS[0]);
  if (shows_hand) draw_split_line_handles(context, frame, two.hand_line);

  // The readouts: the program's line, and the hand line against it at the same count.
  const asked = Number(program_cut_count_slider.value);
  const searching = two.search_ended ? "" : ` (searching, best so far, to ${TWO_PIECES_CHOSEN_AT_CUTS} cuts until the search ends)`;
  if (program === null) program_readout.textContent = two.search_ended ? "program's line: no line leaves enough points on both sides" : "program's line: searching ...";
  else program_readout.textContent = `program's line ${split_line_text(program.line)}, ${two_pieces_count(program)} cuts: ${two_pieces_distance_text(program.distance_after_cuts[two_pieces_count(program)])}${searching}`;
  // At the program's own count, said, since it is 4 while the search runs.
  const program_text = program === null ? "not yet" : `${two_pieces_count(program)} cuts: ${two_pieces_distance_text(program.distance_after_cuts[Math.min(asked, program.piece_of_cut.length)])}`;
  if (two.hand_computing) hand_readout.textContent = `your line ${split_line_text(two.hand_line)}: computing ...`;
  else if (hand_program === null) hand_readout.textContent = `your line ${split_line_text(two.hand_line)}: fewer than ${TWO_PIECES_FEWEST_POINTS} measured points on a side, not tried`;
  else hand_readout.textContent = `your line ${split_line_text(two.hand_line)}, ${two_pieces_count(hand_program)} cuts: ${two_pieces_distance_text(hand_program.distance_after_cuts[two_pieces_count(hand_program)])}   against   program's line: ${program_text}`;
  hand_check.textContent = "";
  hand_check.classList.remove("is_error");
}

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
  // Shown again by the curves mode's drawing only.
  rules_readout.hidden = true;
  if (shown === null) return;
  if (two_pieces_box.checked && shown.two_pieces !== null) {
    draw_two_pieces(context, shown, shown.two_pieces);
    return;
  }
  const { problem } = shown;
  const program = program_shown(shown);
  const frame = picture_frame(problem);
  const view = view_choice.value as ViewChoice;
  const program_count = Number(program_cut_count_slider.value);
  const program_cuts = program.cuts.slice(0, program_count);
  const hand_curved = hand_cuts_curved(problem);
  const shows_program = view !== "hand", shows_hand = view !== "program";
  canvas.classList.toggle("is_adding", adding_hand_cut || adding_hand_curve);
  if (curves_mode()) {
    draw_with_hand_curves(context, shown, program, frame, view, program_count);
    return;
  }

  const region_sets: RegionSet[] = [];
  if (shows_program) region_sets.push({ sides: problem, cuts: program_cuts, rgba: PROGRAM_REGION_RGBA });
  if (shows_hand) region_sets.push({ sides: problem, cuts: hand_curved, rgba: HAND_REGION_RGBA });
  fill_region(context, frame, region_sets);
  // With both, the program's border dashed and the hand cuts numbered h1, h2, ... so the two can
  // be told apart.
  if (shows_program) draw_bound_border(context, frame, problem, program_cuts, 2, view === "both" ? [6, 4] : [], "");
  if (shows_hand) draw_bound_border(context, frame, problem, hand_curved, 2, [], view === "both" ? "h" : "");

  draw_curve(context, frame, problem);
  // Where cuts gone in have cut the curve off: red, against the cuts shown (both sets with both).
  if (may_go_in()) {
    if (shows_program) draw_cut_off_curve(context, frame, problem, program_cuts);
    if (shows_hand) draw_cut_off_curve(context, frame, problem, hand_curved);
  }
  // The measured points.
  context.fillStyle = "rgba(160, 160, 160, 0.9)";
  for (const point of problem.measured_points) { const at = to_screen(frame, point); context.fillRect(at.x - 1.5, at.y - 1.5, 3, 3); }

  const program_distance = program.distance_after_cuts[program_count];
  // The score on both sides (distance_to_kept_region_2d): on resting cuts it is the old one.
  const hand_distance = distance_to_kept_region_2d(problem, hand_curved);
  if (shows_program) draw_worst_point(context, frame, program_distance, "#4fa3ff");
  if (shows_hand) draw_worst_point(context, frame, hand_distance, "#ff963c");
  if (shows_hand && selected_hand_cut !== null) draw_hand_handles(context, frame, problem, hand_curved[selected_hand_cut]);

  const program_name = may_go_in() ? "program (may go in)" : "program";
  program_readout.textContent = `${program_name}, ${program_count} cuts: ${distance_text(program_distance)}`;
  const hand_count = hand_cuts.length;
  hand_readout.textContent =
    `by hand, ${hand_count} cuts: ${distance_text(hand_distance)}   against   ${program_name}, ${hand_count} cuts: ${distance_text(program.distance_after_cuts[Math.min(hand_count, CUTS_COMPUTED)])}`;
  // The check that a hand cut rests on the curve and never slices it (going in, it may).
  const beyond = hand_curved.length > 0 && !may_go_in() ? largest_vertex_beyond_cuts(problem, hand_curved) : -Infinity;
  hand_check.textContent = beyond > VERTEX_BEYOND_TOLERANCE_MM ? `a curve vertex is ${beyond.toExponential(2)} mm beyond a hand cut (a bug)` : "";
  hand_check.classList.toggle("is_error", beyond > VERTEX_BEYOND_TOLERANCE_MM);
  if (beyond > VERTEX_BEYOND_TOLERANCE_MM) console.error(`${PAGE_NAME}: ${hand_check.textContent}`);

  const has_selected = selected_hand_cut !== null;
  delete_hand_cut_button.disabled = !has_selected;
  add_hand_cut_button.disabled = hand_cuts.length >= HAND_CUTS_LARGEST;
  clear_hand_cuts_button.disabled = hand_cuts.length === 0;
  hand_bend_slider.disabled = !has_selected;
  hand_bend_number.disabled = !has_selected;
  hand_in_label.hidden = !may_go_in();
  hand_in_slider.disabled = !has_selected;
  hand_in_number.disabled = !has_selected;
}

// The program's score after `count` cuts, and its name. Counts past CUTS_COMPUTED (2N cuts for more
// than 8 hand curves) come from the resting program to 2 HAND_CURVES_LARGEST cuts, made here the
// first time it is asked for (about as long as the first program), even with going-in ticked.
function program_distance_at(state: CurveState, program: Program, count: number): { distance: OuterBoundDistance; name: string } {
  const program_name = may_go_in() ? "program (may go in)" : "program";
  if (count <= CUTS_COMPUTED) return { distance: program.distance_after_cuts[count], name: program_name };
  if (state.program_longer === null) {
    const started = performance.now();
    state.program_longer = program_cuts_2d(state.problem, 2 * HAND_CURVES_LARGEST);
    console.log(`${PAGE_NAME}: ${state.curve.label}: the resting program to ${2 * HAND_CURVES_LARGEST} cuts in ${(performance.now() - started).toFixed(0)} ms`);
  }
  return { distance: state.program_longer.distance_after_cuts[Math.min(count, 2 * HAND_CURVES_LARGEST)], name: may_go_in() ? "program (resting)" : "program" };
}

// Where hand curve `curve`'s points are on the screen.
const hand_curve_screen_points = (frame: PictureFrame, curve: HandCurve) => curve.points.map((point) => to_screen(frame, point));

// Curves mode: no hand cuts; the hand curves are the border by hand, over the bone curve.
function draw_with_hand_curves(context: CanvasRenderingContext2D, state: CurveState, program: Program, frame: PictureFrame, view: ViewChoice, program_count: number): void {
  const { problem } = state;
  const shows_program = view !== "hand", shows_hand = view !== "program";
  const program_cuts = program.cuts.slice(0, program_count);
  if (shows_program) {
    fill_region(context, frame, [{ sides: problem, cuts: program_cuts, rgba: PROGRAM_REGION_RGBA }]);
    // With both, the program's border dashed, as with hand cuts.
    draw_bound_border(context, frame, problem, program_cuts, 2, view === "both" ? [6, 4] : [], "");
  }
  draw_curve(context, frame, problem);
  if (may_go_in() && shows_program) draw_cut_off_curve(context, frame, problem, program_cuts);
  context.fillStyle = "rgba(160, 160, 160, 0.9)";
  for (const point of problem.measured_points) { const at = to_screen(frame, point); context.fillRect(at.x - 1.5, at.y - 1.5, 3, 3); }

  const program_distance = program.distance_after_cuts[program_count];
  const hand_distance = distance_to_hand_curves_2d(problem, hand_curves);
  if (shows_program) draw_worst_point(context, frame, program_distance, "#4fa3ff");
  // The curves by the two rules, under the hand curves: an S dashed; breaks square (corner), round
  // (S split), a triangle (distance split), a cross for a fallback end (not a rule).
  const rules = show_rule_curves_box.checked ? rule_curves_of(state, rule_settings_chosen()) : null;
  if (rules !== null) {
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
  }
  if (shows_hand) {
    // The curves, then each end point as a small square; the selected curve's handles round, with
    // thin lines to their end points.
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
  }

  const program_name = may_go_in() ? "program (may go in)" : "program";
  program_readout.textContent = `${program_name}, ${program_count} cuts: ${distance_text(program_distance)}`;
  // A cubic in a chain of joined curves adds 3 points, 6 numbers (its first end point is the last
  // curve's); a cut carries 3 or 4. So N curves against N cuts and, the nearer comparison, 2N.
  const count = hand_curves.length;
  if (count === 0) {
    hand_readout.textContent = "by hand, 0 curves: press \"add curve\", then drag on the picture";
  } else {
    const same = program_distance_at(state, program, count), twice = program_distance_at(state, program, 2 * count);
    hand_readout.textContent =
      `by hand, ${count} curves (${6 * count} numbers): ${distance_text(hand_distance)}   against   ${same.name}, ${count} cuts: ${distance_text(same.distance)}   and   ${twice.name}, ${2 * count} cuts: ${distance_text(twice.distance)}`;
  }
  rules_readout.hidden = rules === null;
  if (rules !== null) {
    const rules_distance = distance_to_hand_curves_2d(problem, rules.curves);
    const count_of = (rule: string) => rules.breaks.filter((each) => each.rule === rule).length;
    const fallbacks = count_of("fallback"), s_count = rules.is_s.filter((is_s) => is_s).length;
    rules_readout.textContent =
      `by rules, ${rules.curves.length} curves (${6 * rules.curves.length} numbers): ${distance_text(rules_distance)} (${count_of("corner")} corners, ${count_of("S split")} S splits, ${count_of("distance split")} distance splits` +
      (fallbacks > 0 ? `, ${fallbacks} fallback ends` : "") + (s_count > 0 ? `; ${s_count} S, dashed` : "") + ")" +
      rule_joins_against_yours(rules, hand_curves);
  }
  hand_check.textContent = "";
  hand_check.classList.remove("is_error");
  delete_hand_curve_button.disabled = selected_hand_curve === null;
  add_hand_curve_button.disabled = hand_curves.length >= HAND_CURVES_LARGEST;
  clear_hand_curves_button.disabled = hand_curves.length === 0;
}

// The selected cut's bend and depth in their controls.
function show_bend_of_selected(): void {
  if (selected_hand_cut === null) return;
  const { bend_per_mm, in_from_resting_mm } = hand_cuts[selected_hand_cut];
  hand_bend_slider.value = String(bend_per_mm);
  if (document.activeElement !== hand_bend_number) hand_bend_number.value = bend_per_mm.toFixed(4);
  hand_in_slider.value = String(in_from_resting_mm ?? 0);
  if (document.activeElement !== hand_in_number) hand_in_number.value = (in_from_resting_mm ?? 0).toFixed(3);
}

// ---- curves ----

function show_curve(curve: Curve2d): void {
  let state = curve_states.get(curve.name);
  if (state === undefined) {
    const started = performance.now();
    const problem = outer_bound_problem_2d(curve);
    const program = program_cuts_2d(problem);
    state = { curve, problem, program, going_in: null, two_pieces: null, program_longer: null };
    curve_states.set(curve.name, state);
    console.log(
      `${PAGE_NAME}: ${curve.label}: ${problem.candidates.offsets.length} bent and ${problem.candidates.flat_offsets.length} flat candidates, ${CUTS_COMPUTED} cuts in ${(performance.now() - started).toFixed(0)} ms; mean / largest mm: ` +
        [0, ...PROGRAM_TABLE_CUT_COUNTS].map((count) => `${count}: ${program.distance_after_cuts[count].mean.toFixed(3)}/${program.distance_after_cuts[count].largest.toFixed(3)}`).join(", "),
    );
    // Dev checks: the page's score of the program's cuts is the greedy's own, and the curve is
    // inside every program cut.
    let score_difference = 0;
    for (let count = 0; count <= CUTS_COMPUTED; count++) {
      const distance = distance_to_bound_2d(problem, program.cuts.slice(0, count));
      score_difference = Math.max(score_difference, Math.abs(distance.mean - program.distance_after_cuts[count].mean), Math.abs(distance.largest - program.distance_after_cuts[count].largest));
    }
    const beyond = largest_vertex_beyond_cuts(problem, program.cuts);
    if (score_difference > 1e-9) console.error(`${PAGE_NAME}: ${curve.label}: the page's score differs from the search's by ${score_difference.toExponential(2)} mm`);
    if (beyond > VERTEX_BEYOND_TOLERANCE_MM) console.error(`${PAGE_NAME}: ${curve.label}: a curve vertex is ${beyond.toExponential(2)} mm beyond a program cut`);
  }
  shown = state;
  // A drag in progress belongs to the curve shown before.
  line_drag = null;
  hand_cuts = hand_cuts_loaded(curve);
  selected_hand_cut = null;
  adding_hand_cut = false;
  hand_curves = hand_curves_loaded(curve);
  selected_hand_curve = null;
  adding_hand_curve = false;
  curve_drag = null;
  set_status(curve_status(state));
  if (two_pieces_box.checked) start_two_pieces(state);
  else if (may_go_in_box.checked && state.going_in === null) compute_going_in(state);
  fill_program_table(state);
  draw();
}

function curve_status(state: CurveState): string {
  const { curve, problem, going_in, two_pieces } = state;
  const going_in_text = going_in === null ? "" : `; the going-in search took ${(going_in.milliseconds / 1000).toFixed(1)} s`;
  let two_pieces_text = "";
  if (two_pieces !== null) {
    const seconds = (two_pieces.milliseconds / 1000).toFixed(1);
    const progress = two_pieces.progress;
    if (two_pieces.search_ended) two_pieces_text = `; the two-pieces search took ${seconds} s over ${two_pieces.search?.lines_tried ?? 0} lines`;
    else if (progress !== null) two_pieces_text = `; two pieces: ${progress.stage}, ${progress.done} of ${progress.total}, ${seconds} s so far${two_pieces_box.checked ? "" : " (paused while two pieces is off)"}`;
  }
  return `${curve.label}: ${(2 * problem.half_width).toFixed(1)} x ${(2 * problem.half_height).toFixed(1)} mm, ${problem.vertices.length} vertices, ${problem.measured_points.length} measured points${going_in_text}${two_pieces_text}`;
}

// Two pieces on `state`'s curve: made the first time, then the search's slices go on (if not
// ended) and the hand line's program is computed (if not yet).
function start_two_pieces(state: CurveState): void {
  if (state.two_pieces === null) {
    state.two_pieces = {
      steps: two_pieces_search_steps(state.problem),
      progress: null,
      search: null,
      search_ended: false,
      slice_waiting: false,
      milliseconds: 0,
      hand_line: split_line_loaded(state.curve),
      hand_program: null,
      hand_computing: true,
    };
  }
  const two = state.two_pieces;
  if (two.hand_computing) compute_hand_line_program(state);
  if (!two.search_ended && !two.slice_waiting) {
    two.slice_waiting = true;
    window.setTimeout(() => run_two_pieces_slice(state), 30);
  }
}

// One slice of the line search, about TWO_PIECES_SLICE_MS, then the page is redrawn and the next
// slice queued. Runs only while this curve is shown with "two pieces" ticked; else it stops, and
// start_two_pieces picks it up again.
function run_two_pieces_slice(state: CurveState): void {
  const two = state.two_pieces;
  if (two === null) return;
  two.slice_waiting = false;
  if (two.search_ended || shown !== state || !two_pieces_box.checked) return;
  const started = performance.now();
  while (performance.now() - started < TWO_PIECES_SLICE_MS) {
    const next = two.steps.next();
    if (next.done) {
      two.search = next.value;
      two.search_ended = true;
      break;
    }
    two.progress = next.value;
  }
  two.milliseconds += performance.now() - started;
  if (two.search_ended) {
    const search = two.search;
    console.log(
      `${PAGE_NAME}: ${state.curve.label}: two-pieces search ${two.milliseconds.toFixed(0)} ms over ${search?.lines_tried ?? 0} lines; ` +
        (search === null
          ? "no line leaves enough points on both sides"
          : `line ${split_line_text(search.program.line)}; finalists mean at ${TWO_PIECES_CHOSEN_AT_CUTS}/8/16 cuts: ` +
            search.finalists.map((each) => `${split_line_text(each.line)}: ${[TWO_PIECES_CHOSEN_AT_CUTS, 8, 16].map((count) => each.distance_after_cuts[count].mean.toFixed(3)).join("/")}`).join(", ")),
    );
  }
  set_status(curve_status(state));
  fill_program_table(state);
  draw();
  if (!two.search_ended) {
    two.slice_waiting = true;
    window.setTimeout(() => run_two_pieces_slice(state), 0);
  }
}

// The hand line's program, about half a second: the "computing" note is painted first.
function compute_hand_line_program(state: CurveState): void {
  window.setTimeout(() => {
    const two = state.two_pieces;
    if (two === null || !two.hand_computing) return;
    two.hand_program = two_pieces_program(state.problem, two.hand_line);
    two.hand_computing = false;
    if (shown === state) draw();
  }, 30);
}

// The program table: resting, and may go in once computed, with the points cut off; with two
// pieces, the two-pieces rows (the best so far to 4 cuts while the search runs).
function fill_program_table(state: CurveState): void {
  const { program, going_in, two_pieces } = state;
  const row = (name: string, value: (count: number) => string) => `<tr><td>${name}</td>${PROGRAM_TABLE_CUT_COUNTS.map((count) => `<td>${value(count)}</td>`).join("")}</tr>`;
  let two_pieces_rows = "";
  if (two_pieces !== null) {
    const shown_program = two_pieces_program_shown(two_pieces);
    const value = (count: number, text: (distance: KeptRegionDistance) => string) =>
      shown_program !== null && count < shown_program.distance_after_cuts.length ? text(shown_program.distance_after_cuts[count]) : two_pieces.search_ended ? "-" : "searching";
    two_pieces_rows =
      row("two pieces: mean mm", (count) => value(count, (distance) => distance.mean.toFixed(3))) +
      row("two pieces: largest mm", (count) => value(count, (distance) => distance.largest.toFixed(3))) +
      row("two pieces: points outside", (count) => value(count, (distance) => String(distance.outside_count)));
  }
  program_table.innerHTML =
    `<tr><th>program cuts</th>${PROGRAM_TABLE_CUT_COUNTS.map((count) => `<th>${count}</th>`).join("")}</tr>` +
    row("resting: mean mm", (count) => program.distance_after_cuts[count].mean.toFixed(3)) +
    row("resting: largest mm", (count) => program.distance_after_cuts[count].largest.toFixed(3)) +
    (going_in === null
      ? `<tr><td>may go in</td><td colspan="${PROGRAM_TABLE_CUT_COUNTS.length}">tick "cuts may go into the curve" to compute</td></tr>`
      : row("may go in: mean mm", (count) => going_in.distance_after_cuts[count].mean.toFixed(3)) +
        row("may go in: largest mm", (count) => going_in.distance_after_cuts[count].largest.toFixed(3)) +
        row("may go in: points cut off", (count) => String(going_in.distance_after_cuts[count].outside_count)) +
        row("may go in: deepest cut off mm", (count) => going_in.distance_after_cuts[count].deepest_outside.toFixed(3))) +
    two_pieces_rows;
}

// The going-in program of `state`'s curve, a few seconds: the note is painted first, then the
// search runs on the next turn of the event loop (it blocks the page while it runs).
function compute_going_in(state: CurveState): void {
  set_status(`${curve_status(state)}; computing the going-in search (a few seconds) ...`);
  window.setTimeout(() => {
    if (state.going_in === null) {
      const started = performance.now();
      const going_in = program_cuts_going_in_2d(state.problem);
      state.going_in = { ...going_in, milliseconds: performance.now() - started };
      console.log(
        `${PAGE_NAME}: ${state.curve.label}: going-in search ${state.going_in.milliseconds.toFixed(0)} ms; mean / largest mm (cut off, deepest): ` +
          PROGRAM_TABLE_CUT_COUNTS.map((count) => {
            const distance = going_in.distance_after_cuts[count];
            return `${count}: ${distance.mean.toFixed(3)}/${distance.largest.toFixed(3)} (${distance.outside_count}, ${distance.deepest_outside.toFixed(3)})`;
          }).join(", "),
      );
    }
    if (shown !== state) return;
    set_status(curve_status(state));
    fill_program_table(state);
    show_bend_of_selected();
    draw();
  }, 30);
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

const angle_degrees_of = (point: V3) => (Math.atan2(point.y, point.x) * 180) / Math.PI;

function move_handle(handle: HandHandle, point: V3, frozen: Drag): void {
  if (selected_hand_cut === null) return;
  const hand_cut = hand_cuts[selected_hand_cut];
  if (handle === "angle") {
    if (Math.hypot(point.x, point.y) > 1e-6) hand_cut.angle_degrees = angle_degrees_of(point);
  } else if (handle === "deepest_line") {
    const angle = (hand_cut.angle_degrees * Math.PI) / 180;
    hand_cut.deepest_line_mm = -Math.sin(angle) * point.x + Math.cos(angle) * point.y;
  } else if (handle === "in_from_resting") {
    // How far the pointer moved against the normal since the press: in, deeper; not past resting.
    const moved_in = -(frozen.frozen_normal.x * (point.x - frozen.start_point.x) + frozen.frozen_normal.y * (point.y - frozen.start_point.y));
    hand_cut.in_from_resting_mm = Math.max(0, frozen.start_in_from_resting + moved_in);
    show_bend_of_selected();
  } else {
    // Against the deepest point as it was when the drag began: the offset rests again as the bend
    // changes, which moves the deepest point, and following it would feed back into the bend.
    const offset_from_deepest = { x: point.x - frozen.frozen_deepest_point.x, y: point.y - frozen.frozen_deepest_point.y, z: 0 };
    const along = v3_dot(frozen.frozen_bend_direction, offset_from_deepest);
    if (Math.abs(along) < BEND_HANDLE_NEAREST_MM) return;
    const bend = v3_dot(frozen.frozen_normal, offset_from_deepest) / (along * along);
    hand_cut.bend_per_mm = Math.max(0, Math.min(HAND_CUT_BEND_LARGEST_PER_MM, bend));
    show_bend_of_selected();
  }
}

function start_drag(handle: HandHandle, cut: CurvedCut, event: PointerEvent, start_point: V3): void {
  const start_in_from_resting = selected_hand_cut === null ? 0 : (hand_cuts[selected_hand_cut].in_from_resting_mm ?? 0);
  drag = { handle, frozen_deepest_point: point_on_cut(cut, 0), frozen_normal: cut.normal, frozen_bend_direction: cut.bend_direction, start_point, start_in_from_resting };
  nudged_handle = handle;
  canvas.setPointerCapture(event.pointerId);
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
  let nearest: number | null = null, nearest_px = CUT_REACH_PX;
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
  if (shown === null) return;
  canvas.focus();
  const { problem } = shown;
  const frame = picture_frame(problem);
  const point = pointer_mm(event, frame);
  const rectangle = canvas.getBoundingClientRect();
  const screen = { x: event.clientX - rectangle.left, y: event.clientY - rectangle.top };
  // The program view shows no hand cuts, so there is nothing to take ("add cut" switches view).
  if (view_choice.value === "program") return;
  // Two pieces: only the hand line's two handles can be taken.
  if (two_pieces_box.checked) {
    const two = shown.two_pieces;
    if (two === null) return;
    const places = split_line_handle_places(frame, two.hand_line);
    for (const handle of ["position", "angle"] as const) {
      if (Math.hypot(places[handle].x - screen.x, places[handle].y - screen.y) > HANDLE_REACH_PX) continue;
      const normal = split_line_normal(two.hand_line);
      line_drag = { handle, frozen_point: { x: normal.x * two.hand_line.offset_mm, y: normal.y * two.hand_line.offset_mm } };
      canvas.setPointerCapture(event.pointerId);
      return;
    }
    return;
  }
  // Curves by hand: only the hand curves' points can be taken.
  if (curves_mode()) {
    curves_pointer_down(event, frame, point, screen);
    return;
  }
  if (adding_hand_cut) {
    adding_hand_cut = false;
    hand_cuts.push({ angle_degrees: angle_degrees_of(point), deepest_line_mm: 0, bend_per_mm: 0, in_from_resting_mm: 0 });
    selected_hand_cut = hand_cuts.length - 1;
    start_drag("angle", hand_cut_as_curved_cut(problem, hand_cuts[selected_hand_cut]), event, point);
    show_bend_of_selected();
    save_hand_cuts();
    draw();
    return;
  }
  const hand_curved = hand_cuts_curved(problem);
  if (selected_hand_cut !== null) {
    const places = hand_handle_places(frame, problem, hand_curved[selected_hand_cut]);
    for (const handle of ["bend", "deepest_line", "angle"] as const) {
      if (Math.hypot(places[handle].x - screen.x, places[handle].y - screen.y) <= HANDLE_REACH_PX) {
        start_drag(handle, hand_curved[selected_hand_cut], event, point);
        draw();
        return;
      }
    }
    // Going in, a press on the selected cut itself drags it across: its depth in from resting.
    if (may_go_in() && Math.abs(distance_to_curved_cut(hand_curved[selected_hand_cut], point).distance) * frame.scale <= CUT_REACH_PX) {
      start_drag("in_from_resting", hand_curved[selected_hand_cut], event, point);
      draw();
      return;
    }
  }
  // Else take the nearest hand cut's sheet, or none.
  let nearest: number | null = null, nearest_px = CUT_REACH_PX;
  hand_curved.forEach((cut, k) => {
    const distance_px = distance_to_curved_cut(cut, point).distance * frame.scale;
    if (distance_px <= nearest_px) { nearest = k; nearest_px = distance_px; }
  });
  selected_hand_cut = nearest;
  show_bend_of_selected();
  draw();
});

// The hand split line under a drag: the square slides it along its normal; the round one turns it
// about the square's place when the drag began. Only redrawn here: its program is computed when the
// drag ends.
function move_split_line(two: TwoPiecesState, point: V3, frozen: LineDrag): void {
  if (frozen.handle === "position") {
    two.hand_line.offset_mm = v3_dot({ ...split_line_normal(two.hand_line), z: 0 }, point);
  } else {
    if (Math.hypot(point.x, point.y) < 1e-6) return;
    two.hand_line.angle_degrees = angle_degrees_of(point);
    const normal = split_line_normal(two.hand_line);
    two.hand_line.offset_mm = normal.x * frozen.frozen_point.x + normal.y * frozen.frozen_point.y;
  }
  two.hand_computing = true;
}

canvas.addEventListener("pointermove", (event) => {
  if (shown === null) return;
  if (line_drag !== null && shown.two_pieces !== null) {
    move_split_line(shown.two_pieces, pointer_mm(event, picture_frame(shown.problem)), line_drag);
    draw();
    return;
  }
  if (curve_drag !== null) {
    move_curve_drag(curve_drag, pointer_mm(event, picture_frame(shown.problem)));
    draw();
    return;
  }
  if (drag === null) return;
  move_handle(drag.handle, pointer_mm(event, picture_frame(shown.problem)), drag);
  draw();
});

function end_drag(): void {
  if (line_drag !== null) {
    line_drag = null;
    if (shown === null || shown.two_pieces === null) return;
    save_split_line(shown);
    draw();
    if (shown.two_pieces.hand_computing) compute_hand_line_program(shown);
    return;
  }
  if (curve_drag !== null) {
    const frozen = curve_drag;
    curve_drag = null;
    end_curve_drag(frozen);
    draw();
    return;
  }
  if (drag === null) return;
  drag = null;
  save_hand_cuts();
  draw();
}
canvas.addEventListener("pointerup", end_drag);
canvas.addEventListener("pointercancel", end_drag);

function delete_selected_hand_cut(): void {
  if (selected_hand_cut === null) return;
  hand_cuts.splice(selected_hand_cut, 1);
  selected_hand_cut = null;
  save_hand_cuts();
  draw();
}

document.addEventListener("keydown", (event) => {
  // Not while typing in the bend box or using another control.
  const target = event.target as HTMLElement;
  if (target instanceof HTMLInputElement || target instanceof HTMLSelectElement) return;
  // Two pieces: no hand cuts to delete or nudge.
  if (two_pieces_box.checked) return;
  // Curves by hand: delete the selected curve, or stop adding one; no nudging.
  if (curves_mode()) {
    if ((event.key === "Delete" || event.key === "Backspace") && selected_hand_curve !== null) {
      event.preventDefault();
      delete_selected_hand_curve();
    } else if (event.key === "Escape") { adding_hand_curve = false; draw(); }
    return;
  }
  if (event.key === "Delete" || event.key === "Backspace") {
    if (selected_hand_cut === null) return;
    event.preventDefault();
    delete_selected_hand_cut();
    return;
  }
  if (event.key === "Escape") { adding_hand_cut = false; draw(); return; }
  // The arrow's own direction in the picture (mm axes, y up).
  const arrow: V2 | undefined = { ArrowRight: { x: 1, y: 0 }, ArrowLeft: { x: -1, y: 0 }, ArrowUp: { x: 0, y: 1 }, ArrowDown: { x: 0, y: -1 } }[event.key];
  if (arrow === undefined || selected_hand_cut === null) return;
  event.preventDefault();
  const direction = arrow.x + arrow.y;
  const times = event.shiftKey ? 10 : 1;
  const hand_cut = hand_cuts[selected_hand_cut];
  if (nudged_handle === "angle") hand_cut.angle_degrees += direction * times * NUDGE_ANGLE_DEGREES;
  else if (nudged_handle === "deepest_line") {
    // Along the cut the way the arrow points on the screen (the sign of u·arrow), so "right" moves
    // the square right whichever way the cut faces; an arrow nearly across the cut does nothing.
    const angle = (hand_cut.angle_degrees * Math.PI) / 180;
    const along_arrow = -Math.sin(angle) * arrow.x + Math.cos(angle) * arrow.y;
    if (Math.abs(along_arrow) < 0.3) return;
    hand_cut.deepest_line_mm += Math.sign(along_arrow) * times * NUDGE_DEEPEST_LINE_MM;
  } else if (nudged_handle === "in_from_resting") {
    // Across the cut the way the arrow points on the screen: against the normal is in, deeper.
    if (!may_go_in()) return;
    const angle = (hand_cut.angle_degrees * Math.PI) / 180;
    const in_along_arrow = -(Math.cos(angle) * arrow.x + Math.sin(angle) * arrow.y);
    if (Math.abs(in_along_arrow) < 0.3) return;
    hand_cut.in_from_resting_mm = Math.max(0, (hand_cut.in_from_resting_mm ?? 0) + Math.sign(in_along_arrow) * times * NUDGE_IN_FROM_RESTING_MM);
  } else hand_cut.bend_per_mm = Math.max(0, Math.min(HAND_CUT_BEND_LARGEST_PER_MM, hand_cut.bend_per_mm + direction * times * NUDGE_BEND_PER_MM));
  show_bend_of_selected();
  save_hand_cuts();
  draw();
});

function set_bend_of_selected(value: number): void {
  if (selected_hand_cut === null || !Number.isFinite(value)) return;
  hand_cuts[selected_hand_cut].bend_per_mm = Math.max(0, Math.min(HAND_CUT_BEND_LARGEST_PER_MM, value));
  nudged_handle = "bend";
  show_bend_of_selected();
  save_hand_cuts();
  draw();
}
hand_bend_slider.addEventListener("input", () => set_bend_of_selected(Number(hand_bend_slider.value)));
hand_bend_number.addEventListener("input", () => set_bend_of_selected(Number(hand_bend_number.value)));

function set_in_from_resting_of_selected(value: number): void {
  if (selected_hand_cut === null || !Number.isFinite(value)) return;
  hand_cuts[selected_hand_cut].in_from_resting_mm = Math.max(0, value);
  nudged_handle = "in_from_resting";
  show_bend_of_selected();
  save_hand_cuts();
  draw();
}
hand_in_slider.addEventListener("input", () => set_in_from_resting_of_selected(Number(hand_in_slider.value)));
hand_in_number.addEventListener("input", () => set_in_from_resting_of_selected(Number(hand_in_number.value)));

may_go_in_box.addEventListener("change", () => {
  if (shown === null) return;
  if (may_go_in_box.checked && shown.going_in === null) compute_going_in(shown);
  // A drag of the cut across only means something going in.
  if (!may_go_in_box.checked && nudged_handle === "in_from_resting") nudged_handle = "angle";
  set_status(curve_status(shown) + (may_go_in_box.checked && shown.going_in === null ? "; computing the going-in search (a few seconds) ..." : ""));
  draw();
});

// The by-hand controls: hand cuts' or hand curves', and neither (nor the choice) with two pieces.
function apply_hand_mode(): void {
  const two_pieces = two_pieces_box.checked, curves = hand_mode.value === "curves";
  hand_cut_controls.hidden = two_pieces || curves;
  hand_curve_controls.hidden = two_pieces || !curves;
  hand_mode_label.hidden = two_pieces;
}

// The controls with "two pieces" ticked or not: the hand-cut controls hidden and going-in off.
function apply_two_pieces_box(): void {
  apply_hand_mode();
  may_go_in_box.disabled = two_pieces_box.checked;
}

// Leaving or entering curves mode: nothing stays selected, being added or dragged.
function forget_hand_selection(): void {
  adding_hand_cut = false;
  selected_hand_cut = null;
  drag = null;
  adding_hand_curve = false;
  selected_hand_curve = null;
  curve_drag = null;
}

hand_mode.addEventListener("change", () => {
  apply_hand_mode();
  forget_hand_selection();
  show_bend_of_selected();
  draw();
});

two_pieces_box.addEventListener("change", () => {
  apply_two_pieces_box();
  if (shown === null) return;
  forget_hand_selection();
  line_drag = null;
  if (two_pieces_box.checked) start_two_pieces(shown);
  else if (may_go_in_box.checked && shown.going_in === null) compute_going_in(shown);
  set_status(curve_status(shown));
  fill_program_table(shown);
  show_bend_of_selected();
  draw();
});

add_hand_cut_button.addEventListener("click", () => {
  if (hand_cuts.length >= HAND_CUTS_LARGEST) return;
  adding_hand_cut = true;
  if (view_choice.value === "program") view_choice.value = "hand";
  canvas.focus();
  draw();
});
delete_hand_cut_button.addEventListener("click", delete_selected_hand_cut);
clear_hand_cuts_button.addEventListener("click", () => {
  if (hand_cuts.length === 0 || !window.confirm(`Remove all ${hand_cuts.length} hand cuts of this curve?`)) return;
  hand_cuts = [];
  selected_hand_cut = null;
  save_hand_cuts();
  draw();
});

add_hand_curve_button.addEventListener("click", () => {
  if (hand_curves.length >= HAND_CURVES_LARGEST) return;
  adding_hand_curve = true;
  if (view_choice.value === "program") view_choice.value = "hand";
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

show_rule_curves_box.addEventListener("change", draw);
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
view_choice.addEventListener("change", draw);
program_cut_count_slider.addEventListener("input", () => {
  program_cut_count_shown.textContent = program_cut_count_slider.value;
  draw();
});
window.addEventListener("resize", draw);

// ---- start ----

async function start(): Promise<void> {
  // The browser may have kept the box ticked over a reload.
  apply_two_pieces_box();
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
