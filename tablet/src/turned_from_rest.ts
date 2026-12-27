// Where a surface or a line of a turned copy (turned_copy.ts) comes from at rest, for what the outlines
// prepare per surface and per line: made once at rest, it is turned or shared here instead of made again.
import { Stroke, StrokeId, TabletDocument } from "./document";
import { V3 } from "./math";
import { PatchFill, SurfaceGrid } from "./patch";

// Where a stiff turn takes the origin and the three axes; the axes are directions of length 1.
export type StiffTurn = { origin: V3; x_axis: V3; y_axis: V3; z_axis: V3 };

// How the surface went from its place at rest to the copy's.
export type SurfaceTurn = { kind: "stays" } | { kind: "moves"; turn: StiffTurn } | { kind: "bends" };
export type SurfaceFromRest = {
  rest: TabletDocument;
  fill_at_rest: PatchFill;
  grid_at_rest: SurfaceGrid;
  surface_turn: SurfaceTurn;
  copy_stroke_by_id: Map<StrokeId, Stroke>;
};

const surface_from_rest_by_grid = new WeakMap<SurfaceGrid, SurfaceFromRest>();
const surface_from_rest_by_fill = new WeakMap<PatchFill, SurfaceFromRest>();
// A line as finished at rest, and the document at rest it was finished in.
export type StrokeAtRest = { stroke: Stroke; rest: TabletDocument };
const strokes_at_rest_of_copy = new WeakMap<TabletDocument, Map<StrokeId, StrokeAtRest>>();

export function set_surface_from_rest(grid: SurfaceGrid, fill: PatchFill, from_rest: SurfaceFromRest): void {
  surface_from_rest_by_grid.set(grid, from_rest);
  surface_from_rest_by_fill.set(fill, from_rest);
}

export function surface_from_rest_of_grid(grid: SurfaceGrid): SurfaceFromRest | undefined {
  return surface_from_rest_by_grid.get(grid);
}

export function surface_from_rest_of_fill(fill: PatchFill): SurfaceFromRest | undefined {
  return surface_from_rest_by_fill.get(fill);
}

export function set_strokes_at_rest_of_copy(copy: TabletDocument, stroke_at_rest_by_id: Map<StrokeId, StrokeAtRest>): void {
  strokes_at_rest_of_copy.set(copy, stroke_at_rest_by_id);
}

export function stroke_at_rest_of_turned_copy(copy: TabletDocument, stroke_id: StrokeId): StrokeAtRest | undefined {
  return strokes_at_rest_of_copy.get(copy)?.get(stroke_id);
}

// Directions stored x, y, z after each other, each turned.
export function directions_turned(directions: Float64Array, turn: StiffTurn): Float64Array {
  const { x_axis, y_axis, z_axis } = turn;
  const turned = new Float64Array(directions.length);
  for (let k = 0; k < directions.length; k += 3) {
    const x = directions[k], y = directions[k + 1], z = directions[k + 2];
    turned[k] = x_axis.x * x + y_axis.x * y + z_axis.x * z;
    turned[k + 1] = x_axis.y * x + y_axis.y * y + z_axis.y * z;
    turned[k + 2] = x_axis.z * x + y_axis.z * y + z_axis.z * z;
  }
  return turned;
}
