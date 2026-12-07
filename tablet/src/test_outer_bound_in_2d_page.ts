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
  OuterBoundProblem2d,
  distance_to_bound_2d,
  hand_cut_as_curved_cut,
  largest_vertex_beyond_cuts,
  outer_bound_problem_2d,
  peanut_curve,
  phalanx_curves,
  program_cuts_2d,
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
// The bend handle sits this share of the curve's half diagonal along the cut from its deepest
// point, far enough that its height k s² is seen.
const BEND_HANDLE_SHARE = 0.3;
// A drag of the bend handle nearer than this (mm, along the cut) to the deepest point is ignored:
// k = height / s² is wild there.
const BEND_HANDLE_NEAREST_MM = 1;
// A hand cut is checked to leave every curve vertex inside; beyond by more than this (mm) is a bug.
const VERTEX_BEYOND_TOLERANCE_MM = 1e-9;

type ViewChoice = "program" | "hand" | "both";
type HandHandle = "angle" | "deepest_line" | "bend";
type CurveState = { curve: Curve2d; problem: OuterBoundProblem2d; program: { cuts: CurvedCut[]; distance_after_cuts: OuterBoundDistance[] } };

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
type Drag = { handle: HandHandle; frozen_deepest_point: V3; frozen_normal: V3; frozen_bend_direction: V3 };
let drag: Drag | null = null;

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
      .map((item) => ({ angle_degrees: item.angle_degrees, deepest_line_mm: item.deepest_line_mm, bend_per_mm: item.bend_per_mm }));
  } catch {
    return [];
  }
}

function save_hand_cuts(): void {
  if (shown !== null) localStorage.setItem(hand_cuts_storage_key(shown.curve), JSON.stringify(hand_cuts));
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

function hand_cuts_curved(problem: OuterBoundProblem2d): CurvedCut[] {
  return hand_cuts.map((hand_cut) => hand_cut_as_curved_cut(problem, hand_cut));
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
function fill_region(context: CanvasRenderingContext2D, frame: PictureFrame, problem: OuterBoundProblem2d, region_sets: { cuts: CurvedCut[]; rgba: number[] }[]): void {
  const step = 2;
  const width = Math.ceil(canvas.clientWidth / step), height = Math.ceil(canvas.clientHeight / step);
  const image = context.createImageData(width, height);
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const point = to_mm(frame, (column + 0.5) * step, (row + 0.5) * step);
      // Where both regions are, their colours mixed and a little less see-through.
      let red = 0, green = 0, blue = 0, alpha = 0, inside_count = 0;
      for (const set of region_sets) {
        if (!is_inside_bound(problem, set.cuts, point, 0)) continue;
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

// The bound's border made by each cut (its own colour, numbered) and by the rectangle's sides
// (grey): the points of each that are inside all the others.
function draw_bound_border(context: CanvasRenderingContext2D, frame: PictureFrame, problem: OuterBoundProblem2d, cuts: CurvedCut[], line_width: number, dash: number[], label_prefix: string): void {
  const reach_mm = 2.5 * half_diagonal_mm(problem), step_mm = 1 / frame.scale;
  const tolerance = 1e-6;
  context.setLineDash(dash);
  cuts.forEach((cut, k) => {
    const runs: V2[][] = [];
    let run: V2[] = [];
    for (let along = -reach_mm; along <= reach_mm; along += step_mm) {
      const point = point_on_cut(cut, along);
      if (is_inside_bound(problem, cuts, point, tolerance, k)) run.push(to_screen(frame, point));
      else if (run.length > 0) { runs.push(run); run = []; }
    }
    if (run.length > 0) runs.push(run);
    context.strokeStyle = CUT_COLOURS[k % CUT_COLOURS.length];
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
    context.fillText(`${label_prefix}${k + 1}`, middle.x + cut.normal.x * 11, middle.y - cut.normal.y * 11);
  });
  const corners: V3[] = [
    { x: -problem.half_width, y: -problem.half_height, z: 0 }, { x: problem.half_width, y: -problem.half_height, z: 0 },
    { x: problem.half_width, y: problem.half_height, z: 0 }, { x: -problem.half_width, y: problem.half_height, z: 0 },
  ];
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
      if (cuts.every((cut) => room_below_curved_cut(cut, point) >= -tolerance)) run.push(to_screen(frame, point));
      else flush();
    }
    flush();
  });
  context.setLineDash([]);
}

// The worst measured point (red) and a line to its nearest point of the bound, in `colour`.
function draw_worst_point(context: CanvasRenderingContext2D, frame: PictureFrame, distance: OuterBoundDistance, colour: string): void {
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

const distance_text = (distance: OuterBoundDistance) => `mean ${distance.mean.toFixed(3)} / largest ${distance.largest.toFixed(3)} mm`;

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
  const { problem, program } = shown;
  const frame = picture_frame(problem);
  const view = view_choice.value as ViewChoice;
  const program_count = Number(program_cut_count_slider.value);
  const program_cuts = program.cuts.slice(0, program_count);
  const hand_curved = hand_cuts_curved(problem);
  const shows_program = view !== "hand", shows_hand = view !== "program";

  const region_sets: { cuts: CurvedCut[]; rgba: number[] }[] = [];
  if (shows_program) region_sets.push({ cuts: program_cuts, rgba: PROGRAM_REGION_RGBA });
  if (shows_hand) region_sets.push({ cuts: hand_curved, rgba: HAND_REGION_RGBA });
  fill_region(context, frame, problem, region_sets);
  // With both, the program's border dashed and the hand cuts numbered h1, h2, ... so the two can
  // be told apart.
  if (shows_program) draw_bound_border(context, frame, problem, program_cuts, 2, view === "both" ? [6, 4] : [], "");
  if (shows_hand) draw_bound_border(context, frame, problem, hand_curved, 2, [], view === "both" ? "h" : "");

  // The curve, dark with a light edge so it reads on both fills.
  context.strokeStyle = "#e8e8e8";
  context.lineWidth = 3;
  context.beginPath();
  problem.curve.vertices.forEach((vertex, i) => { const point = to_screen(frame, vertex); if (i === 0) context.moveTo(point.x, point.y); else context.lineTo(point.x, point.y); });
  context.closePath();
  context.stroke();
  context.strokeStyle = "#111111";
  context.lineWidth = 1.5;
  context.stroke();
  // The measured points.
  context.fillStyle = "rgba(160, 160, 160, 0.9)";
  for (const point of problem.measured_points) { const at = to_screen(frame, point); context.fillRect(at.x - 1.5, at.y - 1.5, 3, 3); }

  const program_distance = program.distance_after_cuts[program_count];
  const hand_distance = distance_to_bound_2d(problem, hand_curved);
  if (shows_program) draw_worst_point(context, frame, program_distance, "#4fa3ff");
  if (shows_hand) draw_worst_point(context, frame, hand_distance, "#ff963c");
  if (shows_hand && selected_hand_cut !== null) draw_hand_handles(context, frame, problem, hand_curved[selected_hand_cut]);

  program_readout.textContent = `program, ${program_count} cuts: ${distance_text(program_distance)}`;
  const hand_count = hand_cuts.length;
  hand_readout.textContent =
    `by hand, ${hand_count} cuts: ${distance_text(hand_distance)}   against   program, ${hand_count} cuts: ${distance_text(program.distance_after_cuts[Math.min(hand_count, CUTS_COMPUTED)])}`;
  // The check that a hand cut rests on the curve and never slices it.
  const beyond = hand_curved.length > 0 ? largest_vertex_beyond_cuts(problem, hand_curved) : -Infinity;
  hand_check.textContent = beyond > VERTEX_BEYOND_TOLERANCE_MM ? `a curve vertex is ${beyond.toExponential(2)} mm beyond a hand cut (a bug)` : "";
  hand_check.classList.toggle("is_error", beyond > VERTEX_BEYOND_TOLERANCE_MM);
  if (beyond > VERTEX_BEYOND_TOLERANCE_MM) console.error(`${PAGE_NAME}: ${hand_check.textContent}`);

  const has_selected = selected_hand_cut !== null;
  delete_hand_cut_button.disabled = !has_selected;
  add_hand_cut_button.disabled = hand_cuts.length >= HAND_CUTS_LARGEST;
  clear_hand_cuts_button.disabled = hand_cuts.length === 0;
  hand_bend_slider.disabled = !has_selected;
  hand_bend_number.disabled = !has_selected;
  canvas.classList.toggle("is_adding", adding_hand_cut);
}

function show_bend_of_selected(): void {
  if (selected_hand_cut === null) return;
  const bend = hand_cuts[selected_hand_cut].bend_per_mm;
  hand_bend_slider.value = String(bend);
  if (document.activeElement !== hand_bend_number) hand_bend_number.value = bend.toFixed(4);
}

// ---- curves ----

function show_curve(curve: Curve2d): void {
  let state = curve_states.get(curve.name);
  if (state === undefined) {
    const started = performance.now();
    const problem = outer_bound_problem_2d(curve);
    const program = program_cuts_2d(problem);
    state = { curve, problem, program };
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
  hand_cuts = hand_cuts_loaded(curve);
  selected_hand_cut = null;
  adding_hand_cut = false;
  const { problem, program } = state;
  set_status(`${curve.label}: ${(2 * problem.half_width).toFixed(1)} x ${(2 * problem.half_height).toFixed(1)} mm, ${problem.vertices.length} vertices, ${problem.measured_points.length} measured points`);
  program_table.innerHTML =
    `<tr><th>program cuts</th>${PROGRAM_TABLE_CUT_COUNTS.map((count) => `<th>${count}</th>`).join("")}</tr>` +
    `<tr><td>mean mm</td>${PROGRAM_TABLE_CUT_COUNTS.map((count) => `<td>${program.distance_after_cuts[count].mean.toFixed(3)}</td>`).join("")}</tr>` +
    `<tr><td>largest mm</td>${PROGRAM_TABLE_CUT_COUNTS.map((count) => `<td>${program.distance_after_cuts[count].largest.toFixed(3)}</td>`).join("")}</tr>`;
  draw();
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

function start_drag(handle: HandHandle, cut: CurvedCut, event: PointerEvent): void {
  drag = { handle, frozen_deepest_point: point_on_cut(cut, 0), frozen_normal: cut.normal, frozen_bend_direction: cut.bend_direction };
  nudged_handle = handle;
  canvas.setPointerCapture(event.pointerId);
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
  if (adding_hand_cut) {
    adding_hand_cut = false;
    hand_cuts.push({ angle_degrees: angle_degrees_of(point), deepest_line_mm: 0, bend_per_mm: 0 });
    selected_hand_cut = hand_cuts.length - 1;
    start_drag("angle", hand_cut_as_curved_cut(problem, hand_cuts[selected_hand_cut]), event);
    show_bend_of_selected();
    save_hand_cuts();
    draw();
    return;
  }
  const hand_curved = hand_cuts_curved(problem);
  if (selected_hand_cut !== null) {
    const places = hand_handle_places(frame, problem, hand_curved[selected_hand_cut]);
    for (const handle of ["bend", "deepest_line", "angle"] as HandHandle[]) {
      if (Math.hypot(places[handle].x - screen.x, places[handle].y - screen.y) <= HANDLE_REACH_PX) {
        start_drag(handle, hand_curved[selected_hand_cut], event);
        draw();
        return;
      }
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

canvas.addEventListener("pointermove", (event) => {
  if (drag === null || shown === null) return;
  move_handle(drag.handle, pointer_mm(event, picture_frame(shown.problem)), drag);
  draw();
});

function end_drag(): void {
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
  }
  else hand_cut.bend_per_mm = Math.max(0, Math.min(HAND_CUT_BEND_LARGEST_PER_MM, hand_cut.bend_per_mm + direction * times * NUDGE_BEND_PER_MM));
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
