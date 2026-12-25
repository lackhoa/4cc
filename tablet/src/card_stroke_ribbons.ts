// The drawn strokes' ribbons finished on the graphics card (ribbon.ts "Ribbons finished on
// the graphics card", render.ts CARD_RIBBON_VERTEX_SHADER). Each stroke side's camera-free
// half lives in one vertex array across frames, at a place of its own, and is written again
// only when what it is built from changes: its line, widths and patch sides (the geometry),
// or its color, fade and tint (the colors). The frame's list of stroke sides drawn becomes
// the index buffer, built again only when that list changes. So a camera move uploads
// nothing, and a hover or a drag uploads only the sides it changed.

import { BorderUse, border_uses_match, fill_card_cut_slots } from "./boundary_contour";
import { Stroke, StrokeId, StrokeWidths, TabletDocument } from "./document";
import { V3 } from "./math";
import { trusted_version_of_strokes } from "./patch";
import { CARD_RIBBON_FLOATS_PER_VERTEX, LineRenderer, VertexRange, set_card_ribbon_indices, set_card_ribbon_vertices } from "./render";
import {
  CardCutSlots, CardRibbonShape, OutlinePullBorder, RibbonTint, card_ribbon_index_count, card_ribbon_shape, card_ribbon_vertex_count,
  prepare_card_ribbon, write_card_ribbon_indices, write_card_ribbon_vertices,
} from "./ribbon";
import { Rgb } from "./vertex_sink";

// One stroke side: what its vertices were built from, and where they are.
type CardRibbonSide = {
  // The line: a planar stroke's 12 control point coordinates, or an on-surface stroke's samples.
  shape_kind: "cubic" | "sampled";
  points: Float64Array;
  samples: V3[] | null;
  // The trusted_version_of_strokes the line was last compared in (null = not in a frame).
  shape_checked_in_version: number | null;
  widths: Float64Array;
  borders: OutlinePullBorder[];
  // The uses a border line side is cut by (null: a stroke side drawn whole).
  cut_uses: BorderUse[] | null;
  // The look: color, fades (has_fades false: none), tint (tint_width_index -1: none).
  color: Rgb;
  has_fades: boolean;
  fades: Float64Array;
  tint_color: Rgb;
  tint_width_index: number;
  // Whether the fields above hold what it was last built from (false for a new side). Not
  // sample_count > 0: a side the card does not draw never gets a sample count, and was then
  // prepared again every frame.
  is_built: boolean;
  // Whether the card draws it (prepare_card_ribbon gave samples); if not the caller draws it.
  is_drawn_by_card: boolean;
  first_vertex: number;
  vertex_count: number;
  sample_count: number;
};

export type CardStrokeRibbons = {
  stored_sides: Map<StrokeId, CardRibbonSide>;
  mirrored_sides: Map<StrokeId, CardRibbonSide>;
  // The border line sides (boundary_contour.ts CardBorderSide), cut on the card.
  border_stored_sides: Map<StrokeId, CardRibbonSide>;
  border_mirrored_sides: Map<StrokeId, CardRibbonSide>;
  // Every side's vertices, CARD_RIBBON_FLOATS_PER_VERTEX floats each, and their colors, 3
  // each; the first vertex_count vertices are in use, wasted_vertex_count of them by sides
  // that moved to a place of a different size.
  geometry: Float32Array;
  colors: Float32Array;
  vertex_count: number;
  wasted_vertex_count: number;
  // The sides drawn this frame, in order, and those the index buffer holds.
  frame_sides: CardRibbonSide[];
  indexed_sides: CardRibbonSide[];
  // A side the index buffer holds moved to another place.
  indexed_side_moved: boolean;
  indices: Uint32Array;
  changed_geometry: VertexRange[];
  changed_colors: VertexRange[];
  // The last frame's work, for sketchpad debug_card_ribbon_stats.
  frame_stats: CardRibbonFrameStats;
};

export type CardRibbonFrameStats = {
  sides_drawn: number;
  sides_written: number;
  geometry_vertices_uploaded: number;
  color_vertices_uploaded: number;
  is_index_buffer_rebuilt: boolean;
  vertex_count: number;
  wasted_vertex_count: number;
};

function no_frame_stats(): CardRibbonFrameStats {
  return { sides_drawn: 0, sides_written: 0, geometry_vertices_uploaded: 0, color_vertices_uploaded: 0, is_index_buffer_rebuilt: false, vertex_count: 0, wasted_vertex_count: 0 };
}

// Below this many vertices wasted, a move to a place of a different size is not cleaned up.
const SMALLEST_WASTE_CLEANED_UP = 65536;

export function create_card_stroke_ribbons(): CardStrokeRibbons {
  return {
    stored_sides: new Map(),
    mirrored_sides: new Map(),
    border_stored_sides: new Map(),
    border_mirrored_sides: new Map(),
    geometry: new Float32Array(0),
    colors: new Float32Array(0),
    vertex_count: 0,
    wasted_vertex_count: 0,
    frame_sides: [],
    indexed_sides: [],
    indexed_side_moved: false,
    indices: new Uint32Array(0),
    changed_geometry: [],
    changed_colors: [],
    frame_stats: no_frame_stats(),
  };
}

// Starts a frame's list of sides drawn. When the wasted vertices outgrow those in use, every
// side is forgotten, to be written again from the start of the array this frame.
export function begin_card_ribbon_frame(card: CardStrokeRibbons): void {
  card.frame_sides.length = 0;
  card.frame_stats = no_frame_stats();
  const is_mostly_wasted = card.wasted_vertex_count > SMALLEST_WASTE_CLEANED_UP && 2 * card.wasted_vertex_count > card.vertex_count;
  if (!is_mostly_wasted) return;
  card.stored_sides.clear();
  card.mirrored_sides.clear();
  card.border_stored_sides.clear();
  card.border_mirrored_sides.clear();
  card.vertex_count = 0;
  card.wasted_vertex_count = 0;
  card.indexed_side_moved = true;
}

// Adds the stroke side to the frame's drawn sides, written again first if what it is built
// from changed (the arguments as append_stroke_ribbon's). Returns false where the card does
// not draw it (prepare_card_ribbon): the caller draws it with append_stroke_ribbon.
// `cut_uses` (non-null for a border line side, boundary_contour.ts CardBorderSide): the card
// draws only the parts that are contours from the eye (fill_card_cut_slots).
export function add_card_ribbon(
  card: CardStrokeRibbons, stroke: Stroke, tablet_document: TabletDocument, is_mirrored_side: boolean, color: Rgb,
  widths: StrokeWidths, fades: StrokeWidths | null, tint: RibbonTint | null, outline_pull_borders: OutlinePullBorder[] | null,
  cut_uses: BorderUse[] | null = null,
): boolean {
  let sides = is_mirrored_side ? card.mirrored_sides : card.stored_sides;
  if (cut_uses !== null) sides = is_mirrored_side ? card.border_mirrored_sides : card.border_stored_sides;
  const borders = outline_pull_borders ?? NO_BORDERS;
  let side = sides.get(stroke.id);
  if (side === undefined) {
    side = new_side();
    sides.set(stroke.id, side);
  }
  const version = trusted_version_of_strokes(tablet_document, [stroke]);
  // The line's points come from its vertices and their bones: worked out once per document
  // version, and again only where the side has to be written.
  let shape: CardRibbonShape | null = null;
  let is_line_same = side.is_built && version !== null && side.shape_checked_in_version === version;
  if (!is_line_same) {
    shape = card_ribbon_shape(stroke, tablet_document, is_mirrored_side);
    is_line_same = side.is_built && shape_is_same(side, shape);
    side.shape_checked_in_version = version;
  }
  const is_cut_same = cut_uses === null ? side.cut_uses === null : side.cut_uses !== null && border_uses_match(side.cut_uses, cut_uses);
  const is_geometry_same = is_line_same && is_cut_same && values_are_same(side.widths, widths) && borders_are_same(side.borders, borders);
  const is_look_same = is_geometry_same && look_is_same(side, color, fades, tint);
  if (!is_look_same) {
    if (shape === null) shape = card_ribbon_shape(stroke, tablet_document, is_mirrored_side);
    let cut_slots: CardCutSlots | null = null;
    if (cut_uses !== null) cut_slots = (t, out, at) => fill_card_cut_slots(cut_uses, t, out, at);
    const sample_count = prepare_card_ribbon(shape, is_mirrored_side, color, widths, fades, tint, outline_pull_borders, cut_slots);
    remember_build(side, shape, widths, borders, color, fades, tint);
    side.cut_uses = cut_uses;
    side.is_built = true;
    side.is_drawn_by_card = sample_count !== null;
    if (sample_count !== null) {
      if (sample_count !== side.sample_count) move_side_to_new_place(card, side, sample_count);
      write_card_ribbon_vertices(sample_count, card.geometry, card.colors, side.first_vertex);
      if (!is_geometry_same) add_range(card.changed_geometry, { first: side.first_vertex, count: side.vertex_count });
      add_range(card.changed_colors, { first: side.first_vertex, count: side.vertex_count });
    }
    card.frame_stats.sides_written++;
  }
  if (!side.is_drawn_by_card) return false;
  card.frame_sides.push(side);
  return true;
}

const NO_BORDERS: OutlinePullBorder[] = [];

function new_side(): CardRibbonSide {
  return {
    shape_kind: "cubic",
    points: new Float64Array(12),
    samples: null,
    shape_checked_in_version: null,
    widths: new Float64Array(4),
    borders: [],
    cut_uses: null,
    color: { r: 0, g: 0, b: 0 },
    has_fades: false,
    fades: new Float64Array(4),
    tint_color: { r: 0, g: 0, b: 0 },
    tint_width_index: -1,
    is_built: false,
    is_drawn_by_card: false,
    first_vertex: 0,
    vertex_count: 0,
    sample_count: 0,
  };
}

function shape_is_same(side: CardRibbonSide, shape: CardRibbonShape): boolean {
  if (shape.kind === "sampled") return side.shape_kind === "sampled" && side.samples === shape.samples;
  if (side.shape_kind !== "cubic") return false;
  const { p0, p1, p2, p3 } = shape.points;
  const points = side.points;
  return points[0] === p0.x && points[1] === p0.y && points[2] === p0.z
    && points[3] === p1.x && points[4] === p1.y && points[5] === p1.z
    && points[6] === p2.x && points[7] === p2.y && points[8] === p2.z
    && points[9] === p3.x && points[10] === p3.y && points[11] === p3.z;
}

function values_are_same(kept: Float64Array, values: StrokeWidths): boolean {
  return kept[0] === values[0] && kept[1] === values[1] && kept[2] === values[2] && kept[3] === values[3];
}

function borders_are_same(kept: OutlinePullBorder[], borders: OutlinePullBorder[]): boolean {
  if (kept.length !== borders.length) return false;
  for (let index = 0; index < borders.length; index++) {
    if (kept[index] !== borders[index]) return false;
  }
  return true;
}

function colors_are_same(a: Rgb, b: Rgb): boolean {
  return a.r === b.r && a.g === b.g && a.b === b.b;
}

function look_is_same(side: CardRibbonSide, color: Rgb, fades: StrokeWidths | null, tint: RibbonTint | null): boolean {
  if (!colors_are_same(side.color, color)) return false;
  if (side.has_fades !== (fades !== null)) return false;
  if (fades !== null && !values_are_same(side.fades, fades)) return false;
  if (tint === null) return side.tint_width_index === -1;
  return side.tint_width_index === tint.width_index && colors_are_same(side.tint_color, tint.color);
}

function remember_build(
  side: CardRibbonSide, shape: CardRibbonShape, widths: StrokeWidths, borders: OutlinePullBorder[], color: Rgb,
  fades: StrokeWidths | null, tint: RibbonTint | null,
): void {
  side.shape_kind = shape.kind;
  if (shape.kind === "sampled") {
    side.samples = shape.samples;
  } else {
    side.samples = null;
    const { p0, p1, p2, p3 } = shape.points;
    side.points.set([p0.x, p0.y, p0.z, p1.x, p1.y, p1.z, p2.x, p2.y, p2.z, p3.x, p3.y, p3.z]);
  }
  side.widths.set(widths);
  side.borders = borders.slice();
  side.color = { r: color.r, g: color.g, b: color.b };
  side.has_fades = fades !== null;
  if (fades !== null) side.fades.set(fades);
  side.tint_width_index = tint === null ? -1 : tint.width_index;
  if (tint !== null) side.tint_color = { r: tint.color.r, g: tint.color.g, b: tint.color.b };
}

// Gives the side a place of its own for `sample_count` samples at the end of the array
// (the one it had, if any, is wasted).
function move_side_to_new_place(card: CardStrokeRibbons, side: CardRibbonSide, sample_count: number): void {
  if (side.sample_count > 0) {
    card.wasted_vertex_count += side.vertex_count;
    card.indexed_side_moved = true;
  }
  const vertex_count = card_ribbon_vertex_count(sample_count);
  ensure_vertex_room(card, card.vertex_count + vertex_count);
  side.first_vertex = card.vertex_count;
  side.vertex_count = vertex_count;
  side.sample_count = sample_count;
  card.vertex_count += vertex_count;
}

// Doubles the vertex arrays until `vertex_count` vertices fit.
function ensure_vertex_room(card: CardStrokeRibbons, vertex_count: number): void {
  const capacity = card.colors.length / 3;
  if (vertex_count <= capacity) return;
  let grown_capacity = Math.max(capacity * 2, 4096);
  while (grown_capacity < vertex_count) grown_capacity *= 2;
  const geometry = new Float32Array(grown_capacity * CARD_RIBBON_FLOATS_PER_VERTEX);
  geometry.set(card.geometry);
  card.geometry = geometry;
  const colors = new Float32Array(grown_capacity * 3);
  colors.set(card.colors);
  card.colors = colors;
}

// Appends `range`, joined to the last range when it starts where that one ends.
function add_range(ranges: VertexRange[], range: VertexRange): void {
  const last = ranges.length > 0 ? ranges[ranges.length - 1] : null;
  if (last !== null && last.first + last.count === range.first) {
    last.count += range.count;
    return;
  }
  ranges.push(range);
}

// Uploads the sides written this frame, and the frame's drawn sides as the index buffer if
// that list changed.
export function finish_card_ribbon_frame(card: CardStrokeRibbons, renderer: LineRenderer): void {
  const stats = card.frame_stats;
  stats.sides_drawn = card.frame_sides.length;
  for (const range of card.changed_geometry) stats.geometry_vertices_uploaded += range.count;
  for (const range of card.changed_colors) stats.color_vertices_uploaded += range.count;
  stats.vertex_count = card.vertex_count;
  stats.wasted_vertex_count = card.wasted_vertex_count;
  set_card_ribbon_vertices(renderer, card.geometry, card.colors, card.vertex_count, card.changed_geometry, card.changed_colors);
  card.changed_geometry.length = 0;
  card.changed_colors.length = 0;
  if (!card.indexed_side_moved && sides_are_same(card.frame_sides, card.indexed_sides)) return;
  let index_count = 0;
  for (const side of card.frame_sides) index_count += card_ribbon_index_count(side.sample_count);
  if (card.indices.length < index_count) card.indices = new Uint32Array(Math.max(index_count, 2 * card.indices.length));
  let at = 0;
  for (const side of card.frame_sides) at = write_card_ribbon_indices(side.sample_count, side.first_vertex, card.indices, at);
  set_card_ribbon_indices(renderer, card.indices, index_count);
  stats.is_index_buffer_rebuilt = true;
  card.indexed_sides = card.frame_sides.slice();
  card.indexed_side_moved = false;
}

function sides_are_same(a: CardRibbonSide[], b: CardRibbonSide[]): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

// The patch outlines of one frame as card ribbons (ribbon.ts prepare_card_chain_ribbon),
// uploaded whole every frame (render.ts set_outline_card_ribbons): the contour chains
// depend on the eye, so a camera move changes all of them anyway. A patch side whose
// outline did not change (camera, grid, width blend and colour the same) adds its vertices
// as kept from an earlier frame (KeptOutlineCardRibbons) instead of preparing them again.
export type OutlineCardRibbons = { geometry: Float32Array; colors: Float32Array; vertex_count: number; indices: Uint32Array; index_count: number };

// One patch side's outline ribbons: the sample count of each chain, and their vertices.
export type KeptOutlineCardRibbons = { sample_counts: number[]; geometry: Float32Array; colors: Float32Array };

export function create_outline_card_ribbons(): OutlineCardRibbons {
  return { geometry: new Float32Array(0), colors: new Float32Array(0), vertex_count: 0, indices: new Uint32Array(0), index_count: 0 };
}

export function begin_outline_card_frame(outlines: OutlineCardRibbons): void {
  outlines.vertex_count = 0;
  outlines.index_count = 0;
}

// Grows the arrays (doubling) until `vertex_count` vertices and `index_count` indices fit.
function ensure_outline_room(outlines: OutlineCardRibbons, vertex_count: number, index_count: number): void {
  if (outlines.colors.length < 3 * vertex_count) {
    const capacity = Math.max(2 * vertex_count, 65536);
    const geometry = new Float32Array(capacity * CARD_RIBBON_FLOATS_PER_VERTEX);
    geometry.set(outlines.geometry.subarray(0, outlines.vertex_count * CARD_RIBBON_FLOATS_PER_VERTEX));
    outlines.geometry = geometry;
    const colors = new Float32Array(capacity * 3);
    colors.set(outlines.colors.subarray(0, outlines.vertex_count * 3));
    outlines.colors = colors;
  }
  if (outlines.indices.length < index_count) {
    const indices = new Uint32Array(Math.max(2 * index_count, 65536));
    indices.set(outlines.indices.subarray(0, outlines.index_count));
    outlines.indices = indices;
  }
}

// Adds the ribbon prepare_card_chain_ribbon just prepared (`sample_count` samples).
export function add_outline_card_ribbon(outlines: OutlineCardRibbons, sample_count: number): void {
  const vertex_count = outlines.vertex_count + card_ribbon_vertex_count(sample_count);
  ensure_outline_room(outlines, vertex_count, outlines.index_count + card_ribbon_index_count(sample_count));
  write_card_ribbon_vertices(sample_count, outlines.geometry, outlines.colors, outlines.vertex_count);
  outlines.index_count = write_card_ribbon_indices(sample_count, outlines.vertex_count, outlines.indices, outlines.index_count);
  outlines.vertex_count = vertex_count;
}

// A copy of the ribbons added since vertex `first_vertex`, of chains with `sample_counts`.
export function kept_outline_card_ribbons_since(outlines: OutlineCardRibbons, first_vertex: number, sample_counts: number[]): KeptOutlineCardRibbons {
  return {
    sample_counts,
    geometry: outlines.geometry.slice(first_vertex * CARD_RIBBON_FLOATS_PER_VERTEX, outlines.vertex_count * CARD_RIBBON_FLOATS_PER_VERTEX),
    colors: outlines.colors.slice(first_vertex * 3, outlines.vertex_count * 3),
  };
}

// Adds ribbons kept from an earlier frame.
export function add_kept_outline_card_ribbons(outlines: OutlineCardRibbons, kept: KeptOutlineCardRibbons): void {
  let index_count = outlines.index_count;
  for (const sample_count of kept.sample_counts) index_count += card_ribbon_index_count(sample_count);
  const first_vertex = outlines.vertex_count;
  ensure_outline_room(outlines, first_vertex + kept.colors.length / 3, index_count);
  outlines.geometry.set(kept.geometry, first_vertex * CARD_RIBBON_FLOATS_PER_VERTEX);
  outlines.colors.set(kept.colors, first_vertex * 3);
  let vertex = first_vertex;
  for (const sample_count of kept.sample_counts) {
    outlines.index_count = write_card_ribbon_indices(sample_count, vertex, outlines.indices, outlines.index_count);
    vertex += card_ribbon_vertex_count(sample_count);
  }
  outlines.vertex_count = vertex;
}
