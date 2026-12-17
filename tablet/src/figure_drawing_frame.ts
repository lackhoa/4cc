// The figure drawing: its setup (FIGURE_DRAWING_SETUP), its marks file with remove and add back,
// and its frame (plan-body-landmarks.md step 5): how a pixel of the owner's
// figure drawing (public/figure-front-and-side.jpg, a front view and a side view of one
// figure, side by side) maps into the world frame the Loomis girl head is fitted in
// (loomis_girl_plate.ts: meters, y up, z towards the face, x >= 0 the figure's left).
//
// Four frame marks, kept in the figure's marks file with the body marks:
//  - the head's top row and the chin's bottom row, in each view (the two views are not
//    drawn at exactly the same height, so each view keeps its own pair);
//  - the front view's midline column;
//  - the side view's ear canal column (the Loomis frame's z = 0 is the porion, the top of
//    the ear canal).
// Scale: the figure's head height in pixels (the mean of the two views) is the Loomis
// girl's head height in world units (head top = the plate's box top line, chin bottom =
// the "chin bottom" landmark's row), so the figure's head is the same size as the fitted
// head. Each view's chin row maps to the Loomis chin's world height.
//
// The same marks can be tied to another head (figure_drawing_frame_of_head): its height, its
// chin's height and the depth of its ear canal take the place of the Loomis girl's. The
// character's own head gives them in body_onto_head.ts.
//
// A body mark keeps one row, read in front-view rows; the side view shows it shifted by
// the difference of the two views' chin rows.
// No DOM here: scripts run this under node.
import { BODY_LANDMARK_NAMES, BodyLandmark, BodyLandmarkName, template_named_vertex_world_position } from "./body_landmarks";
import { TabletDocument, vertex_world_position } from "./document";
import { read_marks_file_from_server } from "./fit_page_server_files";
import { LimbName, LimbPartName } from "./limb_bone_names";
import { FitLandmarksFile, PIXELS_PER_WORLD_UNIT, PlateRegion, WORLD_Y_ZERO_ROW_PIXELS } from "./loomis_girl_plate";
import { V2, V3, v3 } from "./math";

// ---- the figure drawing setup ---------------------------------------------------------

// Everything that belongs to one figure drawing, read by the body page, the fit
// (body_onto_head.ts) and checks/check_body_onto_head.ts: another drawing is another record.
// Rows and columns are pixels of the drawing. What belongs to the character (her head
// document, the trial document) or to the man (his point and line ids) is not in it.
export type FigureDrawingSetup = {
  image: { url: string; width_pixels: number; height_pixels: number }; // a file in public/
  marks_file_name: string; // fit-landmarks/<name>.json
  front_region: PlateRegion; // what each view shows when it is fitted
  side_region: PlateRegion;
  // Width over height of each view's box on the page.
  front_view_aspect_ratio: string;
  side_view_aspect_ratio: string;
  // NOTE: it only sets the 3D camera of the page's views, which draw no 3D document, so it need
  // not follow the frame marks.
  view_camera_pixels_per_world_unit: number;
  // The marks the page shows while the server has no marks file, and what "reset" goes back to;
  // a new copy at every call.
  starting_marks_file: () => FigureDrawingMarksFile;
  starting_skin_marks: () => FigureSkinMark[];
  // The drawing's head in the side view, read off it: the front of the chin at the chin row, and
  // the back of the head at the row of BACK_OF_HEAD_RIM_VERTEX (body_onto_head.ts).
  drawn_chin_front_column_pixels: number;
  drawn_back_of_head_column_pixels: number;
  // How far the character's ear canal stands from the ear canal column mark (minus = towards the
  // face). It belongs to the drawing together with her head: another head needs another shift.
  ear_canal_column_shift_pixels: number;
};

export const FIGURE_DRAWING_SETUP: FigureDrawingSetup = {
  image: { url: "/figure-front-and-side.jpg", width_pixels: 2379, height_pixels: 2451 },
  marks_file_name: "figure-drawing-body",
  // The drawing has the front view around columns 1150-1800 and the side view around
  // 1950-2379, the figure from row 60 to 1650.
  front_region: { left: 1150, top: 60, width: 650, height: 1590 },
  side_region: { left: 1900, top: 60, width: 479, height: 1590 },
  front_view_aspect_ratio: "650 / 1590",
  side_view_aspect_ratio: "480 / 1590",
  view_camera_pixels_per_world_unit: 1175,
  starting_marks_file: starting_figure_drawing_marks_file,
  starting_skin_marks,
  drawn_chin_front_column_pixels: 2090,
  drawn_back_of_head_column_pixels: 2300,
  // With her ear canal on the mark itself, her chin lands 32.5 pixels behind the drawn one and
  // her back of the head 17.7 pixels behind it. This is their mean: the two heads then differ by
  // the same 7 pixels at the chin and at the back.
  ear_canal_column_shift_pixels: -25,
};

// The Loomis plate's box top line, which touches the top of the girl's head, as read off
// the plate (loomis-girl-front-and-profile.webp: the line slopes from row 40 to 44; row 42
// near the front view's head).
export const LOOMIS_HEAD_TOP_ROW_PIXELS = 42;

// ---- the marks file -------------------------------------------------------------------

// Rows and columns are pixels of the figure drawing.
export type FigureDrawingFrameMarks = {
  front_head_top_row_pixels: number;
  front_chin_row_pixels: number;
  side_head_top_row_pixels: number;
  side_chin_row_pixels: number;
  front_midline_column_pixels: number;
  side_ear_canal_column_pixels: number;
  side_ear_canal_row_pixels: number; // where the ear mark is drawn; not used by the frame
};

// A mark's place on the drawing, in both views, and which of them it was read from.
//  - front_half_width_pixels: distance from the front midline; not used for a midline
//    point (x = 0 on the template), which sits on the midline.
//  - row_pixels: front-view row.
//  - side_column_pixels: column in the side view.
//  - read_from_front / read_from_side: the mark was placed by looking at that view; a
//    coordinate no view gave is a guess. With one of the two only, the fit takes the other
//    view's coordinate from the man (body_mark_fit_position) and that view does not draw
//    the mark; its pixel number is kept, unused.
export type FigureMarkPlace = {
  front_half_width_pixels: number;
  row_pixels: number;
  side_column_pixels: number;
  read_from_front: boolean;
  read_from_side: boolean;
};

// One body landmark's mark on the drawing.
//  - note: what the mark was read from, and what was doubtful.
//  - is_removed: the owner removed the landmark on the page (plan-body-landmarks.md Q14):
//    the views draw no mark for it and the fit leaves it out; its numbers stay as they were,
//    unused. Absent (an older file too) = not removed.
export type FigureBodyMark = FigureMarkPlace & {
  name: BodyLandmarkName;
  note: string;
  is_removed?: true;
};

export function body_mark_is_removed(mark: FigureBodyMark): boolean {
  return mark.is_removed === true;
}

// A place on the drawn edge of the trunk's skin: the fitted body's edge goes through it in its
// view (body_skin_marks.ts). Rows are front-view rows in both views, as in FigureBodyMark.
// is_removed: the fit leaves it out, as in FigureBodyMark.
export type FigureSkinMarkName =
  | "shoulder_outer_edge" | "chest_side_under_armpit" | "waist_side" | "hip_side"
  | "chest_front" | "waist_front" | "belly_front" | "back_at_shoulder_blade" | "back_at_sacrum" | "buttock";

export type FigureSkinMark = {
  name: FigureSkinMarkName;
  view: "front" | "side";
  column_pixels: number;
  row_pixels: number;
  is_removed?: true;
};

// A mark the owner added on the page: a point of the man and where the drawing has it.
// man_position is in the man's own space, on his stored side (x >= 0); a point of his midline
// has x = 0 exactly (added_mark_man_position) and then front_half_width_pixels is not used.
export type FigureAddedMark = FigureMarkPlace & {
  name: string;
  man_position: V3;
  surface: "skin" | "bone"; // what of the man the point was put on
  // What the mark turns with when it is on an arm or a leg (src/limb_turns.ts): the limb for a
  // mark on the skin, the bone's part for one on a bone. Missing: the mark is not on a limb.
  // Set again from man_position when the mark has been dragged on the man.
  turns_with?: MarkedLimb;
};
export type MarkedLimb = LimbName | LimbPartName;

// The file tablet/fit-landmarks/figure-drawing-body.json.
export type FigureDrawingMarksFile = {
  version: 1;
  frame_marks: FigureDrawingFrameMarks;
  body_marks: FigureBodyMark[];
  skin_marks?: FigureSkinMark[]; // missing: skin_marks_of_marks_file
  outline_marks?: FigureSkinMark[]; // an older file's name for skin_marks
  added_marks?: FigureAddedMark[]; // missing: none
};

const ADDED_MARK_ON_MIDLINE_DISTANCE_WORLD = 0.005;

// The man's point of an added mark for a point picked on him: on his stored side, and on the
// midline when it is close to it. A point beside the midline and its mirror image would be two
// pairs on nearly one place.
export function added_mark_man_position(picked_position: V3): V3 {
  const x = Math.abs(picked_position.x);
  if (x < ADDED_MARK_ON_MIDLINE_DISTANCE_WORLD) return v3(0, picked_position.y, picked_position.z);
  return v3(x, picked_position.y, picked_position.z);
}

export function added_mark_is_on_midline(mark: FigureAddedMark): boolean {
  return mark.man_position.x === 0;
}

export function skin_marks_of_marks_file(marks_file: FigureDrawingMarksFile): FigureSkinMark[] {
  return marks_file.skin_marks ?? marks_file.outline_marks ?? FIGURE_DRAWING_SETUP.starting_skin_marks();
}

// Puts the skin marks under their own name, so that the next save writes them there.
export function move_skin_marks_to_their_own_field(marks_file: FigureDrawingMarksFile): void {
  marks_file.skin_marks = skin_marks_of_marks_file(marks_file);
  delete marks_file.outline_marks;
}

// The body landmarks that lie on the midline (x = 0 on the template): their mark has a row
// and a side column only.
export const MIDLINE_BODY_LANDMARK_NAMES: readonly BodyLandmarkName[] = ["pit_of_neck", "breastbone_lower_end", "navel_height", "crotch", "neck_base_back", "coccyx_tip"];

export function body_landmark_is_on_midline(name: BodyLandmarkName): boolean {
  return MIDLINE_BODY_LANDMARK_NAMES.includes(name);
}

// ---- the frame ------------------------------------------------------------------------

export type FigureDrawingFrame = {
  pixels_per_world_unit: number;
  head_height_world: number; // the head the frame is tied to, skull top to chin bottom
  figure_head_height_pixels: number; // mean of the two views
  chin_world_y: number; // that head's chin bottom's world height
  front_chin_row_pixels: number;
  side_row_offset_pixels: number; // side-view row minus front-view row of one height
  front_midline_column_pixels: number;
  side_ear_canal_column_pixels: number;
  ear_canal_world_z: number; // the depth the ear canal column stands for (the Loomis head: 0)
};

// The Loomis girl's "chin bottom" mark row (plate pixels). Throws when the Loomis landmarks
// file has no such landmark: the frame would be anchored to nothing.
export function loomis_chin_bottom_row_pixels(loomis_file: FitLandmarksFile): number {
  const chin_bottom = loomis_file.landmarks.find((landmark) => landmark.name === "chin bottom");
  if (chin_bottom === undefined) throw new Error("the Loomis landmarks file has no \"chin bottom\" landmark: the figure drawing's frame needs it");
  return chin_bottom.row_pixels;
}

export function figure_drawing_frame(frame_marks: FigureDrawingFrameMarks, loomis_chin_row_pixels: number): FigureDrawingFrame {
  const loomis_head_height_world = (loomis_chin_row_pixels - LOOMIS_HEAD_TOP_ROW_PIXELS) / PIXELS_PER_WORLD_UNIT;
  const loomis_chin_world_y = (WORLD_Y_ZERO_ROW_PIXELS - loomis_chin_row_pixels) / PIXELS_PER_WORLD_UNIT;
  return figure_drawing_frame_of_head(frame_marks, loomis_head_height_world, loomis_chin_world_y, 0);
}

// The frame in which the figure's head has this head's height, its chin this chin's height and
// its ear canal column this depth (world units).
export function figure_drawing_frame_of_head(frame_marks: FigureDrawingFrameMarks, head_height_world: number, chin_world_y: number, ear_canal_world_z: number): FigureDrawingFrame {
  const front_head_height_pixels = frame_marks.front_chin_row_pixels - frame_marks.front_head_top_row_pixels;
  const side_head_height_pixels = frame_marks.side_chin_row_pixels - frame_marks.side_head_top_row_pixels;
  const figure_head_height_pixels = (front_head_height_pixels + side_head_height_pixels) / 2;
  return {
    pixels_per_world_unit: figure_head_height_pixels / head_height_world,
    head_height_world,
    figure_head_height_pixels,
    chin_world_y,
    front_chin_row_pixels: frame_marks.front_chin_row_pixels,
    side_row_offset_pixels: frame_marks.side_chin_row_pixels - frame_marks.front_chin_row_pixels,
    front_midline_column_pixels: frame_marks.front_midline_column_pixels,
    side_ear_canal_column_pixels: frame_marks.side_ear_canal_column_pixels,
    ear_canal_world_z,
  };
}

export function world_y_of_front_row(frame: FigureDrawingFrame, front_row_pixels: number): number {
  return frame.chin_world_y + (frame.front_chin_row_pixels - front_row_pixels) / frame.pixels_per_world_unit;
}

export function front_row_of_world_y(frame: FigureDrawingFrame, world_y: number): number {
  return frame.front_chin_row_pixels - (world_y - frame.chin_world_y) * frame.pixels_per_world_unit;
}

// A world point as a drawing pixel in the front view (x >= 0 is the figure's left: the
// right of the picture, as on the Loomis plate).
export function front_pixel_of_world(frame: FigureDrawingFrame, p: V3): V2 {
  return { x: frame.front_midline_column_pixels + p.x * frame.pixels_per_world_unit, y: front_row_of_world_y(frame, p.y) };
}

// A world point as a drawing pixel in the side view (the figure faces left: +z is to the
// left of the ear canal).
export function side_pixel_of_world(frame: FigureDrawingFrame, p: V3): V2 {
  return { x: frame.side_ear_canal_column_pixels - (p.z - frame.ear_canal_world_z) * frame.pixels_per_world_unit, y: front_row_of_world_y(frame, p.y) + frame.side_row_offset_pixels };
}

// The world point a body mark stands for, on the stored side (x >= 0); x = 0 exactly for a
// midline point.
export function body_mark_world_position(frame: FigureDrawingFrame, mark: FigureBodyMark): V3 {
  return mark_place_world_position(frame, mark, body_landmark_is_on_midline(mark.name));
}

export function added_mark_world_position(frame: FigureDrawingFrame, mark: FigureAddedMark): V3 {
  return mark_place_world_position(frame, mark, added_mark_is_on_midline(mark));
}

function mark_place_world_position(frame: FigureDrawingFrame, place: FigureMarkPlace, is_on_midline: boolean): V3 {
  let x = place.front_half_width_pixels / frame.pixels_per_world_unit;
  if (is_on_midline) x = 0;
  const y = world_y_of_front_row(frame, place.row_pixels);
  const z = world_z_of_side_column(frame, place.side_column_pixels);
  return v3(x, y, z);
}

// Where a mark stands for a world point on the stored side, in both views.
export function mark_place_pixels_of_world(frame: FigureDrawingFrame, position: V3): Pick<FigureMarkPlace, "front_half_width_pixels" | "row_pixels" | "side_column_pixels"> {
  return {
    front_half_width_pixels: Math.max(0, position.x * frame.pixels_per_world_unit),
    row_pixels: front_row_of_world_y(frame, position.y),
    side_column_pixels: side_pixel_of_world(frame, position).x,
  };
}

export function world_z_of_side_column(frame: FigureDrawingFrame, side_column_pixels: number): number {
  return frame.ear_canal_world_z + (frame.side_ear_canal_column_pixels - side_column_pixels) / frame.pixels_per_world_unit;
}

// A mark seen in one view only (plan-body-landmarks.md Q16): "front only" is read from the
// front view and not the side, "side only" the other way round. "both views" and "guess"
// (read from neither) are drawn in both views.
export function body_mark_is_front_only(mark: FigureMarkPlace): boolean {
  return mark.read_from_front && !mark.read_from_side;
}

export function body_mark_is_side_only(mark: FigureMarkPlace): boolean {
  return mark.read_from_side && !mark.read_from_front;
}

// Whether the page draws the mark in this view: not in the view a one-view mark is not seen in.
export function body_mark_is_drawn_in_view(mark: FigureMarkPlace, is_front_view: boolean): boolean {
  if (is_front_view) return !body_mark_is_side_only(mark);
  return !body_mark_is_front_only(mark);
}

// The world point the fit takes for a body mark: body_mark_world_position, except that a
// one-view mark takes the coordinate its unseen view would give from the man's own point,
// scaled by height_ratio (figure_to_man_height_ratio), so the fit does not move the landmark
// in the direction the drawing does not show:
//  - "front only": the depth from the ear canal = the man's depth from his times height_ratio;
//  - "side only": x = the man's x times height_ratio (0 still for a midline point).
// The height (y) is always the mark's row, read in the one view it is seen in.
// NOTE: the scaling origin is the midline (x = 0 in both) and the ear canal (porion): z = 0 in
// the man's Frankfurt frame, ear_canal_world_z in the drawing's.
export function body_mark_fit_position(frame: FigureDrawingFrame, mark: FigureBodyMark, template_document: TabletDocument, height_ratio: number): V3 {
  const drawn = body_mark_world_position(frame, mark);
  const man_position = template_named_vertex_world_position(template_document, mark.name);
  return position_with_unseen_coordinate_from_the_man(frame, mark, drawn, man_position, height_ratio);
}

// The same for an added mark on a bone.
export function added_bone_mark_fit_position(frame: FigureDrawingFrame, mark: FigureAddedMark, height_ratio: number): V3 {
  const drawn = added_mark_world_position(frame, mark);
  return position_with_unseen_coordinate_from_the_man(frame, mark, drawn, mark.man_position, height_ratio);
}

function position_with_unseen_coordinate_from_the_man(frame: FigureDrawingFrame, place: FigureMarkPlace, drawn: V3, man_position: V3, height_ratio: number): V3 {
  if (body_mark_is_front_only(place)) return v3(drawn.x, drawn.y, frame.ear_canal_world_z + man_position.z * height_ratio);
  if (body_mark_is_side_only(place)) return v3(man_position.x * height_ratio, drawn.y, drawn.z);
  return drawn;
}

// The drawing's body marks as body landmarks (targets in the world frame, as
// body_mark_fit_position gives them), in BODY_LANDMARK_NAMES order, without the removed ones.
// Throws when a name is missing or doubled: the fit would hold the body by fewer points than
// asked.
export function body_landmarks_of_figure_drawing(frame: FigureDrawingFrame, marks_file: FigureDrawingMarksFile, template_document: TabletDocument): BodyLandmark[] {
  const height_ratio = figure_to_man_height_ratio(template_document, frame, marks_file);
  const body_landmarks: BodyLandmark[] = [];
  for (const name of BODY_LANDMARK_NAMES) {
    const marks = marks_file.body_marks.filter((mark) => mark.name === name);
    if (marks.length !== 1) throw new Error(`figure drawing marks: ${marks.length} marks named "${name}", needs exactly 1`);
    if (body_mark_is_removed(marks[0])) continue;
    body_landmarks.push({ vertex_name: name, target_position: body_mark_fit_position(frame, marks[0], template_document, height_ratio) });
  }
  return body_landmarks;
}

// How tall the figure stands, in world units: from the front view's head top down to the
// lowest of the heel and big toe marks that are not removed.
// NOTE: with both foot marks removed the figure would have no foot; their kept rows (as they
// were when removed) still give its height then, so the height ratio stays defined.
export function figure_height_world(frame: FigureDrawingFrame, marks_file: FigureDrawingMarksFile): number {
  const foot_marks = marks_file.body_marks.filter((mark) => mark.name === "heel" || mark.name === "big_toe_tip");
  let foot_rows = foot_marks.filter((mark) => !body_mark_is_removed(mark)).map((mark) => mark.row_pixels);
  if (foot_rows.length === 0) foot_rows = foot_marks.map((mark) => mark.row_pixels);
  return (Math.max(...foot_rows) - marks_file.frame_marks.front_head_top_row_pixels) / frame.pixels_per_world_unit;
}

// How tall the man (the template) stands, as figure_height_world measures the figure: from
// his highest vertex down to the lower of his heel and big toe points.
export function man_height_world(template_document: TabletDocument): number {
  let head_top_y = -Infinity;
  for (const vertex of template_document.vertices) head_top_y = Math.max(head_top_y, vertex_world_position(template_document, vertex).y);
  const heel_y = template_named_vertex_world_position(template_document, "heel").y;
  const big_toe_y = template_named_vertex_world_position(template_document, "big_toe_tip").y;
  return head_top_y - Math.min(heel_y, big_toe_y);
}

// Figure height over man height: what a length of the man is scaled by where the drawing gives
// none (a removed limb joint's segments, plan-body-landmarks.md Q14; the coordinate a one-view
// mark's other view would have given, Q16).
export function figure_to_man_height_ratio(template_document: TabletDocument, frame: FigureDrawingFrame, marks_file: FigureDrawingMarksFile): number {
  return figure_height_world(frame, marks_file) / man_height_world(template_document);
}

// ---- the starting marks ---------------------------------------------------------------

// The skin marks as Claude read them off the drawing (2026-12-16).
function starting_skin_marks(): FigureSkinMark[] {
  return [
    { name: "shoulder_outer_edge", view: "front", column_pixels: 1590, row_pixels: 452 },
    { name: "chest_side_under_armpit", view: "front", column_pixels: 1521, row_pixels: 548 },
    { name: "waist_side", view: "front", column_pixels: 1506, row_pixels: 665 },
    { name: "hip_side", view: "front", column_pixels: 1565, row_pixels: 885 },
    { name: "chest_front", view: "side", column_pixels: 2080, row_pixels: 560 },
    { name: "waist_front", view: "side", column_pixels: 2100, row_pixels: 660 },
    { name: "belly_front", view: "side", column_pixels: 2097, row_pixels: 770 },
    { name: "back_at_shoulder_blade", view: "side", column_pixels: 2262, row_pixels: 470 },
    { name: "back_at_sacrum", view: "side", column_pixels: 2253, row_pixels: 800 },
    { name: "buttock", view: "side", column_pixels: 2254, row_pixels: 905 },
  ];
}

// The marks as Claude placed them (2026-12-10) by reading the drawing: what the page shows
// while the server has no marks file, and what "reset" goes back to. Rows are front-view
// rows; the side view's chin is 1 pixel lower, so a row read in the side view differs from
// its front-view row by that pixel, which is left out.
function starting_figure_drawing_marks_file(): FigureDrawingMarksFile {
  const mark = (name: BodyLandmarkName, front_half_width_pixels: number, row_pixels: number, side_column_pixels: number, read_from: "both views" | "front only" | "side only" | "guess", note: string): FigureBodyMark => ({
    name,
    front_half_width_pixels,
    row_pixels,
    side_column_pixels,
    read_from_front: read_from === "both views" || read_from === "front only",
    read_from_side: read_from === "both views" || read_from === "side only",
    note,
  });
  return {
    version: 1,
    skin_marks: starting_skin_marks(),
    frame_marks: {
      front_head_top_row_pixels: 111,
      front_chin_row_pixels: 361,
      side_head_top_row_pixels: 113,
      side_chin_row_pixels: 362,
      front_midline_column_pixels: 1420,
      side_ear_canal_column_pixels: 2225,
      side_ear_canal_row_pixels: 268,
    },
    body_marks: [
      mark("pit_of_neck", 0, 435, 2150, "side only", "the drawing's dashed line at the neck's front; the side neck contour turns near row 405 and the front collarbone bars sit at 465-500, so the row is doubtful"),
      mark("breastbone_lower_end", 0, 585, 2100, "side only", "where the side chest contour turns under; the front view's rib cage gives the row weakly"),
      mark("navel_height", 0, 732, 2125, "front only", "row from the dot on the front midline; the side column is a guess inside the belly contour"),
      mark("crotch", 0, 905, 2150, "guess", "below the front view's pelvis shape, between the thighs; the side view does not show it"),
      mark("neck_base_back", 0, 413, 2245, "side only", "the back contour of the neck where it meets the shoulders"),
      mark("coccyx_tip", 0, 895, 2235, "guess", "inside the side view's buttock, the man's distance in from the back contour"),
      mark("shoulder_joint", 135, 500, 2210, "both views", "the centre of the shoulder ball; the front view gives row 515, the side view 465, the mark is between"),
      mark("elbow", 185, 690, 2210, "both views", "the arm is drawn loosely between rows 600 and 700, the elbow's place is doubtful in both views"),
      mark("wrist", 218, 865, 2205, "both views", "where the forearm narrows into the hand"),
      mark("middle_finger_tip", 256, 1008, 2192, "both views", "the lowest fingertip"),
      mark("collarbone_outer_end", 152, 472, 2222, "front only", "the outer end of the front view's collarbone bar; the side column is a guess"),
      mark("lowest_rib_side", 75, 665, 2160, "both views", "the bottom of the rib cage's side; weak in both views"),
      mark("iliac_crest_top", 90, 748, 2155, "both views", "the top of the pelvis shape; the side view's red arc tops out near column 2150, row 740; weak"),
      mark("hip_joint", 60, 860, 2175, "guess", "inside the thigh's top, nothing drawn marks it"),
      mark("knee", 47, 1210, 2200, "both views", "the middle of the knee's width in both views"),
      mark("ankle", 45, 1525, 2215, "both views", "the ankle bumps: front view row 1515, side view 1533"),
      mark("heel", 45, 1585, 2248, "side only", "the back of the heel in the side view; the front half width is the ankle's"),
      mark("big_toe_tip", 30, 1595, 2095, "side only", "the toe tip in the side view; the front half width is a guess"),
    ],
  };
}

// ---- removing a mark and adding it back -------------------------------------------------
// A body landmark is one of a fixed list (BODY_LANDMARK_NAMES), as a skin mark is, so its mark is not deleted:
// "remove" keeps it in the marks file, marked removed (the views draw no mark for it, the fit
// leaves it out), and "add back" puts its mark at the starting place again. The page passes
// its own undo: remember_for_undo is called before the file changes; the page saves and
// redraws after.

export function remove_body_mark(marks_file: FigureDrawingMarksFile, name: BodyLandmarkName, remember_for_undo: () => void): void {
  remember_for_undo();
  const mark = marks_file.body_marks.find((body_mark) => body_mark.name === name)!;
  mark.is_removed = true;
  console.log(`body mark ${name}: removed`);
}

export function add_body_mark_back(marks_file: FigureDrawingMarksFile, name: BodyLandmarkName, remember_for_undo: () => void): void {
  remember_for_undo();
  const mark = marks_file.body_marks.find((body_mark) => body_mark.name === name)!;
  const starting_mark = FIGURE_DRAWING_SETUP.starting_marks_file().body_marks.find((body_mark) => body_mark.name === name)!;
  mark.front_half_width_pixels = starting_mark.front_half_width_pixels;
  mark.row_pixels = starting_mark.row_pixels;
  mark.side_column_pixels = starting_mark.side_column_pixels;
  mark.read_from_front = starting_mark.read_from_front;
  mark.read_from_side = starting_mark.read_from_side;
  mark.note = starting_mark.note;
  delete mark.is_removed;
  console.log(`body mark ${name}: added back at the starting mark (row ${mark.row_pixels}, side column ${mark.side_column_pixels})`);
}

export function remove_skin_mark(marks_file: FigureDrawingMarksFile, name: FigureSkinMarkName, remember_for_undo: () => void): void {
  remember_for_undo();
  const mark = skin_marks_of_marks_file(marks_file).find((skin_mark) => skin_mark.name === name)!;
  mark.is_removed = true;
  console.log(`skin mark ${name}: removed`);
}

export function add_skin_mark_back(marks_file: FigureDrawingMarksFile, name: FigureSkinMarkName, remember_for_undo: () => void): void {
  remember_for_undo();
  const mark = skin_marks_of_marks_file(marks_file).find((skin_mark) => skin_mark.name === name)!;
  const starting_mark = FIGURE_DRAWING_SETUP.starting_skin_marks().find((skin_mark) => skin_mark.name === name)!;
  mark.column_pixels = starting_mark.column_pixels;
  mark.row_pixels = starting_mark.row_pixels;
  delete mark.is_removed;
  console.log(`skin mark ${name}: added back at the starting mark (column ${mark.column_pixels}, row ${mark.row_pixels})`);
}

// ---- server ---------------------------------------------------------------------------

// The marks file on the server, or the starting marks when the server has none. Null when
// the request failed.
export async function fetch_figure_drawing_marks_file(): Promise<FigureDrawingMarksFile | null> {
  try {
    const marks_file = await read_marks_file_from_server(FIGURE_DRAWING_SETUP.marks_file_name);
    if (marks_file === null) {
      console.log(`figure drawing marks: the server has no ${FIGURE_DRAWING_SETUP.marks_file_name}, using the starting marks`);
      return FIGURE_DRAWING_SETUP.starting_marks_file();
    }
    return marks_file as FigureDrawingMarksFile;
  } catch (error) {
    console.error("loading the figure drawing marks failed", error);
    return null;
  }
}
