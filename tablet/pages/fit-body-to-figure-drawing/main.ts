// Page `fit-body-to-figure-drawing` (plan-body-landmarks.md step 6): the marks of the
// man's 18 body points and of the figure drawing's frame (src/figure_drawing_frame.ts) on
// the owner's figure drawing, front view and side view, in the generic plate views
// (src/loomis_girl_plate_views.ts). What belongs to the drawing itself (image, regions, starting
// marks) is FIGURE_DRAWING_SETUP in src/figure_drawing_frame.ts.
// The drawing's views show no 3D model: they only place marks. try-body-fit fits the man to them.
// A mark of the list `page_marks` below is a body mark (one per BODY_LANDMARK_NAMES), a frame
// mark (head top and chin per view, the side ear canal) or a skin mark (where the drawn
// edge of the body is, in one view) or a mark the owner added ("add landmark", then a tap on the
// man in the model pane); the front midline is the views' midline handle.
// "fitted body" draws the man's body, fitted under the character's head by these marks, over
// both views, and "write fitted-body-trial" writes the whole fitted character (fitted_trunk.ts).
// Every drag is saved to fit-landmarks/figure-drawing-body.json when it ends; nothing is
// saved until the file (or the starting marks, when the server has none) has loaded.
// Beside the drawing, the model pane (model_points_pane.ts, plan-body-landmarks.md Q8 = A,
// Q13 = A) shows the man's side of each body landmark, the named points of the template
// document, on his unwarped bones, in one view that turns; a tap selects a point (and its
// mark), a drag of the selected point saves that one point into documents/<template>.json.
// Undo covers both kinds of edit; "reset" resets the drawing's marks only.
// "remove" takes the selected body landmark or skin mark out of the fit (plan-body-landmarks.md
// Q14, src/figure_drawing_frame.ts): its marks leave both views, its table row is greyed with an
// "add back" button that puts its mark at the starting place; its model point stays. An added
// mark is deleted. A tap on a table row selects that mark.
// Both halves of an added mark are in the marks file, its point on the man too: adding or
// moving one never writes the man's document.
// "show how the marks were turned" (turned_marks.ts) plays, on both views of the drawing,
// how the fit's pose turns each limb segment about its joint to the man's direction, and then
// keeps the turned marks shown until it is pressed again or a mark or model point is edited.
// It is a picture only: it saves nothing.
// URL parameter: template=<document> (default skull-zanatomy, the main model; a worktree
// without the 18 points passes tmp-body-landmarks-with-points).
import "../../pages.css";
import { body_landmark_is_turned_limb_point } from "../../src/body_fit";
import { fitted_position_of_added_mark } from "../../src/body_onto_head";
import { BODY_LANDMARK_NAMES, BodyLandmarkName } from "../../src/body_landmarks";
import {
  attach_landmark_adding_switch, attach_landmark_name_field, first_free_landmark_name, update_add_landmark_button, update_landmark_name_field,
} from "../../src/fit_landmark_editing";
import { create_save_queue } from "../../src/fit_page_server_files";
import { FittedTrunk, create_fitted_trunk } from "./fitted_trunk";
import { TappedManPoint, marked_man_part_of_mark, nearest_man_part, set_man_part_of_mark } from "./man_tap";
import { ADDED_MARK_STYLE, AddedPoint, BODY_MARK_STYLE, LabelledSkinSpot, start_model_points_pane } from "./model_points_pane";
import {
  FIGURE_DRAWING_SETUP, FigureAddedMark, FigureBodyMark, FigureDrawingFrame, FigureDrawingMarksFile, FigureMarkPlace,
  FigureSkinMark, FigureSkinMarkName, add_body_mark_back, add_skin_mark_back, added_mark_is_on_midline, added_mark_man_position, body_landmark_is_on_midline,
  body_mark_is_drawn_in_view, body_mark_is_front_only, body_mark_is_removed, body_mark_is_side_only, body_mark_world_position, fetch_figure_drawing_marks_file, figure_drawing_frame, figure_height_world, front_pixel_of_world, front_row_of_world_y,
  loomis_chin_bottom_row_pixels, mark_place_pixels_of_world, move_skin_marks_to_their_own_field, remove_body_mark, remove_skin_mark, skin_marks_of_marks_file, side_pixel_of_world, world_y_of_front_row,
} from "../../src/figure_drawing_frame";
import { empty_document } from "../../src/document";
import { hotkey_action_of_key_press, keyboard_is_typing_into_a_field } from "../../src/keymap";
import { LOOMIS_GIRL_FIT_LANDMARKS_NAME, fetch_fit_landmarks_file, save_fit_landmarks_file } from "../../src/loomis_girl_plate";
import { PlateLandmark, PlateMark, PlateViewsAdapter, PlateViewsLayout, start_plate_views } from "../../src/loomis_girl_plate_views";
import { V2, V3, v3 } from "../../src/math";
import { segment_marks_at } from "./segment_turn_animation";
import { TurnedMarksOfView, turned_marks_of_figure_drawing } from "./turned_marks";

const PAGE_NAME = "fit-body-to-figure-drawing";
const MM_PER_METER = 1000;
const TEMPLATE_DOCUMENT_NAME = new URLSearchParams(window.location.search).get("template") ?? "skull-zanatomy";

const FIGURE_DRAWING_VIEWS_LAYOUT: PlateViewsLayout = {
  // Only to satisfy the views: it sets their 3D camera, and the pairs' shown() is null, so they draw no 3D document.
  pixels_per_world_unit: FIGURE_DRAWING_SETUP.view_camera_pixels_per_world_unit,
  front_region: FIGURE_DRAWING_SETUP.front_region,
  profile_region: FIGURE_DRAWING_SETUP.side_region,
  plate_image: FIGURE_DRAWING_SETUP.image,
  background_stroke_color: null,
  paper_style: "#fff",
  label_outline_style: "#ffffff",
  skin_stroke_color: { r: 0.91, g: 0.15, b: 0.16 },
  skull_stroke_color: { r: 0.16, g: 0.38, b: 0.91 },
  landmark_style: BODY_MARK_STYLE,
  selected_landmark_style: "#d6007f",
  landmark_pin_distance_pixels: 0,
};

// ---- the marks --------------------------------------------------------------------------

type FrameMarkName = "front head top" | "front chin bottom" | "side head top" | "side chin bottom" | "side ear canal";
const FRAME_MARK_NAMES: readonly FrameMarkName[] = ["front head top", "front chin bottom", "side head top", "side chin bottom", "side ear canal"];

const SKIN_MARK_STYLE = "#2563eb";

// The marks in the views' order: the body marks in BODY_LANDMARK_NAMES order, then the frame
// marks, then the skin marks in the file's order, then the added marks in the file's order
// (last, so adding or deleting one leaves every other kind's index as it was).
type PageMark =
  | { kind: "body"; body_mark_index: number }
  | { kind: "frame"; frame_mark_name: FrameMarkName }
  | { kind: "skin"; skin_mark_index: number }
  | { kind: "added"; added_mark_index: number };
// The two kinds with a place in both views, the body marks and the added marks.
type MarkInBothViews = { place: FigureMarkPlace; is_on_midline: boolean };

// The file as the server had it when the page loaded (or the starting marks); null = not
// loaded yet: the page shows no marks and saves nothing.
let marks_file: FigureDrawingMarksFile | null = null;
let page_marks: PageMark[] = [];
// One undo step: the marks file before an edit of the drawing's marks, or a model point's
// position before a drag in the model pane (undone by saving that position again).
type UndoStep = { kind: "marks"; file: FigureDrawingMarksFile } | { kind: "model point"; vertex_name: BodyLandmarkName; position_before: V3 };
let undo_stack: UndoStep[] = [];
let selected_mark_index: number | null = null;
let loomis_chin_row_pixels: number | null = null;
let failure_message = "";
let save_message = "";
let adding_message = ""; // why the last tap added nothing, or why a name was refused
let model_message = ""; // the model pane's last load or save message
const save_after_earlier_saves = create_save_queue();

const fit_status = document.getElementById("fit_status")!;
const mark_adding = { is_adding_landmark: false }; // "add landmark" is armed
const add_mark_button = document.getElementById("add_landmark_button") as HTMLButtonElement;
const mark_name_field = document.getElementById("landmark_name_field") as HTMLInputElement;
const remove_mark_button = document.getElementById("remove_mark_button") as HTMLButtonElement;

function page_marks_of_file(file: FigureDrawingMarksFile): PageMark[] {
  const body_marks: PageMark[] = BODY_LANDMARK_NAMES.map((name) => {
    const body_mark_index = file.body_marks.findIndex((mark) => mark.name === name);
    if (body_mark_index < 0) throw new Error(`figure drawing marks: no mark named "${name}"`);
    return { kind: "body", body_mark_index };
  });
  const frame_marks: PageMark[] = FRAME_MARK_NAMES.map((frame_mark_name) => ({ kind: "frame", frame_mark_name }));
  const skin_marks: PageMark[] = skin_marks_of_marks_file(file).map((_mark, skin_mark_index) => ({ kind: "skin", skin_mark_index }));
  const added_marks: PageMark[] = (file.added_marks ?? []).map((_mark, added_mark_index) => ({ kind: "added", added_mark_index }));
  return [...body_marks, ...frame_marks, ...skin_marks, ...added_marks];
}

function added_mark_at(file: FigureDrawingMarksFile, added_mark_index: number): FigureAddedMark {
  return file.added_marks![added_mark_index];
}

function page_mark_name(file: FigureDrawingMarksFile, page_mark: PageMark): string {
  if (page_mark.kind === "frame") return page_mark.frame_mark_name;
  if (page_mark.kind === "skin") return `${page_mark.skin_mark_index + 1} ${skin_marks_of_marks_file(file)[page_mark.skin_mark_index].name}`;
  if (page_mark.kind === "added") return added_mark_at(file, page_mark.added_mark_index).name;
  return file.body_marks[page_mark.body_mark_index].name;
}

// null = a frame mark or a skin mark.
function mark_in_both_views(file: FigureDrawingMarksFile, page_mark: PageMark): MarkInBothViews | null {
  if (page_mark.kind === "body") {
    const body_mark = file.body_marks[page_mark.body_mark_index];
    return { place: body_mark, is_on_midline: body_landmark_is_on_midline(body_mark.name) };
  }
  if (page_mark.kind === "added") {
    const added_mark = added_mark_at(file, page_mark.added_mark_index);
    return { place: added_mark, is_on_midline: added_mark_is_on_midline(added_mark) };
  }
  return null;
}

function page_mark_is_removed(file: FigureDrawingMarksFile, page_mark: PageMark): boolean {
  if (page_mark.kind === "body") return body_mark_is_removed(file.body_marks[page_mark.body_mark_index]);
  if (page_mark.kind === "skin") return skin_marks_of_marks_file(file)[page_mark.skin_mark_index].is_removed === true;
  return false;
}

// The frame from the marks as they are now; null until the files are loaded.
function current_frame(): FigureDrawingFrame | null {
  if (marks_file === null || loomis_chin_row_pixels === null) return null;
  return figure_drawing_frame(marks_file.frame_marks, loomis_chin_row_pixels);
}

// ---- views ------------------------------------------------------------------------------

function side_row_offset_pixels(file: FigureDrawingMarksFile): number {
  return file.frame_marks.side_chin_row_pixels - file.frame_marks.front_chin_row_pixels;
}

// A "front only" mark is not drawn in the side view, a "side only" one not in the front view.
function pixels_of_mark_in_both_views(file: FigureDrawingMarksFile, mark: MarkInBothViews, is_front_view: boolean, landmark_index: number): PlateMark[] {
  const frame_marks = file.frame_marks;
  const place = mark.place;
  if (!body_mark_is_drawn_in_view(place, is_front_view)) return [];
  if (!is_front_view) {
    return [{ landmark_index, side_sign: 1, image_pixel: { x: place.side_column_pixels, y: place.row_pixels + side_row_offset_pixels(file) } }];
  }
  if (mark.is_on_midline) {
    return [{ landmark_index, side_sign: 1, image_pixel: { x: frame_marks.front_midline_column_pixels, y: place.row_pixels } }];
  }
  // A pair shows on the stored side only: the fit mirrors it by itself, so a second mark would
  // say nothing new. x >= 0 (the figure's left) is the right of the picture.
  return [{ landmark_index, side_sign: 1, image_pixel: { x: frame_marks.front_midline_column_pixels + place.front_half_width_pixels, y: place.row_pixels } }];
}

// A frame mark shows in its own view only. The head top and chin marks sit on the front
// midline / the side ear canal column: only their row counts.
function frame_mark_pixel(file: FigureDrawingMarksFile, frame_mark_name: FrameMarkName, is_front_view: boolean): V2 | null {
  const frame_marks = file.frame_marks;
  const is_front_mark = frame_mark_name.startsWith("front");
  if (is_front_mark !== is_front_view) return null;
  if (frame_mark_name === "front head top") return { x: frame_marks.front_midline_column_pixels, y: frame_marks.front_head_top_row_pixels };
  if (frame_mark_name === "front chin bottom") return { x: frame_marks.front_midline_column_pixels, y: frame_marks.front_chin_row_pixels };
  if (frame_mark_name === "side head top") return { x: frame_marks.side_ear_canal_column_pixels, y: frame_marks.side_head_top_row_pixels };
  if (frame_mark_name === "side chin bottom") return { x: frame_marks.side_ear_canal_column_pixels, y: frame_marks.side_chin_row_pixels };
  return { x: frame_marks.side_ear_canal_column_pixels, y: frame_marks.side_ear_canal_row_pixels };
}

// A skin mark shows in its own view only; its row is a front-view row in both.
function skin_mark_pixel(file: FigureDrawingMarksFile, mark: FigureSkinMark, is_front_view: boolean): V2 | null {
  if ((mark.view === "front") !== is_front_view) return null;
  if (is_front_view) return { x: mark.column_pixels, y: mark.row_pixels };
  return { x: mark.column_pixels, y: mark.row_pixels + side_row_offset_pixels(file) };
}

// A removed mark is drawn in neither view.
function marks_of_landmark(is_front_view: boolean, landmark_index: number): PlateMark[] {
  if (marks_file === null) return [];
  const page_mark = page_marks[landmark_index];
  if (page_mark_is_removed(marks_file, page_mark)) return [];
  const both_views_mark = mark_in_both_views(marks_file, page_mark);
  if (both_views_mark !== null) return pixels_of_mark_in_both_views(marks_file, both_views_mark, is_front_view, landmark_index);
  let image_pixel: V2 | null = null;
  if (page_mark.kind === "skin") image_pixel = skin_mark_pixel(marks_file, skin_marks_of_marks_file(marks_file)[page_mark.skin_mark_index], is_front_view);
  if (page_mark.kind === "frame") image_pixel = frame_mark_pixel(marks_file, page_mark.frame_mark_name, is_front_view);
  if (image_pixel === null) return [];
  return [{ landmark_index, side_sign: 1, image_pixel }];
}

function mark_is_read_from_view(is_front_view: boolean, landmark_index: number): boolean {
  if (marks_file === null) return false;
  const both_views_mark = mark_in_both_views(marks_file, page_marks[landmark_index]);
  if (both_views_mark === null) return true;
  if (is_front_view) return both_views_mark.place.read_from_front;
  return both_views_mark.place.read_from_side;
}

// Whole pixels: the marks are read off a drawing.
function move_mark_to(is_front_view: boolean, mark: PlateMark): void {
  if (marks_file === null) throw new Error("a mark moved before the marks file loaded");
  const column = Math.round(mark.image_pixel.x);
  const row = Math.round(mark.image_pixel.y);
  const frame_marks = marks_file.frame_marks;
  const page_mark = page_marks[mark.landmark_index];
  const both_views_mark = mark_in_both_views(marks_file, page_mark);
  if (both_views_mark !== null) {
    const place = both_views_mark.place;
    if (!is_front_view) {
      place.side_column_pixels = column;
      place.row_pixels = row - side_row_offset_pixels(marks_file);
      return;
    }
    place.row_pixels = row;
    if (!both_views_mark.is_on_midline) place.front_half_width_pixels = Math.max(0, column - frame_marks.front_midline_column_pixels);
    return;
  }
  if (page_mark.kind === "skin") {
    const skin_mark = skin_marks_of_marks_file(marks_file)[page_mark.skin_mark_index];
    skin_mark.column_pixels = column;
    skin_mark.row_pixels = is_front_view ? row : row - side_row_offset_pixels(marks_file);
    return;
  }
  if (page_mark.kind !== "frame") return;
  const frame_mark_name = page_mark.frame_mark_name;
  if (frame_mark_name === "front head top") frame_marks.front_head_top_row_pixels = row;
  else if (frame_mark_name === "front chin bottom") frame_marks.front_chin_row_pixels = row;
  else if (frame_mark_name === "side head top") frame_marks.side_head_top_row_pixels = row;
  else if (frame_mark_name === "side chin bottom") frame_marks.side_chin_row_pixels = row;
  else {
    frame_marks.side_ear_canal_column_pixels = column;
    frame_marks.side_ear_canal_row_pixels = row;
  }
}

// The frame the views' 3D camera uses (nothing 3D is drawn, so any frame near the right one
// serves): the drawing's frame when it is known, else the starting marks' frame with the
// Loomis chin row as fit-landmarks/loomis-school-girl.json has it.
function frame_for_views(): FigureDrawingFrame {
  const frame = current_frame();
  if (frame !== null) return frame;
  return figure_drawing_frame(FIGURE_DRAWING_SETUP.starting_marks_file().frame_marks, 665.1332);
}

function camera_pivot_at_image_pixel(is_front_view: boolean, image_pixel: V2): V3 {
  const frame = frame_for_views();
  const y = world_y_of_front_row(frame, image_pixel.y);
  if (is_front_view) return v3((image_pixel.x - frame.front_midline_column_pixels) / frame.pixels_per_world_unit, y, 0);
  return v3(0, y - frame.side_row_offset_pixels / frame.pixels_per_world_unit, (frame.side_ear_canal_column_pixels - image_pixel.x) / frame.pixels_per_world_unit);
}

function image_pixel_from_world(is_front_view: boolean, position: V3): V2 {
  const frame = frame_for_views();
  if (is_front_view) return front_pixel_of_world(frame, position);
  return side_pixel_of_world(frame, position);
}

// Only to satisfy the views, which ask for a template document: this page's marks hang on no
// template point. Empty: no mark is "missing".
const template_document = empty_document();

function plate_landmark_of_page_mark(file: FigureDrawingMarksFile, page_mark: PageMark): PlateLandmark {
  // template_point: only to satisfy the views, as template_document above.
  const landmark: PlateLandmark = { name: page_mark_name(file, page_mark), template_point: { vertex: -1 } };
  if (page_mark.kind === "skin") {
    landmark.mark_style = SKIN_MARK_STYLE;
    landmark.label_always_shown = String(page_mark.skin_mark_index + 1);
  }
  if (page_mark.kind === "added") landmark.mark_style = ADDED_MARK_STYLE;
  return landmark;
}

const fitted_trunk: FittedTrunk = create_fitted_trunk({
  page_name: PAGE_NAME,
  man_document_name: TEMPLATE_DOCUMENT_NAME,
  marks_file: () => marks_file,
  on_changed: () => {
    plate_views.draw();
    model_points_pane.draw();
    update_status();
  },
});

const figure_drawing_adapter: PlateViewsAdapter = {
  scene: () => ({
    template_document,
    landmarks: marks_file === null ? [] : page_marks.map((page_mark) => plate_landmark_of_page_mark(marks_file!, page_mark)),
    selected_landmark_index: selected_mark_index,
    background_document: null,
  }),
  image_pixel_from_world,
  camera_pivot_at_image_pixel,
  marks_of_landmark,
  mark_is_read_from_view,
  move_mark_to,
  front_midline: {
    column_pixels: () => marks_file?.frame_marks.front_midline_column_pixels ?? FIGURE_DRAWING_SETUP.starting_marks_file().frame_marks.front_midline_column_pixels,
    move_to_column: (column_pixels) => {
      if (marks_file === null) return;
      marks_file.frame_marks.front_midline_column_pixels = Math.round(column_pixels);
    },
  },
  background_vertex_pinning: null,
  draw_over_marks: (context, is_front_view, canvas_scale) => {
    fitted_trunk.draw(context, is_front_view, canvas_scale);
    draw_turned_marks(context, is_front_view, canvas_scale);
  },
  linked_side_row_offset_pixels: () => side_row_offset_pixels(marks_file ?? FIGURE_DRAWING_SETUP.starting_marks_file()),
};

// ---- how the marks were turned ------------------------------------------------------------

const TURN_ANIMATION_MILLISECONDS = 2500;
const DRAWN_LIMB_STYLE = BODY_MARK_STYLE;
const TURNED_LIMB_STYLE = "#ff6a00"; // orange, to differ from the limbs as drawn
// NOTE: a segment shorter than this in the picture (seen end on) has no angle worth writing:
// its direction in the picture is mostly noise.
const SHORTEST_SEGMENT_WITH_ANGLE_TEXT_PIXELS = 3;

// The turned marks, worked out when the button is pressed, and when their animation began;
// null = not shown.
type TurnedMarksDisplay = { views: TurnedMarksOfView[]; started_at_milliseconds: number };
let turned_marks_display: TurnedMarksDisplay | null = null;
let turned_marks_message = "";
const turned_marks_button = document.getElementById("turned_marks_button") as HTMLButtonElement;

function turn_animation_t(display: TurnedMarksDisplay): number {
  return Math.min(1, (performance.now() - display.started_at_milliseconds) / TURN_ANIMATION_MILLISECONDS);
}

// The button says what pressing it does; data-state says what is shown ("off", "turning" or
// "turned"), for tests.
function update_turned_marks_button(): void {
  if (turned_marks_display === null) {
    turned_marks_button.textContent = "show how the marks were turned";
    turned_marks_button.dataset.state = "off";
    return;
  }
  turned_marks_button.textContent = "hide the turned marks";
  if (turn_animation_t(turned_marks_display) < 1) turned_marks_button.dataset.state = "turning";
  else turned_marks_button.dataset.state = "turned";
}

function animate_turned_marks(): void {
  if (turned_marks_display === null) return;
  plate_views.draw();
  update_turned_marks_button();
  if (turn_animation_t(turned_marks_display) < 1) requestAnimationFrame(animate_turned_marks);
}

function show_turned_marks(): void {
  const frame = current_frame();
  const template = model_points_pane.template_document();
  if (frame === null || marks_file === null || template === null) {
    turned_marks_message = "the turned marks need the marks and the model's 18 points loaded";
    update_status();
    return;
  }
  const views = turned_marks_of_figure_drawing(template, frame, marks_file);
  turned_marks_message = "";
  turned_marks_display = { views, started_at_milliseconds: performance.now() };
  console.log(`${PAGE_NAME}: showing how the marks were turned`);
  update_status();
  requestAnimationFrame(animate_turned_marks);
}

// An edit of a mark or of a model point ends the display: it showed the marks as they were.
function end_turned_marks_display(): void {
  if (turned_marks_display === null) return;
  turned_marks_display = null;
  update_turned_marks_button();
}

function toggle_turned_marks(): void {
  if (turned_marks_display !== null) {
    end_turned_marks_display();
    update_everything();
    return;
  }
  show_turned_marks();
}

function draw_turned_marks(context: CanvasRenderingContext2D, is_front_view: boolean, canvas_scale: number): void {
  if (turned_marks_display === null) return;
  const t = turn_animation_t(turned_marks_display);
  for (const view of turned_marks_display.views) {
    if (view.is_front_view !== is_front_view) continue;
    const animation = view.animation;
    const marks_now = segment_marks_at(animation, t);
    // The limbs as drawn: thin dashed green lines between the drawn marks.
    context.strokeStyle = DRAWN_LIMB_STYLE;
    context.lineWidth = 1.2 / canvas_scale;
    context.setLineDash([4 / canvas_scale, 3 / canvas_scale]);
    context.beginPath();
    for (const turn of animation.segment_turns) {
      const joint = animation.drawn_pixels.get(turn.joint_name)!;
      const end = animation.drawn_pixels.get(turn.end_name)!;
      context.moveTo(joint.x, joint.y);
      context.lineTo(end.x, end.y);
    }
    context.stroke();
    context.setLineDash([]);
    // The limbs turning (turned, at the end): orange lines and a dot at each turned mark.
    context.strokeStyle = TURNED_LIMB_STYLE;
    context.fillStyle = TURNED_LIMB_STYLE;
    context.lineWidth = 2 / canvas_scale;
    context.beginPath();
    for (const turn of animation.segment_turns) {
      const joint = marks_now.get(turn.joint_name)!;
      const end = marks_now.get(turn.end_name)!;
      context.moveTo(joint.x, joint.y);
      context.lineTo(end.x, end.y);
    }
    context.stroke();
    for (const turn of animation.segment_turns) {
      const end = marks_now.get(turn.end_name)!;
      context.beginPath();
      context.arc(end.x, end.y, 3.5 / canvas_scale, 0, 2 * Math.PI);
      context.fill();
    }
    // The angle each segment has turned so far, in degrees, beside its middle.
    context.font = `${12 / canvas_scale}px system-ui, sans-serif`;
    context.lineWidth = 3 / canvas_scale;
    context.strokeStyle = "#ffffff";
    for (const turn of animation.segment_turns) {
      if (!turn.has_direction_at_both_ends) continue;
      if (Math.min(turn.drawn_length_pixels, turn.turned_length_pixels) < SHORTEST_SEGMENT_WITH_ANGLE_TEXT_PIXELS) continue;
      const joint = marks_now.get(turn.joint_name)!;
      const end = marks_now.get(turn.end_name)!;
      const degrees = Math.abs(turn.turn_angle * t) * 180 / Math.PI;
      const text = `${degrees.toFixed(0)}°`;
      const text_x = (joint.x + end.x) / 2 + 6 / canvas_scale;
      const text_y = (joint.y + end.y) / 2;
      context.strokeText(text, text_x, text_y);
      context.fillText(text, text_x, text_y);
    }
  }
}

// ---- editing ------------------------------------------------------------------------------

function remember_for_undo(): void {
  if (marks_file === null) return;
  end_turned_marks_display();
  undo_stack.push({ kind: "marks", file: structuredClone(marks_file) });
  update_everything();
}

function save_marks_file(): void {
  if (marks_file === null) return;
  const file_to_save = structuredClone(marks_file);
  void save_after_earlier_saves(async () => {
    const is_saved = await save_fit_landmarks_file(FIGURE_DRAWING_SETUP.marks_file_name, file_to_save);
    if (is_saved) {
      save_message = `saved ${new Date().toLocaleTimeString()}`;
      failure_message = "";
    } else {
      failure_message = `saving ${FIGURE_DRAWING_SETUP.marks_file_name} failed (see the console)`;
    }
    update_status();
  });
}

function marks_edited(): void {
  end_turned_marks_display();
  adding_message = "";
  save_marks_file();
  update_everything();
  fitted_trunk.marks_changed();
}

function undo_mark_edit(): void {
  const previous = undo_stack.pop();
  if (previous === undefined) return;
  end_turned_marks_display();
  if (previous.kind === "model point") {
    model_message = `undoing the move of model point ${previous.vertex_name}…`;
    update_everything();
    void model_points_pane.move_point_to(previous.vertex_name, previous.position_before).then((is_saved) => {
      // NOTE: a refused undo goes back on the stack, so it can be tried again.
      if (!is_saved) undo_stack.push(previous);
      update_everything();
      void fitted_trunk.load_documents();
    });
    return;
  }
  if (marks_file === null) return;
  replace_marks_file(previous.file);
  marks_edited();
}

function reset_marks(): void {
  if (marks_file === null) return;
  remember_for_undo();
  replace_marks_file(FIGURE_DRAWING_SETUP.starting_marks_file());
  marks_edited();
}

// NOTE: with more or fewer added marks in the new file, the index of a selected added mark may
// be another mark's, or no mark's.
function replace_marks_file(file: FigureDrawingMarksFile): void {
  const new_page_marks = page_marks_of_file(file);
  if (selected_added_mark() !== null && new_page_marks.length !== page_marks.length) selected_mark_index = null;
  marks_file = file;
  page_marks = new_page_marks;
}

// NOTE: the name field is left first: a name still being typed belongs to the mark selected
// until now.
function select_mark(mark_index: number | null): void {
  mark_name_field.blur();
  selected_mark_index = mark_index;
  update_everything();
}

function selected_page_mark(): PageMark | null {
  if (selected_mark_index === null) return null;
  return page_marks[selected_mark_index];
}

// The selected body mark, null when nothing or another kind of mark is selected.
function selected_body_mark(): FigureBodyMark | null {
  const page_mark = selected_page_mark();
  if (marks_file === null || page_mark === null || page_mark.kind !== "body") return null;
  return marks_file.body_marks[page_mark.body_mark_index];
}

function selected_added_mark(): FigureAddedMark | null {
  const page_mark = selected_page_mark();
  if (marks_file === null || page_mark === null || page_mark.kind !== "added") return null;
  return added_mark_at(marks_file, page_mark.added_mark_index);
}

// Not a frame mark, and not one that is removed already.
function selected_mark_can_be_removed(): boolean {
  const page_mark = selected_page_mark();
  if (marks_file === null || page_mark === null || page_mark.kind === "frame") return false;
  return !page_mark_is_removed(marks_file, page_mark);
}

function remove_selected_mark(): void {
  const page_mark = selected_page_mark();
  if (marks_file === null || page_mark === null || !selected_mark_can_be_removed()) return;
  if (page_mark.kind === "body") remove_body_mark(marks_file, marks_file.body_marks[page_mark.body_mark_index].name, remember_for_undo);
  if (page_mark.kind === "skin") remove_skin_mark(marks_file, skin_marks_of_marks_file(marks_file)[page_mark.skin_mark_index].name, remember_for_undo);
  if (page_mark.kind === "added") delete_added_mark(marks_file, page_mark.added_mark_index);
  marks_edited();
}

function add_removed_body_mark_back(name: BodyLandmarkName): void {
  if (marks_file === null) return;
  add_body_mark_back(marks_file, name, remember_for_undo);
  marks_edited();
}

function add_removed_skin_mark_back(name: FigureSkinMarkName): void {
  if (marks_file === null) return;
  add_skin_mark_back(marks_file, name, remember_for_undo);
  marks_edited();
}

// ---- the added marks ------------------------------------------------------------------------

function delete_added_mark(file: FigureDrawingMarksFile, added_mark_index: number): void {
  remember_for_undo();
  console.log(`${PAGE_NAME}: added mark "${added_mark_at(file, added_mark_index).name}" deleted`);
  file.added_marks!.splice(added_mark_index, 1);
  selected_mark_index = null;
  page_marks = page_marks_of_file(file);
}

// A skin mark's name is taken with and without the number the page shows before it.
function taken_mark_names(file: FigureDrawingMarksFile): Set<string> {
  const shown_names = page_marks.map((page_mark) => page_mark_name(file, page_mark));
  const skin_mark_names = skin_marks_of_marks_file(file).map((mark) => mark.name);
  return new Set([...shown_names, ...skin_mark_names]);
}

// Why a mark cannot be added at a tapped place; null = it can.
function reason_not_to_add_at(tapped: TappedManPoint | null): string | null {
  if (tapped === null) return "the tap met neither the man's skin nor a bone";
  if (tapped.part === "head") return "that is the skull, which this fit does not move; a mark can be added on the trunk, arms and legs only";
  if (fitted_trunk.fit() === null) return "a new mark starts where the fit puts its point: \"fitted body\" must be ticked and the fit must work";
  return null;
}

// Its place on the drawing is where the fitted and turned body has the point now,
// so the new mark moves nothing until it is dragged. After a refused tap, adding stays armed
// for another one.
function add_mark_at_tapped_place(tapped: TappedManPoint | null, is_nearer_to_front_view: boolean): void {
  const refusal = reason_not_to_add_at(tapped);
  const fit = fitted_trunk.fit();
  if (refusal !== null) {
    adding_message = `nothing added: ${refusal}`;
    console.log(`${PAGE_NAME}: ${adding_message}`);
    update_status();
    return;
  }
  if (marks_file === null || tapped === null || tapped.part === "head" || fit === null) return;
  const man_position = added_mark_man_position(tapped.position);
  const is_on_bone = tapped.surface === "bone";
  const place_on_man: Pick<FigureAddedMark, "man_position" | "surface" | "turns_with"> = { man_position, surface: tapped.surface };
  set_man_part_of_mark(place_on_man, tapped.part);
  const added_mark: FigureAddedMark = {
    name: first_free_landmark_name(taken_mark_names(marks_file), (marks_file.added_marks ?? []).length),
    ...place_on_man,
    ...mark_place_pixels_of_world(fit.frame, fitted_position_of_added_mark(fit, place_on_man)),
    read_from_front: is_on_bone || is_nearer_to_front_view,
    read_from_side: is_on_bone || !is_nearer_to_front_view,
  };
  remember_for_undo();
  marks_file.added_marks = [...(marks_file.added_marks ?? []), added_mark];
  page_marks = page_marks_of_file(marks_file);
  selected_mark_index = page_marks.length - 1;
  mark_adding.is_adding_landmark = false;
  console.log(`${PAGE_NAME}: added mark "${added_mark.name}"`, added_mark);
  marks_edited();
}

function added_mark_note(mark: FigureAddedMark): string {
  const limb_text = mark.turns_with === undefined ? "" : `, turned with the ${mark.turns_with.replace("_", " ")}`;
  return `added on the man's ${mark.surface}${limb_text}`;
}

function rename_selected_mark(typed_name: string): void {
  const added_mark = selected_added_mark();
  if (marks_file === null || added_mark === null) return;
  const name = typed_name.trim();
  if (name === "" || name === added_mark.name) {
    mark_name_field.value = added_mark.name;
    return;
  }
  if (taken_mark_names(marks_file).has(name)) {
    adding_message = `not renamed: there is a mark named "${name}" already`;
    mark_name_field.value = added_mark.name;
    update_status();
    return;
  }
  remember_for_undo();
  added_mark.name = name;
  marks_edited();
}

function added_points_on_man(): AddedPoint[] {
  const selected_mark = selected_added_mark();
  return (marks_file?.added_marks ?? []).map((mark) => ({
    mark_name: mark.name,
    world_position: mark.man_position,
    is_on_midline: added_mark_is_on_midline(mark),
    is_selected: mark === selected_mark,
  }));
}

function select_added_mark(mark_name: string): void {
  if (marks_file === null) return;
  const file = marks_file;
  select_mark(page_marks.findIndex((page_mark) => page_mark.kind === "added" && added_mark_at(file, page_mark.added_mark_index).name === mark_name));
}

function added_mark_named(mark_name: string): FigureAddedMark {
  return marks_file!.added_marks!.find((mark) => mark.name === mark_name)!;
}

function move_added_mark_on_man(mark_name: string, position: V3): void {
  added_mark_named(mark_name).man_position = added_mark_man_position(position);
}

// The mark may have been dragged onto another part of the man: from now on it is fitted and
// turned with that part.
function end_drag_of_added_mark_on_man(mark_name: string): void {
  const added_mark = added_mark_named(mark_name);
  const surface = added_mark.surface === "skin" ? fitted_trunk.man_skin() : model_points_pane.man_bones();
  if (surface === null) {
    undo_mark_edit();
    adding_message = `"${mark_name}" put back: the man's ${added_mark.surface} is not loaded, so the part it was moved to is not known`;
    console.error(`${PAGE_NAME}: ${adding_message}`);
    update_status();
    return;
  }
  const part_before = marked_man_part_of_mark(added_mark);
  const part = nearest_man_part(added_mark.man_position, surface, part_before);
  if (part !== part_before) console.log(`${PAGE_NAME}: added mark "${mark_name}" moved from the man's ${part_before} to his ${part}`);
  set_man_part_of_mark(added_mark, part);
  marks_edited();
}

// The views are fitted to their boxes when they start, so the boxes get their shape first.
document.getElementById("figure_front_view")!.style.aspectRatio = FIGURE_DRAWING_SETUP.front_view_aspect_ratio;
document.getElementById("figure_side_view")!.style.aspectRatio = FIGURE_DRAWING_SETUP.side_view_aspect_ratio;
document.getElementById("plate_missing_note")!.textContent = `The drawing (public${FIGURE_DRAWING_SETUP.image.url}) is not there.`;

const plate_views = start_plate_views(
  FIGURE_DRAWING_VIEWS_LAYOUT,
  [{ front_view_id: "figure_front_view", profile_view_id: "figure_side_view", shown: () => null, marks: "editable", on_surface_skin_strokes_highlighted: false }],
  figure_drawing_adapter,
  {
    is_editable: () => marks_file !== null,
    on_drag_started: remember_for_undo,
    on_dragged: update_everything,
    on_drag_ended: marks_edited,
    on_landmark_selected: select_mark,
    landmark_adding_on_views: null,
  },
);

// ---- the model pane -------------------------------------------------------------------------

// The selected body mark's name, which the model pane shows selected too.
function selected_body_landmark_name(): BodyLandmarkName | null {
  const body_mark = selected_body_mark();
  if (body_mark === null) return null;
  return body_mark.name;
}

// The spots on the man, numbered as their marks are on the drawing.
function labelled_skin_spots(): LabelledSkinSpot[] {
  if (marks_file === null) return [];
  const skin_marks = skin_marks_of_marks_file(marks_file);
  const selected_mark = selected_page_mark();
  return fitted_trunk.skin_spots_on_man().map((spot) => {
    const skin_mark_index = skin_marks.findIndex((mark) => mark.name === spot.mark_name);
    const is_selected = selected_mark !== null && selected_mark.kind === "skin" && selected_mark.skin_mark_index === skin_mark_index;
    return { mark_name: spot.mark_name, label: String(skin_mark_index + 1), world_position: spot.world_position, is_selected };
  });
}

const model_skin_opacity_slider = document.getElementById("model_skin_opacity") as HTMLInputElement;

const model_points_pane = start_model_points_pane(document.getElementById("model_view")!, {
  page_name: PAGE_NAME,
  template_document_name: TEMPLATE_DOCUMENT_NAME,
  selected_point_name: selected_body_landmark_name,
  man_skin: fitted_trunk.man_skin,
  skin_spots: labelled_skin_spots,
  skin_opacity: () => Number(model_skin_opacity_slider.value),
  on_skin_spot_selected: (mark_name) => {
    if (marks_file === null) return;
    const skin_mark_index = skin_marks_of_marks_file(marks_file).findIndex((mark) => mark.name === mark_name);
    select_mark(page_marks.findIndex((page_mark) => page_mark.kind === "skin" && page_mark.skin_mark_index === skin_mark_index));
  },
  added_points: added_points_on_man,
  is_adding_mark: () => mark_adding.is_adding_landmark,
  on_man_tapped_while_adding: add_mark_at_tapped_place,
  on_added_point_selected: select_added_mark,
  on_added_point_drag_started: remember_for_undo,
  on_added_point_dragged: move_added_mark_on_man,
  on_added_point_drag_ended: end_drag_of_added_mark_on_man,
  on_point_selected: (vertex_name) => {
    if (marks_file === null) return;
    const mark_index = page_marks.findIndex((page_mark) => page_mark.kind === "body" && marks_file!.body_marks[page_mark.body_mark_index].name === vertex_name);
    if (mark_index >= 0) select_mark(mark_index);
  },
  on_point_moved: (vertex_name, position_before) => {
    end_turned_marks_display();
    undo_stack.push({ kind: "model point", vertex_name, position_before });
    update_everything();
    void fitted_trunk.load_documents();
  },
  on_status: (message) => {
    model_message = message;
    update_status();
  },
});
document.getElementById("model_front_button")!.addEventListener("click", model_points_pane.show_front_view);
document.getElementById("model_side_button")!.addEventListener("click", model_points_pane.show_side_view);
model_skin_opacity_slider.addEventListener("input", model_points_pane.draw);
// Of the drawing editor's hotkeys only `snap_camera` works here, wherever the mouse is.
window.addEventListener("keydown", (event) => {
  if (keyboard_is_typing_into_a_field()) return;
  const action = hotkey_action_of_key_press(event, /* something_is_selected */ false);
  if (action !== "snap_camera") return;
  if (event.repeat) return;
  event.preventDefault();
  model_points_pane.snap_camera();
});

// ---- the table ------------------------------------------------------------------------------

type ReadFrom = "both views" | "front only" | "side only" | "guess";
const READ_FROM_CHOICES: readonly ReadFrom[] = ["both views", "front only", "side only", "guess"];

function read_from_of_mark_place(mark: FigureMarkPlace): ReadFrom {
  if (mark.read_from_front && mark.read_from_side) return "both views";
  if (mark.read_from_front) return "front only";
  if (mark.read_from_side) return "side only";
  return "guess";
}

function set_read_from_of_mark_place(mark: FigureMarkPlace, read_from: ReadFrom): void {
  mark.read_from_front = read_from === "both views" || read_from === "front only";
  mark.read_from_side = read_from === "both views" || read_from === "side only";
}

function read_from_select(page_mark: PageMark, place: FigureMarkPlace): HTMLSelectElement {
  const select = document.createElement("select");
  for (const choice of READ_FROM_CHOICES) select.appendChild(new Option(choice, choice));
  select.value = read_from_of_mark_place(place);
  select.addEventListener("change", () => {
    remember_for_undo();
    // The undo copy is taken; the mark is found again in the file as it is now.
    const current_mark = mark_in_both_views(marks_file!, page_mark)!;
    set_read_from_of_mark_place(current_mark.place, select.value as ReadFrom);
    marks_edited();
  });
  return select;
}

function update_mark_table(): void {
  const tbody = document.querySelector("#mark_table tbody")!;
  tbody.textContent = "";
  if (marks_file === null) return;
  page_marks.forEach((page_mark, mark_index) => {
    const row = document.createElement("tr");
    row.dataset.markName = page_mark_name(marks_file!, page_mark);
    if (mark_index === selected_mark_index) row.classList.add("selected");
    // A tap on a row selects its mark (a removed mark has none in the views to tap); not a tap
    // on its drop-down or button, which redrawing the table would close.
    row.addEventListener("click", (event) => {
      if ((event.target as HTMLElement).closest("select, button") !== null) return;
      select_mark(mark_index);
    });
    const add_cell = (text: string): HTMLTableCellElement => {
      const cell = row.appendChild(document.createElement("td"));
      cell.textContent = text;
      return cell;
    };
    // NOTE: shown in whole pixels: an added mark starts where the fit puts it, between two.
    const add_cells_of_mark_in_both_views = (mark: MarkInBothViews): void => {
      const place = mark.place;
      add_cell(page_mark_name(marks_file!, page_mark));
      // A one-view mark's other coordinate comes from the man: its kept pixel number is unused.
      let half_width_text = String(Math.round(place.front_half_width_pixels));
      if (body_mark_is_side_only(place)) half_width_text = "from the man";
      if (mark.is_on_midline) half_width_text = "midline";
      let side_column_text = String(Math.round(place.side_column_pixels));
      if (body_mark_is_front_only(place)) side_column_text = "from the man";
      add_cell(half_width_text);
      add_cell(String(Math.round(place.row_pixels)));
      add_cell(side_column_text);
      row.appendChild(document.createElement("td")).appendChild(read_from_select(page_mark, place));
    };
    const add_cells_of_removed_mark = (on_add_back: () => void): void => {
      row.classList.add("removed");
      add_cell(page_mark_name(marks_file!, page_mark));
      add_cell("removed");
      add_cell("");
      add_cell("");
      const add_back_button = document.createElement("button");
      add_back_button.textContent = "add back";
      add_back_button.className = "add_back_button";
      add_back_button.addEventListener("click", on_add_back);
      row.appendChild(document.createElement("td")).appendChild(add_back_button);
    };
    let removed_note = "removed: the fit leaves it out; \"add back\" puts its mark at the starting place";
    const is_removed = page_mark_is_removed(marks_file!, page_mark);
    if (page_mark.kind === "body" && is_removed) {
      const body_mark = marks_file!.body_marks[page_mark.body_mark_index];
      add_cells_of_removed_mark(() => add_removed_body_mark_back(body_mark.name));
      if (body_landmark_is_turned_limb_point(body_mark.name)) {
        removed_note += ". A limb point: the limb segments touching it are not turned or sized by the drawing, they take the man's direction and his length scaled by the figure's height";
      }
      add_cell(removed_note).className = "note";
    } else if (page_mark.kind === "body") {
      add_cells_of_mark_in_both_views(mark_in_both_views(marks_file!, page_mark)!);
      add_cell(marks_file!.body_marks[page_mark.body_mark_index].note).className = "note";
    } else if (page_mark.kind === "added") {
      add_cells_of_mark_in_both_views(mark_in_both_views(marks_file!, page_mark)!);
      add_cell(added_mark_note(added_mark_at(marks_file!, page_mark.added_mark_index))).className = "note";
    } else if (page_mark.kind === "skin" && is_removed) {
      const skin_mark = skin_marks_of_marks_file(marks_file!)[page_mark.skin_mark_index];
      add_cells_of_removed_mark(() => add_removed_skin_mark_back(skin_mark.name));
      add_cell(removed_note).className = "note";
    } else if (page_mark.kind === "skin") {
      const skin_mark = skin_marks_of_marks_file(marks_file!)[page_mark.skin_mark_index];
      const is_front_mark = skin_mark.view === "front";
      add_cell(page_mark_name(marks_file!, page_mark));
      add_cell(is_front_mark ? String(skin_mark.column_pixels - marks_file!.frame_marks.front_midline_column_pixels) : "");
      add_cell(String(skin_mark.row_pixels));
      add_cell(is_front_mark ? "" : String(skin_mark.column_pixels));
      add_cell(`skin, ${skin_mark.view} view`);
      add_cell("").className = "note";
    } else {
      const pixel = frame_mark_pixel(marks_file!, page_mark.frame_mark_name, page_mark.frame_mark_name.startsWith("front"))!;
      add_cell(page_mark.frame_mark_name);
      add_cell("");
      add_cell(String(pixel.y));
      add_cell(page_mark.frame_mark_name === "side ear canal" ? String(pixel.x) : "");
      add_cell("frame");
      add_cell("").className = "note";
    }
    tbody.appendChild(row);
  });
}

function update_frame_text(): void {
  const frame_text = document.getElementById("frame_text")!;
  const frame = current_frame();
  if (frame === null || marks_file === null) {
    frame_text.textContent = "";
    return;
  }
  const height = figure_height_world(frame, marks_file);
  const pit_of_neck = marks_file.body_marks.find((mark) => mark.name === "pit_of_neck" && !body_mark_is_removed(mark));
  const pit_text = pit_of_neck === undefined ? "" : `; pit of the neck at y ${(body_mark_world_position(frame, pit_of_neck).y * MM_PER_METER).toFixed(1)} mm`;
  frame_text.textContent =
    `frame: figure head ${frame.figure_head_height_pixels} px = Loomis head ${(frame.head_height_world * MM_PER_METER).toFixed(1)} mm, ` +
    `${frame.pixels_per_world_unit.toFixed(1)} px per meter; figure ${(height * MM_PER_METER).toFixed(1)} mm = ${(height / frame.head_height_world).toFixed(2)} heads; ` +
    `midline column ${frame.front_midline_column_pixels}, ear canal column ${frame.side_ear_canal_column_pixels}, side rows = front rows + ${frame.side_row_offset_pixels}; ` +
    `y = 0 at front row ${front_row_of_world_y(frame, 0).toFixed(1)}${pit_text}`;
}

function update_status(): void {
  const messages: string[] = [];
  if (failure_message !== "") messages.push(failure_message);
  else if (marks_file === null) messages.push("loading the marks…");
  if (adding_message !== "") messages.push(adding_message);
  if (save_message !== "") messages.push(save_message);
  if (model_message !== "") messages.push(model_message);
  if (turned_marks_message !== "") messages.push(turned_marks_message);
  messages.push(...fitted_trunk.messages());
  fit_status.textContent = messages.join(" | ");
  const selected_mark = selected_page_mark();
  let selected_name: string | null = null;
  if (marks_file !== null && selected_mark !== null) selected_name = page_mark_name(marks_file, selected_mark);
  update_landmark_name_field(mark_name_field, selected_name, /* can_be_renamed */ selected_added_mark() !== null);
  update_add_landmark_button(add_mark_button, mark_adding.is_adding_landmark, "tap the man's body…");
  add_mark_button.disabled = marks_file === null;
  (document.getElementById("undo_mark_edit_button") as HTMLButtonElement).disabled = undo_stack.length === 0;
  remove_mark_button.disabled = !selected_mark_can_be_removed();
}

function update_everything(): void {
  plate_views.draw();
  model_points_pane.draw();
  update_mark_table();
  update_frame_text();
  update_status();
}

// ---- wiring ---------------------------------------------------------------------------------

document.getElementById("undo_mark_edit_button")!.addEventListener("click", undo_mark_edit);
document.getElementById("reset_marks_button")!.addEventListener("click", reset_marks);
remove_mark_button.addEventListener("click", remove_selected_mark);
attach_landmark_adding_switch(mark_adding, add_mark_button, mark_name_field, () => {
  adding_message = "";
  update_status();
});
attach_landmark_name_field(mark_name_field, rename_selected_mark);
turned_marks_button.addEventListener("click", toggle_turned_marks);
const fitted_trunk_box = document.getElementById("fitted_trunk_visible") as HTMLInputElement;
fitted_trunk_box.addEventListener("change", () => fitted_trunk.set_shown(fitted_trunk_box.checked));
const write_trial_button = document.getElementById("write_fitted_body_trial_button") as HTMLButtonElement;
write_trial_button.addEventListener("click", async () => {
  write_trial_button.disabled = true;
  await fitted_trunk.write_trial_document();
  write_trial_button.disabled = false;
});

async function load_marks(): Promise<void> {
  const [loaded_marks_file, loomis_file] = await Promise.all([fetch_figure_drawing_marks_file(), fetch_fit_landmarks_file(LOOMIS_GIRL_FIT_LANDMARKS_NAME)]);
  if (loaded_marks_file === null) {
    failure_message = `could not load ${FIGURE_DRAWING_SETUP.marks_file_name} (is the server running?); nothing will be saved`;
    update_everything();
    return;
  }
  try {
    // A file saved before there were skin marks gets the starting ones, to be dragged.
    move_skin_marks_to_their_own_field(loaded_marks_file);
    page_marks = page_marks_of_file(loaded_marks_file);
    if (loomis_file !== null) loomis_chin_row_pixels = loomis_chin_bottom_row_pixels(loomis_file);
    else failure_message = "could not load the Loomis landmarks: the frame numbers are not shown";
    marks_file = loaded_marks_file;
    plate_views.fit_and_draw(); // at the loaded marks' row offset between the views
    console.log(`${PAGE_NAME}: ${loaded_marks_file.body_marks.length} body marks loaded`);
  } catch (error) {
    failure_message = String(error);
    console.error(`${PAGE_NAME}: `, error);
  }
  update_everything();
}

update_everything();
// NOTE: a browser can restore the box ticked on a reload.
fitted_trunk.set_shown(fitted_trunk_box.checked);
void load_marks().then(fitted_trunk.load_documents);
