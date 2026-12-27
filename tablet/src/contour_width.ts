// The width and fade of a computed contour (plan-head-picture-from-contours-and-chosen-lines
// Q8): at a place (u, v) of a patch they are blended from the patch's boundary strokes the
// way the surface blends its position from them (patch.ts): the Coons blend of the four
// sides (three sides: the left one is the collapsed corner, one value), or the loft's lerp
// between its two sides. Each stroke's value at a place is what its own ribbon draws there
// (ribbon.ts: its stroke_width_profile and stroke_fade_profile read at the length
// fraction along its drawn line); a stroke with no fade stored anywhere reads 0. Hidden
// strokes, and strokes not always drawn, count the same as any other.
//
// Where two strokes meet (a patch corner, or two pieces of one side) the value is the
// average of the two. The Coons corner terms are those averages, so every border grid
// corner but the four patch corners has its own stroke's value exactly. A contour knot on
// the border is read from the stroke itself, not between grid corners, so it has exactly
// the value the stroke's ribbon (a border piece, boundary_contour.ts) and the knot of the
// next patch have there.
//
// The values at the grid corners depend only on the document: they are built once per
// patch fill and kept until a boundary stroke's width or fade profile changes
// (cached_contour_width_blend). A frame only interpolates them at the chain knots.

import { OrbitCamera } from "./camera";
import { GridEdgePlace, PlacedContourChain, corner_index } from "./contour";
import { Stroke, StrokeWidths, TabletDocument, stroke_fade_profile, stroke_width_at, stroke_width_profile } from "./document";
import { PatchFill, Side, SurfaceGrid, side_piece_at, trusted_version_of_strokes } from "./patch";
import { append_chain_ribbon_with_knot_values, length_fraction_at, prepare_card_chain_ribbon, stroke_length_fractions } from "./ribbon";
import { OutlineCardRibbons, add_outline_card_ribbon } from "./card_stroke_ribbons";
import { SurfaceFromRest, surface_from_rest_of_fill } from "./turned_from_rest";
import { Rgb, VertexSink } from "./vertex_sink";

// A width (in stroke_width_profile units) and a fade.
export type ProfileValues = { width: number; fade: number };

// A boundary stroke's width and fade profiles, as its ribbon draws them.
type StrokeProfiles = { widths: StrokeWidths; fades: StrokeWidths };

// The blended values at every grid corner of one patch (corner_index layout), what is
// needed to read its boundary strokes at a border knot, and the stroke profiles it was
// built from (profiles_by_stroke, and the same numbers in profile_key, one stroke after
// another in key_strokes order).
export type ContourWidthBlend = {
  fill: PatchFill;
  columns: number;
  rows: number;
  corner_widths: Float64Array;
  corner_fades: Float64Array;
  length_fractions_by_stroke: Map<Stroke, Float64Array>;
  profiles_by_stroke: Map<Stroke, StrokeProfiles>;
  key_strokes: Stroke[];
  profile_key: Float64Array;
  // The trusted_version_of_strokes (of key_strokes) profile_key was last compared in (null = not in a frame).
  checked_in_version: number | null;
};

// Blends kept per patch fill: a new patch geometry has a new fill, so a stale one is never
// looked up again (and the WeakMap lets it go).
export type ContourWidthBlendCache = WeakMap<PatchFill, ContourWidthBlend>;

export function create_contour_width_blend_cache(): ContourWidthBlendCache {
  return new WeakMap();
}

// The blend of `fill` sampled on `grid` (its stored grid; a mirrored grid has the same
// layout and reads the same blend), from the cache while its strokes' profiles are unchanged.
export function cached_contour_width_blend(
  cache: ContourWidthBlendCache, fill: PatchFill, grid: SurfaceGrid, tablet_document: TabletDocument,
): ContourWidthBlend {
  const from_rest = surface_from_rest_of_fill(fill);
  if (from_rest !== undefined) return contour_width_blend_from_rest(cache, fill, from_rest);
  const cached = cache.get(fill);
  if (cached !== undefined) {
    const version = trusted_version_of_strokes(tablet_document, cached.key_strokes);
    if (version !== null && cached.checked_in_version === version) return cached;
    if (profile_key_matches(cached, tablet_document)) {
      cached.checked_in_version = version;
      return cached;
    }
  }
  const blend = contour_width_blend_of(fill, grid, tablet_document);
  blend.checked_in_version = trusted_version_of_strokes(tablet_document, blend.key_strokes);
  cache.set(fill, blend);
  return blend;
}

// The blend at rest, read through the copy's lines: a pose changes no width and no fade. No profile is
// compared: an edit makes a new document at rest, though a surface can come into it unchanged.
const blends_at_rest = new WeakMap<TabletDocument, Map<PatchFill, ContourWidthBlend>>();

function contour_width_blend_from_rest(cache: ContourWidthBlendCache, fill: PatchFill, from_rest: SurfaceFromRest): ContourWidthBlend {
  const kept = cache.get(fill);
  if (kept !== undefined) return kept;
  const { rest, fill_at_rest, grid_at_rest, copy_stroke_by_id } = from_rest;
  let blends_of_rest = blends_at_rest.get(rest);
  if (blends_of_rest === undefined) {
    blends_of_rest = new Map();
    blends_at_rest.set(rest, blends_of_rest);
  }
  let at_rest = blends_of_rest.get(fill_at_rest);
  if (at_rest === undefined) {
    at_rest = contour_width_blend_of(fill_at_rest, grid_at_rest, rest);
    blends_of_rest.set(fill_at_rest, at_rest);
  }
  const length_fractions_by_stroke = new Map<Stroke, Float64Array>();
  const profiles_by_stroke = new Map<Stroke, StrokeProfiles>();
  for (const stroke of at_rest.key_strokes) {
    const copied = copy_stroke_by_id.get(stroke.id)!;
    length_fractions_by_stroke.set(copied, at_rest.length_fractions_by_stroke.get(stroke)!);
    profiles_by_stroke.set(copied, at_rest.profiles_by_stroke.get(stroke)!);
  }
  const blend = { ...at_rest, fill, length_fractions_by_stroke, profiles_by_stroke, key_strokes: [...profiles_by_stroke.keys()] };
  cache.set(fill, blend);
  return blend;
}

const PROFILE_KEY_NUMBERS_PER_STROKE = 8;

function write_profile_key(strokes: Stroke[], profiles_by_stroke: Map<Stroke, StrokeProfiles>, key: Float64Array): void {
  strokes.forEach((stroke, index) => {
    const profiles = profiles_by_stroke.get(stroke)!;
    for (let k = 0; k < 4; k++) {
      key[PROFILE_KEY_NUMBERS_PER_STROKE * index + k] = profiles.widths[k];
      key[PROFILE_KEY_NUMBERS_PER_STROKE * index + 4 + k] = profiles.fades[k];
    }
  });
}

// NOTE: a stroke's profiles are read from its end vertices (and from a host stroke when an
// end is pinned), so they can change without the stroke itself changing; the key compares
// the computed profiles, not anything stored on the stroke.
function profile_key_matches(blend: ContourWidthBlend, tablet_document: TabletDocument): boolean {
  const strokes = blend.key_strokes;
  const key = blend.profile_key;
  for (let index = 0; index < strokes.length; index++) {
    const widths = stroke_width_profile(tablet_document, strokes[index]);
    const fades = stroke_fade_profile(tablet_document, strokes[index]);
    for (let k = 0; k < 4; k++) {
      if (key[PROFILE_KEY_NUMBERS_PER_STROKE * index + k] !== widths[k]) return false;
      if (key[PROFILE_KEY_NUMBERS_PER_STROKE * index + 4 + k] !== fades[k]) return false;
    }
  }
  return true;
}

function sides_of(fill: PatchFill): Side[] {
  return fill.kind === "loft" ? [fill.side_a, fill.side_b] : fill.sides;
}

export function contour_width_blend_of(fill: PatchFill, grid: SurfaceGrid, tablet_document: TabletDocument): ContourWidthBlend {
  const length_fractions_by_stroke = new Map<Stroke, Float64Array>();
  for (const side of sides_of(fill)) {
    for (const oriented of side) {
      if (!length_fractions_by_stroke.has(oriented.stroke)) {
        length_fractions_by_stroke.set(oriented.stroke, stroke_length_fractions(oriented.stroke, tablet_document));
      }
    }
  }
  const key_strokes = [...length_fractions_by_stroke.keys()];
  const profiles_by_stroke = new Map<Stroke, StrokeProfiles>();
  for (const stroke of key_strokes) {
    const widths = stroke_width_profile(tablet_document, stroke);
    const fades = stroke_fade_profile(tablet_document, stroke);
    profiles_by_stroke.set(stroke, { widths, fades });
  }
  const profile_key = new Float64Array(PROFILE_KEY_NUMBERS_PER_STROKE * key_strokes.length);
  write_profile_key(key_strokes, profiles_by_stroke, profile_key);
  const corner_count = (grid.columns + 1) * (grid.rows + 1);
  const blend: ContourWidthBlend = {
    fill,
    columns: grid.columns,
    rows: grid.rows,
    corner_widths: new Float64Array(corner_count),
    corner_fades: new Float64Array(corner_count),
    length_fractions_by_stroke,
    profiles_by_stroke,
    key_strokes,
    profile_key,
    checked_in_version: null,
  };
  if (fill.kind === "loft") write_loft_corner_values(blend, fill.side_a, fill.side_b, grid);
  else write_coons_corner_values(blend, fill.sides, grid);
  return blend;
}

// The stroke's values at curve parameter t, as its ribbon reads them.
function stroke_values_at(blend: ContourWidthBlend, stroke: Stroke, t: number): ProfileValues {
  const length_fraction = length_fraction_at(blend.length_fractions_by_stroke.get(stroke)!, t);
  const profiles = blend.profiles_by_stroke.get(stroke)!;
  return {
    width: stroke_width_at(profiles.widths, length_fraction),
    fade: stroke_width_at(profiles.fades, length_fraction),
  };
}

function average_values(a: ProfileValues, b: ProfileValues): ProfileValues {
  return { width: (a.width + b.width) / 2, fade: (a.fade + b.fade) / 2 };
}

function side_start_values(blend: ContourWidthBlend, side: Side): ProfileValues {
  return stroke_values_at(blend, side[0].stroke, side[0].start.t);
}

function side_end_values(blend: ContourWidthBlend, side: Side): ProfileValues {
  const last = side[side.length - 1];
  return stroke_values_at(blend, last.stroke, last.end.t);
}

// The side's values at side parameter u (side_piece_at), the average of the two pieces
// where two meet. A side's two ends are read from its first and last piece.
function side_values_at(blend: ContourWidthBlend, side: Side, u: number): ProfileValues {
  const scaled = u * side.length;
  if (scaled <= 0) return side_start_values(blend, side);
  if (scaled >= side.length) return side_end_values(blend, side);
  if (Number.isInteger(scaled)) {
    const before = side[scaled - 1];
    const after = side[scaled];
    return average_values(stroke_values_at(blend, before.stroke, before.end.t), stroke_values_at(blend, after.stroke, after.start.t));
  }
  const { oriented, t } = side_piece_at(side, u);
  return stroke_values_at(blend, oriented.stroke, t);
}

// The side's values at its node_count + 1 evenly spaced side parameters k / node_count.
function sample_side_values(blend: ContourWidthBlend, side: Side, node_count: number): ProfileValues[] {
  const samples: ProfileValues[] = [];
  for (let node = 0; node <= node_count; node++) samples.push(side_values_at(blend, side, node / node_count));
  return samples;
}

// coons_surface_grid's blend of numbers, with the corner averages as both the sides' end
// values and the corner terms. Sides in loop order: bottom, right, top backwards, left
// backwards; a three-sided patch's left side is its collapsed corner, where the top ends
// and the bottom starts.
function write_coons_corner_values(blend: ContourWidthBlend, sides: Side[], grid: SurfaceGrid): void {
  const n = grid.columns;
  const bottom = sample_side_values(blend, sides[0], n);
  const right = sample_side_values(blend, sides[1], n);
  const top_backwards = sample_side_values(blend, sides[2], n);
  const corner_00 = sides.length === 4
    ? average_values(side_end_values(blend, sides[3]), side_start_values(blend, sides[0]))
    : average_values(side_end_values(blend, sides[2]), side_start_values(blend, sides[0]));
  const corner_10 = average_values(side_end_values(blend, sides[0]), side_start_values(blend, sides[1]));
  const corner_11 = average_values(side_end_values(blend, sides[1]), side_start_values(blend, sides[2]));
  const corner_01 = sides.length === 4 ? average_values(side_end_values(blend, sides[2]), side_start_values(blend, sides[3])) : corner_00;
  const left_backwards = sides.length === 4 ? sample_side_values(blend, sides[3], n) : new Array<ProfileValues>(n + 1).fill(corner_00);
  bottom[0] = corner_00;
  bottom[n] = corner_10;
  right[0] = corner_10;
  right[n] = corner_11;
  top_backwards[0] = corner_11;
  top_backwards[n] = corner_01;
  left_backwards[0] = corner_01;
  left_backwards[n] = corner_00;
  const coons_value = (i: number, j: number, value_of: (values: ProfileValues) => number): number => {
    const s = i / n;
    const t = j / n;
    const bottom_value = value_of(bottom[i]);
    const top_value = value_of(top_backwards[n - i]);
    const left_value = value_of(left_backwards[n - j]);
    const right_value = value_of(right[j]);
    const ruled = (bottom_value + (top_value - bottom_value) * t) + (left_value + (right_value - left_value) * s);
    const bilinear =
      (value_of(corner_00) * (1 - s) * (1 - t) + value_of(corner_10) * s * (1 - t)) +
      (value_of(corner_01) * (1 - s) * t + value_of(corner_11) * s * t);
    return ruled - bilinear;
  };
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= n; j++) {
      const corner = corner_index(grid, i, j);
      blend.corner_widths[corner] = coons_value(i, j, (values) => values.width);
      blend.corner_fades[corner] = coons_value(i, j, (values) => values.fade);
    }
  }
}

// loft_surface_grid_from_rails's lerp between the two sides, of numbers. The loft's two
// other edges are open: no stroke meets a side there.
function write_loft_corner_values(blend: ContourWidthBlend, side_a: Side, side_b: Side, grid: SurfaceGrid): void {
  const values_a = sample_side_values(blend, side_a, grid.columns);
  const values_b = sample_side_values(blend, side_b, grid.columns);
  for (let i = 0; i <= grid.columns; i++) {
    for (let j = 0; j <= grid.rows; j++) {
      const corner = corner_index(grid, i, j);
      const t = j / grid.rows;
      const a = values_a[i];
      const b = values_b[i];
      blend.corner_widths[corner] = a.width + (b.width - a.width) * t;
      blend.corner_fades[corner] = a.fade + (b.fade - a.fade) * t;
    }
  }
}

// The boundary side a grid edge lies along and the side parameter of `place` on it, or
// null for an edge inside the patch (or along a loft's open edge).
function border_side_place(blend: ContourWidthBlend, place: GridEdgePlace): { side: Side; u: number } | null {
  const { from, to, s } = place;
  const last_i = blend.columns;
  const last_j = blend.rows;
  const i_at = from.i + (to.i - from.i) * s;
  const j_at = from.j + (to.j - from.j) * s;
  const fill = blend.fill;
  if (fill.kind === "loft") {
    if (from.j === 0 && to.j === 0) return { side: fill.side_a, u: i_at / last_i };
    if (from.j === last_j && to.j === last_j) return { side: fill.side_b, u: i_at / last_i };
    return null;
  }
  const sides = fill.sides;
  if (from.j === 0 && to.j === 0) return { side: sides[0], u: i_at / last_i };
  if (from.i === last_i && to.i === last_i) return { side: sides[1], u: j_at / last_j };
  if (from.j === last_j && to.j === last_j) return { side: sides[2], u: (last_i - i_at) / last_i };
  if (sides.length === 4 && from.i === 0 && to.i === 0) return { side: sides[3], u: (last_j - j_at) / last_j };
  return null;
}

// The blended values at a chain knot: on the border, the boundary stroke's own; inside,
// linear between the two grid corners of its edge. Exported for checks outside the drawing.
export function contour_knot_values_at(blend: ContourWidthBlend, place: GridEdgePlace): ProfileValues {
  const on_border = border_side_place(blend, place);
  if (on_border !== null) return side_values_at(blend, on_border.side, on_border.u);
  // corner_index, from the blend's own grid size (a mirrored grid has the same).
  const rows = blend.rows;
  const corner_from = place.from.i * (rows + 1) + place.from.j;
  const corner_to = place.to.i * (rows + 1) + place.to.j;
  const widths = blend.corner_widths;
  const fades = blend.corner_fades;
  return {
    width: widths[corner_from] + (widths[corner_to] - widths[corner_from]) * place.s,
    fade: fades[corner_from] + (fades[corner_to] - fades[corner_from]) * place.s,
  };
}

// Knot values of the chain being drawn, reused by every chain.
let knot_widths = new Float64Array(64);
let knot_fades = new Float64Array(64);

// The chains of one side of one patch, each drawn with its knots' blended width, and with
// their fade unless `has_fade` is false (the flat color). `has_outline_pull`: drawn
// nearer the camera as an outline (append_chain_ribbon_with_knot_values).
export function append_contour_ribbons_with_blend(
  placed_chains: PlacedContourChain[], blend: ContourWidthBlend, has_fade: boolean,
  camera: OrbitCamera, color: Rgb, out: VertexSink, has_outline_pull: boolean = false,
): void {
  for (const placed of placed_chains) {
    const knot_count = placed.knot_places.length;
    if (knot_widths.length < knot_count) {
      knot_widths = new Float64Array(2 * knot_count);
      knot_fades = new Float64Array(2 * knot_count);
    }
    for (let knot = 0; knot < knot_count; knot++) {
      const values = contour_knot_values_at(blend, placed.knot_places[knot]);
      knot_widths[knot] = values.width;
      knot_fades[knot] = values.fade;
    }
    append_chain_ribbon_with_knot_values(placed.chain, knot_widths, has_fade ? knot_fades : null, camera, color, out, has_outline_pull);
  }
}

// append_contour_ribbons_with_blend's chains as card ribbons into `outlines` (the outline pull
// always full, as has_outline_pull), for the graphics card to widen. Returns each chain's sample count.
export function add_contour_chains_to_card(
  placed_chains: PlacedContourChain[], blend: ContourWidthBlend, has_fade: boolean, color: Rgb, outlines: OutlineCardRibbons,
): number[] {
  const sample_counts: number[] = [];
  for (const placed of placed_chains) {
    const knot_count = placed.knot_places.length;
    if (knot_widths.length < knot_count) {
      knot_widths = new Float64Array(2 * knot_count);
      knot_fades = new Float64Array(2 * knot_count);
    }
    for (let knot = 0; knot < knot_count; knot++) {
      const values = contour_knot_values_at(blend, placed.knot_places[knot]);
      knot_widths[knot] = values.width;
      knot_fades[knot] = values.fade;
    }
    const sample_count = prepare_card_chain_ribbon(placed.chain, knot_widths, has_fade ? knot_fades : null, color);
    add_outline_card_ribbon(outlines, sample_count);
    sample_counts.push(sample_count);
  }
  return sample_counts;
}
