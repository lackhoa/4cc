// The skin marks of the figure drawing: places the fitted trunk's outline goes through.
// The joint marks alone leave the width and the depth of the trunk to the man's shape between
// them. A skin mark gives one coordinate: the width (front view) or the depth (side view)
// of the edge at its height. Which point of the man becomes that edge is found after a first
// fit without the skin marks; that point then gets the drawn coordinate.
// No DOM here: scripts run this under node.
import { Layer, PatchId, TabletDocument, patch_layer } from "./document";
import { FigureAddedMark, FigureDrawingFrame, FigureSkinMark, FigureSkinMarkName, added_mark_is_on_midline, added_mark_world_position, world_y_of_front_row, world_z_of_side_column } from "./figure_drawing_frame";
import { PlacedLandmark, ThinPlateWarp, thin_plate_warp_point } from "./landmark_fit";
import { V3, v3 } from "./math";
import { patch_surface_grid } from "./patch";

// Patches of the man from this id on are the body's, the ones below are his head's.
export const FIRST_BODY_PATCH_ID = 93;

const HEIGHT_BAND_WORLD = 0.005; // a surface point this near a mark's height can be the edge
const ON_MIDLINE_DISTANCE_WORLD = 0.005; // a side mark's edge point this near x = 0 is put on it

// Which way is outwards at each mark, and which limb's surface is part of the outline there
// besides the trunk's skin.
type SkinEdge = { direction: V3; limb_layers: readonly Layer[] };
const OUTWARDS_TO_HER_SIDE = v3(1, 0, 0);
const OUTWARDS_TO_THE_FRONT = v3(0, 0, 1);
const OUTWARDS_TO_THE_BACK = v3(0, 0, -1);
const SKIN_EDGES: Record<FigureSkinMarkName, SkinEdge> = {
  shoulder_outer_edge: { direction: OUTWARDS_TO_HER_SIDE, limb_layers: ["arm"] },
  chest_side_under_armpit: { direction: OUTWARDS_TO_HER_SIDE, limb_layers: [] },
  waist_side: { direction: OUTWARDS_TO_HER_SIDE, limb_layers: [] },
  hip_side: { direction: OUTWARDS_TO_HER_SIDE, limb_layers: ["leg"] },
  chest_front: { direction: OUTWARDS_TO_THE_FRONT, limb_layers: [] },
  waist_front: { direction: OUTWARDS_TO_THE_FRONT, limb_layers: [] },
  belly_front: { direction: OUTWARDS_TO_THE_FRONT, limb_layers: [] },
  back_at_shoulder_blade: { direction: OUTWARDS_TO_THE_BACK, limb_layers: [] },
  back_at_sacrum: { direction: OUTWARDS_TO_THE_BACK, limb_layers: [] },
  buttock: { direction: OUTWARDS_TO_THE_BACK, limb_layers: ["leg"] },
};

// One sampled point of the body's surface. template_position: on the man; position: where the
// fit in question puts it.
export type BodySurfacePoint = { patch_id: PatchId; layer: Layer; template_position: V3; position: V3 };

export function body_surface_points(tablet_document: TabletDocument): BodySurfacePoint[] {
  const points: BodySurfacePoint[] = [];
  for (const patch of tablet_document.patches) {
    if (patch.id < FIRST_BODY_PATCH_ID) continue;
    const grid = patch_surface_grid(patch, tablet_document);
    if (grid === null) continue;
    const layer = patch_layer(patch, tablet_document);
    for (const position of grid.positions.flat()) points.push({ patch_id: patch.id, layer, template_position: position, position });
  }
  return points;
}

export function surface_points_moved_by_warp(points: readonly BodySurfacePoint[], warp: ThinPlateWarp): BodySurfacePoint[] {
  return points.map((point) => ({ ...point, position: thin_plate_warp_point(warp, point.template_position) }));
}

export type SkinEdgePoint = { edge_point: BodySurfacePoint; points_in_band: number };

// The outermost surface point at height world_y, in the direction of the mark called `name`.
export function skin_edge_point(points: readonly BodySurfacePoint[], name: FigureSkinMarkName, world_y: number): SkinEdgePoint {
  const { direction, limb_layers } = SKIN_EDGES[name];
  const outwards = (position: V3): number => position.x * direction.x + position.z * direction.z;
  let edge_point: BodySurfacePoint | null = null;
  let points_in_band = 0;
  for (const point of points) {
    if (point.layer !== "skin" && !limb_layers.includes(point.layer)) continue;
    if (Math.abs(point.position.y - world_y) > HEIGHT_BAND_WORLD) continue;
    points_in_band++;
    if (edge_point === null || outwards(point.position) > outwards(edge_point.position)) edge_point = point;
  }
  if (edge_point === null) throw new Error(`skin mark "${name}": the body has no surface at its height (y = ${world_y.toFixed(3)})`);
  return { edge_point, points_in_band };
}

// What the mark says about the edge, in world units: x for a front mark, z for a side mark.
export function skin_mark_coordinate(frame: FigureDrawingFrame, mark: FigureSkinMark): number {
  if (mark.view === "front") return (mark.column_pixels - frame.front_midline_column_pixels) / frame.pixels_per_world_unit;
  return world_z_of_side_column(frame, mark.column_pixels);
}

export type PlacedSkinMark = { mark: FigureSkinMark; points_in_band: number; edge_point: BodySurfacePoint; placed_landmark: PlacedLandmark };

// The pair each skin mark adds to the fit. first_fit_points: the body's surface moved by
// the fit without skin marks. Height and the direction the mark's view does not show stay
// as that fit put them.
export function placed_skin_marks(frame: FigureDrawingFrame, skin_marks: readonly FigureSkinMark[], first_fit_points: readonly BodySurfacePoint[]): PlacedSkinMark[] {
  return skin_marks.map((mark) => {
    const { edge_point, points_in_band } = skin_edge_point(first_fit_points, mark.name, world_y_of_front_row(frame, mark.row_pixels));
    let template_position = edge_point.template_position;
    let target_position = edge_point.position;
    if (mark.view === "front") {
      target_position = { ...target_position, x: skin_mark_coordinate(frame, mark) };
    } else {
      target_position = { ...target_position, z: skin_mark_coordinate(frame, mark) };
      // NOTE: a point beside the midline and its mirror image would be two pairs on nearly one
      // place, which bends the surface sharply between them.
      if (Math.abs(target_position.x) < ON_MIDLINE_DISTANCE_WORLD) {
        template_position = { ...template_position, x: 0 };
        target_position = { ...target_position, x: 0 };
      }
    }
    return { mark, points_in_band, edge_point, placed_landmark: { name: mark.name, template_position, target_position } };
  });
}

// The pair of a mark the owner added on the skin. fit_warp: the fit without the added skin
// marks.
export function added_skin_mark_landmark(frame: FigureDrawingFrame, mark: FigureAddedMark, fit_warp: ThinPlateWarp): PlacedLandmark {
  const target_position = added_mark_target_position(frame, mark, thin_plate_warp_point(fit_warp, mark.man_position));
  return { name: mark.name, template_position: mark.man_position, target_position };
}

// Where an added mark wants its point, which the fit without it has at fitted_position. The
// height and what the mark's views show come from the drawing, the rest stays as that fit put
// it: a mark left where the fit has its point changes nothing.
export function added_mark_target_position(frame: FigureDrawingFrame, mark: FigureAddedMark, fitted_position: V3): V3 {
  const drawn = added_mark_world_position(frame, mark);
  const target_position = { ...fitted_position };
  target_position.y = drawn.y;
  if (mark.read_from_front) target_position.x = drawn.x;
  if (mark.read_from_side) target_position.z = drawn.z;
  if (added_mark_is_on_midline(mark)) target_position.x = 0;
  return target_position;
}

// How far the edge the mark was placed from stands from the mark, in the mark's
// one coordinate (x or z).
export function skin_edge_distance_from_mark(frame: FigureDrawingFrame, placed: PlacedSkinMark): number {
  const mark_coordinate = skin_mark_coordinate(frame, placed.mark);
  if (placed.mark.view === "front") return placed.edge_point.position.x - mark_coordinate;
  return placed.edge_point.position.z - mark_coordinate;
}
