// Body landmarks (plan-body-landmarks.md): named points of the main model on the atlas
// man's skeleton (joint centres and a few bone ends, added by
// tmp/add_body_landmark_points.ts), each paired with where it must land on the character.
// They join the head's landmarks in one fit (landmark_fit.ts, PlacedLandmark): the head's
// pairs alone hold only the head, and the warp's overall scale and shift then carry the
// whole body along.
//
// A body landmark names its point by the vertex's name, not its id: the points are made in
// a copy of the main model and written into the main model later, where the ids can differ;
// the names are what the figure drawing's marks are kept under.
// No DOM here: scripts run this under node.
import { TabletDocument, vertex_world_position } from "./document";
import { PlacedLandmark } from "./landmark_fit";
import { V3 } from "./math";

// Every body landmark point, the stored side's one-side points (x > 0) and the midline
// points (x = 0).
export const BODY_LANDMARK_NAMES = [
  "pit_of_neck", "breastbone_lower_end", "navel_height", "crotch", "neck_base_back", "coccyx_tip",
  "shoulder_joint", "elbow", "wrist", "middle_finger_tip", "collarbone_outer_end", "lowest_rib_side",
  "iliac_crest_top", "hip_joint", "knee", "ankle", "heel", "big_toe_tip",
] as const;
export type BodyLandmarkName = (typeof BODY_LANDMARK_NAMES)[number];

// target_position: in the fit's world frame (PlacedLandmark), on the stored side (x >= 0);
// for a midline point its x is not used (mirrored_landmark_pairs puts it on x = 0).
export type BodyLandmark = { vertex_name: BodyLandmarkName; target_position: V3 };

// Where the template's vertex of this name is. Throws when no vertex or more than one has
// the name: the fit would hold the body by fewer points than asked, or by the wrong one.
export function template_named_vertex_world_position(template_document: TabletDocument, vertex_name: string): V3 {
  const vertices_with_name = template_document.vertices.filter((vertex) => vertex.name === vertex_name);
  if (vertices_with_name.length !== 1) throw new Error(`body landmark "${vertex_name}": the template has ${vertices_with_name.length} vertices of that name, needs exactly 1`);
  return vertex_world_position(template_document, vertices_with_name[0]);
}

// The body landmarks placed for the fit, in the list's order.
export function placed_body_landmarks(template_document: TabletDocument, body_landmarks: readonly BodyLandmark[]): PlacedLandmark[] {
  return body_landmarks.map((body_landmark) => ({
    name: body_landmark.vertex_name,
    template_position: template_named_vertex_world_position(template_document, body_landmark.vertex_name),
    target_position: body_landmark.target_position,
  }));
}
