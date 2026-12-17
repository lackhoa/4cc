// The man's body fitted under the character's own head and onto the figure drawing.
// The head document (head-corrected-head-only, the head without a body) is only read: the body goes to it.
// No DOM here: scripts run this under node.
import { LimbBoneMeasurement, posed_body_landmarks, measure_limb_bones } from "./body_fit";
import { BodyLandmarkName, placed_body_landmarks, template_named_vertex_world_position } from "./body_landmarks";
import { update_pinned_vertex_positions } from "./patch";
import { PlacedSkinMark, added_mark_target_position, added_skin_mark_landmark, body_surface_points, skin_edge_distance_from_mark, placed_skin_marks, surface_points_moved_by_warp } from "./body_skin_marks";
import {
  LandmarkFit, Layer, PatchId, SmoothKnot, Stroke, StrokeId, TabletDocument, Vertex, VertexId, average_stroke_handle_offsets, bezier_point, enforce_midline, enforce_smooth_knot, stroke_by_id,
  stroke_control_points, stroke_handles_from_control_points, vertex_by_id, vertex_world_position,
} from "./document";
import {
  FigureAddedMark, FigureDrawingFrame, FigureDrawingFrameMarks, FigureDrawingMarksFile, FigureSkinMarkName, added_bone_mark_fit_position, body_landmarks_of_figure_drawing, figure_drawing_frame_of_head,
  figure_to_man_height_ratio, skin_marks_of_marks_file,
} from "./figure_drawing_frame";
import {
  PlacedLandmark, ThinPlateWarp, fitted_document_from_landmark_pairs, landmark_pairs_of_placed_landmarks, thin_plate_warp_from_landmarks, thin_plate_warp_point,
} from "./landmark_fit";
import { LimbPartName, is_arm_bone_name } from "./limb_bone_names";
import {
  ARM_PARTS, LEG_PARTS, LimbPartTurn, imported_mesh_turns_of_limb, limb_part_turns, limb_point_before_turn, limb_point_turned, point_with_turns, point_with_turns_undone, whole_turns_of_limb_part,
} from "./limb_turns";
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
const SKIN_MARK_REPEAT_PASSES = 3;
const SKIN_EDGE_CLOSE_ENOUGH_WORLD = 0.002;
// An added skin mark this near the point a skin mark found on the man takes its place: two
// marks that close, pulling differently, would dent the skin between them.
const ADDED_MARK_TAKES_OVER_DISTANCE_WORLD = 0.01;

// The only skin mark the arm's surface is part of.
const ARM_SKIN_MARK: FigureSkinMarkName = "shoulder_outer_edge";

// The body landmarks below the chest that are not the arm's. The man's forearm hangs right
// beside his hip: a warp that goes through these as well bends the forearm with the hip.
const LANDMARKS_LEFT_OUT_OF_ARM_FIT: readonly BodyLandmarkName[] = [
  "navel_height", "crotch", "coccyx_tip", "lowest_rib_side", "iliac_crest_top", "hip_joint", "knee", "ankle", "heel", "big_toe_tip",
];
// An added bone mark of the trunk goes into the arm fit only when it is above this point of the man.
const LOWER_END_OF_CHEST: BodyLandmarkName = "breastbone_lower_end";

// One warp with the pairs it goes through.
export type BodyFit = { placed_landmarks: PlacedLandmark[]; warp: ThinPlateWarp };

// Two fits, both from the man's space: the skin marks of the trunk move the chest in right
// beside the upper arm, and one smooth warp would bow the upper arm bone with it. The marks of
// belly, hip and legs would do the same to the forearm, so the arm fit leaves them out. The
// trunk fit goes through every pair of the arm fit except the owner's marks on the arm, so the
// two agree at those pairs.
// The owner's marks on a limb come last: each is turned back by the turn its point gets, so
// they need the turns, and the turns are those of the fits without them.
export type BodyOntoHeadFit = {
  frame: FigureDrawingFrame;
  head_rim_pairs: PlacedLandmark[];
  joint_pairs: PlacedLandmark[];
  added_bone_pairs: PlacedLandmark[]; // the owner's marks on a trunk bone: in the joint and trunk fits, those above the chest's lower end in the arm fit too
  added_skin_pairs: PlacedLandmark[]; // the owner's marks on the trunk's skin: in the trunk fit only
  arm_mark_pairs: PlacedLandmark[]; // the owner's marks on the arm, skin or bone: in the arm fit only
  leg_mark_pairs: PlacedLandmark[]; // the same for the leg, in the trunk fit only
  skin_marks: PlacedSkinMark[]; // the pair each mark started with
  repeated_skin_marks: PlacedSkinMark[]; // the pairs added where another place became the edge
  joint_fit: BodyFit; // every landmark, no marks on the skin: only the start for finding the skin marks' points
  arm_fit: BodyFit; // moves the arm's lines, patches and bones
  trunk_fit: BodyFit; // moves everything else
  // The limbs turned onto the drawing after the fits, which leave them in the man's pose.
  arm_turns: LimbPartTurn[];
  leg_turns: LimbPartTurn[];
};

function body_fit_through_placed_landmarks(placed_landmarks: PlacedLandmark[]): BodyFit {
  const warp = thin_plate_warp_from_landmarks(landmark_pairs_of_placed_landmarks(placed_landmarks), EXACT_FIT_STIFFNESS);
  if (warp === null) throw new Error(`body onto head: no warp goes through the pairs (${landmarks_on_one_place_text(placed_landmarks)})`);
  return { placed_landmarks, warp };
}

// The fit with the owner's marks as well. searched_landmarks: the pairs of skin marks, which an
// added mark close to them takes the place of.
function body_fit_with_added_pairs(body_fit: BodyFit, added_pairs: readonly PlacedLandmark[], searched_landmarks: ReadonlySet<PlacedLandmark>): BodyFit {
  if (added_pairs.length === 0) return body_fit;
  const kept_landmarks = body_fit.placed_landmarks.filter((placed) => {
    if (!searched_landmarks.has(placed)) return true;
    return !is_near_a_placed_landmark(added_pairs, placed.template_position, ADDED_MARK_TAKES_OVER_DISTANCE_WORLD);
  });
  return body_fit_through_placed_landmarks([...kept_landmarks, ...added_pairs]);
}

function landmarks_on_one_place_text(placed_landmarks: readonly PlacedLandmark[]): string {
  const name_pairs: string[] = [];
  placed_landmarks.forEach((placed, index) => {
    for (const other of placed_landmarks.slice(index + 1)) {
      if (is_on_a_placed_landmark([placed], other.template_position)) name_pairs.push(`"${placed.name}" and "${other.name}" are on one place of the man`);
    }
  });
  if (name_pairs.length === 0) return "no two of them are on one place of the man";
  return name_pairs.join(", ");
}

function is_on_a_placed_landmark(placed_landmarks: readonly PlacedLandmark[], template_position: V3): boolean {
  return is_near_a_placed_landmark(placed_landmarks, template_position, SAME_PLACE_DISTANCE_WORLD);
}

function is_near_a_placed_landmark(placed_landmarks: readonly PlacedLandmark[], template_position: V3, distance: number): boolean {
  return placed_landmarks.some((placed) => v3_length(v3_sub(placed.template_position, template_position)) < distance);
}

// ---- the owner's marks on the limbs ---------------------------------------------------

type LimbMove = { warp: ThinPlateWarp; part_turns: readonly LimbPartTurn[] };
type FitsAndTurns = Pick<BodyOntoHeadFit, "arm_fit" | "trunk_fit" | "arm_turns" | "leg_turns">;

function is_arm_mark(mark: Pick<FigureAddedMark, "turns_with">): boolean {
  return mark.turns_with === "arm" || ARM_PARTS.some((part) => part.name === mark.turns_with);
}

function limb_move_of_mark(fits: FitsAndTurns, mark: Pick<FigureAddedMark, "turns_with">): LimbMove {
  if (is_arm_mark(mark)) return { warp: fits.arm_fit.warp, part_turns: fits.arm_turns };
  return { warp: fits.trunk_fit.warp, part_turns: fits.leg_turns };
}

// Where the fitted body has the man's point of an added mark: moved by its fit and, on a limb,
// turned with the skin or the bone it is on.
export function fitted_position_of_added_mark(fits: FitsAndTurns, mark: Pick<FigureAddedMark, "man_position" | "surface" | "turns_with">): V3 {
  if (mark.turns_with === undefined) return thin_plate_warp_point(fits.trunk_fit.warp, mark.man_position);
  const { warp, part_turns } = limb_move_of_mark(fits, mark);
  const position_before_turn = thin_plate_warp_point(warp, mark.man_position);
  if (mark.surface === "skin") return limb_point_turned(part_turns, position_before_turn);
  return point_with_turns(whole_turns_of_limb_part(part_turns, mark.turns_with as LimbPartName), position_before_turn);
}

export const LARGEST_LIMB_BONE_BEND_WORLD = 0.012; // more shows on the bone, and in a limb line that follows it

export function limb_bones_bent_too_much(limb_bones: readonly LimbBoneMeasurement[]): LimbBoneMeasurement[] {
  return limb_bones.filter((bone) => bone.bend > LARGEST_LIMB_BONE_BEND_WORLD);
}

// The long limb bones, each moved by its own fit. bone_vertices: every bone's vertices by
// object name, in world units (unwarped).
export function measure_fitted_limb_bones(bone_vertices: ReadonlyMap<string, readonly V3[]>, fits: Pick<FitsAndTurns, "arm_fit" | "trunk_fit">): LimbBoneMeasurement[] {
  return [
    ...measure_limb_bones(bone_vertices, fits.arm_fit.warp).filter((bone) => is_arm_bone_name(bone.bone_name)),
    ...measure_limb_bones(bone_vertices, fits.trunk_fit.warp).filter((bone) => !is_arm_bone_name(bone.bone_name)),
  ];
}

// The pair of a mark on a limb: its place on the drawing turned back to the man's pose. fits:
// the fits without the marks on the limbs.
function limb_mark_landmark(frame: FigureDrawingFrame, mark: FigureAddedMark, fits: FitsAndTurns): PlacedLandmark {
  const turned_target = added_mark_target_position(frame, mark, fitted_position_of_added_mark(fits, mark));
  const { warp, part_turns } = limb_move_of_mark(fits, mark);
  let target_position = point_with_turns_undone(whole_turns_of_limb_part(part_turns, mark.turns_with as LimbPartName), turned_target);
  if (mark.surface === "skin") target_position = limb_point_before_turn(part_turns, turned_target, thin_plate_warp_point(warp, mark.man_position));
  return { name: mark.name, template_position: mark.man_position, target_position };
}

// ---- both fits ------------------------------------------------------------------------

// The fits that take the man's body under the character's head and onto the drawing.
export function fit_body_onto_head(man_document: TabletDocument, head_document: TabletDocument, marks_file: FigureDrawingMarksFile): BodyOntoHeadFit {
  const frame = figure_drawing_frame_of_head_document(marks_file.frame_marks, head_document);
  const rim_pairs = head_rim_pairs(man_document, head_document);
  const drawn_landmarks = body_landmarks_of_figure_drawing(frame, marks_file, man_document);
  const height_ratio = figure_to_man_height_ratio(man_document, frame, marks_file);
  const posed_landmarks = posed_body_landmarks(man_document, drawn_landmarks, height_ratio);
  const joint_pairs = placed_body_landmarks(man_document, posed_landmarks);
  const surface_points = body_surface_points(man_document);
  const marks = skin_marks_of_marks_file(marks_file).filter((mark) => mark.is_removed !== true);
  const arm_marks = marks.filter((mark) => mark.name === ARM_SKIN_MARK);
  const trunk_marks = marks.filter((mark) => mark.name !== ARM_SKIN_MARK);

  const added_marks = marks_file.added_marks ?? [];
  const limb_marks = added_marks.filter((mark) => mark.turns_with !== undefined);
  const added_trunk_marks = added_marks.filter((mark) => mark.turns_with === undefined);
  const added_bone_pairs = added_trunk_marks.filter((mark) => mark.surface === "bone").map((mark): PlacedLandmark => ({
    name: mark.name,
    template_position: mark.man_position,
    target_position: added_bone_mark_fit_position(frame, mark, height_ratio),
  }));

  const joint_fit = body_fit_through_placed_landmarks([...rim_pairs, ...joint_pairs, ...added_bone_pairs]);
  const arm_skin_marks = placed_skin_marks(frame, arm_marks, surface_points_moved_by_warp(surface_points, joint_fit.warp));
  const arm_skin_pairs = arm_skin_marks.map((placed) => placed.placed_landmark);
  const names_left_out_of_arm_fit = new Set<string>(LANDMARKS_LEFT_OUT_OF_ARM_FIT);
  const chest_lower_end_height = template_named_vertex_world_position(man_document, LOWER_END_OF_CHEST).y;
  let arm_fit = body_fit_through_placed_landmarks([
    ...rim_pairs,
    ...joint_pairs.filter((placed) => !names_left_out_of_arm_fit.has(placed.name)),
    ...added_bone_pairs.filter((placed) => placed.template_position.y > chest_lower_end_height),
    ...arm_skin_pairs,
  ]);

  const fit_without_trunk_marks = body_fit_through_placed_landmarks([...joint_fit.placed_landmarks, ...arm_skin_pairs]);
  const trunk_skin_marks = placed_skin_marks(frame, trunk_marks, surface_points_moved_by_warp(surface_points, fit_without_trunk_marks.warp));
  let trunk_fit = body_fit_through_placed_landmarks([...fit_without_trunk_marks.placed_landmarks, ...trunk_skin_marks.map((placed) => placed.placed_landmark)]);

  // With its edge point on the mark, a place above or below that point can be the edge: it
  // gets a pair as well, until the edge itself is on every mark.
  const repeated_skin_marks: PlacedSkinMark[] = [];
  for (let pass = 1; pass <= SKIN_MARK_REPEAT_PASSES; pass++) {
    const fitted_points = surface_points_moved_by_warp(surface_points, trunk_fit.warp);
    const pass_landmarks: PlacedLandmark[] = [];
    for (const placed of placed_skin_marks(frame, trunk_marks, fitted_points)) {
      if (Math.abs(skin_edge_distance_from_mark(frame, placed)) <= SKIN_EDGE_CLOSE_ENOUGH_WORLD) continue;
      if (is_on_a_placed_landmark([...trunk_fit.placed_landmarks, ...pass_landmarks], placed.placed_landmark.template_position)) continue;
      pass_landmarks.push(placed.placed_landmark);
      repeated_skin_marks.push(placed);
    }
    if (pass_landmarks.length === 0) break;
    trunk_fit = body_fit_through_placed_landmarks([...trunk_fit.placed_landmarks, ...pass_landmarks]);
  }

  // The added skin marks come on the fit the skin marks made.
  const added_skin_pairs = added_trunk_marks.filter((mark) => mark.surface === "skin").map((mark) => added_skin_mark_landmark(frame, mark, trunk_fit.warp));
  const searched_landmarks = new Set([...arm_skin_marks, ...trunk_skin_marks, ...repeated_skin_marks].map((placed) => placed.placed_landmark));
  trunk_fit = body_fit_with_added_pairs(trunk_fit, added_skin_pairs, searched_landmarks);
  const arm_turns = limb_part_turns(man_document, arm_fit.warp, drawn_landmarks, ARM_PARTS);
  const leg_turns = limb_part_turns(man_document, trunk_fit.warp, drawn_landmarks, LEG_PARTS);

  const fits_without_limb_marks: FitsAndTurns = { arm_fit, trunk_fit, arm_turns, leg_turns };
  const limb_mark_pair = (mark: FigureAddedMark): PlacedLandmark => limb_mark_landmark(frame, mark, fits_without_limb_marks);
  const arm_mark_pairs = limb_marks.filter(is_arm_mark).map(limb_mark_pair);
  const leg_mark_pairs = limb_marks.filter((mark) => !is_arm_mark(mark)).map(limb_mark_pair);
  arm_fit = body_fit_with_added_pairs(arm_fit, arm_mark_pairs, searched_landmarks);
  trunk_fit = body_fit_with_added_pairs(trunk_fit, leg_mark_pairs, searched_landmarks);
  return {
    frame, head_rim_pairs: rim_pairs, joint_pairs, added_bone_pairs, added_skin_pairs, arm_mark_pairs, leg_mark_pairs, skin_marks: [...arm_skin_marks, ...trunk_skin_marks], repeated_skin_marks,
    joint_fit, arm_fit, trunk_fit, arm_turns, leg_turns,
  };
}

function man_document_moved_by_body_fit(man_document: TabletDocument, body_fit: BodyFit): TabletDocument {
  const fitted_document = fitted_document_from_landmark_pairs(man_document, landmark_pairs_of_placed_landmarks(body_fit.placed_landmarks), EXACT_FIT_STIFFNESS);
  if (fitted_document === null) throw new Error("body onto head: the man could not be moved by the fit's pairs");
  return fitted_document;
}

// The points that lines use, all of them on this layer.
export function points_only_lines_of_layer_use(tablet_document: TabletDocument, layer: Layer): Set<VertexId> {
  const layer_points = new Set<VertexId>();
  const other_points = new Set<VertexId>();
  for (const stroke of tablet_document.strokes) {
    const points = stroke.layer === layer ? layer_points : other_points;
    points.add(stroke.p0_vertex);
    points.add(stroke.p3_vertex);
  }
  for (const vertex_id of other_points) layer_points.delete(vertex_id);
  return layer_points;
}

// Turns one limb of the fitted man in place: the points only its lines use, its landmark points
// without a line, and its lines' handles.
function turn_limb_lines(fitted_document: TabletDocument, layer: Layer, part_turns: readonly LimbPartTurn[]): void {
  const limb_strokes = fitted_document.strokes.filter((stroke) => stroke.layer === layer);
  // Every line's shape is read before any point moves: two lines share each point.
  const control_points_by_stroke = new Map(limb_strokes.map((stroke) => [stroke.id, stroke_control_points(stroke, fitted_document)]));
  const points_of_lines = new Set(fitted_document.strokes.flatMap((stroke) => [stroke.p0_vertex, stroke.p3_vertex]));
  const limb_points = points_only_lines_of_layer_use(fitted_document, layer);
  const limb_landmark_names = new Set<string>(part_turns.flatMap(({ part }) => [part.joint_name, part.direction_from_name, part.direction_to_name]));
  for (const vertex of fitted_document.vertices) {
    const is_landmark_without_line = vertex.name !== undefined && limb_landmark_names.has(vertex.name) && !points_of_lines.has(vertex.id);
    if (!limb_points.has(vertex.id) && !is_landmark_without_line) continue;
    // The only bone is the identity, so world space = bone space.
    vertex.position = limb_point_turned(part_turns, vertex.position);
  }
  for (const stroke of limb_strokes) {
    const { p0, p1, p2, p3 } = control_points_by_stroke.get(stroke.id)!;
    const turned = (p: V3): V3 => limb_point_turned(part_turns, p);
    const handles = stroke_handles_from_control_points(turned(p0), turned(p1), turned(p2), turned(p3));
    stroke.d0 = handles.d0;
    stroke.d3 = handles.d3;
    if (stroke.has_one_handle === true) average_stroke_handle_offsets(stroke);
  }
}

// The whole man moved by the two fits, his head included, and then his limbs turned. A line
// keeps its handles as offsets from its ends, so an arm line that ends on a point of the trunk
// follows that point.
export function man_document_moved_by_fit(man_document: TabletDocument, fit: BodyOntoHeadFit): TabletDocument {
  const fitted_document = man_document_moved_by_body_fit(man_document, fit.trunk_fit);
  const arm_fitted_document = man_document_moved_by_body_fit(man_document, fit.arm_fit);
  for (const vertex_id of points_only_lines_of_layer_use(man_document, "arm")) {
    vertex_by_id(fitted_document, vertex_id).position = vertex_by_id(arm_fitted_document, vertex_id).position;
  }
  for (const stroke of fitted_document.strokes) {
    if (stroke.layer !== "arm") continue;
    const arm_fitted_stroke = stroke_by_id(arm_fitted_document, stroke.id);
    stroke.d0 = arm_fitted_stroke.d0;
    stroke.d3 = arm_fitted_stroke.d3;
  }
  turn_limb_lines(fitted_document, "arm", fit.arm_turns);
  turn_limb_lines(fitted_document, "leg", fit.leg_turns);
  // Twice: a pinned vertex can be the endpoint of a stroke that hosts another pin.
  update_pinned_vertex_positions(fitted_document);
  update_pinned_vertex_positions(fitted_document);
  enforce_midline(fitted_document);
  return fitted_document;
}

// ---- one document ---------------------------------------------------------------------

// The man's document starts with the head the character's was copied from. Everything from
// these ids up was drawn for the body, after the copy.
export const FIRST_BODY_STROKE: StrokeId = 239;
export const FIRST_BODY_PATCH: PatchId = 93;

// Which fit moves the bones of which layer, the same way it moves the layer's lines.
const IMPORTED_MESH_LAYERS_OF_TRUNK_FIT: readonly Layer[] = ["skull", "leg"];
const IMPORTED_MESH_LAYERS_OF_ARM_FIT: readonly Layer[] = ["arm"];
// Arm bones that the trunk fit moves: the shoulder blade lies between the ribs and the skin
// of the back, and both of those are the trunk fit's.
export const ARM_BONE_NAMES_MOVED_BY_TRUNK_FIT: readonly string[] = ["Scapula.l"];

// The body's points: the ends of its lines, but not the rim points it shares with the head,
// and the named points no line uses (landmarks), but not those the head has itself. A point
// with neither a line nor a name is a leftover and is not a body point.
function body_vertices(man_document: TabletDocument, head_document: TabletDocument): Vertex[] {
  const body_line_ends = new Set<VertexId>();
  const head_line_ends = new Set<VertexId>();
  for (const stroke of man_document.strokes) {
    const line_ends = stroke.id >= FIRST_BODY_STROKE ? body_line_ends : head_line_ends;
    line_ends.add(stroke.p0_vertex);
    line_ends.add(stroke.p3_vertex);
  }
  const head_names = new Set(head_document.vertices.map((vertex) => vertex.name));
  return man_document.vertices.filter((vertex) => {
    if (head_line_ends.has(vertex.id)) return false;
    if (body_line_ends.has(vertex.id)) return true;
    return vertex.name !== undefined && !head_names.has(vertex.name);
  });
}

// The id a piece of the body has in the joined document. A piece the body shares with the
// head is in both documents under one id and keeps it; it must be there.
function joined_id(new_ids: ReadonlyMap<number, number>, head_ids: ReadonlySet<number>, id_in_man_document: number, piece_name: string): number {
  const new_id = new_ids.get(id_in_man_document);
  if (new_id !== undefined) return new_id;
  if (!head_ids.has(id_in_man_document)) throw new Error(`body onto head: the body refers to ${piece_name} ${id_in_man_document}, which the head document does not have`);
  return id_in_man_document;
}

// Passes that leave every pinned point within 0.01 mm of its line, with a hand turned by 70 degrees too.
const PIN_FOLLOW_PASSES = 4;

// A copy of the head document with the man's body added, moved by the fit. The head's own
// pieces are not changed; the body's points, lines and patches get new ids from the head's
// counters. The man's bones (imported meshes) come along with the two fits that move them and
// the turns of his limbs.
export function character_document_from_fit(man_document: TabletDocument, head_document: TabletDocument, fit: BodyOntoHeadFit): TabletDocument {
  if (head_document.imported_meshes !== undefined || head_document.landmark_fits !== undefined) throw new Error("body onto head: the head document has bones or a fit of its own already, so it has a body");
  if (man_document.landmark_fits !== undefined) throw new Error("body onto head: the man's document was fitted before; the two fits start from his own space");
  const moved_man = man_document_moved_by_fit(man_document, fit);
  const character: TabletDocument = structuredClone(head_document);
  const head_vertex_ids = new Set(head_document.vertices.map((vertex) => vertex.id));
  const head_stroke_ids = new Set(head_document.strokes.map((stroke) => stroke.id));

  const new_vertex_ids = new Map<VertexId, VertexId>();
  for (const vertex of body_vertices(moved_man, head_document)) {
    const new_id = character.next_vertex_id++;
    new_vertex_ids.set(vertex.id, new_id);
    character.vertices.push({ ...structuredClone(vertex), id: new_id });
  }
  const joined_vertex_id = (id: VertexId): VertexId => joined_id(new_vertex_ids, head_vertex_ids, id, "point");

  const body_strokes = moved_man.strokes.filter((stroke) => stroke.id >= FIRST_BODY_STROKE);
  const new_stroke_ids = new Map<StrokeId, StrokeId>();
  for (const stroke of body_strokes) new_stroke_ids.set(stroke.id, character.next_stroke_id++);
  const joined_stroke_id = (id: StrokeId): StrokeId => joined_id(new_stroke_ids, head_stroke_ids, id, "line");
  for (const stroke of body_strokes) {
    const joined_stroke: Stroke = {
      ...structuredClone(stroke),
      id: joined_stroke_id(stroke.id),
      p0_vertex: joined_vertex_id(stroke.p0_vertex),
      p3_vertex: joined_vertex_id(stroke.p3_vertex),
    };
    if (stroke.closes_onto_stroke !== undefined) joined_stroke.closes_onto_stroke = joined_stroke_id(stroke.closes_onto_stroke);
    character.strokes.push(joined_stroke);
  }

  const new_patch_ids = new Map<PatchId, PatchId>();
  for (const patch of moved_man.patches) {
    if (patch.id < FIRST_BODY_PATCH) continue;
    const new_id = character.next_patch_id++;
    new_patch_ids.set(patch.id, new_id);
    character.patches.push({ ...structuredClone(patch), id: new_id, strokes: patch.strokes.map(joined_stroke_id) });
  }

  for (const pin of moved_man.vertex_pins) {
    const vertex = new_vertex_ids.get(pin.vertex);
    if (vertex === undefined) continue;
    character.vertex_pins.push({ ...pin, vertex, host_stroke: joined_stroke_id(pin.host_stroke) });
  }
  for (const pin of moved_man.vertex_surface_pins) {
    const vertex = new_vertex_ids.get(pin.vertex);
    if (vertex === undefined) continue;
    const patch = new_patch_ids.get(pin.patch);
    if (patch === undefined) throw new Error(`body onto head: body point ${pin.vertex} is pinned to head patch ${pin.patch}`);
    character.vertex_surface_pins.push({ ...pin, vertex, patch });
  }
  for (const knot of moved_man.smooth_knots) {
    if (!new_stroke_ids.has(knot.stroke_a) && !new_stroke_ids.has(knot.stroke_b)) continue;
    const joined_knot: SmoothKnot = { vertex: joined_vertex_id(knot.vertex), stroke_a: joined_stroke_id(knot.stroke_a), stroke_b: joined_stroke_id(knot.stroke_b) };
    character.smooth_knots.push(joined_knot);
    // Between a head line and a body line the body line turns.
    if (!new_stroke_ids.has(knot.stroke_a)) enforce_smooth_knot(character, joined_knot, knot.stroke_a);
    if (!new_stroke_ids.has(knot.stroke_b)) enforce_smooth_knot(character, joined_knot, knot.stroke_b);
  }

  // A body line that ends on a point of the head, or turned at a knot, is not quite the line
  // the fit made: the points pinned to it follow. A pinned point can end a line that hosts another
  // pin; each pass brings such a chain closer.
  for (let pass = 0; pass < PIN_FOLLOW_PASSES; pass++) update_pinned_vertex_positions(character);

  character.imported_meshes = structuredClone(man_document.imported_meshes ?? []);
  const bone_names = character.imported_meshes.map((imported_mesh) => imported_mesh.object_name);
  character.landmark_fits = [
    {
      ...landmark_fit_of_body_fit(fit.trunk_fit, IMPORTED_MESH_LAYERS_OF_TRUNK_FIT),
      imported_mesh_names_added: [...ARM_BONE_NAMES_MOVED_BY_TRUNK_FIT],
      imported_mesh_turns: imported_mesh_turns_of_limb(fit.leg_turns, bone_names),
    },
    {
      ...landmark_fit_of_body_fit(fit.arm_fit, IMPORTED_MESH_LAYERS_OF_ARM_FIT),
      imported_mesh_names_left_out: [...ARM_BONE_NAMES_MOVED_BY_TRUNK_FIT],
      imported_mesh_turns: imported_mesh_turns_of_limb(fit.arm_turns, bone_names),
    },
  ];
  return character;
}

function landmark_fit_of_body_fit(body_fit: BodyFit, imported_mesh_layers: readonly Layer[]): LandmarkFit {
  return {
    landmark_pairs: structuredClone(landmark_pairs_of_placed_landmarks(body_fit.placed_landmarks)),
    stiffness: EXACT_FIT_STIFFNESS,
    imported_mesh_layers: [...imported_mesh_layers],
  };
}

export function character_document_with_fitted_body(man_document: TabletDocument, head_document: TabletDocument, marks_file: FigureDrawingMarksFile): TabletDocument {
  return character_document_from_fit(man_document, head_document, fit_body_onto_head(man_document, head_document, marks_file));
}
