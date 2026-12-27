// Border contours (plan-head-picture-from-contours-and-chosen-lines Q7): the computed
// contour (contour.ts) is found only inside a patch's grid, so a contour lying exactly on a
// stroke between patches is never found there. This draws those pieces of the boundary
// strokes themselves: the stroke with its own width and fade, cut where the patches
// next to it change the way they face the eye.
//
// Which side of the stroke a patch lies on, as the eye sees it, is the sign of
// g = sign × f at the patch's border corners, f the silhouette field of contour.ts. Every
// fill runs its loop counterclockwise in (u, v), so along any side (loop tangent × inward
// direction) is the grid's S_u × S_v and f says on which side of the loop direction the
// patch is seen. `sign` turns that into the stroke's own direction: -1 where the piece runs
// against the stroke, and -1 again for a loft's second side, which runs along u at the far
// row (the loop runs it backwards). The same holds on a mirrored grid, whose normals the
// mirror flips. A part of a stroke is drawn where:
// - one patch borders it (an open edge): always, unless the stroke is a midline stroke;
// - two or more border it: some two of them lie on the same side of it, the fold where one
//   faces the eye and the other faces away. With three or more that is every part (two of
//   any three are on the same side).
// A midline stroke borders a patch and that patch's mirror image, so its two sides meet
// there; it is drawn once, and a part of it only one patch borders (a one-sided patch, or
// no mirror image followed) is not drawn. On the mirrored side, the mirrored copy of every other stroke is
// treated the same with the mirrored patches, unless the stroke is one-sided.
//
// What does not depend on the eye (which border corners each part of each stroke reads,
// and how far between them) is built once by border_contours_of; a frame only reads f at
// those corners.
//
// The same pieces of patch sides, over every drawn patch, are what the outline pull of a
// stroke's ribbon reads (outline_pull_borders_of, ribbon.ts OutlinePullBorder).

import { OrbitCamera, camera_eye } from "./camera";
import { SurfacePartials, corner_index, surface_partials } from "./contour";
import { Stroke, StrokeId, StrokeWidths, TabletDocument, stroke_control_points_of_side } from "./document";
import { V3 } from "./math";
import { PatchFill, Side, SurfaceGrid, line_samples_if_not_cubic } from "./patch";
import { CARD_CUT_BORDER_NORMAL_LENGTH } from "./render";
import { OutlinePullBorder, append_stroke_part_ribbon, append_stroke_ribbon, border_normal_and_inward_at, stroke_length_fractions } from "./ribbon";
import { SurfaceFromRest, directions_turned, surface_from_rest_of_grid } from "./turned_from_rest";
import { Rgb, VertexSink, push_vertex_floats } from "./vertex_sink";

// One side of one patch whose border is followed: its fill (which strokes its sides run
// along), the grid sampled from it and that grid's surface_partials. On the mirrored side
// the grid and partials are the mirror image's, the fill the stored one.
export type BorderSurface = { fill: PatchFill; grid: SurfaceGrid; partials: SurfacePartials; is_mirrored_side: boolean };

// One piece of one patch side, along one stroke: knot k is at stroke parameter knot_t[k]
// (monotone in k), where f is knot_weight[k] of the way from border corner
// knot_corner_from[k] to knot_corner_to[k]. knot_inner_corner_from[k] and
// knot_inner_corner_to[k] are the grid corners one step into the patch from those two
// (the outline pull reads which way the patch runs). knot_values holds g at each knot,
// written by each frame.
export type BorderUse = {
  is_mirrored_side: boolean;
  partials: SurfacePartials;
  sign: number;
  t_low: number;
  t_high: number;
  knot_t: Float64Array;
  knot_corner_from: Int32Array;
  knot_corner_to: Int32Array;
  knot_inner_corner_from: Int32Array;
  knot_inner_corner_to: Int32Array;
  knot_weight: Float64Array;
  knot_values: Float64Array;
};

// A stroke that bounds a followed patch, the pieces of patch sides along it (all of them,
// and split by side), and its stroke_length_fractions.
type BorderedStroke = { stroke: Stroke; length_fractions: Float64Array; uses: BorderUse[]; stored_uses: BorderUse[]; mirrored_uses: BorderUse[] };

export type BorderContours = { bordered_strokes: BorderedStroke[] };

// How a border piece of `stroke` is drawn on one side: its color, width profile and
// fade, or null when it is not drawn there (the caller already draws the whole stroke
// on that side). The width and fade profiles are read through `profiles` only once a piece
// of the side is drawn: most sides are cut away whole at a given eye, and a profile read
// is dear (a pinned end measures its host).
export type BorderPieceLook = { color: Rgb; profiles: () => BorderPieceProfiles };
export type BorderPieceProfiles = { widths: StrokeWidths; fades: StrokeWidths | null };
export type BorderPieceLookOf = (stroke: Stroke, is_mirrored_side: boolean) => BorderPieceLook | null;

// Below this a part of a stroke between two cuts is empty, and a drawn part that reaches
// this close to an end of the stroke is drawn whole.
const STROKE_T_EPSILON = 1e-6;

export function border_contours_of(surfaces: BorderSurface[], tablet_document: TabletDocument): BorderContours {
  const bordered_by_stroke = new Map<Stroke, BorderedStroke>();
  const add_use = (stroke: Stroke, use: BorderUse): void => {
    let bordered = bordered_by_stroke.get(stroke);
    if (bordered === undefined) {
      bordered = { stroke, length_fractions: stroke_length_fractions(stroke, tablet_document), uses: [], stored_uses: [], mirrored_uses: [] };
      bordered_by_stroke.set(stroke, bordered);
    }
    bordered.uses.push(use);
    if (use.is_mirrored_side) bordered.mirrored_uses.push(use);
    else bordered.stored_uses.push(use);
  };
  for (const surface of surfaces) {
    for (const stroke_use of surface_uses(surface).stroke_uses) add_use(stroke_use.stroke, stroke_use.use);
  }
  return { bordered_strokes: [...bordered_by_stroke.values()] };
}

// One surface's uses, in the order append_surface_uses gives them, what they were built
// from, and their outline pull pieces (outline_pull_border_of_use, made when first asked for).
type SurfaceUses = {
  fill: PatchFill;
  partials: SurfacePartials;
  is_mirrored_side: boolean;
  stroke_uses: { stroke: Stroke; use: BorderUse }[];
  outline_pull_borders: OutlinePullBorder[] | null;
};
// Kept per grid: a drag changes the grids of the few patches it moves, and finding the uses
// of every drawn surface again was ~65 ms a frame on the leg (~40 of it in
// outline_pull_borders_of, ~24 in border_contours_of). A use reads the grid through its fill
// and partials only, so the same grid, fill, partials and side give the same uses. Sharing a
// use between builds is safe: of its fields only knot_values is written, and
// append_drawn_parts writes it for this eye before reading it.
const surface_uses_by_grid = new WeakMap<SurfaceGrid, SurfaceUses>();

function surface_uses(surface: BorderSurface): SurfaceUses {
  const known = surface_uses_by_grid.get(surface.grid);
  if (known !== undefined && known.fill === surface.fill && known.partials === surface.partials && known.is_mirrored_side === surface.is_mirrored_side) {
    return known;
  }
  const from_rest = surface_from_rest_of_grid(surface.grid);
  if (from_rest !== undefined && !surface.is_mirrored_side) {
    const turned = surface_uses_from_rest(surface, from_rest);
    surface_uses_by_grid.set(surface.grid, turned);
    return turned;
  }
  const stroke_uses: SurfaceUses["stroke_uses"] = [];
  append_surface_uses(surface, (stroke, use) => stroke_uses.push({ stroke, use }));
  const built: SurfaceUses = { fill: surface.fill, partials: surface.partials, is_mirrored_side: surface.is_mirrored_side, stroke_uses, outline_pull_borders: null };
  surface_uses_by_grid.set(surface.grid, built);
  return built;
}

const uses_at_rest_by_grid = new WeakMap<SurfaceGrid, SurfaceUses>();

// The uses at rest, on the copy's lines and the copy's partials; the outline pull pieces of a surface
// that does not bend are those at rest, turned.
function surface_uses_from_rest(surface: BorderSurface, from_rest: SurfaceFromRest): SurfaceUses {
  const { fill_at_rest, grid_at_rest, surface_turn, copy_stroke_by_id } = from_rest;
  let at_rest = uses_at_rest_by_grid.get(grid_at_rest);
  if (at_rest === undefined) {
    const partials = surface_partials(grid_at_rest);
    at_rest = { fill: fill_at_rest, partials, is_mirrored_side: false, stroke_uses: [], outline_pull_borders: null };
    const { stroke_uses } = at_rest;
    append_surface_uses({ fill: fill_at_rest, grid: grid_at_rest, partials, is_mirrored_side: false }, (stroke, use) => stroke_uses.push({ stroke, use }));
    at_rest.outline_pull_borders = stroke_uses.map(({ use }) => outline_pull_border_of_use(use));
    uses_at_rest_by_grid.set(grid_at_rest, at_rest);
  }
  const stroke_uses = at_rest.stroke_uses.map(({ stroke, use }) => ({
    stroke: copy_stroke_by_id.get(stroke.id)!,
    use: { ...use, partials: surface.partials, knot_values: new Float64Array(use.knot_values.length) },
  }));
  let outline_pull_borders: OutlinePullBorder[] | null = null;
  if (surface_turn.kind === "stays") outline_pull_borders = at_rest.outline_pull_borders;
  if (surface_turn.kind === "moves") {
    outline_pull_borders = at_rest.outline_pull_borders!.map((border) => ({
      ...border,
      knot_normals: directions_turned(border.knot_normals, surface_turn.turn),
      knot_inward_directions: directions_turned(border.knot_inward_directions, surface_turn.turn),
    }));
  }
  if (outline_pull_borders === null) outline_pull_borders = stroke_uses.map(({ use }) => outline_pull_border_of_use(use));
  // The graphics card's cuts read the same pieces.
  for (let index = 0; index < stroke_uses.length; index++) card_cut_borders.set(stroke_uses[index].use, outline_pull_borders[index]);
  return { fill: surface.fill, partials: surface.partials, is_mirrored_side: false, stroke_uses, outline_pull_borders };
}

// The uses of every side of the surface's patch.
function append_surface_uses(surface: BorderSurface, add_use: (stroke: Stroke, use: BorderUse) => void): void {
  const grid = surface.grid;
  const last_column = grid.columns;
  const last_row = grid.rows;
  if (surface.fill.kind === "loft") {
    // Side a along u at row 0, side b along u at the last row, both sampled from i = 0.
    append_side_uses(surface, surface.fill.side_a, last_column, (k) => corner_index(grid, k, 0), (k) => corner_index(grid, k, 1), 1, add_use);
    append_side_uses(surface, surface.fill.side_b, last_column, (k) => corner_index(grid, k, last_row), (k) => corner_index(grid, k, last_row - 1), -1, add_use);
    return;
  }
  // Coons, in loop order (coons_surface_grid): bottom, right, top backwards, left
  // backwards. A three-sided patch has no left side: its i = 0 border is one point.
  const sides = surface.fill.sides;
  append_side_uses(surface, sides[0], last_column, (k) => corner_index(grid, k, 0), (k) => corner_index(grid, k, 1), 1, add_use);
  append_side_uses(surface, sides[1], last_row, (k) => corner_index(grid, last_column, k), (k) => corner_index(grid, last_column - 1, k), 1, add_use);
  append_side_uses(surface, sides[2], last_column, (k) => corner_index(grid, last_column - k, last_row), (k) => corner_index(grid, last_column - k, last_row - 1), 1, add_use);
  if (sides.length === 4) {
    append_side_uses(surface, sides[3], last_row, (k) => corner_index(grid, 0, last_row - k), (k) => corner_index(grid, 1, last_row - k), 1, add_use);
  }
}

// One use per piece of `side`, whose sample k of 0..last_node is at grid corner
// corner_of_node(k), and one step into the patch from there at inner_corner_of_node(k).
// Piece p takes the side's parameter range [p / pieces, (p + 1) / pieces]
// (side_point); its knots are the two ends of that range and every sample inside it.
// A degenerate corner (the collapsed corner of a three-sided patch) reads the nearest
// sample along the side that is not degenerate, as its f is noise.
function append_side_uses(
  surface: BorderSurface, side: Side, last_node: number, corner_of_node: (node: number) => number,
  inner_corner_of_node: (node: number) => number, side_sign: number, add_use: (stroke: Stroke, use: BorderUse) => void,
): void {
  const is_degenerate = surface.partials.corner_is_degenerate;
  const usable_corners = new Int32Array(last_node + 1);
  const usable_inner_corners = new Int32Array(last_node + 1);
  for (let node = 0; node <= last_node; node++) {
    let usable = -1;
    let usable_inner = -1;
    for (let distance = 0; distance <= last_node && usable === -1; distance++) {
      for (const candidate of [node - distance, node + distance]) {
        if (candidate < 0 || candidate > last_node) continue;
        if (is_degenerate[corner_of_node(candidate)] === 1) continue;
        usable = corner_of_node(candidate);
        usable_inner = inner_corner_of_node(candidate);
        break;
      }
    }
    if (usable === -1) return;
    usable_corners[node] = usable;
    usable_inner_corners[node] = usable_inner;
  }
  const piece_count = side.length;
  for (let piece_index = 0; piece_index < piece_count; piece_index++) {
    const piece = side[piece_index];
    // Side parameters as fractions over last_node * piece_count, so the samples strictly
    // inside the piece are found by integer comparison.
    const numerators = [piece_index * last_node];
    for (let node = 0; node <= last_node; node++) {
      const numerator = node * piece_count;
      if (numerator > piece_index * last_node && numerator < (piece_index + 1) * last_node) numerators.push(numerator);
    }
    numerators.push((piece_index + 1) * last_node);
    const knot_count = numerators.length;
    const knot_t = new Float64Array(knot_count);
    const knot_corner_from = new Int32Array(knot_count);
    const knot_corner_to = new Int32Array(knot_count);
    const knot_inner_corner_from = new Int32Array(knot_count);
    const knot_inner_corner_to = new Int32Array(knot_count);
    const knot_weight = new Float64Array(knot_count);
    for (let knot = 0; knot < knot_count; knot++) {
      const numerator = numerators[knot];
      const node_from = Math.min(Math.floor(numerator / piece_count), last_node - 1);
      const local = (numerator - piece_index * last_node) / last_node;
      knot_t[knot] = piece.start.t + (piece.end.t - piece.start.t) * local;
      knot_corner_from[knot] = usable_corners[node_from];
      knot_corner_to[knot] = usable_corners[node_from + 1];
      knot_inner_corner_from[knot] = usable_inner_corners[node_from];
      knot_inner_corner_to[knot] = usable_inner_corners[node_from + 1];
      knot_weight[knot] = numerator / piece_count - node_from;
    }
    add_use(piece.stroke, {
      is_mirrored_side: surface.is_mirrored_side,
      partials: surface.partials,
      sign: piece.reversed ? -side_sign : side_sign,
      t_low: Math.min(piece.start.t, piece.end.t),
      t_high: Math.max(piece.start.t, piece.end.t),
      knot_t,
      knot_corner_from,
      knot_corner_to,
      knot_inner_corner_from,
      knot_inner_corner_to,
      knot_weight,
      knot_values: new Float64Array(knot_count),
    });
  }
}

// Per stroke id, the pieces of the drawn patches' sides along it, as the outline pull of its
// ribbon on each side of the head reads them. A midline stroke is drawn on the stored side
// only, between a patch and that patch's mirror image: its stored list holds both.
export type OutlinePullBorders = { stored_side: Map<StrokeId, OutlinePullBorder[]>; mirrored_side: Map<StrokeId, OutlinePullBorder[]> };

// The outline pull's pieces of every side of every surface in `surfaces` (each patch the
// frame draws, and its mirror image where that is drawn). Depends on the grids only, not on
// the eye: build it again when a grid changes.
export function outline_pull_borders_of(surfaces: BorderSurface[]): OutlinePullBorders {
  const borders: OutlinePullBorders = { stored_side: new Map(), mirrored_side: new Map() };
  for (const surface of surfaces) {
    const uses = surface_uses(surface);
    // NOTE: the pieces are shared between builds; ribbon.ts only reads them.
    if (uses.outline_pull_borders === null) uses.outline_pull_borders = uses.stroke_uses.map((stroke_use) => outline_pull_border_of_use(stroke_use.use));
    for (let index = 0; index < uses.stroke_uses.length; index++) {
      const stroke = uses.stroke_uses[index].stroke;
      let by_stroke = borders.stored_side;
      if (surface.is_mirrored_side && stroke.midline !== true) by_stroke = borders.mirrored_side;
      let stroke_borders = by_stroke.get(stroke.id);
      if (stroke_borders === undefined) {
        stroke_borders = [];
        by_stroke.set(stroke.id, stroke_borders);
      }
      stroke_borders.push(uses.outline_pull_borders[index]);
    }
  }
  return borders;
}

// The pieces the outline pull reads for `stroke_id` on one side; null when `borders` is null
// (the pull is off) or the stroke borders no drawn patch there.
export function outline_pull_borders_of_stroke(borders: OutlinePullBorders | null, stroke_id: StrokeId, is_mirrored_side: boolean): OutlinePullBorder[] | null {
  if (borders === null) return null;
  let by_stroke = borders.stored_side;
  if (is_mirrored_side) by_stroke = borders.mirrored_side;
  return by_stroke.get(stroke_id) ?? null;
}

// At each knot of `use`: the patch's normal and the direction into the patch, read at its
// border corners and their inner corners as f is (knot_weight of the way from the
// knot_corner_from pair to the knot_corner_to pair), each made unit length.
function outline_pull_border_of_use(use: BorderUse): OutlinePullBorder {
  const knot_count = use.knot_t.length;
  const positions = use.partials.corner_positions;
  const normals = use.partials.corner_normals;
  const knot_normals = new Float64Array(3 * knot_count);
  const knot_inward_directions = new Float64Array(3 * knot_count);
  for (let knot = 0; knot < knot_count; knot++) {
    const from = 3 * use.knot_corner_from[knot];
    const to = 3 * use.knot_corner_to[knot];
    const inner_from = 3 * use.knot_inner_corner_from[knot];
    const inner_to = 3 * use.knot_inner_corner_to[knot];
    const weight = use.knot_weight[knot];
    for (let axis = 0; axis < 3; axis++) {
      knot_normals[3 * knot + axis] = normals[from + axis] + (normals[to + axis] - normals[from + axis]) * weight;
      const inward_from = positions[inner_from + axis] - positions[from + axis];
      const inward_to = positions[inner_to + axis] - positions[to + axis];
      knot_inward_directions[3 * knot + axis] = inward_from + (inward_to - inward_from) * weight;
    }
    scale_to_unit_length(knot_normals, 3 * knot);
    scale_to_unit_length(knot_inward_directions, 3 * knot);
  }
  return { t_low: use.t_low, t_high: use.t_high, knot_t: use.knot_t, knot_normals, knot_inward_directions };
}

// The vector at `values[start]`, `[start + 1]`, `[start + 2]` scaled to length 1; a zero
// vector stays zero.
function scale_to_unit_length(values: Float64Array, start: number): void {
  const length = Math.hypot(values[start], values[start + 1], values[start + 2]);
  if (length === 0) return;
  values[start] /= length;
  values[start + 1] /= length;
  values[start + 2] /= length;
}

// Kept border pieces: each line side's border-piece ribbons (the sink's floats) from an
// earlier frame, used again while nothing they come from changed. The caller makes a new
// one (kept_border_pieces_new) when the camera changed. Checked per side, so that a rebuilt
// BorderContours (a lid frame changes 2 of 416 patches) draws anew only the sides along
// the changed patches: the uses (same patch surface partials, which are kept per grid, and
// the same range and sign), the look's color and profiles, the outline pull pieces (by
// value) and the side's drawn line (side_drawn_line_key).
export type KeptBorderPieces = { by_stroke: Map<StrokeId, KeptBorderPieceSides> };
type KeptBorderPieceSides = { stored: KeptBorderPieceSide | null; mirrored: KeptBorderPieceSide | null };
type KeptBorderPieceSide = {
  uses: BorderUse[]; color: Rgb; pull_borders: OutlinePullBorder[] | null; drawn_line: SideDrawnLineKey;
  profiles: BorderPieceProfiles | null; // null = nothing drawn
  floats: Float32Array; // the first float_count are the ribbons; the buffer is reused
  float_count: number;
};

export function border_uses_match(a: BorderUse[], b: BorderUse[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].partials !== b[i].partials || a[i].sign !== b[i].sign || a[i].t_low !== b[i].t_low || a[i].t_high !== b[i].t_high) return false;
  }
  return true;
}

function float_arrays_equal(a: Float64Array, b: Float64Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function pull_borders_match(a: OutlinePullBorder[] | null, b: OutlinePullBorder[] | null): boolean {
  if (a === b) return true;
  if (a === null || b === null || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].t_low !== b[i].t_low || a[i].t_high !== b[i].t_high) return false;
    if (!float_arrays_equal(a[i].knot_t, b[i].knot_t)) return false;
    if (!float_arrays_equal(a[i].knot_normals, b[i].knot_normals)) return false;
    if (!float_arrays_equal(a[i].knot_inward_directions, b[i].knot_inward_directions)) return false;
  }
  return true;
}
// What a side's ribbon is laid along: the side's control points, or for an on-surface
// stroke its projected samples (the same array while unchanged, patch.ts on_surface_cache).
type SideDrawnLineKey = { on_surface_samples: V3[] | null; control_numbers: number[] };

export function kept_border_pieces_new(): KeptBorderPieces {
  return { by_stroke: new Map() };
}

function side_drawn_line_key(stroke: Stroke, tablet_document: TabletDocument, is_mirrored_side: boolean): SideDrawnLineKey {
  const line_samples = line_samples_if_not_cubic(stroke, tablet_document);
  if (line_samples !== null) return { on_surface_samples: line_samples, control_numbers: [] };
  const { p0, p1, p2, p3 } = stroke_control_points_of_side(stroke, tablet_document, is_mirrored_side);
  return { on_surface_samples: null, control_numbers: [p0.x, p0.y, p0.z, p1.x, p1.y, p1.z, p2.x, p2.y, p2.z, p3.x, p3.y, p3.z] };
}

// Whether the side's drawn line is still `key`, without making a new key (no arrays every frame).
function side_drawn_line_matches(key: SideDrawnLineKey, stroke: Stroke, tablet_document: TabletDocument, is_mirrored_side: boolean): boolean {
  const line_samples = line_samples_if_not_cubic(stroke, tablet_document);
  if (line_samples !== null) return key.on_surface_samples === line_samples;
  if (key.on_surface_samples !== null) return false;
  const { p0, p1, p2, p3 } = stroke_control_points_of_side(stroke, tablet_document, is_mirrored_side);
  const n = key.control_numbers;
  return n[0] === p0.x && n[1] === p0.y && n[2] === p0.z && n[3] === p1.x && n[4] === p1.y && n[5] === p1.z
    && n[6] === p2.x && n[7] === p2.y && n[8] === p2.z && n[9] === p3.x && n[10] === p3.y && n[11] === p3.z;
}

function stroke_widths_equal(a: StrokeWidths | null, b: StrokeWidths | null): boolean {
  if (a === null || b === null) return a === b;
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
}

// `outline_pull_borders` (outline_pull_borders_of, null = no outline pull) pulls each drawn
// piece toward the camera where it lies on the outline of a drawn patch. `kept` (null = draw
// every side anew) as KeptBorderPieces. `card_side` (null = JS draws every side) takes the
// sides the graphics card cuts (CardBorderSide).
export function append_border_contour_ribbons(
  border_contours: BorderContours, tablet_document: TabletDocument, camera: OrbitCamera, look_of: BorderPieceLookOf, out: VertexSink,
  outline_pull_borders: OutlinePullBorders | null = null, kept: KeptBorderPieces | null = null, card_side: CardBorderSide | null = null,
): void {
  const eye = camera_eye(camera);
  for (const bordered of border_contours.bordered_strokes) {
    const stroke = bordered.stroke;
    let kept_sides: KeptBorderPieceSides | null = null;
    if (kept !== null) {
      kept_sides = kept.by_stroke.get(stroke.id) ?? null;
      if (kept_sides === null) {
        kept_sides = { stored: null, mirrored: null };
        kept.by_stroke.set(stroke.id, kept_sides);
      }
    }
    const stored_look = look_of(stroke, false);
    const stored_pull_borders = outline_pull_borders_of_stroke(outline_pull_borders, stroke.id, false);
    if (stroke.midline === true) {
      // The patches on both sides of the head meet at a midline stroke.
      if (stored_look !== null) append_side(bordered, bordered.uses, eye, stored_look, false, tablet_document, camera, stored_pull_borders, out, kept_sides);
      continue;
    }
    if (stored_look !== null && !side_is_on_card(card_side, bordered, bordered.stored_uses, stored_look, false)) {
      append_side(bordered, bordered.stored_uses, eye, stored_look, false, tablet_document, camera, stored_pull_borders, out, kept_sides);
    }
    if (stroke.is_one_sided === true) continue;
    if (bordered.mirrored_uses.length === 0) continue;
    const mirrored_look = look_of(stroke, true);
    const mirrored_pull_borders = outline_pull_borders_of_stroke(outline_pull_borders, stroke.id, true);
    if (mirrored_look !== null && !side_is_on_card(card_side, bordered, bordered.mirrored_uses, mirrored_look, true)) {
      append_side(bordered, bordered.mirrored_uses, eye, mirrored_look, true, tablet_document, camera, mirrored_pull_borders, out, kept_sides);
    }
  }
}

// Sends a whole border line side to the graphics card, kept there while the line is
// unchanged (card_stroke_ribbons.ts add_card_ribbon with its uses), which leaves out the
// parts that are not a contour (render.ts CARD_RIBBON_FRAGMENT_SHADER) for any camera; true
// when the card took it (or there is nothing to draw), false when JS draws it. Midline sides
// always stay in JS.
export type CardBorderSide = (stroke: Stroke, is_mirrored_side: boolean, look: BorderPieceLook, uses: BorderUse[]) => boolean;

function side_is_on_card(card_side: CardBorderSide | null, bordered: BorderedStroke, uses: BorderUse[], look: BorderPieceLook, is_mirrored_side: boolean): boolean {
  if (card_side === null) return false;
  if (uses.length === 0) return true;
  return card_side(bordered.stroke, is_mirrored_side, look, uses);
}

// ribbon.ts CardCutSlots for a border line side cut by `uses`: per use
// bordering t (at most 2), the patch's normal with the use's sign baked in, made length
// CARD_CUT_BORDER_NORMAL_LENGTH (the card's flag), and the direction into the patch. With no
// use there, two opposite normals: g0 * g1 < 0 for every eye, so the card leaves it out.
const card_cut_borders = new WeakMap<BorderUse, OutlinePullBorder>();
export function fill_card_cut_slots(uses: BorderUse[], t: number, out: Float64Array, at: number): boolean {
  let filled = 0;
  for (const use of uses) {
    if (t < use.t_low || t > use.t_high) continue;
    if (filled === 2) return false;
    let border = card_cut_borders.get(use);
    if (border === undefined) {
      border = outline_pull_border_of_use(use);
      card_cut_borders.set(use, border);
    }
    const slot = at + 6 * filled;
    border_normal_and_inward_at(border, t, out, slot);
    const length = Math.hypot(out[slot], out[slot + 1], out[slot + 2]);
    if (length === 0) {
      out[slot] = 1;
    } else {
      out[slot] /= length;
      out[slot + 1] /= length;
      out[slot + 2] /= length;
    }
    for (let axis = 0; axis < 3; axis++) out[slot + axis] *= CARD_CUT_BORDER_NORMAL_LENGTH * use.sign;
    filled++;
  }
  if (filled === 0) {
    out[at] = CARD_CUT_BORDER_NORMAL_LENGTH;
    out[at + 6] = -CARD_CUT_BORDER_NORMAL_LENGTH;
  }
  return true;
}

// append_drawn_parts for one line side, through its kept border pieces when `kept_sides` is
// given: used again when nothing they come from changed, else drawn anew and kept.
function append_side(
  bordered: BorderedStroke, uses: BorderUse[], eye: V3, look: BorderPieceLook, is_mirrored_side: boolean,
  tablet_document: TabletDocument, camera: OrbitCamera, pull_borders: OutlinePullBorder[] | null, out: VertexSink,
  kept_sides: KeptBorderPieceSides | null,
): void {
  if (kept_sides === null) {
    append_drawn_parts(bordered, uses, eye, look, is_mirrored_side, tablet_document, camera, pull_borders, out);
    return;
  }
  const side = is_mirrored_side ? kept_sides.mirrored : kept_sides.stored;
  if (
    side !== null && side.color === look.color && border_uses_match(side.uses, uses) && pull_borders_match(side.pull_borders, pull_borders)
    && side_drawn_line_matches(side.drawn_line, bordered.stroke, tablet_document, is_mirrored_side)
  ) {
    if (side.profiles === null) return; // nothing drawn, whatever the profiles
    const profiles = look.profiles();
    if (stroke_widths_equal(profiles.widths, side.profiles.widths) && stroke_widths_equal(profiles.fades, side.profiles.fades)) {
      push_vertex_floats(out, side.floats.subarray(0, side.float_count));
      return;
    }
  }
  const drawn_line = side_drawn_line_key(bordered.stroke, tablet_document, is_mirrored_side);
  let read_profiles: BorderPieceProfiles | null = null;
  const reading_look: BorderPieceLook = {
    color: look.color,
    profiles: () => {
      read_profiles = look.profiles();
      return read_profiles;
    },
  };
  const start = out.length;
  append_drawn_parts(bordered, uses, eye, reading_look, is_mirrored_side, tablet_document, camera, pull_borders, out);
  // A copy: the sink's array is replaced when it grows, and refilled every frame. Into the
  // side's earlier buffer when it is big enough: fewer throwaway arrays, less garbage to collect.
  const float_count = out.length - start;
  let floats: Float32Array;
  if (side !== null && side.floats.length >= float_count) {
    floats = side.floats;
    floats.set(out.data.subarray(start, out.length));
  } else {
    floats = out.data.slice(start, out.length);
  }
  const made: KeptBorderPieceSide = { uses, color: look.color, pull_borders, drawn_line, profiles: read_profiles, floats, float_count };
  if (is_mirrored_side) kept_sides.mirrored = made;
  else kept_sides.stored = made;
}

// g at every knot of `use` for this eye.
function write_use_values(use: BorderUse, eye: V3): void {
  const positions = use.partials.corner_positions;
  const normals = use.partials.corner_normals;
  const f_at = (corner: number): number => {
    const k = 3 * corner;
    return normals[k] * (eye.x - positions[k]) + normals[k + 1] * (eye.y - positions[k + 1]) + normals[k + 2] * (eye.z - positions[k + 2]);
  };
  for (let knot = 0; knot < use.knot_t.length; knot++) {
    const f_from = f_at(use.knot_corner_from[knot]);
    const f_to = f_at(use.knot_corner_to[knot]);
    use.knot_values[knot] = use.sign * (f_from + (f_to - f_from) * use.knot_weight[knot]);
  }
}

// g of `use` at stroke parameter t inside its range, linear between its knots.
function use_value_at(use: BorderUse, t: number): number {
  const knot_t = use.knot_t;
  for (let knot = 0; knot + 1 < knot_t.length; knot++) {
    const t_from = knot_t[knot];
    const t_to = knot_t[knot + 1];
    if ((t - t_from) * (t - t_to) > 0) continue;
    if (t_to === t_from) return use.knot_values[knot];
    const fraction = (t - t_from) / (t_to - t_from);
    return use.knot_values[knot] + (use.knot_values[knot + 1] - use.knot_values[knot]) * fraction;
  }
  return use.knot_values[knot_t.length - 1];
}

// Cuts the stroke where a use starts or ends or its g changes sign, decides each part
// between two cuts at its middle, and draws each run of drawn parts as one ribbon.
function append_drawn_parts(
  bordered: BorderedStroke, uses: BorderUse[], eye: V3, look: BorderPieceLook, is_mirrored_side: boolean,
  tablet_document: TabletDocument, camera: OrbitCamera, outline_pull_borders: OutlinePullBorder[] | null, out: VertexSink,
): void {
  if (uses.length === 0) return;
  const cuts: number[] = [];
  for (const use of uses) {
    write_use_values(use, eye);
    cuts.push(use.t_low, use.t_high);
    const values = use.knot_values;
    for (let knot = 0; knot + 1 < values.length; knot++) {
      const value_from = values[knot];
      const value_to = values[knot + 1];
      if (value_from < 0 === value_to < 0) continue;
      const fraction = value_from / (value_from - value_to);
      cuts.push(use.knot_t[knot] + (use.knot_t[knot + 1] - use.knot_t[knot]) * fraction);
    }
  }
  cuts.sort((a, b) => a - b);
  const is_open_edge_drawn = bordered.stroke.midline !== true;
  let run_start = -1;
  let run_end = -1;
  let profiles: BorderPieceProfiles | null = null; // read at the first drawn run
  const draw_run = (): void => {
    if (run_start < 0) return;
    const stroke = bordered.stroke;
    if (profiles === null) profiles = look.profiles();
    if (run_start <= STROKE_T_EPSILON && run_end >= 1 - STROKE_T_EPSILON) {
      append_stroke_ribbon(stroke, tablet_document, camera, look.color, profiles.widths, profiles.fades, null, is_mirrored_side, out, outline_pull_borders);
    } else {
      append_stroke_part_ribbon(
        stroke, tablet_document, bordered.length_fractions, run_start, run_end, camera, look.color, profiles.widths, profiles.fades, is_mirrored_side, out,
        outline_pull_borders,
      );
    }
    run_start = -1;
  };
  for (let cut = 0; cut + 1 < cuts.length; cut++) {
    const part_start = cuts[cut];
    const part_end = cuts[cut + 1];
    if (part_end - part_start < STROKE_T_EPSILON) continue;
    if (!part_is_drawn(uses, (part_start + part_end) / 2, is_open_edge_drawn)) {
      draw_run();
      continue;
    }
    if (run_start < 0) run_start = part_start;
    run_end = part_end;
  }
  draw_run();
}

// Whether the part of the stroke around t is drawn: one use borders it (when
// `is_open_edge_drawn`), or two of the uses bordering it lie on the same side of it.
function part_is_drawn(uses: BorderUse[], t: number, is_open_edge_drawn: boolean): boolean {
  let bordering_count = 0;
  let positive_count = 0;
  let negative_count = 0;
  for (const use of uses) {
    if (t < use.t_low || t > use.t_high) continue;
    bordering_count++;
    if (use_value_at(use, t) < 0) negative_count++;
    else positive_count++;
  }
  if (bordering_count === 1) return is_open_edge_drawn;
  return positive_count >= 2 || negative_count >= 2;
}
