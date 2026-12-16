// The man's body fitted under the character's own head and onto the figure drawing.
// The head document (head-corrected) is only read: the body goes to it.
// No DOM here: scripts run this under node.
import { posed_body_landmarks } from "./body_fit";
import { placed_body_landmarks } from "./body_landmarks";
import { update_pinned_vertex_positions } from "./patch";
import { PlacedOutlineMark, body_surface_points, outline_edge_distance_from_mark, placed_outline_marks, surface_points_moved_by_warp } from "./body_outline_marks";
import {
  StrokeId, TabletDocument, VertexId, bezier_point, enforce_midline, stroke_by_id, stroke_control_points, vertex_by_id,
  vertex_world_position,
} from "./document";
import {
  FigureDrawingFrame, FigureDrawingFrameMarks, FigureDrawingMarksFile, FigureOutlineMarkName, body_landmarks_of_figure_drawing, figure_drawing_frame_of_head,
  figure_to_man_height_ratio, outline_marks_of_marks_file,
} from "./figure_drawing_frame";
import {
  PlacedLandmark, ThinPlateWarp, fitted_document_from_landmark_pairs, landmark_pairs_of_placed_landmarks, thin_plate_warp_from_landmarks,
} from "./landmark_fit";
import { V3, v3_length, v3_sub } from "./math";

// Points of the head document, by id (the man has the same points under the same ids).
export const CHIN_VERTEX = 81; // on the midline, the lowest point of the chin
export const BACK_OF_HEAD_RIM_VERTEX = 76; // on the midline, where the head's surface ends at the back
const EAR_CANAL_VERTEX_NAME = "porion_r";
const HAIR_STROKE_NAME_START = "hair";
const SAMPLES_PER_STROKE = 40;

// The drawing's head in the side view, read off it (pixel columns): the front of the chin at
// the chin row, and the back of the head at the row of BACK_OF_HEAD_RIM_VERTEX.
export const DRAWN_CHIN_FRONT_COLUMN_PIXELS = 2090;
export const DRAWN_BACK_OF_HEAD_COLUMN_PIXELS = 2300;
// How far her ear canal stands from the ear canal column mark, towards the face: with her ear
// canal on the mark itself, her chin lands 32.5 pixels behind the drawn one and her back of
// the head 17.7 pixels behind it. This is their mean: the two heads then differ by the same
// 7 pixels at the chin and at the back.
const EAR_CANAL_COLUMN_SHIFT_PIXELS = -25;

// The numbers of the character's head the drawing's frame is tied to, in world units.
export type HeadFrameMeasures = { head_height_world: number; chin_world_y: number; ear_canal_world_z: number };

// The head's top is the highest place on any of its lines that is not hair: the drawing's head
// top mark to its chin is the skull's height at the same scale, the hair stands above it.
export function head_frame_measures(head_document: TabletDocument): HeadFrameMeasures {
  let skull_top_world_y = -Infinity;
  for (const stroke of head_document.strokes) {
    if (stroke.name !== undefined && stroke.name.startsWith(HAIR_STROKE_NAME_START)) continue;
    const control_points = stroke_control_points(stroke, head_document);
    for (let sample = 0; sample <= SAMPLES_PER_STROKE; sample++) {
      const point = bezier_point(control_points, sample / SAMPLES_PER_STROKE);
      skull_top_world_y = Math.max(skull_top_world_y, point.y);
    }
  }
  const ear_canal_vertex = head_document.vertices.find((vertex) => vertex.name === EAR_CANAL_VERTEX_NAME);
  if (ear_canal_vertex === undefined) throw new Error(`the head document has no point named "${EAR_CANAL_VERTEX_NAME}": the drawing's frame needs her ear canal`);
  const chin_world_y = vertex_world_position(head_document, vertex_by_id(head_document, CHIN_VERTEX)).y;
  return {
    head_height_world: skull_top_world_y - chin_world_y,
    chin_world_y,
    ear_canal_world_z: vertex_world_position(head_document, ear_canal_vertex).z,
  };
}

// The figure drawing's frame, tied to the character's own head: in height by the skull's top
// and the chin, in depth by EAR_CANAL_COLUMN_SHIFT_PIXELS.
export function figure_drawing_frame_of_head_document(frame_marks: FigureDrawingFrameMarks, head_document: TabletDocument): FigureDrawingFrame {
  const measures = head_frame_measures(head_document);
  const frame = figure_drawing_frame_of_head(frame_marks, measures.head_height_world, measures.chin_world_y, measures.ear_canal_world_z);
  return { ...frame, side_ear_canal_column_pixels: frame.side_ear_canal_column_pixels + EAR_CANAL_COLUMN_SHIFT_PIXELS };
}

// ---- the pairs ------------------------------------------------------------------------

// Where the body meets the head: the head's points and lines the body's lines hang on. The man
// and the character have them under the same ids; the body's fit takes his to hers.
const HEAD_RIM_VERTICES: readonly VertexId[] = [22, 29, 72, 76, 81, 84, 88, 123];
export const HEAD_RIM_STROKES: readonly StrokeId[] = [78, 79, 199, 68];
const INNER_PLACES_PER_RIM_STROKE = 7;
const SAME_PLACE_DISTANCE_WORLD = 0.0005; // two pairs on one place give no warp

export function head_rim_pairs(man_document: TabletDocument, head_document: TabletDocument): PlacedLandmark[] {
  const candidates: PlacedLandmark[] = HEAD_RIM_VERTICES.map((vertex_id) => ({
    name: `head rim point ${vertex_id}`,
    template_position: vertex_world_position(man_document, vertex_by_id(man_document, vertex_id)),
    target_position: vertex_world_position(head_document, vertex_by_id(head_document, vertex_id)),
  }));
  for (const stroke_id of HEAD_RIM_STROKES) {
    const man_control_points = stroke_control_points(stroke_by_id(man_document, stroke_id), man_document);
    const head_control_points = stroke_control_points(stroke_by_id(head_document, stroke_id), head_document);
    for (let place = 0; place <= INNER_PLACES_PER_RIM_STROKE + 1; place++) {
      const t = place / (INNER_PLACES_PER_RIM_STROKE + 1);
      candidates.push({
        name: `head rim line ${stroke_id} at ${t.toFixed(3)}`,
        template_position: bezier_point(man_control_points, t),
        target_position: bezier_point(head_control_points, t),
      });
    }
  }
  const pairs: PlacedLandmark[] = [];
  for (const candidate of candidates) {
    if (!is_on_a_placed_landmark(pairs, candidate.template_position)) pairs.push(candidate);
  }
  return pairs;
}

// ---- the fit --------------------------------------------------------------------------

const EXACT_FIT_STIFFNESS = 0; // the warp goes through every pair
const OUTLINE_REPEAT_PASSES = 3;
const OUTLINE_EDGE_CLOSE_ENOUGH_WORLD = 0.002;

// The only outline mark the arm's surface is part of.
const ARM_OUTLINE_MARK: FigureOutlineMarkName = "shoulder_outer_edge";

// One warp with the pairs it goes through.
export type BodyFit = { placed_landmarks: PlacedLandmark[]; warp: ThinPlateWarp };

// Two fits, both from the man's space: the outline marks of the trunk move the chest in right
// beside the upper arm, and one smooth warp would bow the upper arm bone with it. The trunk
// fit goes through every pair of the arm fit too, so the two agree at the joints.
export type BodyOntoHeadFit = {
  frame: FigureDrawingFrame;
  head_rim_pairs: PlacedLandmark[];
  joint_pairs: PlacedLandmark[];
  outline_marks: PlacedOutlineMark[]; // the pair each mark started with
  repeated_outline_marks: PlacedOutlineMark[]; // the pairs added where another place became the edge
  joint_fit: BodyFit; // no outline marks
  arm_fit: BodyFit; // moves the arm's lines, patches and bones
  trunk_fit: BodyFit; // moves everything else
};

function body_fit_through_placed_landmarks(placed_landmarks: PlacedLandmark[]): BodyFit {
  const warp = thin_plate_warp_from_landmarks(landmark_pairs_of_placed_landmarks(placed_landmarks), EXACT_FIT_STIFFNESS);
  if (warp === null) throw new Error("body onto head: no warp goes through the pairs (two of them are on one place)");
  return { placed_landmarks, warp };
}

function is_on_a_placed_landmark(placed_landmarks: readonly PlacedLandmark[], template_position: V3): boolean {
  return placed_landmarks.some((placed) => v3_length(v3_sub(placed.template_position, template_position)) < SAME_PLACE_DISTANCE_WORLD);
}

// The fits that take the man's body under the character's head and onto the drawing.
export function fit_body_onto_head(man_document: TabletDocument, head_document: TabletDocument, marks_file: FigureDrawingMarksFile): BodyOntoHeadFit {
  const frame = figure_drawing_frame_of_head_document(marks_file.frame_marks, head_document);
  const rim_pairs = head_rim_pairs(man_document, head_document);
  const drawn_landmarks = body_landmarks_of_figure_drawing(frame, marks_file, man_document);
  const posed_landmarks = posed_body_landmarks(man_document, drawn_landmarks, figure_to_man_height_ratio(man_document, frame, marks_file));
  const joint_pairs = placed_body_landmarks(man_document, posed_landmarks);
  const surface_points = body_surface_points(man_document);
  const marks = outline_marks_of_marks_file(marks_file);
  const arm_marks = marks.filter((mark) => mark.name === ARM_OUTLINE_MARK);
  const trunk_marks = marks.filter((mark) => mark.name !== ARM_OUTLINE_MARK);

  const joint_fit = body_fit_through_placed_landmarks([...rim_pairs, ...joint_pairs]);
  const arm_outline = placed_outline_marks(frame, arm_marks, surface_points_moved_by_warp(surface_points, joint_fit.warp));
  const arm_fit = body_fit_through_placed_landmarks([...joint_fit.placed_landmarks, ...arm_outline.map((placed) => placed.placed_landmark)]);

  const trunk_outline = placed_outline_marks(frame, trunk_marks, surface_points_moved_by_warp(surface_points, arm_fit.warp));
  let trunk_fit = body_fit_through_placed_landmarks([...arm_fit.placed_landmarks, ...trunk_outline.map((placed) => placed.placed_landmark)]);

  // With its edge point on the mark, a place above or below that point can be the edge: it
  // gets a pair as well, until the edge itself is on every mark.
  const repeated_outline_marks: PlacedOutlineMark[] = [];
  for (let pass = 1; pass <= OUTLINE_REPEAT_PASSES; pass++) {
    const fitted_points = surface_points_moved_by_warp(surface_points, trunk_fit.warp);
    const pass_landmarks: PlacedLandmark[] = [];
    for (const placed of placed_outline_marks(frame, trunk_marks, fitted_points)) {
      if (Math.abs(outline_edge_distance_from_mark(frame, placed)) <= OUTLINE_EDGE_CLOSE_ENOUGH_WORLD) continue;
      if (is_on_a_placed_landmark([...trunk_fit.placed_landmarks, ...pass_landmarks], placed.placed_landmark.template_position)) continue;
      pass_landmarks.push(placed.placed_landmark);
      repeated_outline_marks.push(placed);
    }
    if (pass_landmarks.length === 0) break;
    trunk_fit = body_fit_through_placed_landmarks([...trunk_fit.placed_landmarks, ...pass_landmarks]);
  }
  return { frame, head_rim_pairs: rim_pairs, joint_pairs, outline_marks: [...arm_outline, ...trunk_outline], repeated_outline_marks, joint_fit, arm_fit, trunk_fit };
}

function man_document_moved_by_body_fit(man_document: TabletDocument, body_fit: BodyFit): TabletDocument {
  const fitted_document = fitted_document_from_landmark_pairs(man_document, landmark_pairs_of_placed_landmarks(body_fit.placed_landmarks), EXACT_FIT_STIFFNESS);
  if (fitted_document === null) throw new Error("body onto head: the man could not be moved by the fit's pairs");
  return fitted_document;
}

// The points that lines use, all of them on the arm layer.
export function points_only_arm_lines_use(tablet_document: TabletDocument): Set<VertexId> {
  const arm_points = new Set<VertexId>();
  const other_points = new Set<VertexId>();
  for (const stroke of tablet_document.strokes) {
    const points_of_layer = stroke.layer === "arm" ? arm_points : other_points;
    points_of_layer.add(stroke.p0_vertex);
    points_of_layer.add(stroke.p3_vertex);
  }
  for (const vertex_id of other_points) arm_points.delete(vertex_id);
  return arm_points;
}

// The whole man moved by the two fits, his head included. A line keeps its handles as offsets
// from its ends, so an arm line that ends on a point of the trunk follows that point.
export function man_document_moved_by_fit(man_document: TabletDocument, fit: BodyOntoHeadFit): TabletDocument {
  const fitted_document = man_document_moved_by_body_fit(man_document, fit.trunk_fit);
  const arm_fitted_document = man_document_moved_by_body_fit(man_document, fit.arm_fit);
  for (const vertex_id of points_only_arm_lines_use(man_document)) {
    vertex_by_id(fitted_document, vertex_id).position = vertex_by_id(arm_fitted_document, vertex_id).position;
  }
  for (const stroke of fitted_document.strokes) {
    if (stroke.layer !== "arm") continue;
    const arm_fitted_stroke = stroke_by_id(arm_fitted_document, stroke.id);
    stroke.d0 = arm_fitted_stroke.d0;
    stroke.d3 = arm_fitted_stroke.d3;
  }
  // Twice: a pinned vertex can be the endpoint of a stroke that hosts another pin.
  update_pinned_vertex_positions(fitted_document);
  update_pinned_vertex_positions(fitted_document);
  enforce_midline(fitted_document);
  return fitted_document;
}
