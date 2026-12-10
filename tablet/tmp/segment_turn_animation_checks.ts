// Checks of "show how the marks were turned" (pages/fit-body-to-figure-drawing/), numbers only;
// writes nothing. For each of the three views (front, its figure's left and right; side):
//  1. at t = 0 every mark is where the marks file puts it (read from the file's pixels, not
//     through the world mapping the animation uses);
//  2. at t = 1 every mark is posed_body_landmarks' result projected into the view;
//  3. between, each segment's length changes monotonically;
//  4. at every t, each segment starts at its parent's end and its end is its own length from
//     its joint (the child rides along with the parent).
// Prints one PASS or FAIL line per check and view.
// Usage (from tablet/):
//   npx --no-install tsx tmp/segment_turn_animation_checks.ts [--template <document name>] [--marks <path>]
// The template (default skull-zanatomy) needs the 18 body points.
import { readFileSync } from "node:fs";
import { TURNED_LIMB_SEGMENTS, posed_body_landmarks } from "../src/body_fit";
import { default_camera } from "../src/camera";
import { TabletDocument, empty_document } from "../src/document";
import { FigureBodyMark, FigureDrawingFrame, FigureDrawingMarksFile, body_landmark_is_on_midline, body_mark_fit_position, body_mark_is_drawn_in_view, body_landmarks_of_figure_drawing, figure_drawing_frame, figure_to_man_height_ratio, front_pixel_of_world, loomis_chin_bottom_row_pixels, side_pixel_of_world } from "../src/figure_drawing_frame";
import { FitLandmarksFile } from "../src/loomis_girl_plate";
import { V2, v3 } from "../src/math";
import { apply_document_state } from "../src/persistence";
import { segment_marks_at } from "../pages/fit-body-to-figure-drawing/segment_turn_animation";
import { TurnedMarksOfView, turned_marks_of_figure_drawing } from "../pages/fit-body-to-figure-drawing/turned_marks";

const TABLET_DIRECTORY = `${import.meta.dirname}/..`;
const SAME_PIXEL_TOLERANCE = 1e-6;
const T_STEPS = 50;

function read_template_document(name: string): TabletDocument {
  const document_path = `${TABLET_DIRECTORY}/documents/${name}.json`;
  const tablet_document = empty_document();
  if (!apply_document_state(readFileSync(document_path, "utf8"), tablet_document, default_camera())) throw new Error(`could not read ${document_path}`);
  console.log(`read ${document_path}: ${tablet_document.vertices.length} vertices`);
  return tablet_document;
}

function pixel_distance(a: V2, b: V2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function view_label(view: TurnedMarksOfView): string {
  if (!view.is_front_view) return "side view";
  if (view.side_sign > 0) return "front view, figure's left";
  return "front view, figure's right";
}

// The mark's pixel in a view straight from the marks file: the front view's column is the
// midline plus or minus the half width, the side view's row is shifted by the frame's offset.
function file_pixel_of_mark(frame: FigureDrawingFrame, marks_file: FigureDrawingMarksFile, view: TurnedMarksOfView, mark: FigureBodyMark): V2 {
  if (view.is_front_view) {
    let half_width = mark.front_half_width_pixels;
    if (body_landmark_is_on_midline(mark.name)) half_width = 0;
    return { x: marks_file.frame_marks.front_midline_column_pixels + view.side_sign * half_width, y: mark.row_pixels };
  }
  return { x: mark.side_column_pixels, y: mark.row_pixels + frame.side_row_offset_pixels };
}

function report(passed: boolean, what: string, detail: string): void {
  const verdict = passed ? "PASS" : "FAIL";
  console.log(`${verdict} ${what}: ${detail}`);
}

function check_view(frame: FigureDrawingFrame, marks_file: FigureDrawingMarksFile, template_document: TabletDocument, view: TurnedMarksOfView): void {
  const label = view_label(view);
  const animation = view.animation;
  // The marks the animation moves: the ends of its segments (a limb point whose segments a
  // removed landmark took away is in drawn_pixels but not played).
  const limb_mark_names = [...segment_marks_at(animation, 0).keys()];
  if (animation.segment_turns.length === TURNED_LIMB_SEGMENTS.length && limb_mark_names.length !== 9) throw new Error(`expected the 9 limb marks, got ${limb_mark_names.length}`);

  // 1. t = 0: as drawn, against the file's own pixels.
  // A one-view mark in the view it is not seen in (not drawn there by the page): its
  // coordinate comes from the man, so t = 0 is the fit position projected there.
  const at_start = segment_marks_at(animation, 0);
  const height_ratio = figure_to_man_height_ratio(template_document, frame, marks_file);
  let worst_start = 0;
  for (const name of limb_mark_names) {
    const mark = marks_file.body_marks.find((body_mark) => body_mark.name === name)!;
    let expected = file_pixel_of_mark(frame, marks_file, view, mark);
    if (!body_mark_is_drawn_in_view(mark, view.is_front_view)) {
      const p = body_mark_fit_position(frame, mark, template_document, height_ratio);
      const on_side = v3(view.side_sign * p.x, p.y, p.z);
      expected = side_pixel_of_world(frame, on_side);
      if (view.is_front_view) expected = front_pixel_of_world(frame, on_side);
    }
    worst_start = Math.max(worst_start, pixel_distance(at_start.get(name)!, expected));
  }
  report(worst_start < SAME_PIXEL_TOLERANCE, `${label}, t = 0 is the drawn marks`, `${limb_mark_names.length} marks, worst ${worst_start.toExponential(2)} px`);

  // 2. t = 1: posed_body_landmarks projected (worked out here again, not taken from the animation).
  const posed = posed_body_landmarks(template_document, body_landmarks_of_figure_drawing(frame, marks_file, template_document), figure_to_man_height_ratio(template_document, frame, marks_file));
  const at_end = segment_marks_at(animation, 1);
  let worst_end = 0;
  for (const name of limb_mark_names) {
    const p = posed.find((landmark) => landmark.vertex_name === name)!.target_position;
    const on_side = v3(view.side_sign * p.x, p.y, p.z);
    let expected = side_pixel_of_world(frame, on_side);
    if (view.is_front_view) expected = front_pixel_of_world(frame, on_side);
    worst_end = Math.max(worst_end, pixel_distance(at_end.get(name)!, expected));
  }
  report(worst_end < SAME_PIXEL_TOLERANCE, `${label}, t = 1 is posed_body_landmarks projected`, `worst ${worst_end.toExponential(2)} px`);

  // 3 and 4, at T_STEPS + 1 values of t.
  let monotone_count = 0;
  let worst_attachment = 0;
  let worst_length_error = 0;
  for (const turn of animation.segment_turns) {
    const growing = turn.turned_length_pixels >= turn.drawn_length_pixels;
    let previous_length = turn.drawn_length_pixels;
    let is_monotone = true;
    for (let step = 0; step <= T_STEPS; step++) {
      const t = step / T_STEPS;
      const marks = segment_marks_at(animation, t);
      const length = pixel_distance(marks.get(turn.joint_name)!, marks.get(turn.end_name)!);
      const expected_length = turn.drawn_length_pixels + (turn.turned_length_pixels - turn.drawn_length_pixels) * t;
      worst_length_error = Math.max(worst_length_error, Math.abs(length - expected_length));
      if (growing && length < previous_length - SAME_PIXEL_TOLERANCE) is_monotone = false;
      if (!growing && length > previous_length + SAME_PIXEL_TOLERANCE) is_monotone = false;
      previous_length = length;
      // The joint of this segment is where its parent segment's end is at this t.
      const parent = animation.segment_turns.find((other) => other.end_name === turn.joint_name);
      if (parent !== undefined) {
        const parent_joint = marks.get(parent.joint_name)!;
        const parent_angle = parent.drawn_angle + parent.turn_angle * t;
        const parent_length = parent.drawn_length_pixels + (parent.turned_length_pixels - parent.drawn_length_pixels) * t;
        const parent_end = { x: parent_joint.x + Math.cos(parent_angle) * parent_length, y: parent_joint.y + Math.sin(parent_angle) * parent_length };
        worst_attachment = Math.max(worst_attachment, pixel_distance(marks.get(turn.joint_name)!, parent_end));
      }
    }
    if (is_monotone) monotone_count++;
    const degrees = turn.turn_angle * 180 / Math.PI;
    console.log(`  ${label}: ${turn.joint_name} -> ${turn.end_name}: ${turn.drawn_length_pixels.toFixed(1)} -> ${turn.turned_length_pixels.toFixed(1)} px, turned ${degrees.toFixed(1)} deg`);
  }
  report(monotone_count === animation.segment_turns.length, `${label}, lengths monotone`, `${monotone_count} of ${animation.segment_turns.length} segments; worst length off the straight line ${worst_length_error.toExponential(2)} px`);
  report(worst_attachment < SAME_PIXEL_TOLERANCE, `${label}, children stay on their parents' ends`, `worst ${worst_attachment.toExponential(2)} px over ${T_STEPS + 1} values of t`);
}

function main(): void {
  const args = process.argv.slice(2);
  const template_argument_index = args.indexOf("--template");
  let template_name = "skull-zanatomy";
  if (template_argument_index >= 0) template_name = args[template_argument_index + 1];
  const marks_argument_index = args.indexOf("--marks");
  let marks_path = `${TABLET_DIRECTORY}/fit-landmarks/figure-drawing-body.json`;
  if (marks_argument_index >= 0) marks_path = args[marks_argument_index + 1];
  console.log(`marks: ${marks_path}; template: ${template_name}`);
  const template_document = read_template_document(template_name);
  const loomis_file = JSON.parse(readFileSync(`${TABLET_DIRECTORY}/fit-landmarks/loomis-school-girl.json`, "utf8")) as FitLandmarksFile;
  const marks_file = JSON.parse(readFileSync(marks_path, "utf8")) as FigureDrawingMarksFile;
  const frame = figure_drawing_frame(marks_file.frame_marks, loomis_chin_bottom_row_pixels(loomis_file));
  const views = turned_marks_of_figure_drawing(template_document, frame, marks_file);
  for (const view of views) check_view(frame, marks_file, template_document, view);
  // The same with a limb point removed (in memory): a middle joint and a chain's first joint.
  // Its segments are not played and it is not in the animation.
  for (const removed_name of ["elbow", "shoulder_joint", "ankle"]) {
    console.log(`\n--- with ${removed_name} removed`);
    const removed_file = structuredClone(marks_file);
    removed_file.body_marks.find((mark) => mark.name === removed_name)!.is_removed = true;
    const removed_views = turned_marks_of_figure_drawing(template_document, frame, removed_file);
    for (const view of removed_views) {
      const touching = view.animation.segment_turns.filter((turn) => turn.joint_name === removed_name || turn.end_name === removed_name);
      report(touching.length === 0 && !view.animation.drawn_pixels.has(removed_name), `${view_label(view)}, ${removed_name} removed: not animated`, `${view.animation.segment_turns.length} segments played`);
      check_view(frame, removed_file, template_document, view);
    }
  }
}

main();
