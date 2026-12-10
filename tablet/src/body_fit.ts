// One fit of the whole man to the figure drawing (plan-body-landmarks.md step 7): the
// Loomis girl head's pairs and the figure drawing's body pairs in one thin-plate warp
// (landmark_fit.ts), and what the try-body-fit page and tmp/try_body_fit_numbers.ts measure
// of it.
//
// The pose: the figure drawing's limbs hang and stand as the owner drew them, the man's as
// the atlas has them. The fit is meant to give the man the drawing's proportions, not its
// pose, so the fit always runs in the man's pose: the drawn limb targets are turned to the
// man's directions before the fit (a pose read as a proportion would bend the bones):
//  - arms: from the drawing's shoulder_joint, each segment (shoulder -> elbow,
//    elbow -> wrist, wrist -> middle_finger_tip) keeps the drawing's 3D length and takes the
//    man's direction;
//  - legs: the same from the drawing's hip_joint (hip -> knee, knee -> ankle); heel and
//    big_toe_tip are placed at the man's offsets from his ankle, scaled by the drawing's foot
//    length (heel -> big toe) over the man's.
// A removed limb landmark (plan-body-landmarks.md Q14: shoulder_joint, elbow, wrist,
// middle_finger_tip, hip_joint, knee, ankle, heel, big_toe_tip) is not in the drawn
// landmarks; the segments touching it are not turned or sized by the drawing:
//  - the chain still passes through it: it gets a position (not a target) the next joint is
//    placed from, and each segment with a removed end takes the man's direction and the man's
//    length times the height ratio (figure height / man height);
//  - a removed first joint: the first joint the drawing has becomes the chain's start, where
//    it was drawn;
//  - heel and big toe hang from the ankle's position (a removed ankle's too); with a foot mark
//    removed there is no drawn foot length, and the height ratio scales the man's offsets.
// The body matching page (fit-body-to-figure-drawing) shows these turns on the drawing.
// No DOM here: scripts run this under node.
import { BODY_LANDMARK_NAMES, BodyLandmark, BodyLandmarkName, placed_body_landmarks, template_named_vertex_world_position } from "./body_landmarks";
import { TabletDocument } from "./document";
import {
  PlacedLandmark, ThinPlateWarp, fitted_document_from_landmark_pairs, fitted_document_from_landmarks, landmark_pairs_of_placed_landmarks,
  placed_landmarks_of_fit_landmarks_file, thin_plate_warp_from_landmarks, thin_plate_warp_point,
} from "./landmark_fit";
import { FitLandmarksFile } from "./loomis_girl_plate";
import { V3, v3, v3_add, v3_cross, v3_dot, v3_length, v3_lerp, v3_normalize, v3_scale, v3_sub } from "./math";

// ---- the pose -------------------------------------------------------------------------

const ARM_CHAIN: readonly BodyLandmarkName[] = ["shoulder_joint", "elbow", "wrist", "middle_finger_tip"];
const LEG_CHAIN: readonly BodyLandmarkName[] = ["hip_joint", "knee", "ankle"];

// A limb segment posed_body_landmarks turns: the mark at end_name swings about the mark at
// joint_name.
export type TurnedLimbSegment = { joint_name: BodyLandmarkName; end_name: BodyLandmarkName };

function segments_of_chain(chain: readonly BodyLandmarkName[]): TurnedLimbSegment[] {
  const segments: TurnedLimbSegment[] = [];
  for (let i = 1; i < chain.length; i++) segments.push({ joint_name: chain[i - 1], end_name: chain[i] });
  return segments;
}

// Every segment posed_body_landmarks turns, a parent segment before its children; the
// first joint of each chain (shoulder_joint, hip_joint) stays where it was drawn. The heel and
// the big toe hang from the ankle.
export const TURNED_LIMB_SEGMENTS: readonly TurnedLimbSegment[] = [
  ...segments_of_chain(ARM_CHAIN),
  ...segments_of_chain(LEG_CHAIN),
  { joint_name: "ankle", end_name: "heel" },
  { joint_name: "ankle", end_name: "big_toe_tip" },
];

// Every limb landmark the pose places: removing one of these changes the pose (see the top
// of the file), so the page says so beside it.
export function body_landmark_is_turned_limb_point(name: BodyLandmarkName): boolean {
  return TURNED_LIMB_SEGMENTS.some((segment) => segment.joint_name === name || segment.end_name === name);
}

// The turned segments with both ends drawn (not removed): the ones the drawing turns and
// sizes, and the ones "show how the marks were turned" plays.
export function turned_limb_segments_with_both_ends_drawn(drawn: readonly BodyLandmark[]): TurnedLimbSegment[] {
  const drawn_names = new Set(drawn.map((landmark) => landmark.vertex_name));
  return TURNED_LIMB_SEGMENTS.filter((segment) => drawn_names.has(segment.joint_name) && drawn_names.has(segment.end_name));
}

// The drawn target of `name`, null when that landmark was removed.
function drawn_target_or_null(drawn: readonly BodyLandmark[], name: BodyLandmarkName): V3 | null {
  const body_landmark = drawn.find((landmark) => landmark.vertex_name === name);
  if (body_landmark === undefined) return null;
  return body_landmark.target_position;
}

// The positions of a chain of joints (shoulder, elbow, wrist, fingertip): the first joint the
// drawing has stays where it was drawn, each next one along the man's segment direction, at
// the drawing's segment length when both ends are drawn, else at the man's length times
// height_ratio. A removed joint after the first drawn one gets a position too (the next joint
// is placed from it); a removed joint before it gets none.
function chain_in_man_direction(template_document: TabletDocument, drawn: readonly BodyLandmark[], chain: readonly BodyLandmarkName[], height_ratio: number): Map<BodyLandmarkName, V3> {
  const positions = new Map<BodyLandmarkName, V3>();
  for (let i = 0; i < chain.length; i++) {
    const drawn_target = drawn_target_or_null(drawn, chain[i]);
    let previous_position: V3 | undefined = undefined;
    if (i > 0) previous_position = positions.get(chain[i - 1]);
    if (previous_position === undefined) {
      if (drawn_target !== null) positions.set(chain[i], drawn_target);
      continue;
    }
    const man_segment = v3_sub(template_named_vertex_world_position(template_document, chain[i]), template_named_vertex_world_position(template_document, chain[i - 1]));
    const previous_drawn_target = drawn_target_or_null(drawn, chain[i - 1]);
    let length = v3_length(man_segment) * height_ratio;
    if (drawn_target !== null && previous_drawn_target !== null) length = v3_length(v3_sub(drawn_target, previous_drawn_target));
    positions.set(chain[i], v3_add(previous_position, v3_scale(v3_normalize(man_segment), length)));
  }
  return positions;
}

// The drawing's body landmarks with the arms and the legs turned to the man's directions;
// see the top of the file. height_ratio: figure height / man height
// (figure_to_man_height_ratio), for the segments a removed landmark leaves without a drawn
// length. A removed landmark stays out of the result.
export function posed_body_landmarks(template_document: TabletDocument, drawn: readonly BodyLandmark[], height_ratio: number): BodyLandmark[] {
  const replaced = chain_in_man_direction(template_document, drawn, ARM_CHAIN, height_ratio);
  const leg = chain_in_man_direction(template_document, drawn, LEG_CHAIN, height_ratio);
  for (const [name, target] of leg) replaced.set(name, target);
  const man = (name: BodyLandmarkName): V3 => template_named_vertex_world_position(template_document, name);
  const drawn_heel = drawn_target_or_null(drawn, "heel");
  const drawn_big_toe_tip = drawn_target_or_null(drawn, "big_toe_tip");
  let foot_scale = height_ratio;
  if (drawn_heel !== null && drawn_big_toe_tip !== null) {
    const drawn_foot_length = v3_length(v3_sub(drawn_big_toe_tip, drawn_heel));
    const man_foot_length = v3_length(v3_sub(man("big_toe_tip"), man("heel")));
    foot_scale = drawn_foot_length / man_foot_length;
  }
  // NOTE: no ankle position only when hip_joint, knee and ankle are all removed; the foot
  // marks then stay where they were drawn.
  const ankle = leg.get("ankle");
  if (ankle !== undefined) {
    replaced.set("heel", v3_add(ankle, v3_scale(v3_sub(man("heel"), man("ankle")), foot_scale)));
    replaced.set("big_toe_tip", v3_add(ankle, v3_scale(v3_sub(man("big_toe_tip"), man("ankle")), foot_scale)));
  }
  return drawn.map((landmark) => {
    const target = replaced.get(landmark.vertex_name);
    if (target === undefined) return landmark;
    return { vertex_name: landmark.vertex_name, target_position: target };
  });
}

// ---- the fit --------------------------------------------------------------------------

export type BodyFit = {
  placed_landmarks: PlacedLandmark[]; // the head's, then the body's
  warp: ThinPlateWarp;
  fitted_document: TabletDocument;
  head_only_fitted_document: TabletDocument; // what fit-head-to-loomis-girl computes
};

// Null when the warp cannot be solved (two landmarks on one template point).
export function solve_body_fit(template_document: TabletDocument, loomis_file: FitLandmarksFile, body_landmarks: readonly BodyLandmark[]): BodyFit | null {
  const placed_landmarks = [...placed_landmarks_of_fit_landmarks_file(template_document, loomis_file), ...placed_body_landmarks(template_document, body_landmarks)];
  const pairs = landmark_pairs_of_placed_landmarks(placed_landmarks);
  const warp = thin_plate_warp_from_landmarks(pairs, loomis_file.stiffness);
  const fitted_document = fitted_document_from_landmark_pairs(template_document, pairs, loomis_file.stiffness);
  const head_only_fitted_document = fitted_document_from_landmarks(template_document, loomis_file);
  if (warp === null || fitted_document === null || head_only_fitted_document === null) {
    console.error(`body fit: no warp for ${pairs.length} pairs (${placed_landmarks.length} landmarks)`);
    return null;
  }
  console.log(`body fit: ${placed_landmarks.length} landmarks, ${pairs.length} pairs after mirroring, stiffness ${loomis_file.stiffness}`);
  return { placed_landmarks, warp, fitted_document, head_only_fitted_document };
}

// ---- measurements ---------------------------------------------------------------------

// How far the head's vertices land from the head-only fit. The head: every vertex at or
// above the lowest head landmark of the template that is not a body point.
export type HeadDistanceFromHeadOnlyFit = { vertex_count: number; median: number; largest: number; count_over_one_mm: number };

export function head_distance_from_head_only_fit(template_document: TabletDocument, fit: BodyFit, loomis_file: FitLandmarksFile): HeadDistanceFromHeadOnlyFit {
  const head_landmark_positions = placed_landmarks_of_fit_landmarks_file(template_document, loomis_file).map((landmark) => landmark.template_position);
  const lowest_head_landmark_y = Math.min(...head_landmark_positions.map((p) => p.y));
  const body_point_names = new Set<string>(BODY_LANDMARK_NAMES);
  const fitted_by_id = new Map(fit.fitted_document.vertices.map((vertex) => [vertex.id, vertex.position]));
  const head_only_by_id = new Map(fit.head_only_fitted_document.vertices.map((vertex) => [vertex.id, vertex.position]));
  const distances: number[] = [];
  for (const vertex of template_document.vertices) {
    if (vertex.name !== undefined && body_point_names.has(vertex.name)) continue;
    if (vertex.position.y < lowest_head_landmark_y) continue;
    distances.push(v3_length(v3_sub(fitted_by_id.get(vertex.id)!, head_only_by_id.get(vertex.id)!)));
  }
  distances.sort((a, b) => a - b);
  return {
    vertex_count: distances.length,
    median: distances[Math.floor(distances.length / 2)],
    largest: distances[distances.length - 1],
    count_over_one_mm: distances.filter((distance) => distance > 0.001).length,
  };
}

// The long bones measured, stored side (x > 0); the bone file's `.l` objects lie there
// (drawing_page_meshes.ts).
export const MEASURED_LIMB_BONE_NAMES = ["Humerus.l", "Radius.l", "Ulna.l", "Femur.l", "Tibia.l"];

// The straight segment of a long bone: from the middle of the vertices in the first 3 % of
// its length to the middle of those in the last 3 %, along its longest direction.
type BoneAxis = { start: V3; end: V3 };

function centroid(points: readonly V3[]): V3 {
  let sum = v3(0, 0, 0);
  for (const p of points) sum = v3_add(sum, p);
  return v3_scale(sum, 1 / points.length);
}

// The direction the points spread most along: the covariance matrix's largest eigenvector
// (power iteration).
function longest_direction(points: readonly V3[]): V3 {
  const middle = centroid(points);
  const covariance = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const p of points) {
    const d = v3_sub(p, middle);
    const components = [d.x, d.y, d.z];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) covariance[i][j] += components[i] * components[j];
  }
  let direction = v3(0, 1, 0);
  for (let iteration = 0; iteration < 100; iteration++) {
    const components = [direction.x, direction.y, direction.z];
    const next = [0, 1, 2].map((i) => covariance[i][0] * components[0] + covariance[i][1] * components[1] + covariance[i][2] * components[2]);
    direction = v3_normalize(v3(next[0], next[1], next[2]));
  }
  return direction;
}

function long_bone_axis(positions: readonly V3[]): BoneAxis {
  const direction = longest_direction(positions);
  const projections = positions.map((p) => v3_dot(p, direction));
  let lowest = Infinity;
  let highest = -Infinity;
  for (const projection of projections) {
    lowest = Math.min(lowest, projection);
    highest = Math.max(highest, projection);
  }
  const margin = 0.03 * (highest - lowest);
  const start = centroid(positions.filter((_, i) => projections[i] <= lowest + margin));
  const end = centroid(positions.filter((_, i) => projections[i] >= highest - margin));
  return { start, end };
}

// The largest distance of the warped axis points from the straight line through the warped
// ends. 0 for an unmoved axis: the points are sampled on the straight segment.
function largest_bend_of_warped_axis(axis: BoneAxis, warp: ThinPlateWarp): number {
  const sample_count = 40;
  const warped_samples: V3[] = [];
  for (let i = 0; i <= sample_count; i++) warped_samples.push(thin_plate_warp_point(warp, v3_lerp(axis.start, axis.end, i / sample_count)));
  const warped_start = warped_samples[0];
  const warped_direction = v3_normalize(v3_sub(warped_samples[sample_count], warped_start));
  let largest = 0;
  for (const sample of warped_samples) largest = Math.max(largest, v3_length(v3_cross(v3_sub(sample, warped_start), warped_direction)));
  return largest;
}

export type LimbBoneMeasurement = { bone_name: string; length_before: number; length_after: number; bend: number };

// bone_vertices: every bone's vertices by object name, in world units (unwarped).
export function measure_limb_bones(bone_vertices: ReadonlyMap<string, readonly V3[]>, warp: ThinPlateWarp): LimbBoneMeasurement[] {
  return MEASURED_LIMB_BONE_NAMES.map((bone_name) => {
    const positions = bone_vertices.get(bone_name);
    if (positions === undefined) throw new Error(`body fit: the bone file has no object "${bone_name}"`);
    const axis = long_bone_axis(positions);
    return {
      bone_name,
      length_before: v3_length(v3_sub(axis.end, axis.start)),
      length_after: v3_length(v3_sub(thin_plate_warp_point(warp, axis.end), thin_plate_warp_point(warp, axis.start))),
      bend: largest_bend_of_warped_axis(axis, warp),
    };
  });
}

// The midline checks of the fitted document: vertices that crossed to x < 0, and midline
// vertices that left x = 0.
export type MidlineCheck = { vertices_at_negative_x: number; midline_vertices_off_zero: number };

export function midline_check(fitted_document: TabletDocument): MidlineCheck {
  return {
    vertices_at_negative_x: fitted_document.vertices.filter((vertex) => vertex.position.x < -1e-7).length,
    midline_vertices_off_zero: fitted_document.vertices.filter((vertex) => vertex.midline === true && vertex.position.x !== 0).length,
  };
}
