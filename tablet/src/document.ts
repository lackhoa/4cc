// Sketchpad-style document model (2026-08-31 pivot, plan step 7). A stroke is
// ONE cubic bezier put down deliberately; its endpoints are ids of entries in
// a shared vertex table, so strokes connected at a vertex can never tear apart.
// Free-handle representation (plan-tablet-free-handles-coplanar.md): both
// interior handles are free 3D offsets from the straight line's 1/3 and 2/3
// points. Invariant: d0, d3 and the chord are coplanar — kept by
// swing_offset_into_plane (imported control points get d3 swung into d0's
// plane), in-plane and swing handle drags (edit_mode.ts), and
// move_vertex (a chord change rotates both offsets with it).
//
// Stable ids (plan-tablet-stable-ids.md): every stroke and vertex carries an
// id handed out by the document's counters and never reused, and every
// cross-reference (endpoints, pins, knots, patches, the selection) holds ids,
// never array positions. Deleting is therefore a plain filter — nothing has
// to be renumbered. Arrays (not Maps) so the document stays plain JSON for
// snapshots and autosave; lookups are linear scans, fine at dozens of
// entries (put a derived Map behind the two lookup helpers if it ever shows
// in a profile). It showed (2026-12-09, ~1900 strokes): stroke_by_id, vertex_by_id and
// bone_by_id now go through item_by_id, a position-by-id map checked on every read.
//
// Bones (plan-skin-over-skull-study.md Q14, ported from the C++ app's `Bone` +
// `make_bone`): a vertex belongs to a bone and stores its position in that
// bone's space; `world_from_bone` composes the chain up to the root. Moving a
// bone moves every vertex on it — that is how a skin vertex stays anchored to
// the skull it was drawn over. The skull was drawn in the Frankfurt frame,
// which is the `skull` bone's identity transform, so bone space = world space
// for everything drawn so far.
// A stroke whose two end vertices are on one bone stores its handle offsets in that bone's
// space too (stroke_handle_bone_id), so the whole line turns with the bone; the eyeball bone
// (plan-native-head-pose.md Q3) is the first bone that turns. The page turns it without
// saving the turn: set_bone_turns.

import { Mat4, V3, mat4_has_identity_linear_part, mat4_identity, mat4_invert, mat4_multiply, mat4_transform_direction, mat4_transform_point, v3, v3_add, v3_cross, v3_dot, v3_length, v3_lerp, v3_normalize, v3_rotate_between_directions, v3_scale, v3_sub } from "./math";
import type { Rgb } from "./vertex_sink";
import type { DocumentAnimation } from "./animation";
import type { PartWeights } from "./animation_moves";
// NOTE: ribbon.ts imports this module too (a cycle). It is safe because neither module
// uses the other's exports while it is first evaluated, only inside functions.
import { stroke_length_fraction_at } from "./ribbon";

export type StrokeId = number;
export type VertexId = number;
export type BoneId = string;

export type Bone = {
  id: BoneId;
  parent_id: BoneId; // "" = root: parent space is world space
  parent_from_bone: number[]; // 4x4 column-major (Mat4 layout), bone space -> parent space; plain numbers so the document stays JSON
};

// The one bone every document starts with; the migration from format 4 puts every vertex on it.
export const SKULL_BONE_ID: BoneId = "skull";
// The bone under the skull at the centre of the eyeball sphere, with no rotation at rest;
// the iris is on it, the eye sliders turn it (plan-native-head-pose.md Q3, Q4). Added to a
// document by a script (tmp/add_eyeball_bone_and_iris.ts); most documents have none.
export const EYEBALL_BONE_ID: BoneId = "eyeball";
// The other eye in a posed copy (posed_copy.ts), which stores both halves. No stored document has it.
export const MIRRORED_EYEBALL_BONE_ID: BoneId = "eyeball_mirrored";
export function bone_is_eyeball(bone_id: BoneId | null): boolean {
  return bone_id === EYEBALL_BONE_ID || bone_id === MIRRORED_EYEBALL_BONE_ID;
}

// Which drawing a stroke belongs to. Layers are shown and hidden
// separately (plan-skin-over-skull-study.md Q10); the active layer decides the
// bone of new vertices (Q15).
// `skull` also holds the bones drawn below the skull (spine, ribcage, pelvis); `arm` and
// `leg` are the arm and leg bones. `hair` is apart from `skin` so that lines drawn on the
// skin's surface do not move onto the hair (plan-hair-locks-made-by-claude Q9). Every layer
// but `skin` and `hair` is bone (layer_is_bone): pages with a "skull" checkbox show and hide
// the bone layers together.
export type Layer = "skull" | "skin" | "arm" | "leg" | "hair";
export const ALL_LAYERS: readonly Layer[] = ["skull", "skin", "arm", "leg", "hair"];

export function layer_is_bone(layer: Layer): boolean {
  return layer !== "skin" && layer !== "hair";
}

// The first layer, in ALL_LAYERS order, that has at least one stroke; the first of
// ALL_LAYERS when the document has no strokes at all.
export function first_layer_with_strokes(tablet_document: TabletDocument): Layer {
  for (const layer of ALL_LAYERS) {
    if (tablet_document.strokes.some((stroke) => stroke.layer === layer)) return layer;
  }
  return ALL_LAYERS[0];
}

export type Vertex = {
  id: VertexId;
  bone_id: BoneId;
  position: V3; // in the bone's space — read through vertex_world_position / vertex_position
  name?: string; // a named vertex is a landmark: it survives garbage collection with no stroke using it
  midline?: boolean; // held on the sagittal plane x = 0 (bone space) by enforce_midline (plan-sketchpad-midline.md Q69)
  // The width and the fade every stroke ending here has at this end
  // (plan-contour-width-where-it-lives Q11): one number per junction, so lines meeting here
  // meet at one width. Read through vertex_junction_value; a vertex pinned to a stroke
  // (VertexPin) stores neither and reads its host's profile instead.
  width?: number; // absent = DEFAULT_JUNCTION_WIDTH
  fade?: number; // absent = 0
  // The moved shape (plan-hair-locks-made-by-claude Q4): how far the vertex is from
  // `position` in it, in the bone's space. The page draws `position` plus this times its mix
  // (set_moved_shape_mix). Stored as a difference, so an edit of the rest shape moves both
  // shapes. Absent = it does not move.
  moved_shape_offset?: V3;
};

export type Stroke = {
  id: StrokeId;
  layer: Layer;
  p0_vertex: VertexId;
  p3_vertex: VertexId;
  // Handle offsets are in the space of the bone both ends are on (stroke_handle_bone_id),
  // read and written in world space through stroke_world_handle_offsets and
  // set_stroke_world_handle_offsets. TODO(kv): a stroke between two bones has no single
  // bone to store them in, so its offsets are world-space and do not follow either bone.
  // Revisit with the mandible bone.
  d0: V3; // p1 = (2*p0 + p3)/3 + d0 (meters, turned by the bone)
  d3: V3; // p2 = (p0 + 2*p3)/3 + d3
  // The moved shape's handles, as differences from d0 and d3 in the same space (see
  // Vertex.moved_shape_offset). Absent = the offsets stay as they are while the ends move.
  moved_shape_handle_offsets?: StrokeHandleOffsets;
  name?: string; // optional label drawn at the curve's midpoint (absent = unnamed)
  midline?: boolean; // the whole curve lies in x = 0: both endpoints and both handles (Q69)
  // Width profile (stroke_width_profile): the two end numbers are the end vertices' widths,
  // these two are added to the straight run between them at 1/3 and 2/3. Absent = the
  // straight run itself, an "untouched line" (stroke_is_touched). A pair set in style mode
  // stays stored even at [0, 0], until make_stroke_untouched; store_stroke_middle_values
  // (split, merge, the slider and taper presets) stores [0, 0] as absent.
  width_middle_offsets?: [number, number];
  // The two middle width numbers are 0 whatever the ends are (stroke_is_inhibited).
  // An inhibited stroke stores no width_middle_offsets. Absent = not inhibited.
  is_inhibited?: boolean;
  // Drawn on its layer's patches (plan-hairline-drawn-on-surface Q4): the cubic is
  // stored as usual, the ribbon and picking use its samples projected onto the
  // nearest patch surface (on_surface_stroke_samples). Absent = an ordinary stroke.
  on_surface?: boolean;
  // Not drawn and not pickable; it still bounds its patches. Absent = drawn.
  is_hidden?: boolean;
  line_color?: Rgb; // sRGB; absent = the app's stroke color
  // Fade along the line (stroke_fade_profile): four scalar bezier control values read at
  // the length fraction along the drawn line (ribbon.ts polyline_length_fractions); the line
  // color is mixed toward the paper (render.ts BACKGROUND_COLOR) by the value in linear
  // light, 0 = the line color, 1 = the paper, clamped to 0..1 when drawn. The ends are the
  // end vertices' fade, these two are added to the straight run between them at 1/3 and
  // 2/3. Absent = the straight run itself; [0, 0] as for width_middle_offsets.
  fade_middle_offsets?: [number, number];
  is_one_sided?: boolean; // not drawn on the mirrored side of a document mirrored across the midline
  // Edited through one handle, like a parabola (stroke_single_handle_point): the cubic
  // is stored as usual, with d0 equal to d3. Absent = two handles.
  has_one_handle?: boolean;
  // Drawn whole in the picture view while the eye is within this angle of the stroke
  // plane's normal, in turns (0 to 0.25): stroke_is_drawn_whole_in_picture. Absent = never
  // whole (a 0 is not stored): drawn in the edit view only; in the picture view it is
  // still picked, and shows while it is hot or selected, and its contour pieces are drawn.
  // The full 0.25 = always drawn (plan-head-picture-from-contours-and-chosen-lines Q2),
  // from every angle, also a straight stroke: stroke_is_always_drawn, the "always" button.
  drawn_whole_facing_within_turns?: number;
  // The stroke whose shape is this one's closed shape (plan-native-head-blink.md Q2): an
  // upper eyelid names its lower lid, and blink_weight mixes its handles toward that
  // stroke's. Counts only while both strokes run between the same two vertices in the same
  // direction (stroke_closes_onto checks it on every read); otherwise it is ignored and
  // stays in the file. delete_stroke and split_stroke of either stroke remove it; a layer
  // copy does not carry it.
  closes_onto_stroke?: StrokeId;
  // The reference-model bone or block this stroke was made from by the convert-bone-to-patches
  // page (its picker's name, e.g. `Femur.l`, `wrist_block`); a second write of that bone
  // replaces every stroke and patch carrying it. The "bone name": shown in the main model's
  // bone name panel (sketchpad.ts refresh_bone_name_panel). Both halves of a split keep
  // it; a duplicate or a layer copy does not carry it (a copy is hand-made). Absent = made
  // by hand.
  converted_from_reference_bone?: string;
  // Set to "no bone" on the main model page's bone panel ("set bone"): the automatic naming
  // after bones (name_lines_of_edit_after_bones) never names it again. Never together with
  // converted_from_reference_bone: "set bone" to a name removes it. Both halves of a split keep it.
  is_set_to_no_bone?: true;
};

export const ALWAYS_DRAWN_FACING_WITHIN_TURNS = 0.25;

export function stroke_is_always_drawn(stroke: Stroke): boolean {
  return stroke.drawn_whole_facing_within_turns !== undefined && stroke.drawn_whole_facing_within_turns >= ALWAYS_DRAWN_FACING_WITHIN_TURNS;
}

// Width profile of a stroke, like the C++ `Curve.radii`: four scalar bezier
// control values, the drawn line's full width in meters (the ribbon's half-width is half
// of it), read at the length fraction along the drawn line (ribbon.ts
// polyline_length_fractions), not at t.
// Flat = constant width; (.25,1,1,.25)-shaped = the classic taper. The fade
// profile has the same shape. Neither is stored as such (plan-contour-width-where-it-lives
// Q11): the two end numbers belong to the end vertices (Vertex.width,
// Vertex.fade), the stroke stores only how far its two middle numbers are
// from the straight run between its ends. A junction without a stored width is 0.5 mm wide
// (Khoa's pick, 2026-09-27), so a stroke with nothing stored is flat at 0.5 mm.
export type StrokeWidths = [number, number, number, number];
export const DEFAULT_JUNCTION_WIDTH = 0.0005;
export const DEFAULT_STROKE_WIDTHS: StrokeWidths = [DEFAULT_JUNCTION_WIDTH, DEFAULT_JUNCTION_WIDTH, DEFAULT_JUNCTION_WIDTH, DEFAULT_JUNCTION_WIDTH];

export type StrokeProfileKind = "width" | "fade";

export function stroke_width_profile(tablet_document: TabletDocument, stroke: Stroke): StrokeWidths {
  return stroke_profile(tablet_document, stroke, "width", new Set());
}

export function stroke_fade_profile(tablet_document: TabletDocument, stroke: Stroke): StrokeWidths {
  return stroke_profile(tablet_document, stroke, "fade", new Set());
}

// The fade profile, or null when all four numbers are 0 (the ribbon then draws the
// flat color).
export function stroke_fade_profile_or_null(tablet_document: TabletDocument, stroke: Stroke): StrokeWidths | null {
  const profile = stroke_fade_profile(tablet_document, stroke);
  if (profile.every((value) => value === 0)) return null;
  return profile;
}

// The value at 1/3 (`middle_index` 1) or 2/3 (`middle_index` 2) of the straight run from
// end value `start` to end value `end`: what a middle number is with no offset.
function straight_run_value(start: number, end: number, middle_index: number): number {
  return start + (middle_index * (end - start)) / 3;
}

// `resolving`: the pinned vertices whose value is being read further up this call chain
// (vertex_junction_value).
function stroke_profile(tablet_document: TabletDocument, stroke: Stroke, kind: StrokeProfileKind, resolving: Set<VertexId>): StrokeWidths {
  const start = vertex_junction_value(tablet_document, stroke.p0_vertex, kind, resolving);
  const end = vertex_junction_value(tablet_document, stroke.p3_vertex, kind, resolving);
  if (kind === "width" && stroke.is_inhibited === true) return [start, 0, 0, end];
  const first_middle = straight_run_value(start, end, 1);
  const second_middle = straight_run_value(start, end, 2);
  const offsets = kind === "width" ? stroke.width_middle_offsets : stroke.fade_middle_offsets;
  if (offsets === undefined) return [start, first_middle, second_middle, end];
  return [start, first_middle + offsets[0], second_middle + offsets[1], end];
}

// The vertex's own stored width or fade (absent = the default).
function stored_vertex_junction_value(vertex: Vertex, kind: StrokeProfileKind): number {
  if (kind === "width") return vertex.width ?? DEFAULT_JUNCTION_WIDTH;
  return vertex.fade ?? 0;
}

// The width or fade every stroke ending at the vertex has there. A vertex
// pinned to a stroke (VertexPin) has the host's own value where it rides: the host's
// profile read at the pin's length fraction along the host (ribbon.ts
// stroke_length_fraction_at), so a line ending on another line meets it at its width.
// A surface-pinned vertex keeps its own number.
// NOTE: the host's ends may be pinned too, so this recurses. Pins can form a cycle (a pinned
// to a stroke ending at b, b pinned to a stroke ending at a): a vertex met again further up
// the same chain reads its own stored number instead (absent = the default, since pinning
// clears it). So inside a cycle the value depends on which stroke the reading started from.
export function vertex_junction_value(
  tablet_document: TabletDocument, vertex_id: VertexId, kind: StrokeProfileKind, resolving: Set<VertexId> = new Set(),
): number {
  const pin = pin_by_vertex(tablet_document, vertex_id);
  if (pin === null || resolving.has(vertex_id)) return stored_vertex_junction_value(vertex_by_id(tablet_document, vertex_id), kind);
  resolving.add(vertex_id);
  const host = stroke_by_id(tablet_document, pin.host_stroke);
  const host_profile = stroke_profile(tablet_document, host, kind, resolving);
  resolving.delete(vertex_id);
  return stroke_width_at(host_profile, stroke_length_fraction_at(host, tablet_document, pin.t));
}

// Stores `value` as the vertex's own number; the default is stored as no number.
function store_vertex_junction_value(vertex: Vertex, kind: StrokeProfileKind, value: number): void {
  if (kind === "width") {
    if (value === DEFAULT_JUNCTION_WIDTH) delete vertex.width;
    else vertex.width = value;
    return;
  }
  if (value === 0) delete vertex.fade;
  else vertex.fade = value;
}

// A vertex that becomes pinned to a stroke drops its own numbers: it reads its host's.
export function clear_vertex_junction_values(vertex: Vertex): void {
  delete vertex.width;
  delete vertex.fade;
}

// Sets the junction's width or fade, for every stroke ending there. A vertex
// pinned to a stroke has its host's value: nothing changes.
export function set_vertex_junction_value(tablet_document: TabletDocument, vertex_id: VertexId, kind: StrokeProfileKind, value: number): void {
  if (pin_by_vertex(tablet_document, vertex_id) !== null) return;
  store_vertex_junction_value(vertex_by_id(tablet_document, vertex_id), kind, value);
}

// Before a vertex's stroke pin is dropped: it keeps the width and fade it read from
// its host, as its own numbers. A vertex not pinned to a stroke is left as it is.
export function freeze_pinned_vertex_junction_values(tablet_document: TabletDocument, vertex_id: VertexId): void {
  if (pin_by_vertex(tablet_document, vertex_id) === null) return;
  const width = vertex_junction_value(tablet_document, vertex_id, "width");
  const fade = vertex_junction_value(tablet_document, vertex_id, "fade");
  const vertex = vertex_by_id(tablet_document, vertex_id);
  store_vertex_junction_value(vertex, "width", width);
  store_vertex_junction_value(vertex, "fade", fade);
}

// Stores the middle offsets that give the stroke's profile of `kind` these two middle
// numbers with its present ends; [0, 0] is stored as no offsets. A width stroke stops
// being inhibited.
export function store_stroke_middle_values(
  tablet_document: TabletDocument, stroke: Stroke, kind: StrokeProfileKind, first_middle: number, second_middle: number,
): void {
  const start = vertex_junction_value(tablet_document, stroke.p0_vertex, kind);
  const end = vertex_junction_value(tablet_document, stroke.p3_vertex, kind);
  const offsets: [number, number] = [first_middle - straight_run_value(start, end, 1), second_middle - straight_run_value(start, end, 2)];
  const has_offsets = offsets[0] !== 0 || offsets[1] !== 0;
  if (kind === "width") {
    delete stroke.is_inhibited;
    if (has_offsets) stroke.width_middle_offsets = offsets;
    else delete stroke.width_middle_offsets;
    return;
  }
  if (has_offsets) stroke.fade_middle_offsets = offsets;
  else delete stroke.fade_middle_offsets;
}

// Whether the editor can set control number `index` (0..3) of the stroke's profile of
// `kind`. An end is its junction's number, which a vertex pinned to a stroke does not store
// (it reads its host's, vertex_junction_value); a surface-pinned vertex stores its own. The
// two middle width numbers of an inhibited stroke are 0 by its flag. Everything else can.
export function stroke_control_value_is_editable(tablet_document: TabletDocument, stroke: Stroke, kind: StrokeProfileKind, index: number): boolean {
  if (index === 0 || index === 3) return pin_by_vertex(tablet_document, stroke_end_vertex(stroke, index)) === null;
  const middles_are_held_at_zero = kind === "width" && stroke_is_inhibited(stroke);
  return !middles_are_held_at_zero;
}

// Sets middle number `middle_index` (1 at 1/3, 2 at 2/3) of the stroke's profile of `kind`
// to `value` against its present ends: only that offset changes, the other one stays (0 on
// a stroke that had none). The pair is stored even at [0, 0]: the line stays touched until
// make_stroke_untouched. The ends and is_inhibited do not change; on an inhibited stroke the
// middle width numbers are 0 by its flag, so nothing changes.
export function set_stroke_middle_value(
  tablet_document: TabletDocument, stroke: Stroke, kind: StrokeProfileKind, middle_index: number, value: number,
): void {
  if (!stroke_control_value_is_editable(tablet_document, stroke, kind, middle_index)) return;
  const start = vertex_junction_value(tablet_document, stroke.p0_vertex, kind);
  const end = vertex_junction_value(tablet_document, stroke.p3_vertex, kind);
  const stored_offsets = kind === "width" ? stroke.width_middle_offsets : stroke.fade_middle_offsets;
  const offsets: [number, number] = [0, 0];
  if (stored_offsets !== undefined) {
    offsets[0] = stored_offsets[0];
    offsets[1] = stored_offsets[1];
  }
  offsets[middle_index - 1] = value - straight_run_value(start, end, middle_index);
  if (kind === "width") stroke.width_middle_offsets = offsets;
  else stroke.fade_middle_offsets = offsets;
}

// Sets control number `index` (0..3) of the stroke's profile of `kind` (plan Q5, style mode).
// 0 and 3 set the end's junction (set_vertex_junction_value), so every stroke ending there
// gets the new number; each keeps its middle offsets, so its middles move with the straight
// run and a bump keeps its shape. 1 and 2 set this stroke's own middle
// (set_stroke_middle_value); the junctions do not change. Nothing changes where
// stroke_control_value_is_editable is false.
export function set_stroke_control_value(tablet_document: TabletDocument, stroke: Stroke, kind: StrokeProfileKind, index: number, value: number): void {
  if (index === 0 || index === 3) set_vertex_junction_value(tablet_document, stroke_end_vertex(stroke, index), kind, value);
  else set_stroke_middle_value(tablet_document, stroke, kind, index, value);
}

// The vertex whose junction number is control number `index` (0 or 3) of the stroke.
export function stroke_end_vertex(stroke: Stroke, index: number): VertexId {
  if (index === 0) return stroke.p0_vertex;
  return stroke.p3_vertex;
}

// A touched stroke has middle offsets of its own, width or fade; an "untouched line"
// has neither, its middles are the straight run between its junctions (plan Q8).
export function stroke_is_touched(stroke: Stroke): boolean {
  return stroke.width_middle_offsets !== undefined || stroke.fade_middle_offsets !== undefined;
}

// "Make untouched again": both offset pairs go (absent, never [0, 0]), so the stroke's
// middles are the straight run between its junctions. The junctions and is_inhibited stay.
export function make_stroke_untouched(stroke: Stroke): void {
  delete stroke.width_middle_offsets;
  delete stroke.fade_middle_offsets;
}

// Sets all four numbers: the ends first (a pinned end keeps its host's value), then the
// middles against those ends, so the profile is `profile` wherever the ends could be set.
export function store_stroke_profile(tablet_document: TabletDocument, stroke: Stroke, kind: StrokeProfileKind, profile: StrokeWidths): void {
  set_vertex_junction_value(tablet_document, stroke.p0_vertex, kind, profile[0]);
  set_vertex_junction_value(tablet_document, stroke.p3_vertex, kind, profile[3]);
  store_stroke_middle_values(tablet_document, stroke, kind, profile[1], profile[2]);
}

// An inhibited stroke (Stroke.is_inhibited) has its two middle width numbers at 0: the
// picture view never draws it (only while hot or selected), and the outline thins
// where it meets or runs along it, by the usual width blend. The edit view draws it thin
// and faint, to see and tap it.
export function stroke_is_inhibited(stroke: Stroke): boolean {
  return stroke.is_inhibited === true;
}

// Inhibits the stroke (its width offsets go) or lets it be drawn again (as the straight
// run between its ends).
export function set_stroke_inhibited(stroke: Stroke, is_inhibited: boolean): void {
  delete stroke.width_middle_offsets;
  if (is_inhibited) stroke.is_inhibited = true;
  else delete stroke.is_inhibited;
}

export function stroke_width_at(widths: StrokeWidths, t: number): number {
  const s = 1 - t;
  return s * s * s * widths[0] + 3 * s * s * t * widths[1] + 3 * s * t * t * widths[2] + t * t * t * widths[3];
}

// How strongly width number `width_index` (0..3) acts on the width at `t`: its Bernstein
// weight, so stroke_width_at(widths, t) is the sum of influence * widths[index]. `t` is the
// one the ribbon reads the profile at (the length fraction, through the taper window).
export function stroke_width_influence_at(width_index: number, t: number): number {
  const s = 1 - t;
  switch (width_index) {
    case 0: return s * s * s;
    case 1: return 3 * s * s * t;
    case 2: return 3 * s * t * t;
    default: return t * t * t;
  }
}

// The width number that changes the width at `t` the most (largest influence). Splits
// the line into four zones: below 1/4 number 0, then 1, then 2, above 3/4 number 3.
export function strongest_stroke_width_index_at(t: number): number {
  let strongest_index = 0;
  for (let index = 1; index < 4; index++) {
    if (stroke_width_influence_at(index, t) > stroke_width_influence_at(strongest_index, t)) strongest_index = index;
  }
  return strongest_index;
}

// How much the stroke's width at `t` changes per 1 added to its width control number
// `width_index` through set_stroke_control_value, so a width drag can move the edge by
// exactly the pen's move. A middle acts with its Bernstein weight. An end is a junction and
// the stroke keeps its middle offsets, so the whole straight run moves with it: the weight
// is 1 - t at the start and t at the end (the Bernstein weights of a straight run sum to
// that). An inhibited stroke's middles stay 0, so its ends act with their Bernstein weight.
export function stroke_width_control_value_influence_at(stroke: Stroke, width_index: number, t: number): number {
  const is_middle = width_index === 1 || width_index === 2;
  if (is_middle || stroke_is_inhibited(stroke)) return stroke_width_influence_at(width_index, t);
  if (width_index === 0) return 1 - t;
  return t;
}

// De Casteljau of the scalar profile at t, here the cut's length fraction: the
// two halves keep the width the whole stroke had, so a split is invisible.
function split_stroke_widths(widths: StrokeWidths, t: number): { left: StrokeWidths; right: StrokeWidths } {
  const lerp = (a: number, b: number) => a + (b - a) * t;
  const r01 = lerp(widths[0], widths[1]), r12 = lerp(widths[1], widths[2]), r23 = lerp(widths[2], widths[3]);
  const r012 = lerp(r01, r12), r123 = lerp(r12, r23);
  const knot = lerp(r012, r123);
  return { left: [widths[0], r01, r012, knot], right: [knot, r123, r23, widths[3]] };
}

// A patch is the set of strokes selected when it was made — unordered,
// undirected, two or more. How it's filled (loft, Coons, N-sided) is derived
// every frame from the current strokes and smooth knots (patch.ts), never
// stored, so reshaping a side or adding/removing a knot reshapes the fill.
// `id` is stable (allocated like stroke ids, never reused) so a vertex surface
// pin can name its patch across deletions (plan-hairline-drawn-on-surface Q6).
export type PatchId = number;
export type Patch = {
  id: PatchId;
  strokes: StrokeId[];
  layer?: Layer; // set on a patch with a line of another layer than its own; absent = patch_layer reads it from the lines
  fill_color?: Rgb; // sRGB, drawn flat (no shading, no contour); absent = the app's shaded surface
  is_one_sided?: boolean; // not drawn on the mirrored side of a document mirrored across the midline
  // As Stroke.converted_from_reference_bone; a layer copy does not carry it.
  converted_from_reference_bone?: string;
  // As Stroke.is_set_to_no_bone.
  is_set_to_no_bone?: true;
};

// A vertex permanently constrained to ride a host stroke's curve
// (plan-tablet-vertex-insert-and-normal.md Q7/Q10): its position is always
// bezier_point(host, t), re-derived after any host reshape via
// update_pinned_vertex_positions. Dragging it slides t only (clamped [0,1]);
// unpinning — or host deletion — freezes it in place as a free vertex. A
// vertex is pinned at most once, so a pin is identified by its vertex id.
export type VertexPin = { vertex: VertexId; host_stroke: StrokeId; t: number };

// A vertex held at a point of a patch (plan-hairline-drawn-on-surface Q5): its
// position is always patch_point(patch, u, v), re-derived with the stroke pins
// (patch.ts update_pinned_vertex_positions, after them). Dragging it moves
// (patch, u, v) along the surface under the pen. Deleting the patch freezes it in
// place as a free vertex. A vertex has at most one pin of either kind.
export type VertexSurfacePin = { vertex: VertexId; patch: PatchId; u: number; v: number };

// Smooth knot (plan-tablet-partial-boundary-patches.md): a vertex where two
// strokes meet end-to-end with their tangents locked, so a chain of strokes
// reads as one curve. Made by smooth_strokes and kept by
// enforce_smooth_knot at the edit choke points (Q3): the follower's handle at
// the knot is re-aimed opposite the leader's, its length kept. The two handle
// lengths at a knot are independent (G1: same tangent, nothing more). A merged
// crossing holds two independent knots at one vertex (Q4). Deleting either
// stroke, or merging the two lines across the knot, drops the record (Q7).
// A ball: drawn as a surface (sphere.ts), with no strokes and no patch. Its centre is an
// ordinary vertex, so moving it, its bone and the mirror need nothing of their own.
// Nothing in the app makes, resizes or deletes one: a script writes it, and the radius
// is edited in the file.
export type SphereId = number;
export type Sphere = {
  id: SphereId;
  center_vertex: VertexId;
  radius: number; // world units
  layer: Layer;
  name?: string;
  // True: the sphere is fully clear (no fill, no blending, no tint) and hides nothing
  // behind it; only its outline is drawn (the cornea, plan-head-eye-holes-and-cornea.md).
  // Absent: it is filled and hides what is behind it. Files saved before the field carry
  // no key and load as before, so the format version is unchanged.
  transparent?: boolean;
};

export type SmoothKnot = { vertex: VertexId; stroke_a: StrokeId; stroke_b: StrokeId };

export type TabletDocument = {
  next_vertex_id: VertexId; // counters only ever grow — ids are never reused
  next_stroke_id: StrokeId;
  next_patch_id: PatchId;
  bones: Bone[]; // never empty: the skull bone is always there
  vertices: Vertex[]; // shared junctions; stroke endpoints reference these by id
  vertex_pins: VertexPin[];
  vertex_surface_pins: VertexSurfacePin[];
  smooth_knots: SmoothKnot[];
  strokes: Stroke[]; // array order = draw order
  patches: Patch[];
  spheres: Sphere[];
  animations: DocumentAnimation[]; // stored loops over the page's pose values (animation.ts)
  // Positions in meters at rest. Drawings without a rig use the original joint settings.
  pose_rig?: {
    neck_base: V3;
    neck_weight_start_y: number;
    forearm_twist_length: number;
    palm: V3;
  };
  // How heavy the parts of her body are, for the overshoot of every animation
  // (animation_moves.ts). Absent = PART_WEIGHTS_WHEN_NOT_SET.
  part_weights?: PartWeights;
  // The document stores one side plus the midline; the app draws the other side as the
  // mirror image across x = 0. Absent = both sides are stored.
  is_mirrored_across_midline?: boolean;
  // How each bone named on lines and patches (converted_from_reference_bone) was last made,
  // by bone name (src/bone_making_record.ts). A bone with no entry is "not known". Files
  // saved before the field carry no key and load as before, so the format version is
  // unchanged.
  bone_making_by_name?: Record<string, BoneMaking>;
  // The imported meshes (ImportedMesh): bones brought in from a reference file as they
  // are, by pointer. Absent = none; files saved before the field carry no key and load as
  // before, so the format version is unchanged.
  imported_meshes?: ImportedMesh[];
  // The landmark fits this document came out of (LandmarkFit), the first fit first: a
  // fitted document carries its own copy of each, so the imported meshes, which the
  // document only points to, are moved by the same warps when it is opened. Absent = never
  // fitted; files saved before the field carry no key and load as before, so the format
  // version is unchanged.
  landmark_fits?: LandmarkFit[];
};

// One landmark of a fit: a point of the template and where it must land, both world
// positions.
export type LandmarkPair = { template_position: V3; target_position: V3 };

// One landmark fit as it was made (plan-bones-as-imported-meshes.md Q9, src/landmark_fit.ts):
// the pairs exactly as the warp was solved from them (both sides, midline points already
// put on x = 0, in the order solved) and the stiffness. Solving them again gives the same
// warp, bit for bit; the warp is solved in the template's world space, which for this
// fit is the space the document had before it (the previous fit's result).
// `imported_mesh_layers`: the fit moves only the bones of these layers (a body whose arms
// and trunk were moved by two fits side by side: src/body_onto_head.ts). Absent = the bones
// of every layer.
// `imported_mesh_names_added`, `imported_mesh_names_left_out`: the bones that go against
// their layer, by the object name `imported_meshes` has: the fit moves the added ones
// although their layer is not in its list, and does not move the left out ones although
// their layer is (the scapula is an arm bone, but lies on the trunk).
// `imported_mesh_turns`: after the warp, these bones are turned stiffly, each as a whole
// (the limbs of a body fitted in another pose than the drawing's: src/limb_turns.ts). A
// bone is in at most one entry; the names are the stored side's, as above. Absent = no bone
// is turned.
export type LandmarkFit = {
  landmark_pairs: LandmarkPair[];
  stiffness: number;
  imported_mesh_layers?: Layer[];
  imported_mesh_names_added?: string[];
  imported_mesh_names_left_out?: string[];
  imported_mesh_turns?: ImportedMeshTurns[];
};

// A turn about an axis through a joint: `axis` is a unit direction, `angle` in radians,
// right-handed about it.
export type JointTurn = { joint_position: V3; axis: V3; angle: number };

// The stiff turns of some bones: `joint_turns` one after the other, the first first.
export type ImportedMeshTurns = { imported_mesh_names: string[]; joint_turns: JointTurn[] };

// An imported mesh (plan-bones-as-imported-meshes.md): a triangle mesh that is an object of
// the model and lives in a reference file; the model keeps only the pointer to it, which
// file and which object in it (Q3). `reference_file` is a file name in
// data/reference-models/ ("z-anatomy-body-skeleton.obj"), `object_name` the name on the
// object's `o` line ("Femur.l"). Only the stored side is listed, by its `.l` object
// (STORED_SIDE_OBJECT_SUFFIX); the other side is drawn as its mirror image across x = 0,
// like the mirror picture of the lines (Q5). An object with no side suffix lies on the
// midline and has no mirror image. The draw page draws it with the reference bones and
// leaves the same object (and its `.r` partner) out of them (drawing_page_meshes.ts).
export type ImportedMesh = { reference_file: string; object_name: string };

// How a bone was last made (plan-which-bone-each-drawn-piece-belongs-to.md Q9): written by
// the convert-bone-to-patches page ("by program"), or changed by hand on the main model page
// or on the bone's own page ("edited by hand"); `changed_on` is that day, local, "2026-12-09".
export type BoneMakingKind = "by program" | "edited by hand";
export type BoneMaking = { made: BoneMakingKind; changed_on: string };

export function skull_bone(): Bone {
  return { id: SKULL_BONE_ID, parent_id: "", parent_from_bone: Array.from(mat4_identity()) };
}

export function empty_document(): TabletDocument {
  return {
    next_vertex_id: 0, next_stroke_id: 0, next_patch_id: 0, bones: [skull_bone()], vertices: [], vertex_pins: [], vertex_surface_pins: [], smooth_knots: [], strokes: [], patches: [], spheres: [], animations: [],
  };
}

// Where each id sits in its array, for the lookups by id: a linear find over ~1900 strokes,
// thousands of times a frame, was a third of a frame (plan-tablet-leg-layer-fast-again).
// Every read checks that the item at the remembered position still carries the id, and on
// a mismatch or a miss the map is built again from the array, so any change to the array
// (push, filter, splice, undo refilling it in place) needs no one to tell it. Keyed by the
// array: a filter that replaces the array starts a new map, and the old one is let go.
// NOTE: a miss builds the map again every time, so this suits the lookups that throw on a
// miss, not the ones where a miss is the usual answer (pin_by_vertex).
const position_by_id_of_array = new WeakMap<readonly { id: unknown }[], Map<unknown, number>>();

// The first item carrying `id` (as `find` gives), or undefined.
function item_by_id<Item extends { id: unknown }>(items: readonly Item[], id: Item["id"]): Item | undefined {
  const known_position_by_id = position_by_id_of_array.get(items);
  if (known_position_by_id !== undefined) {
    const position = known_position_by_id.get(id);
    if (position !== undefined && items[position]?.id === id) return items[position];
  }
  const position_by_id = new Map<unknown, number>();
  for (let position = 0; position < items.length; position++) {
    const item_id = items[position].id;
    if (!position_by_id.has(item_id)) position_by_id.set(item_id, position);
  }
  position_by_id_of_array.set(items, position_by_id);
  const position = position_by_id.get(id);
  if (position === undefined) return undefined;
  return items[position];
}

export function bone_by_id(tablet_document: TabletDocument, bone_id: BoneId): Bone {
  const bone = item_by_id(tablet_document.bones, bone_id);
  if (bone === undefined) throw new Error(`no bone with id ${bone_id}`);
  return bone;
}

// A bone turned away from its rest placement about its own origin, by the page (the eye
// sliders, plan-native-head-pose.md Q4), in turns (1 = a full circle). Positive yaw turns
// the bone's +z toward its +x, positive pitch turns its +z toward its +y; pitch is applied
// first, so +z turns to (cos(pitch) sin(yaw), sin(pitch), cos(pitch) cos(yaw)).
// `translation` moves the bone too, in its rest axes (the ball of a loop, ball.ts). Absent = not moved.
export type BoneTurn = { bone_id: BoneId; yaw_turns: number; pitch_turns: number; translation?: V3 };

// The turns of one document, for each side of a document mirrored across the midline.
// The mirrored side is computed with the yaw reversed and then mirrored, as the native
// eyeball of the second side is (driver.kc), so its mirror image turns the same way in the
// world and both eyes look the same way. That holds for a bone whose x axis is the world's
// (the mirror plane is its x = 0), as the eyeball's is; pitch is the same on both sides.
type DocumentBoneTurns = { on_stored_side: BoneTurn[]; on_mirrored_side: BoneTurn[] };

// The turns a page set on its document (set_bone_turns), kept beside the document and not
// in it: the document's own fields are what autosave, the crash buffer and the history
// snapshots write (JSON.stringify), so a turn can never reach the file, and the file always
// holds every bone at rest. A document no page turned (every script, every other view, a
// structuredClone) is at rest.
// TODO: only the strokes follow the mirrored side's turns (stroke_control_points_of_side).
// The patch grids, their contours and the on-surface samples of the mirrored side are the
// stored side's mirrored, so a patch or an on-surface stroke on a turned bone would turn
// the wrong way there; none exists yet (the iris is four plain strokes).
const bone_turns_by_document = new WeakMap<TabletDocument, DocumentBoneTurns>();
const NO_BONE_TURNS: DocumentBoneTurns = { on_stored_side: [], on_mirrored_side: [] };

// Replace the turns of the document's bones; a bone not listed is at rest.
export function set_bone_turns(tablet_document: TabletDocument, bone_turns: BoneTurn[]): void {
  const on_mirrored_side = bone_turns.map((turn): BoneTurn => {
    const mirrored: BoneTurn = { bone_id: turn.bone_id, yaw_turns: -turn.yaw_turns, pitch_turns: turn.pitch_turns };
    if (turn.translation !== undefined) mirrored.translation = mirrored_across_midline(turn.translation);
    return mirrored;
  });
  bone_turns_by_document.set(tablet_document, { on_stored_side: bone_turns, on_mirrored_side });
}

function bone_turns_of_side(tablet_document: TabletDocument, is_mirrored_side: boolean): readonly BoneTurn[] {
  const bone_turns = bone_turns_by_document.get(tablet_document) ?? NO_BONE_TURNS;
  if (is_mirrored_side) return bone_turns.on_mirrored_side;
  return bone_turns.on_stored_side;
}

// Whether the page turns this bone, or one it hangs from (at rest now or not).
export function bone_is_turned_by_page(tablet_document: TabletDocument, bone_id: BoneId): boolean {
  const { on_stored_side } = bone_turns_by_document.get(tablet_document) ?? NO_BONE_TURNS;
  if (on_stored_side.length === 0) return false;
  let at: BoneId = bone_id;
  while (true) {
    if (on_stored_side.some((turn) => turn.bone_id === at)) return true;
    const bone = tablet_document.bones.find((candidate) => candidate.id === at);
    if (bone === undefined || bone.parent_id === "") return false;
    at = bone.parent_id;
  }
}

// The pose the document is drawn in, as text: the same text for the same pose.
export function pose_key(tablet_document: TabletDocument): string {
  const { on_stored_side } = bone_turns_by_document.get(tablet_document) ?? NO_BONE_TURNS;
  return JSON.stringify([blink_weight_of(tablet_document), moved_shape_mix_of(tablet_document), on_stored_side]);
}

// The blink a page set on its document (plan-native-head-blink.md), kept beside the
// document like the bone turns, for the same reason: save, autosave, the crash buffer and
// the history snapshots never see it, and the file always holds the eye open.
// - blink_weight: 0 = open, 1 = closed. A stroke with closes_onto_stroke draws its handles
//   mixed this far toward that stroke's (stroke_world_ends_and_offsets).
// - blinked_vertex_positions: where the pin pass put each vertex pinned on a blinking line
//   (update_pinned_vertex_positions, Q4), in the vertex's bone space, read in place of the
//   stored position; the stored one stays where the open lid puts it. Read only while
//   blink_weight or moved_shape_mix is not 0: the pins on lines that go to their moved shape
//   are kept here too.
// - moved_shape_mix: 0 = the rest shape as stored, 1 = the moved shape (Vertex.moved_shape_offset,
//   Stroke.moved_shape_handle_offsets); below 0 and above 1 it goes on along the same way.
type DocumentBlinkPose = { blink_weight: number; moved_shape_mix: number; blinked_vertex_positions: Map<VertexId, V3> };
const blink_pose_by_document = new WeakMap<TabletDocument, DocumentBlinkPose>();

// With both numbers at 0 every blinked position is forgotten. Otherwise they are kept, as the
// pin pass's starting point (it settles a chain of pins in fewer sweeps from there).
function set_blink_pose(tablet_document: TabletDocument, blink_weight: number, moved_shape_mix: number): void {
  const pose = blink_pose_by_document.get(tablet_document);
  const is_at_rest = blink_weight === 0 && moved_shape_mix === 0;
  let blinked_vertex_positions = new Map<VertexId, V3>();
  if (!is_at_rest && pose !== undefined) blinked_vertex_positions = pose.blinked_vertex_positions;
  blink_pose_by_document.set(tablet_document, { blink_weight, moved_shape_mix, blinked_vertex_positions });
}

export function set_blink_weight(tablet_document: TabletDocument, blink_weight: number): void {
  set_blink_pose(tablet_document, blink_weight, moved_shape_mix_of(tablet_document));
}

export function set_moved_shape_mix(tablet_document: TabletDocument, moved_shape_mix: number): void {
  set_blink_pose(tablet_document, blink_weight_of(tablet_document), moved_shape_mix);
}

export function blink_weight_of(tablet_document: TabletDocument): number {
  return blink_pose_by_document.get(tablet_document)?.blink_weight ?? 0;
}

function moved_shape_mix_of(tablet_document: TabletDocument): number {
  return blink_pose_by_document.get(tablet_document)?.moved_shape_mix ?? 0;
}

export function document_has_moved_shape(tablet_document: TabletDocument): boolean {
  if (tablet_document.vertices.some((vertex) => vertex.moved_shape_offset !== undefined)) return true;
  return tablet_document.strokes.some((stroke) => stroke.moved_shape_handle_offsets !== undefined);
}

// Whether the pose draws any line away from its stored shape: the blink, or the moved shape.
export function pose_moves_strokes(tablet_document: TabletDocument): boolean {
  if (moved_shape_mix_of(tablet_document) !== 0 && document_has_moved_shape(tablet_document)) return true;
  return blink_moves_strokes(tablet_document);
}

// Whether the blink changes any line: a weight above 0 and a stroke whose
// closes_onto_stroke counts (stroke_closes_onto).
function blink_moves_strokes(tablet_document: TabletDocument): boolean {
  if (blink_weight_of(tablet_document) === 0) return false;
  return tablet_document.strokes.some((stroke) => stroke_closes_onto(tablet_document, stroke) !== null);
}

// The pin pass's write while the pose moves lines (pose_moves_strokes): the vertex's blinked position, a world
// point as the stored side draws it (as set_vertex_world_position stores it), kept beside
// the document. The vertex itself is not changed.
export function set_blinked_vertex_world_position(tablet_document: TabletDocument, vertex_id: VertexId, world_position: V3): void {
  const pose = blink_pose_by_document.get(tablet_document);
  if (pose === undefined) return;
  const vertex = vertex_by_id(tablet_document, vertex_id);
  pose.blinked_vertex_positions.set(vertex_id, mat4_transform_point(mat4_invert(world_from_bone(tablet_document, vertex.bone_id)), world_position));
}

// Forget the blinked position of every vertex not in `kept_vertices` (a pin removed or
// undone); with no set, of every vertex.
export function forget_blinked_vertex_positions(tablet_document: TabletDocument, kept_vertices: ReadonlySet<VertexId> | null): void {
  const pose = blink_pose_by_document.get(tablet_document);
  if (pose === undefined) return;
  for (const vertex_id of [...pose.blinked_vertex_positions.keys()]) {
    if (kept_vertices === null || !kept_vertices.has(vertex_id)) pose.blinked_vertex_positions.delete(vertex_id);
  }
}

// The vertex's position in its bone's space as it is drawn: its blinked position while it
// has one and the pose is not at rest, else its place between the rest and the moved shape.
function vertex_drawn_position_in_bone(tablet_document: TabletDocument, vertex: Vertex): V3 {
  const pose = blink_pose_by_document.get(tablet_document);
  if (pose === undefined) return vertex.position;
  if (pose.blink_weight === 0 && pose.moved_shape_mix === 0) return vertex.position;
  return pose.blinked_vertex_positions.get(vertex.id) ?? moved_toward_moved_shape(vertex.position, vertex.moved_shape_offset, pose.moved_shape_mix);
}

// A stored point or handle offset at a mix. At 0, or with nothing stored to move it, the
// stored numbers themselves.
function moved_toward_moved_shape(stored: V3, moved_shape_offset: V3 | undefined, moved_shape_mix: number): V3 {
  if (moved_shape_offset === undefined || moved_shape_mix === 0) return stored;
  return v3_add(stored, v3_scale(moved_shape_offset, moved_shape_mix));
}

// The rotation and translation of a turn (see BoneTurn), column-major.
function bone_turn_transform(turn: BoneTurn): Mat4 {
  const translation = turn.translation ?? v3(0, 0, 0);
  const yaw = turn.yaw_turns * 2 * Math.PI;
  const pitch = turn.pitch_turns * 2 * Math.PI;
  const cos_yaw = Math.cos(yaw), sin_yaw = Math.sin(yaw);
  const cos_pitch = Math.cos(pitch), sin_pitch = Math.sin(pitch);
  // prettier-ignore
  return new Float32Array([
    cos_yaw, 0, -sin_yaw, 0,
    -sin_pitch * sin_yaw, cos_pitch, -sin_pitch * cos_yaw, 0,
    cos_pitch * sin_yaw, sin_pitch, cos_pitch * cos_yaw, 0,
    translation.x, translation.y, translation.z, 1,
  ]);
}

// World transform of a bone as the stored side draws it, the page's turns included.
export function world_from_bone(tablet_document: TabletDocument, bone_id: BoneId): Mat4 {
  return world_from_bone_with_turns(tablet_document, bone_id, bone_turns_of_side(tablet_document, false));
}

// Compose parent_from_bone, then the bone's turn, up the chain to the root (same as the
// C++ make_bone, which composes the parent off the bone stack; the native eyeball is
// to_eyeball * scale * rotation the same way). A bone with no turn, or a turn of zero, is
// exactly its rest transform.
// The result is kept and handed out again: read it, don't change it in place.
function world_from_bone_with_turns(tablet_document: TabletDocument, bone_id: BoneId, bone_turns: readonly BoneTurn[]): Mat4 {
  const bone = bone_by_id(tablet_document, bone_id);
  let world_from_parent: Mat4 | null = null;
  if (bone.parent_id !== "") world_from_parent = world_from_bone_with_turns(tablet_document, bone.parent_id, bone_turns);
  let transform_by_bone = bone_transforms_by_turns.get(bone_turns);
  if (transform_by_bone === undefined) {
    transform_by_bone = new WeakMap();
    bone_transforms_by_turns.set(bone_turns, transform_by_bone);
  }
  const kept = transform_by_bone.get(bone);
  if (kept !== undefined && kept.world_from_parent === world_from_parent && numbers_equal(kept.parent_from_bone, bone.parent_from_bone)) return kept.world_from_bone;

  let world_from_bone: Mat4 = new Float32Array(bone.parent_from_bone);
  const turn = bone_turns.find((candidate) => candidate.bone_id === bone_id);
  const is_turned = turn !== undefined && (turn.yaw_turns !== 0 || turn.pitch_turns !== 0 || turn.translation !== undefined);
  if (is_turned) world_from_bone = mat4_multiply(world_from_bone, bone_turn_transform(turn));
  if (world_from_parent !== null) world_from_bone = mat4_multiply(world_from_parent, world_from_bone);
  transform_by_bone.set(bone, { parent_from_bone: [...bone.parent_from_bone], world_from_parent, world_from_bone });
  return world_from_bone;
}

// The last transform of each bone under each list of turns (set_bone_turns makes a new list), and
// what it was composed from: every read compares that with the bone, so a changed bone needs no one
// to tell it. A frame asks for the same few bones tens of thousands of times.
type KeptBoneTransform = { parent_from_bone: number[]; world_from_parent: Mat4 | null; world_from_bone: Mat4 };
const bone_transforms_by_turns = new WeakMap<readonly BoneTurn[], WeakMap<Bone, KeptBoneTransform>>();

function numbers_equal(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// World position of a vertex record (the loops over tablet_document.vertices
// use this; by-id lookups go through vertex_position). A vertex the blink moved is read
// where it is drawn (vertex_drawn_position_in_bone).
export function vertex_world_position(tablet_document: TabletDocument, vertex: Vertex): V3 {
  return mat4_transform_point(world_from_bone(tablet_document, vertex.bone_id), vertex_drawn_position_in_bone(tablet_document, vertex));
}

// The vertex's world position as one side is drawn from, before any mirroring: on the
// mirrored side its bones are turned the mirrored side's way (DocumentBoneTurns), as
// stroke_control_points_of_side does for a stroke; the caller mirrors the result across
// x = 0. With no bone turned both sides give vertex_world_position.
export function vertex_world_position_of_side(tablet_document: TabletDocument, vertex: Vertex, is_mirrored_side: boolean): V3 {
  const world_from_bone_of_side = world_from_bone_with_turns(tablet_document, vertex.bone_id, bone_turns_of_side(tablet_document, is_mirrored_side));
  return mat4_transform_point(world_from_bone_of_side, vertex_drawn_position_in_bone(tablet_document, vertex));
}

// Store a world point as the vertex's bone-space position. Writes the position
// only — move_vertex is the choke point that also carries the attached strokes.
export function set_vertex_world_position(tablet_document: TabletDocument, vertex_id: VertexId, world_position: V3): void {
  const vertex = vertex_by_id(tablet_document, vertex_id);
  vertex.position = mat4_transform_point(mat4_invert(world_from_bone(tablet_document, vertex.bone_id)), world_position);
}

// The bone a stroke's handle offsets d0, d3 are stored in: the bone of both its end
// vertices when they are on one bone, so the whole line turns with that bone (its cubic is
// the bone-space cubic carried by world_from_bone); null for a line between two bones,
// whose offsets are in world space.
export function stroke_handle_bone_id(stroke: Stroke, tablet_document: TabletDocument): BoneId | null {
  const p0_bone_id = vertex_by_id(tablet_document, stroke.p0_vertex).bone_id;
  const p3_bone_id = vertex_by_id(tablet_document, stroke.p3_vertex).bone_id;
  if (p0_bone_id !== p3_bone_id) return null;
  return p0_bone_id;
}

// A stroke's two handle offsets, in world space unless said otherwise.
type StrokeHandleOffsets = { d0: V3; d3: V3 };

// A bone-space offset in world space: turned (and scaled) by the linear part of the bone's
// world transform. A transform that neither turns nor scales (every bone at rest so far)
// gives back the offset itself, so its numbers stay exactly the stored ones.
function bone_offset_in_world(world_from_bone_transform: Mat4, offset: V3): V3 {
  if (mat4_has_identity_linear_part(world_from_bone_transform)) return offset;
  return mat4_transform_direction(world_from_bone_transform, offset);
}

// A stroke's ends and handle offsets in world space, with the bones turned by `bone_turns`.
// The one place stored offsets are turned into world space: stroke_control_points,
// stroke_world_handle_offsets, the single handle point and the plane normals all come
// through here. (enforce_midline and average_stroke_handle_offsets work on the stored
// numbers on purpose: x = 0 of the bone's space, and an average, mean the same in it.)
type StrokeWorldEndsAndOffsets = { p0: V3; p3: V3; d0: V3; d3: V3 };

// The stroke as stored, at the document's moved_shape_mix, and then blinked
// (blinked_stroke_world_ends_and_offsets); with the pose at rest exactly the stored one.
function stroke_world_ends_and_offsets(stroke: Stroke, tablet_document: TabletDocument, bone_turns: readonly BoneTurn[]): StrokeWorldEndsAndOffsets {
  const as_stored = stored_stroke_world_ends_and_offsets(stroke, tablet_document, bone_turns);
  const pose = blink_pose_by_document.get(tablet_document);
  if (pose === undefined) return as_stored;
  if (pose.blink_weight === 0 && pose.moved_shape_mix === 0) return as_stored;
  return blinked_stroke_world_ends_and_offsets(stroke, tablet_document, bone_turns, as_stored, pose);
}

// The blink, on a stroke as stored and at the moved shape's mix (plan-native-head-blink.md):
// - a stroke that closes onto another (stroke_closes_onto) has each handle offset mixed in
//   world space, (1 - w) * its own + w * the other's as stored; the ends are shared, so only
//   the handles differ. The other stroke is read as stored, never blinked itself;
// - an end vertex with a blinked position (Q4) is drawn there, and the offsets are turned
//   as move_vertex would turn them: by the minimal rotation from the stored chord to the
//   blinked one, once. move_vertex's re-aim of smooth knots is not done here.
// Widths do not change (Q6).
function blinked_stroke_world_ends_and_offsets(
  stroke: Stroke, tablet_document: TabletDocument, bone_turns: readonly BoneTurn[], as_stored: StrokeWorldEndsAndOffsets, pose: DocumentBlinkPose,
): StrokeWorldEndsAndOffsets {
  let d0 = as_stored.d0;
  let d3 = as_stored.d3;
  const closed_shape = stroke_closes_onto(tablet_document, stroke);
  if (closed_shape !== null) {
    const closed = stored_stroke_world_ends_and_offsets(closed_shape, tablet_document, bone_turns);
    d0 = v3_lerp(d0, closed.d0, pose.blink_weight);
    d3 = v3_lerp(d3, closed.d3, pose.blink_weight);
  }
  const blinked_p0_in_bone = pose.blinked_vertex_positions.get(stroke.p0_vertex);
  const blinked_p3_in_bone = pose.blinked_vertex_positions.get(stroke.p3_vertex);
  if (blinked_p0_in_bone === undefined && blinked_p3_in_bone === undefined) return { p0: as_stored.p0, p3: as_stored.p3, d0, d3 };
  let p0 = as_stored.p0;
  let p3 = as_stored.p3;
  if (blinked_p0_in_bone !== undefined) {
    const p0_bone_id = vertex_by_id(tablet_document, stroke.p0_vertex).bone_id;
    p0 = mat4_transform_point(world_from_bone_with_turns(tablet_document, p0_bone_id, bone_turns), blinked_p0_in_bone);
  }
  if (blinked_p3_in_bone !== undefined) {
    const p3_bone_id = vertex_by_id(tablet_document, stroke.p3_vertex).bone_id;
    p3 = mat4_transform_point(world_from_bone_with_turns(tablet_document, p3_bone_id, bone_turns), blinked_p3_in_bone);
  }
  const stored_chord = v3_sub(as_stored.p3, as_stored.p0);
  const blinked_chord = v3_sub(p3, p0);
  if (v3_length(stored_chord) < COLLINEAR_EPSILON || v3_length(blinked_chord) < COLLINEAR_EPSILON) return { p0, p3, d0, d3 };
  const from = v3_normalize(stored_chord);
  const to = v3_normalize(blinked_chord);
  const flip_axis = fallback_perpendicular(from);
  return { p0, p3, d0: v3_rotate_between_directions(d0, from, to, flip_axis), d3: v3_rotate_between_directions(d3, from, to, flip_axis) };
}

// The stroke's ends and offsets in world space from the stored numbers at the document's
// moved_shape_mix (at 0 the stored numbers themselves), the blink left out.
function stored_stroke_world_ends_and_offsets(stroke: Stroke, tablet_document: TabletDocument, bone_turns: readonly BoneTurn[]): StrokeWorldEndsAndOffsets {
  const p0_vertex = vertex_by_id(tablet_document, stroke.p0_vertex);
  const p3_vertex = vertex_by_id(tablet_document, stroke.p3_vertex);
  const moved_shape_mix = moved_shape_mix_of(tablet_document);
  const p0_in_bone = moved_toward_moved_shape(p0_vertex.position, p0_vertex.moved_shape_offset, moved_shape_mix);
  const p3_in_bone = moved_toward_moved_shape(p3_vertex.position, p3_vertex.moved_shape_offset, moved_shape_mix);
  const d0_in_handle_space = moved_toward_moved_shape(stroke.d0, stroke.moved_shape_handle_offsets?.d0, moved_shape_mix);
  const d3_in_handle_space = moved_toward_moved_shape(stroke.d3, stroke.moved_shape_handle_offsets?.d3, moved_shape_mix);
  const p0_world_from_bone = world_from_bone_with_turns(tablet_document, p0_vertex.bone_id, bone_turns);
  const p0 = mat4_transform_point(p0_world_from_bone, p0_in_bone);
  if (p3_vertex.bone_id !== p0_vertex.bone_id) {
    // Between two bones: the offsets are world-space (stroke_handle_bone_id).
    const p3_world_from_bone = world_from_bone_with_turns(tablet_document, p3_vertex.bone_id, bone_turns);
    const p3 = mat4_transform_point(p3_world_from_bone, p3_in_bone);
    return { p0, p3, d0: d0_in_handle_space, d3: d3_in_handle_space };
  }
  const p3 = mat4_transform_point(p0_world_from_bone, p3_in_bone);
  const d0 = bone_offset_in_world(p0_world_from_bone, d0_in_handle_space);
  const d3 = bone_offset_in_world(p0_world_from_bone, d3_in_handle_space);
  return { p0, p3, d0, d3 };
}

// The stroke's handle offsets in world space, as the stored side draws them. They may be
// the stroke's own d0 / d3 objects: read them, don't change them in place.
export function stroke_world_handle_offsets(stroke: Stroke, tablet_document: TabletDocument): StrokeHandleOffsets {
  const ends_and_offsets = stroke_world_ends_and_offsets(stroke, tablet_document, bone_turns_of_side(tablet_document, false));
  return { d0: ends_and_offsets.d0, d3: ends_and_offsets.d3 };
}

// Store world-space handle offsets in the stroke's handle space (stroke_handle_bone_id):
// turned back by its bone as the stored side draws it, so an edit made while the bone is
// turned stays where it was put and is at rest with the bone. Call after the stroke's end
// vertices are final: they decide the space.
export function set_stroke_world_handle_offsets(stroke: Stroke, tablet_document: TabletDocument, world_offsets: StrokeHandleOffsets): void {
  const world_to_handle_space = stroke_world_to_handle_space(stroke, tablet_document);
  if (world_to_handle_space === null) {
    stroke.d0 = world_offsets.d0;
    stroke.d3 = world_offsets.d3;
    return;
  }
  stroke.d0 = mat4_transform_direction(world_to_handle_space, world_offsets.d0);
  stroke.d3 = mat4_transform_direction(world_to_handle_space, world_offsets.d3);
}

// What takes a world offset into the stroke's handle space, or null when the stored numbers
// are the world numbers: a stroke between two bones, or a bone whose world transform
// neither turns nor scales (bone_offset_in_world reads those as they are too).
function stroke_world_to_handle_space(stroke: Stroke, tablet_document: TabletDocument): Mat4 | null {
  const bone_id = stroke_handle_bone_id(stroke, tablet_document);
  if (bone_id === null) return null;
  const bone_to_world = world_from_bone(tablet_document, bone_id);
  if (mat4_has_identity_linear_part(bone_to_world)) return null;
  return mat4_invert(bone_to_world);
}

// A dangling id is a bug in whoever stored it (delete_stroke drops every
// reference to what it removes), so lookups throw rather than return null.
export function stroke_by_id(tablet_document: TabletDocument, stroke_id: StrokeId): Stroke {
  const stroke = item_by_id(tablet_document.strokes, stroke_id);
  if (stroke === undefined) throw new Error(`no stroke with id ${stroke_id}`);
  return stroke;
}

// The stroke `stroke` closes onto (Stroke.closes_onto_stroke), or null when it names none,
// or names a stroke that is gone, itself, or does not run from the same p0 vertex to the
// same p3 vertex. Not an error: the field is checked here on every read rather than kept
// right by every edit.
export function stroke_closes_onto(tablet_document: TabletDocument, stroke: Stroke): Stroke | null {
  if (stroke.closes_onto_stroke === undefined || stroke.closes_onto_stroke === stroke.id) return null;
  const target = tablet_document.strokes.find((candidate) => candidate.id === stroke.closes_onto_stroke);
  if (target === undefined) return null;
  if (target.p0_vertex !== stroke.p0_vertex || target.p3_vertex !== stroke.p3_vertex) return null;
  return target;
}

// Drop every closes_onto_stroke that names `stroke_id`, and the stroke's own: for a stroke
// being deleted or split, whose shape is no longer the one the field was set for.
function forget_closes_onto_stroke(tablet_document: TabletDocument, stroke_id: StrokeId): void {
  for (const stroke of tablet_document.strokes) {
    if (stroke.id === stroke_id || stroke.closes_onto_stroke === stroke_id) delete stroke.closes_onto_stroke;
  }
}

export function vertex_by_id(tablet_document: TabletDocument, vertex_id: VertexId): Vertex {
  const vertex = item_by_id(tablet_document.vertices, vertex_id);
  if (vertex === undefined) throw new Error(`no vertex with id ${vertex_id}`);
  return vertex;
}

// World position of a vertex by id.
export function vertex_position(tablet_document: TabletDocument, vertex_id: VertexId): V3 {
  return vertex_world_position(tablet_document, vertex_by_id(tablet_document, vertex_id));
}

// The stroke pins by the vertex they hold and by their host, each in document order. Kept per array
// and built again when the array was replaced, grew or shrank, or was refilled in place (undo and
// reload put new pin objects in). `t` is read from the pin itself, so it may change freely.
// NOTE: a pin that is given another host in place is not noticed: call set_pin_host for that.
type PinIndex = { pin_count: number; first_pin: VertexPin | undefined; pin_by_vertex: Map<VertexId, VertexPin>; pins_by_host: Map<StrokeId, VertexPin[]> };
const pin_index_of_array = new WeakMap<readonly VertexPin[], PinIndex>();
const NO_PINS: readonly VertexPin[] = [];

function pin_index(tablet_document: TabletDocument): PinIndex {
  const pins = tablet_document.vertex_pins;
  const kept = pin_index_of_array.get(pins);
  if (kept !== undefined && kept.pin_count === pins.length && kept.first_pin === pins[0]) return kept;
  const index: PinIndex = { pin_count: pins.length, first_pin: pins[0], pin_by_vertex: new Map(), pins_by_host: new Map() };
  for (const pin of pins) {
    if (!index.pin_by_vertex.has(pin.vertex)) index.pin_by_vertex.set(pin.vertex, pin);
    const pins_of_host = index.pins_by_host.get(pin.host_stroke);
    if (pins_of_host === undefined) index.pins_by_host.set(pin.host_stroke, [pin]);
    else pins_of_host.push(pin);
  }
  pin_index_of_array.set(pins, index);
  return index;
}

// Moves a pin of the document to another host stroke; the caller sets its `t`.
export function set_pin_host(tablet_document: TabletDocument, pin: VertexPin, host_stroke: StrokeId): void {
  pin.host_stroke = host_stroke;
  pin_index_of_array.delete(tablet_document.vertex_pins);
}

export function pin_by_vertex(tablet_document: TabletDocument, vertex_id: VertexId): VertexPin | null {
  return pin_index(tablet_document).pin_by_vertex.get(vertex_id) ?? null;
}

export function surface_pin_by_vertex(tablet_document: TabletDocument, vertex_id: VertexId): VertexSurfacePin | null {
  return tablet_document.vertex_surface_pins.find((pin) => pin.vertex === vertex_id) ?? null;
}

// Pinned either way: its position is derived, so it never moves freely.
export function vertex_is_pinned(tablet_document: TabletDocument, vertex_id: VertexId): boolean {
  return pin_by_vertex(tablet_document, vertex_id) !== null || surface_pin_by_vertex(tablet_document, vertex_id) !== null;
}

// Drop the pins (either kind) of these vertices; they stay where they are, and a vertex
// that was pinned to a stroke keeps the width and fade it had there.
export function unpin_vertices(tablet_document: TabletDocument, vertex_ids: readonly VertexId[]): void {
  for (const vertex_id of vertex_ids) freeze_pinned_vertex_junction_values(tablet_document, vertex_id);
  tablet_document.vertex_pins = tablet_document.vertex_pins.filter((pin) => !vertex_ids.includes(pin.vertex));
  tablet_document.vertex_surface_pins = tablet_document.vertex_surface_pins.filter((pin) => !vertex_ids.includes(pin.vertex));
}

// Surface pins whose patch is gone are dropped; the vertex freezes in place
// (Q5, the same as a stroke pin losing its host). Called wherever patches are removed.
export function drop_surface_pins_of_missing_patches(tablet_document: TabletDocument): void {
  const patch_ids = new Set(tablet_document.patches.map((patch) => patch.id));
  tablet_document.vertex_surface_pins = tablet_document.vertex_surface_pins.filter((pin) => patch_ids.has(pin.patch));
}

// A vertex is on the layers of the strokes ending on it. A vertex no stroke
// uses (a bare landmark) is on every layer: no layer's eye hides it.
export function vertex_is_on_layers(tablet_document: TabletDocument, vertex_id: VertexId, layers: ReadonlySet<Layer>): boolean {
  let has_stroke = false;
  for (const stroke of tablet_document.strokes) {
    if (stroke.p0_vertex !== vertex_id && stroke.p3_vertex !== vertex_id) continue;
    has_stroke = true;
    if (layers.has(stroke.layer)) return true;
  }
  return !has_stroke;
}

// vertex_is_on_layers for many vertices at once: one walk over the strokes, then each
// question is a set lookup. Build it per pass over the vertices (the document may change
// between passes), not once for good.
export function vertex_is_on_layers_check(tablet_document: TabletDocument, layers: ReadonlySet<Layer>): (vertex_id: VertexId) => boolean {
  const vertices_with_a_stroke = new Set<VertexId>();
  const vertices_on_layers = new Set<VertexId>();
  for (const stroke of tablet_document.strokes) {
    vertices_with_a_stroke.add(stroke.p0_vertex);
    vertices_with_a_stroke.add(stroke.p3_vertex);
    if (!layers.has(stroke.layer)) continue;
    vertices_on_layers.add(stroke.p0_vertex);
    vertices_on_layers.add(stroke.p3_vertex);
  }
  return (vertex_id) => vertices_on_layers.has(vertex_id) || !vertices_with_a_stroke.has(vertex_id);
}

// A patch is on its stored layer, else on the layer of its first boundary stroke
// (the layer panel shows and hides whole patches).
export function patch_layer(patch: Patch, tablet_document: TabletDocument): Layer {
  return patch.layer ?? stroke_by_id(tablet_document, patch.strokes[0]).layer;
}

// Puts a patch on `layer`, for an operation that chose or changed its lines: the layer is
// stored unless every line is on it (patch_layer then reads the same one).
export function store_patch_layer_unless_all_lines_are_on_it(patch: Patch, layer: Layer, tablet_document: TabletDocument): void {
  const all_lines_are_on_layer = patch.strokes.every((stroke_id) => stroke_by_id(tablet_document, stroke_id).layer === layer);
  if (!all_lines_are_on_layer) patch.layer = layer;
}

// Whether a patch is on the bone: every stroke of its boundary is (stroke_handle_bone_id).
export function patch_is_on_bone(patch: Patch, tablet_document: TabletDocument, bone_id: BoneId): boolean {
  return patch.strokes.every((stroke_id) => stroke_handle_bone_id(stroke_by_id(tablet_document, stroke_id), tablet_document) === bone_id);
}

// Whether every line of the patch is on an eyeball bone.
export function patch_is_on_eyeball(patch: Patch, tablet_document: TabletDocument): boolean {
  return patch.strokes.every((stroke_id) => bone_is_eyeball(stroke_handle_bone_id(stroke_by_id(tablet_document, stroke_id), tablet_document)));
}

export function sphere_is_on_eyeball(sphere: Sphere, tablet_document: TabletDocument): boolean {
  return bone_is_eyeball(vertex_by_id(tablet_document, sphere.center_vertex).bone_id);
}

// Whether a sphere is on the bone: its center vertex is.
export function sphere_is_on_bone(sphere: Sphere, tablet_document: TabletDocument, bone_id: BoneId): boolean {
  return vertex_by_id(tablet_document, sphere.center_vertex).bone_id === bone_id;
}

// Every vertex riding the given stroke (plan-patch-subcurve-boundary.md: a
// patch loop may enter or leave a stroke at one of these).
export function pins_on_stroke(tablet_document: TabletDocument, stroke_id: StrokeId): readonly VertexPin[] {
  return pin_index(tablet_document).pins_by_host.get(stroke_id) ?? NO_PINS;
}

// 0, 1 or (at a merged crossing) 2 knots.
export function smooth_knots_at_vertex(tablet_document: TabletDocument, vertex_id: VertexId): SmoothKnot[] {
  return tablet_document.smooth_knots.filter((knot) => knot.vertex === vertex_id);
}

// `world_position` is converted into the bone's space for storage.
// TOUR pen-stroke-to-ribbon/stroke-enters-document
export function add_vertex(tablet_document: TabletDocument, world_position: V3, bone_id: BoneId): VertexId {
  const id = tablet_document.next_vertex_id++;
  tablet_document.vertices.push({ id, bone_id, position: v3(0, 0, 0) });
  set_vertex_world_position(tablet_document, id, world_position);
  return id;
}

export function add_stroke(
  tablet_document: TabletDocument, p0_vertex: VertexId, p3_vertex: VertexId, d0: V3, d3: V3, layer: Layer,
): StrokeId {
  const id = tablet_document.next_stroke_id++;
  tablet_document.strokes.push({ id, layer, p0_vertex, p3_vertex, d0, d3 });
  return id;
}

export function add_patch(tablet_document: TabletDocument, strokes: StrokeId[]): PatchId {
  const id = tablet_document.next_patch_id++;
  tablet_document.patches.push({ id, strokes });
  return id;
}

// A straight cubic between two existing vertices: handles a third of the chord
// from each end, so the curve is the segment until the user bends it. d0/d3
// are OFFSETS from those 1/3 and 2/3 points, so straight = zero offsets (a
// chord-sized offset would put p1 at 2/3 and p2 at 1/3: crossed handles).
// The new stroke has one handle (has_one_handle; zero offsets are equal offsets); the
// "1 handle" button gives it two.
// TOUR pen-stroke-to-ribbon/stroke-enters-document
export function add_straight_stroke(tablet_document: TabletDocument, p0_vertex: VertexId, p3_vertex: VertexId, layer: Layer): StrokeId {
  const stroke_id = add_stroke(tablet_document, p0_vertex, p3_vertex, v3(0, 0, 0), v3(0, 0, 0), layer);
  stroke_by_id(tablet_document, stroke_id).has_one_handle = true;
  return stroke_id;
}

// Delete one stroke. Surfaces built on it are deleted with it; vertices no
// longer referenced by any stroke or pin are garbage-collected (so they stop
// acting as invisible snap targets). Ids of everything else are untouched.
export function delete_stroke(tablet_document: TabletDocument, stroke_id: StrokeId): void {
  // Pins hosted on the deleted stroke go with it — the rider vertex freezes at
  // its last position as a free vertex (Q9), kept only while something still
  // references it (the vertex GC below treats surviving pins as references). It keeps
  // the width and fade it read from the stroke, read while the stroke is still there.
  for (const pin of pins_on_stroke(tablet_document, stroke_id)) freeze_pinned_vertex_junction_values(tablet_document, pin.vertex);
  forget_closes_onto_stroke(tablet_document, stroke_id);
  tablet_document.strokes = tablet_document.strokes.filter((stroke) => stroke.id !== stroke_id);
  tablet_document.vertex_pins = tablet_document.vertex_pins.filter((pin) => pin.host_stroke !== stroke_id);
  tablet_document.patches = tablet_document.patches.filter((patch) => !patch.strokes.includes(stroke_id));
  drop_surface_pins_of_missing_patches(tablet_document);
  // A knot with one stroke isn't a knot (Q7).
  tablet_document.smooth_knots = tablet_document.smooth_knots
    .filter((knot) => knot.stroke_a !== stroke_id && knot.stroke_b !== stroke_id);
  garbage_collect_vertices(tablet_document);
}

// How far the stroke's four control points are from the rest shape in the moved one, cut at t
// as split_stroke cuts the curve itself, so both halves go on moving as the whole did. Null
// when the stroke does not move, or is between two bones (its numbers are then in more than
// one space).
function split_stroke_moved_shape(
  stroke: Stroke, tablet_document: TabletDocument, t: number,
): { knot_offset: V3; first_half: StrokeHandleOffsets; second_half: StrokeHandleOffsets } | null {
  const p0_offset = vertex_by_id(tablet_document, stroke.p0_vertex).moved_shape_offset;
  const p3_offset = vertex_by_id(tablet_document, stroke.p3_vertex).moved_shape_offset;
  const handle_offsets = stroke.moved_shape_handle_offsets;
  if (p0_offset === undefined && p3_offset === undefined && handle_offsets === undefined) return null;
  if (stroke_handle_bone_id(stroke, tablet_document) === null) return null;
  const no_move = v3(0, 0, 0);
  const p0 = p0_offset ?? no_move, p3 = p3_offset ?? no_move;
  const p1 = v3_add(v3_lerp(p0, p3, 1 / 3), handle_offsets?.d0 ?? no_move);
  const p2 = v3_add(v3_lerp(p0, p3, 2 / 3), handle_offsets?.d3 ?? no_move);
  const p01 = v3_lerp(p0, p1, t), p12 = v3_lerp(p1, p2, t), p23 = v3_lerp(p2, p3, t);
  const p012 = v3_lerp(p01, p12, t), p123 = v3_lerp(p12, p23, t);
  const knot = v3_lerp(p012, p123, t);
  return {
    knot_offset: knot,
    first_half: { d0: v3_sub(p01, v3_lerp(p0, knot, 1 / 3)), d3: v3_sub(p012, v3_lerp(p0, knot, 2 / 3)) },
    second_half: { d0: v3_sub(p123, v3_lerp(knot, p3, 1 / 3)), d3: v3_sub(p23, v3_lerp(knot, p3, 2 / 3)) },
  };
}

// A cut this close to an end would leave a near-zero-length half.
const SPLIT_MIN_T_FROM_ENDS = 0.02;

// Split a stroke at t into two strokes meeting at a plain junction (the
// "knot" below; no smooth knot is made, so each half's handle there is free).
// Exact: de Casteljau subdivision reproduces the original curve. The original
// stroke keeps the [0, t] half; patches bounded by it gain the other half;
// the new stroke takes [t, 1]. Pins on the original re-parameterize to
// whichever half they land on, and a smooth knot at an end goes with the half that
// ends there. The knot is a new vertex, unless the cut is
// at a vertex pinned to this stroke: then that vertex becomes the knot (its
// pin dropped — it's now a real junction), so a chain merged there stays
// merged. Returns the knot vertex, or null for a cut too close to an end.
// The width and fade values are cut at `cut_length_fraction`, how far along
// the drawn line the cut is (they are read by length fraction, not by t).
export function split_stroke(
  tablet_document: TabletDocument, stroke_id: StrokeId, t: number, pinned_vertex: VertexId | null, cut_length_fraction: number,
): VertexId | null {
  if (t < SPLIT_MIN_T_FROM_ENDS || t > 1 - SPLIT_MIN_T_FROM_ENDS) return null;
  const stroke = stroke_by_id(tablet_document, stroke_id);
  // Neither half is the shape the field was set for; dropped before the curve is read, so
  // the cut is made on the stroke as stored, never on a blinked shape.
  forget_closes_onto_stroke(tablet_document, stroke_id);
  // Read before anything changes: a pinned knot reads its value from this very stroke.
  const width_halves = split_stroke_widths(stroke_width_profile(tablet_document, stroke), cut_length_fraction);
  const fade_halves = split_stroke_widths(stroke_fade_profile(tablet_document, stroke), cut_length_fraction);
  const { p0, p1, p2, p3 } = stroke_control_points(stroke, tablet_document);
  const p01 = v3_lerp(p0, p1, t), p12 = v3_lerp(p1, p2, t), p23 = v3_lerp(p2, p3, t);
  const p012 = v3_lerp(p01, p12, t), p123 = v3_lerp(p12, p23, t);
  const knot_position = v3_lerp(p012, p123, t);
  let knot_vertex: VertexId;
  if (pinned_vertex === null) {
    // The knot joins the stroke's starting vertex's bone.
    knot_vertex = add_vertex(tablet_document, knot_position, vertex_by_id(tablet_document, stroke.p0_vertex).bone_id);
  } else {
    knot_vertex = pinned_vertex;
    // Already on the curve (a pin rides bezier_point(host, t)); the caller
    // passed that pin's t, so this is a no-op up to rounding.
    set_vertex_world_position(tablet_document, knot_vertex, knot_position);
    tablet_document.vertex_pins = tablet_document.vertex_pins.filter((pin) => pin.vertex !== pinned_vertex);
  }
  const far_vertex = stroke.p3_vertex;
  const moved_shape_halves = split_stroke_moved_shape(stroke, tablet_document, t);
  // The halves' offsets are world-space; each is stored once its ends are set (a pinned
  // knot may be on another bone than the stroke's ends).
  const first_half = stroke_handles_from_control_points(p0, p01, p012, knot_position);
  stroke.p3_vertex = knot_vertex;
  set_stroke_world_handle_offsets(stroke, tablet_document, first_half);
  const second_half = stroke_handles_from_control_points(knot_position, p123, p23, p3);
  const second_stroke = add_stroke(tablet_document, knot_vertex, far_vertex, second_half.d0, second_half.d3, stroke.layer);
  set_stroke_world_handle_offsets(stroke_by_id(tablet_document, second_stroke), tablet_document, second_half);
  if (stroke.has_one_handle === true) {
    // Both halves of a one-handle stroke are one-handle strokes; the average only
    // removes the rounding of the cut.
    const second = stroke_by_id(tablet_document, second_stroke);
    second.has_one_handle = true;
    average_stroke_handle_offsets(stroke);
    average_stroke_handle_offsets(second);
  }
  for (const pin of tablet_document.vertex_pins) {
    if (pin.host_stroke !== stroke_id) continue;
    if (pin.t <= t) {
      pin.t = pin.t / t;
    } else {
      set_pin_host(tablet_document, pin, second_stroke);
      pin.t = (pin.t - t) / (1 - t);
    }
  }
  // Both halves of a midline stroke stay in the plane (Q75); the knot is on it
  // through them, so the vertex needs no flag of its own.
  if (stroke.midline === true) stroke_by_id(tablet_document, second_stroke).midline = true;
  if (stroke.on_surface === true) stroke_by_id(tablet_document, second_stroke).on_surface = true;
  // The knot is a junction of the two halves only: it gets the width and fade the
  // stroke had at the cut, and each half the middle offsets that make its profile the
  // matching half of the stroke's. A pinned knot's pin is gone by now: it stores them too.
  const second = stroke_by_id(tablet_document, second_stroke);
  const knot = vertex_by_id(tablet_document, knot_vertex);
  if (moved_shape_halves !== null) {
    knot.moved_shape_offset = moved_shape_halves.knot_offset;
    stroke.moved_shape_handle_offsets = moved_shape_halves.first_half;
    second.moved_shape_handle_offsets = moved_shape_halves.second_half;
  }
  store_vertex_junction_value(knot, "width", width_halves.left[3]);
  store_vertex_junction_value(knot, "fade", fade_halves.left[3]);
  store_stroke_middle_values(tablet_document, stroke, "fade", fade_halves.left[1], fade_halves.left[2]);
  store_stroke_middle_values(tablet_document, second, "fade", fade_halves.right[1], fade_halves.right[2]);
  if (stroke.is_inhibited === true) {
    // NOTE: an inhibited stroke's halves are inhibited too, so their middle numbers are 0
    // and not the halves of its profile (whose middles are not 0): the outline blend near
    // the cut changes a little. The ends and the knot are exact.
    second.is_inhibited = true;
  } else {
    store_stroke_middle_values(tablet_document, stroke, "width", width_halves.left[1], width_halves.left[2]);
    store_stroke_middle_values(tablet_document, second, "width", width_halves.right[1], width_halves.right[2]);
  }
  if (stroke.is_hidden === true) stroke_by_id(tablet_document, second_stroke).is_hidden = true;
  if (stroke.is_one_sided === true) stroke_by_id(tablet_document, second_stroke).is_one_sided = true;
  if (stroke.converted_from_reference_bone !== undefined) stroke_by_id(tablet_document, second_stroke).converted_from_reference_bone = stroke.converted_from_reference_bone;
  if (stroke.is_set_to_no_bone === true) stroke_by_id(tablet_document, second_stroke).is_set_to_no_bone = true;
  if (stroke.drawn_whole_facing_within_turns !== undefined) stroke_by_id(tablet_document, second_stroke).drawn_whole_facing_within_turns = stroke.drawn_whole_facing_within_turns;
  if (stroke.line_color !== undefined) stroke_by_id(tablet_document, second_stroke).line_color = { ...stroke.line_color };
  // A patch bounded by the split stroke is now bounded by both halves.
  for (const patch of tablet_document.patches) {
    if (patch.strokes.includes(stroke_id)) patch.strokes.push(second_stroke);
  }
  // The stroke's smooth knots at its far end are the new half's now: the original no longer
  // ends there. On a closed stroke the original still does, with the p0 end such a knot aims.
  if (far_vertex !== stroke.p0_vertex) {
    for (const smooth_knot of tablet_document.smooth_knots) {
      if (smooth_knot.vertex !== far_vertex) continue;
      if (smooth_knot.stroke_a === stroke_id) smooth_knot.stroke_a = second_stroke;
      if (smooth_knot.stroke_b === stroke_id) smooth_knot.stroke_b = second_stroke;
    }
  }
  return knot_vertex;
}

// The offset key of the handle next to `vertex_id` on a stroke ending there.
export function handle_key_at_vertex(stroke: Stroke, vertex_id: VertexId): "d0" | "d3" {
  return stroke.p0_vertex === vertex_id ? "d0" : "d3";
}

// World position of the handle next to `vertex_id`.
function handle_point_at_vertex(stroke: Stroke, tablet_document: TabletDocument, vertex_id: VertexId): V3 {
  const points = stroke_control_points(stroke, tablet_document);
  return handle_key_at_vertex(stroke, vertex_id) === "d0" ? points.p1 : points.p2;
}

// Place the handle next to `vertex_id` at a world point, keeping the stroke's
// other handle coplanar with the chord (swung into the new plane).
function set_handle_point_at_vertex(stroke: Stroke, tablet_document: TabletDocument, vertex_id: VertexId, handle_point: V3): void {
  const p0 = vertex_position(tablet_document, stroke.p0_vertex);
  const p3 = vertex_position(tablet_document, stroke.p3_vertex);
  const key = handle_key_at_vertex(stroke, vertex_id);
  const third_point = key === "d0"
    ? v3_scale(v3_add(v3_scale(p0, 2), p3), 1 / 3)
    : v3_scale(v3_add(p0, v3_scale(p3, 2)), 1 / 3);
  // In world space, like the points; stored back in the stroke's handle space at the end.
  const world_offsets = { ...stroke_world_handle_offsets(stroke, tablet_document) };
  world_offsets[key] = v3_sub(handle_point, third_point);
  const other_key = key === "d0" ? "d3" : "d0";
  if (stroke.has_one_handle === true) {
    // The one handle moved: the offset at the other end is the same offset.
    world_offsets[other_key] = { ...world_offsets[key] };
  } else {
    world_offsets[other_key] = swing_offset_into_plane(chord_direction(p0, p3), world_offsets[key], world_offsets[other_key]);
  }
  set_stroke_world_handle_offsets(stroke, tablet_document, world_offsets);
}

// The single handle of a one-handle stroke, in world space: the point both end
// tangents aim at (the control point of the parabola). The stored cubic has
// p1 = p0 + 2/3 (handle - p0) and p2 = p3 + 2/3 (handle - p3), which in offset form
// is d0 = d3 = 2/3 (handle - chord midpoint).
export function stroke_single_handle_point(stroke: Stroke, tablet_document: TabletDocument): V3 {
  return stroke_single_handle_point_of_side(stroke, tablet_document, false);
}

// The single handle one side is drawn from, before any mirroring (as
// stroke_control_points_of_side): the mirrored side turns its bones the other way.
export function stroke_single_handle_point_of_side(stroke: Stroke, tablet_document: TabletDocument, is_mirrored_side: boolean): V3 {
  const ends_and_offsets = stroke_world_ends_and_offsets(stroke, tablet_document, bone_turns_of_side(tablet_document, is_mirrored_side));
  return v3_add(v3_lerp(ends_and_offsets.p0, ends_and_offsets.p3, 0.5), v3_scale(ends_and_offsets.d0, 1.5));
}

// Place the single handle of a one-handle stroke at a world point.
export function set_stroke_single_handle_point(stroke: Stroke, tablet_document: TabletDocument, handle_point: V3): void {
  const p0 = vertex_position(tablet_document, stroke.p0_vertex);
  const p3 = vertex_position(tablet_document, stroke.p3_vertex);
  const offset = v3_scale(v3_sub(handle_point, v3_lerp(p0, p3, 0.5)), 2 / 3);
  set_stroke_world_handle_offsets(stroke, tablet_document, { d0: offset, d3: { ...offset } });
}

// Both handle offsets become their average: the one-handle stroke nearest a
// two-handle one (its single handle lands halfway between the two points the end
// tangents aim at).
export function average_stroke_handle_offsets(stroke: Stroke): void {
  const offset = v3_scale(v3_add(stroke.d0, stroke.d3), 0.5);
  stroke.d0 = offset;
  stroke.d3 = { ...offset };
}

// Switch strokes between one handle and two (the "1 handle" button). Turning it on
// reshapes the stroke (average_stroke_handle_offsets) and its smooth neighbours
// follow; turning it off changes no shape, the two handles are just free again.
export function set_strokes_have_one_handle(tablet_document: TabletDocument, stroke_ids: StrokeId[], has_one_handle: boolean): void {
  for (const stroke_id of stroke_ids) {
    const stroke = stroke_by_id(tablet_document, stroke_id);
    if (!has_one_handle) {
      delete stroke.has_one_handle;
      continue;
    }
    stroke.has_one_handle = true;
    average_stroke_handle_offsets(stroke);
    enforce_smooth_knots_of_stroke(tablet_document, stroke_id);
  }
}

// Mark or unmark strokes as always drawn (the "always" button): the full limit
// (ALWAYS_DRAWN_FACING_WITHIN_TURNS), or no limit at all.
export function set_strokes_always_drawn(tablet_document: TabletDocument, stroke_ids: StrokeId[], is_always_drawn: boolean): void {
  for (const stroke_id of stroke_ids) {
    const stroke = stroke_by_id(tablet_document, stroke_id);
    if (is_always_drawn) {
      stroke.drawn_whole_facing_within_turns = ALWAYS_DRAWN_FACING_WITHIN_TURNS;
    } else {
      delete stroke.drawn_whole_facing_within_turns;
    }
  }
}

// Set the picture view's limit of one stroke (Stroke.drawn_whole_facing_within_turns), kept
// within 0 to 0.25 turn. 0 removes the field: absent and 0 both mean never whole.
export function set_stroke_drawn_whole_facing_within_turns(tablet_document: TabletDocument, stroke_id: StrokeId, turns: number): void {
  const stroke = stroke_by_id(tablet_document, stroke_id);
  const clamped_turns = Math.min(Math.max(turns, 0), ALWAYS_DRAWN_FACING_WITHIN_TURNS);
  if (clamped_turns > 0) {
    stroke.drawn_whole_facing_within_turns = clamped_turns;
  } else {
    delete stroke.drawn_whole_facing_within_turns;
  }
}

// Make two strokes that share an endpoint vertex smooth there: a knot record
// with `stroke_a` leading, and stroke_b's tangent re-aimed once to match. Their width and
// fade at the knot are the same already: both read the knot vertex's own.
// Returns the knot vertex, or null if they share no endpoint (a stroke's own
// two ends never count) or are already smooth at it.
export function smooth_strokes(tablet_document: TabletDocument, stroke_a: StrokeId, stroke_b: StrokeId): VertexId | null {
  if (stroke_a === stroke_b) return null;
  const shared = shared_vertex_of_strokes(tablet_document, stroke_a, stroke_b);
  if (shared === null) return null;
  if (smooth_knot_between_strokes(tablet_document, stroke_a, stroke_b) !== null) return null;
  const knot: SmoothKnot = { vertex: shared, stroke_a, stroke_b };
  tablet_document.smooth_knots.push(knot);
  enforce_smooth_knot(tablet_document, knot, stroke_a);
  return shared;
}

// Drop the smooth knot joining two strokes; their handles stay where they are
// (the tangents just stop being locked). Returns whether there was one.
export function unsmooth_strokes(tablet_document: TabletDocument, stroke_a: StrokeId, stroke_b: StrokeId): boolean {
  const knot = smooth_knot_between_strokes(tablet_document, stroke_a, stroke_b);
  if (knot === null) return false;
  tablet_document.smooth_knots = tablet_document.smooth_knots.filter((other) => other !== knot);
  return true;
}

// The knot locking these two strokes' tangents, or null.
export function smooth_knot_between_strokes(tablet_document: TabletDocument, stroke_a: StrokeId, stroke_b: StrokeId): SmoothKnot | null {
  return tablet_document.smooth_knots.find(
    (knot) => (knot.stroke_a === stroke_a && knot.stroke_b === stroke_b) || (knot.stroke_a === stroke_b && knot.stroke_b === stroke_a),
  ) ?? null;
}

// The endpoint two strokes have in common, or null (a stroke's own two ends never count).
function shared_vertex_of_strokes(tablet_document: TabletDocument, stroke_a: StrokeId, stroke_b: StrokeId): VertexId | null {
  const a = stroke_by_id(tablet_document, stroke_a);
  const b = stroke_by_id(tablet_document, stroke_b);
  return [a.p0_vertex, a.p3_vertex].find((vertex) => vertex === b.p0_vertex || vertex === b.p3_vertex) ?? null;
}

// Re-aim the follower's handle at the knot opposite the leader's. The
// follower's handle length is kept, whatever the leader's length does.
// The knot itself is a stateless rule (the two handles are opposite), but which
// stroke leads depends on the edit: the stroke the user edited leads. So every
// edit leaves its knots smooth before it returns; no later pass can repair them
// right, because by then the edit is gone and it would have to fall back to
// stroke_a. A later pass only repairs knots broken by something other than the
// user's edit (a pin whose host moved), where stroke_a leading is right
// (plan-smooth-knot-wrong-handle.md Q6).
// A one-handle follower has the same handle at its other end, so its tangent there
// turned too: it leads the knots at that end, and so on down a chain of one-handle
// strokes. `strokes_already_leading` stops a closed ring of them, which cannot be
// smooth at every knot; callers leave it out.
export function enforce_smooth_knot(
  tablet_document: TabletDocument, knot: SmoothKnot, leader_stroke: StrokeId,
  strokes_already_leading: Set<StrokeId> = new Set<StrokeId>(),
): void {
  strokes_already_leading.add(leader_stroke);
  const leader = stroke_by_id(tablet_document, leader_stroke);
  const follower = stroke_by_id(tablet_document, leader_stroke === knot.stroke_a ? knot.stroke_b : knot.stroke_a);
  const knot_position = vertex_position(tablet_document, knot.vertex);
  const leader_outward = v3_sub(handle_point_at_vertex(leader, tablet_document, knot.vertex), knot_position);
  if (v3_length(leader_outward) < COLLINEAR_EPSILON) return; // no tangent to follow
  const follower_length = v3_length(v3_sub(handle_point_at_vertex(follower, tablet_document, knot.vertex), knot_position));
  const follower_outward = v3_scale(v3_normalize(leader_outward), -follower_length);
  set_handle_point_at_vertex(follower, tablet_document, knot.vertex, v3_add(knot_position, follower_outward));
  if (follower.has_one_handle !== true || strokes_already_leading.has(follower.id)) return;
  const follower_other_vertex = follower.p0_vertex === knot.vertex ? follower.p3_vertex : follower.p0_vertex;
  for (const other_knot of smooth_knots_at_vertex(tablet_document, follower_other_vertex)) {
    if (other_knot.stroke_a !== follower.id && other_knot.stroke_b !== follower.id) continue;
    enforce_smooth_knot(tablet_document, other_knot, follower.id, strokes_already_leading);
  }
}

// Re-aim every knot the stroke takes part in, with the stroke as leader —
// after a reshape of that stroke alone (tilt, swing, handle drag).
export function enforce_smooth_knots_of_stroke(tablet_document: TabletDocument, stroke_id: StrokeId): void {
  for (const knot of tablet_document.smooth_knots) {
    if (knot.stroke_a === stroke_id || knot.stroke_b === stroke_id) enforce_smooth_knot(tablet_document, knot, stroke_id);
  }
}

// Make each stroke the straight segment between its endpoints (both handles back on
// the chord's thirds). A smooth knot between two of the straightened strokes is
// dropped, since two straight lines cannot both keep it; a knot with any other
// stroke stays and that stroke is re-aimed to follow.
export function straighten_strokes(tablet_document: TabletDocument, stroke_ids: StrokeId[]): void {
  for (const stroke_id of stroke_ids) {
    const stroke = stroke_by_id(tablet_document, stroke_id);
    stroke.d0 = v3(0, 0, 0);
    stroke.d3 = v3(0, 0, 0);
  }
  tablet_document.smooth_knots = tablet_document.smooth_knots.filter(
    (knot) => !(stroke_ids.includes(knot.stroke_a) && stroke_ids.includes(knot.stroke_b)),
  );
  for (const stroke_id of stroke_ids) enforce_smooth_knots_of_stroke(tablet_document, stroke_id);
}

// Give each target stroke the source stroke's own part of its width and fade (not
// its color): its middle offsets and whether it is inhibited. The end numbers belong to
// the junctions, shared with other strokes, so they stay. A target that runs the other
// way than the source (its chord points against the source's chord) gets the offsets
// swapped, so the same end of the bulge stays where it was.
export function transfer_stroke_style(tablet_document: TabletDocument, source_stroke_id: StrokeId, target_stroke_ids: StrokeId[]): void {
  const source = stroke_by_id(tablet_document, source_stroke_id);
  const source_chord = v3_sub(vertex_position(tablet_document, source.p3_vertex), vertex_position(tablet_document, source.p0_vertex));
  for (const target_stroke_id of target_stroke_ids) {
    const target = stroke_by_id(tablet_document, target_stroke_id);
    const target_chord = v3_sub(vertex_position(tablet_document, target.p3_vertex), vertex_position(tablet_document, target.p0_vertex));
    const runs_the_same_way = v3_dot(source_chord, target_chord) >= 0;
    const width_offsets = offsets_copy(source.width_middle_offsets, runs_the_same_way);
    if (width_offsets === undefined) delete target.width_middle_offsets;
    else target.width_middle_offsets = width_offsets;
    const fade_offsets = offsets_copy(source.fade_middle_offsets, runs_the_same_way);
    if (fade_offsets === undefined) delete target.fade_middle_offsets;
    else target.fade_middle_offsets = fade_offsets;
    if (source.is_inhibited === true) target.is_inhibited = true;
    else delete target.is_inhibited;
  }
}

// A copy of middle offsets, swapped for a stroke running the other way.
function offsets_copy(offsets: [number, number] | undefined, runs_the_same_way: boolean): [number, number] | undefined {
  if (offsets === undefined) return undefined;
  if (runs_the_same_way) return [offsets[0], offsets[1]];
  return [offsets[1], offsets[0]];
}

// Drop vertices that no stroke endpoint, no pin and no sphere references. Named vertices (landmarks) stay.
export function garbage_collect_vertices(tablet_document: TabletDocument): void {
  const used_vertices = new Set<VertexId>();
  for (const stroke of tablet_document.strokes) {
    used_vertices.add(stroke.p0_vertex);
    used_vertices.add(stroke.p3_vertex);
  }
  for (const pin of tablet_document.vertex_pins) {
    used_vertices.add(pin.vertex);
  }
  for (const pin of tablet_document.vertex_surface_pins) {
    used_vertices.add(pin.vertex);
  }
  for (const sphere of tablet_document.spheres) {
    used_vertices.add(sphere.center_vertex);
  }
  tablet_document.vertices = tablet_document.vertices.filter((vertex) => used_vertices.has(vertex.id) || vertex.name !== undefined);
}

// A vertex is on the midline if flagged itself or if a midline stroke ends on
// it (Q75: the stroke flag never writes the vertex flag, so deleting a stroke
// needs no cleanup).
export function vertex_is_on_midline(tablet_document: TabletDocument, vertex_id: VertexId): boolean {
  if (vertex_by_id(tablet_document, vertex_id).midline === true) return true;
  return tablet_document.strokes.some(
    (stroke) => stroke.midline === true && (stroke.p0_vertex === vertex_id || stroke.p3_vertex === vertex_id),
  );
}

// Midline constraint (plan-sketchpad-midline.md Q70): one pass, run at the edit
// choke point after every pen event and button edit, rather than at each site
// that moves geometry. Every midline vertex is moved to x = 0 (through
// move_vertex, so the strokes ending on it rotate along), then the handles of
// every midline stroke get x = 0 — with the chord already in the plane that
// keeps d0, d3, chord coplanar. x = 0 is the bone's sagittal plane (same as the
// C++ app: midline = x = 0 in bone space).
export function enforce_midline(tablet_document: TabletDocument): void {
  // vertex_is_on_midline for every vertex, with the midline strokes' ends gathered once
  // (asking it per vertex walked every stroke for every vertex, 20 ms a pen event).
  // Moving a vertex changes no stroke's ends or flags, so the set holds for the loop.
  const vertices_on_midline_strokes = new Set<VertexId>();
  for (const stroke of tablet_document.strokes) {
    if (stroke.midline !== true) continue;
    vertices_on_midline_strokes.add(stroke.p0_vertex);
    vertices_on_midline_strokes.add(stroke.p3_vertex);
  }
  for (const vertex of tablet_document.vertices) {
    if (vertex.position.x === 0) continue;
    const is_on_midline = vertex_by_id(tablet_document, vertex.id).midline === true || vertices_on_midline_strokes.has(vertex.id);
    if (!is_on_midline) continue;
    const bone_to_world = world_from_bone(tablet_document, vertex.bone_id);
    move_vertex(tablet_document, vertex.id, mat4_transform_point(bone_to_world, v3(0, vertex.position.y, vertex.position.z)));
  }
  for (const stroke of tablet_document.strokes) {
    if (stroke.midline !== true) continue;
    stroke.d0 = v3(0, stroke.d0.y, stroke.d0.z);
    stroke.d3 = v3(0, stroke.d3.y, stroke.d3.z);
  }
}

// A new stroke drawn on the mirrored side of a document mirrored across the midline
// (negative x) is stored as its mirror image, on the stored side: x of both end
// vertices and of both handles is negated (world x = 0 is the mirror plane, the same
// plane draw time mirrors across). An end on the plane stays where it is. Call only for
// a stroke whose two end vertices are new, so no other geometry moves.
export function reflect_new_stroke_onto_stored_side(tablet_document: TabletDocument, stroke_id: StrokeId): void {
  const stroke = stroke_by_id(tablet_document, stroke_id);
  const world_offsets = stroke_world_handle_offsets(stroke, tablet_document);
  for (const vertex_id of [stroke.p0_vertex, stroke.p3_vertex]) {
    const position = vertex_position(tablet_document, vertex_id);
    set_vertex_world_position(tablet_document, vertex_id, v3(-position.x, position.y, position.z));
  }
  set_stroke_world_handle_offsets(stroke, tablet_document, {
    d0: v3(-world_offsets.d0.x, world_offsets.d0.y, world_offsets.d0.z),
    d3: v3(-world_offsets.d3.x, world_offsets.d3.y, world_offsets.d3.z),
  });
}

// Nearest point of a stroke's curve to a world point: coarse t sweep, then a
// local ternary refinement around the best sample.
const CURVE_DISTANCE_SAMPLES = 128;
export function nearest_point_on_stroke_world(
  stroke: Stroke, tablet_document: TabletDocument, point: V3,
): { t: number; distance: number } {
  const points = stroke_control_points(stroke, tablet_document);
  const distance_at = (t: number) => v3_length(v3_sub(bezier_point(points, t), point));
  let best_t = 0;
  let best_distance = Infinity;
  for (let i = 0; i <= CURVE_DISTANCE_SAMPLES; i++) {
    const t = i / CURVE_DISTANCE_SAMPLES;
    const distance = distance_at(t);
    if (distance < best_distance) {
      best_distance = distance;
      best_t = t;
    }
  }
  let low = Math.max(0, best_t - 1 / CURVE_DISTANCE_SAMPLES);
  let high = Math.min(1, best_t + 1 / CURVE_DISTANCE_SAMPLES);
  for (let i = 0; i < 20; i++) {
    const t1 = low + (high - low) / 3;
    const t2 = high - (high - low) / 3;
    if (distance_at(t1) < distance_at(t2)) high = t2; else low = t1;
  }
  const t = (low + high) / 2;
  return { t, distance: distance_at(t) };
}

// Whether the `detach end` button applies: exactly one end of the stroke is on
// the vertex, and another stroke ends there too (a shared vertex to detach from).
export function stroke_end_can_detach_from_shared_vertex(tablet_document: TabletDocument, stroke_id: StrokeId, vertex_id: VertexId): boolean {
  const stroke = stroke_by_id(tablet_document, stroke_id);
  if ((stroke.p0_vertex === vertex_id) === (stroke.p3_vertex === vertex_id)) return false;
  return tablet_document.strokes.some(
    (other) => other.id !== stroke_id && (other.p0_vertex === vertex_id || other.p3_vertex === vertex_id),
  );
}

// Undo a point merge for one stroke: its end on `vertex_id` moves to a new vertex at
// the same place, so the stroke no longer follows the other strokes ending
// there. The old vertex keeps its name, pin and midline flag. Smooth knots of
// the stroke at that vertex are dropped (the strokes no longer meet). Returns
// the new vertex. Call only when stroke_end_can_detach_from_shared_vertex.
export function detach_stroke_end_from_shared_vertex(tablet_document: TabletDocument, stroke_id: StrokeId, vertex_id: VertexId): VertexId {
  const stroke = stroke_by_id(tablet_document, stroke_id);
  const detached_vertex = add_vertex(
    tablet_document, vertex_position(tablet_document, vertex_id), vertex_by_id(tablet_document, vertex_id).bone_id,
  );
  // The new end has the width and fade the junction had, so the stroke looks the same.
  const detached = vertex_by_id(tablet_document, detached_vertex);
  store_vertex_junction_value(detached, "width", vertex_junction_value(tablet_document, vertex_id, "width"));
  store_vertex_junction_value(detached, "fade", vertex_junction_value(tablet_document, vertex_id, "fade"));
  if (stroke.p0_vertex === vertex_id) stroke.p0_vertex = detached_vertex;
  else stroke.p3_vertex = detached_vertex;
  tablet_document.smooth_knots = tablet_document.smooth_knots.filter(
    (knot) => !(knot.vertex === vertex_id && (knot.stroke_a === stroke_id || knot.stroke_b === stroke_id)),
  );
  return detached_vertex;
}

// Whether the `pin to line` button may pin this vertex to this stroke
// (plan-sketchpad-pin-vertex-to-selected-line.md Q5, Q7). Refused: the vertex
// ends the stroke, it already rides the stroke, or a midline stroke holds it on
// the midline. A patch locking the vertex's current pin is the caller's check
// (patch.ts pin_is_locked).
export function vertex_can_pin_to_stroke(tablet_document: TabletDocument, vertex_id: VertexId, stroke_id: StrokeId): boolean {
  const host = stroke_by_id(tablet_document, stroke_id);
  if (host.p0_vertex === vertex_id || host.p3_vertex === vertex_id) return false;
  if (pin_by_vertex(tablet_document, vertex_id)?.host_stroke === stroke_id) return false;
  return !vertex_ends_midline_stroke(tablet_document, vertex_id);
}

// Whether a midline stroke ends on the vertex and so holds it on the midline: such a
// vertex can be pinned to nothing.
export function vertex_ends_midline_stroke(tablet_document: TabletDocument, vertex_id: VertexId): boolean {
  return tablet_document.strokes.some(
    (stroke) => stroke.midline === true && (stroke.p0_vertex === vertex_id || stroke.p3_vertex === vertex_id),
  );
}

// Pin a vertex to the nearest point (in world space, at any distance) of a
// stroke. The vertex jumps there through move_vertex, so the strokes ending on
// it follow. Replaces the vertex's current pin and drops its own midline flag
// (the pin, being newer, wins the position, Q71). Call only when
// vertex_can_pin_to_stroke.
export function pin_vertex_to_stroke(tablet_document: TabletDocument, vertex_id: VertexId, stroke_id: StrokeId): void {
  unpin_vertices(tablet_document, [vertex_id]);
  delete vertex_by_id(tablet_document, vertex_id).midline;
  const host = stroke_by_id(tablet_document, stroke_id);
  const nearest = nearest_point_on_stroke_world(host, tablet_document, vertex_position(tablet_document, vertex_id));
  move_vertex(tablet_document, vertex_id, bezier_point(stroke_control_points(host, tablet_document), nearest.t));
  // From now on its width and fade are its host's (vertex_junction_value).
  clear_vertex_junction_values(vertex_by_id(tablet_document, vertex_id));
  tablet_document.vertex_pins.push({ vertex: vertex_id, host_stroke: stroke_id, t: nearest.t });
}

// Move one vertex, rotating the offsets of every stroke ending on it by the
// minimal rotation taking the stroke's old chord direction to its new one
// (plan Q4): the in-plane shape rides the chord, and d0/d3 stay coplanar with
// it. The single choke point for vertex moves — drags, merge snaps, pin slides.
export function move_vertex(tablet_document: TabletDocument, vertex_id: VertexId, new_position: V3): void {
  const old_position = vertex_position(tablet_document, vertex_id);
  for (const stroke of tablet_document.strokes) {
    if (stroke.p0_vertex !== vertex_id && stroke.p3_vertex !== vertex_id) continue;
    turn_stroke_offsets_with_moved_end(tablet_document, stroke, vertex_id, old_position, new_position);
  }
  set_vertex_world_position(tablet_document, vertex_id, new_position);
  // The chord rotations above changed the tangents at both ends of every
  // attached stroke: re-aim the knots there, stroke_a leading (Q3).
  const touched_vertices = new Set<VertexId>([vertex_id]);
  for (const stroke of tablet_document.strokes) {
    if (stroke.p0_vertex === vertex_id) touched_vertices.add(stroke.p3_vertex);
    if (stroke.p3_vertex === vertex_id) touched_vertices.add(stroke.p0_vertex);
  }
  for (const knot of tablet_document.smooth_knots) {
    if (touched_vertices.has(knot.vertex)) enforce_smooth_knot(tablet_document, knot, knot.stroke_a);
  }
}

// Turn the offsets of a stroke whose end `moved_vertex` goes from `old_position` to
// `new_position` (its other end staying) by the minimal rotation taking the old chord
// direction to the new one (move_vertex). Call before the vertex is moved.
function turn_stroke_offsets_with_moved_end(
  tablet_document: TabletDocument, stroke: Stroke, moved_vertex: VertexId, old_position: V3, new_position: V3,
): void {
  const other_vertex = stroke.p0_vertex === moved_vertex ? stroke.p3_vertex : stroke.p0_vertex;
  const other = vertex_position(tablet_document, other_vertex);
  // Chord orientation is irrelevant: the minimal rotation a -> b equals -a -> -b.
  const old_chord = v3_sub(old_position, other);
  const new_chord = v3_sub(new_position, other);
  if (v3_length(old_chord) < COLLINEAR_EPSILON || v3_length(new_chord) < COLLINEAR_EPSILON) return;
  const from = v3_normalize(old_chord);
  const to = v3_normalize(new_chord);
  const flip_axis = fallback_perpendicular(from);
  // The chords are world-space, so the offsets are turned in world space too.
  const world_offsets = stroke_world_handle_offsets(stroke, tablet_document);
  set_stroke_world_handle_offsets(stroke, tablet_document, {
    d0: v3_rotate_between_directions(world_offsets.d0, from, to, flip_axis),
    d3: v3_rotate_between_directions(world_offsets.d3, from, to, flip_axis),
  });
}

// Move the vertices together by one world step (a drag of whole lines). A stroke with
// both ends among them is translated: its offsets are kept, so its shape is exactly the
// same. A stroke with one end among them turns its offsets with its chord, as in
// move_vertex. Then the smooth knots at the touched vertices are re-aimed, a translated
// stroke leading (so it keeps its shape and its neighbour follows), else stroke_a.
// Moving the vertices one by one with move_vertex would turn a translated stroke at the
// first end and back at the second, re-aiming its knots in between, which bends it.
export function translate_vertices(tablet_document: TabletDocument, vertex_ids: readonly VertexId[], world_step: V3): void {
  const moved_vertices = new Set<VertexId>(vertex_ids);
  const translated_strokes = new Set<StrokeId>();
  const touched_vertices = new Set<VertexId>();
  for (const stroke of tablet_document.strokes) {
    const start_moves = moved_vertices.has(stroke.p0_vertex);
    const end_moves = moved_vertices.has(stroke.p3_vertex);
    if (start_moves && end_moves) translated_strokes.add(stroke.id);
    if (start_moves || end_moves) {
      touched_vertices.add(stroke.p0_vertex);
      touched_vertices.add(stroke.p3_vertex);
    }
  }
  // Every turn reads the old positions: the other end of a turned stroke does not move.
  for (const stroke of tablet_document.strokes) {
    if (translated_strokes.has(stroke.id)) continue;
    for (const end_vertex of [stroke.p0_vertex, stroke.p3_vertex]) {
      if (!moved_vertices.has(end_vertex)) continue;
      const old_position = vertex_position(tablet_document, end_vertex);
      turn_stroke_offsets_with_moved_end(tablet_document, stroke, end_vertex, old_position, v3_add(old_position, world_step));
    }
  }
  for (const vertex_id of moved_vertices) {
    set_vertex_world_position(tablet_document, vertex_id, v3_add(vertex_position(tablet_document, vertex_id), world_step));
  }
  for (const knot of tablet_document.smooth_knots) {
    if (!touched_vertices.has(knot.vertex)) continue;
    let leader_stroke = knot.stroke_a;
    if (translated_strokes.has(knot.stroke_b) && !translated_strokes.has(knot.stroke_a)) leader_stroke = knot.stroke_b;
    enforce_smooth_knot(tablet_document, knot, leader_stroke);
  }
}

// Keep a line's shape when its end is dragged
// (~/notes/tasks/autodraw_keep_line_shape/plan-keep-line-shape.md, "continue"): a line whose
// end moves grows by more of its own curve, or is trimmed, then is turned onto the pen.
// Every step of a drag is measured on the start line (the line as it was at pen-down), never
// on the frame before, so dragging out and back gives the start line again exactly.

// A line as it was at pen-down of an end drag, in world space, read from the end that stays:
// `curve.p0` is the end that stays, `curve.p3` the dragged end. `pins`: the points pinned on
// the line, each with its t measured from the end that stays (1 - t when the dragged end is
// the stroke's p0).
export type StartLine = {
  stroke_id: StrokeId;
  dragged_end: "p0" | "p3";
  staying_vertex: VertexId;
  curve: StrokeControlPoints;
  pins: { vertex: VertexId; t_from_staying_end: number }[];
};

// The start lines of every stroke ending on `vertex_id`, read as stored (the blink left out:
// the drag writes the stored numbers). Call at pen-down of the drag.
// TOUR keep-line-shape/start-lines
// The start lines are the memory of the drag. Every later frame cuts its piece out of them,
// never out of the frame before, so a pen that comes back to where it started gives back the
// line it started with, exactly, and nothing drifts over many frames.
//
// Each curve is turned round so its p0 is the end that stays: from here on there is one case,
// "the dragged end is p3", and only the write-back looks at which end of the stroke it was.
// The pins are read here too, with their t from the end that stays, because the drag moves
// them and must know where they were at pen-down.
export function start_lines_at_vertex(tablet_document: TabletDocument, vertex_id: VertexId): StartLine[] {
  const start_lines: StartLine[] = [];
  for (const stroke of tablet_document.strokes) {
    if (stroke.p0_vertex !== vertex_id && stroke.p3_vertex !== vertex_id) continue;
    const dragged_end = stroke.p3_vertex === vertex_id ? "p3" : "p0";
    const { p0, p3, d0, d3 } = stored_stroke_world_ends_and_offsets(stroke, tablet_document, bone_turns_of_side(tablet_document, false));
    const p1 = v3_add(v3_scale(v3_add(v3_scale(p0, 2), p3), 1 / 3), d0);
    const p2 = v3_add(v3_scale(v3_add(p0, v3_scale(p3, 2)), 1 / 3), d3);
    const curve = dragged_end === "p3" ? { p0, p1, p2, p3 } : { p0: p3, p1: p2, p2: p1, p3: p0 };
    const pins = pins_on_stroke(tablet_document, stroke.id).map((pin) => ({
      vertex: pin.vertex, t_from_staying_end: dragged_end === "p3" ? pin.t : 1 - pin.t,
    }));
    start_lines.push({ stroke_id: stroke.id, dragged_end, staying_vertex: dragged_end === "p3" ? stroke.p0_vertex : stroke.p3_vertex, curve, pins });
  }
  return start_lines;
}

// Move one vertex to `new_position`, each stroke ending on it continued from its start line
// (start_lines_at_vertex, taken at pen-down of the same drag):
// - T is where the start curve, continued past the dragged end, is as far from the end that
//   stays as the pen is (continue_parameter). T above 1 grows the line, below 1 trims it;
// - the piece [0, T] of the curve is turned by the minimal rotation from its chord to the new
//   chord, about the end that stays; where T was held (at the limit, or at the outermost
//   pinned point) it is also scaled to reach the pen (magnify);
// - each point pinned on the stroke is re-placed at its start t / T (from the end that
//   stays), so it keeps its spot on the curve; the pin pass (update_pinned_vertex_positions)
//   moves it there on the next render.
// A start line whose chord has no length is turned as move_vertex turns it.
// Then the smooth knots at the vertex and at the far ends of its strokes are re-aimed, led by
// `leading_stroke` (the dragged line) where it takes part in the knot, else by stroke_a.
// move_vertex is not changed: the pin pass, the midline pass, the buttons and the blink keep
// today's rule.
export function move_vertex_continuing_lines(
  tablet_document: TabletDocument, vertex_id: VertexId, new_position: V3, start_lines: readonly StartLine[], leading_stroke: StrokeId | null,
): void {
  const old_position = vertex_position(tablet_document, vertex_id);
  const continued: StartLine[] = [];
  for (const start_line of start_lines) {
    if (v3_length(v3_sub(start_line.curve.p3, start_line.curve.p0)) < COLLINEAR_EPSILON) {
      // No chord, no curve to continue: today's turn, before the vertex moves.
      turn_stroke_offsets_with_moved_end(tablet_document, stroke_by_id(tablet_document, start_line.stroke_id), vertex_id, old_position, new_position);
    } else {
      continued.push(start_line);
    }
  }
  set_vertex_world_position(tablet_document, vertex_id, new_position);
  for (const start_line of continued) {
    const stroke = stroke_by_id(tablet_document, start_line.stroke_id);
    const staying_position = vertex_position(tablet_document, start_line.staying_vertex);
    const new_chord = v3_sub(new_position, staying_position);
    const pen_distance = v3_length(new_chord);
    // Q7: not trimmed past the outermost pinned point; from there it is magnified.
    // TOUR keep-line-shape/choosing-t
    // The first choice of each frame: how much of the start curve the line is now. T is where
    // the start curve, read from the end that stays and continued past t = 1 if it must, is as
    // far from that end as the pen is. Above 1 the line grows by more of its own curve, below
    // 1 it is trimmed.
    //
    // First the floor for a trim (Q7): the outermost pin, as a t on the start curve. Cutting
    // below it would leave a pinned point off the end of its line.
    const outermost_pin = Math.max(0, ...start_line.pins.map((pin) => pin.t_from_staying_end));
    // TOUR keep-line-shape/choosing-t
    // Then T itself. When T is held at a bound, is_held says so, and the line is magnified
    // instead of cut further.
    const { t: piece_end, is_held } = continue_parameter(start_line.curve, pen_distance, outermost_pin);
    const piece = bezier_piece(start_line.curve, piece_end);
    const piece_chord = v3_sub(piece.p3, piece.p0);
    const piece_chord_length = v3_length(piece_chord);
    // The piece's offsets in the stroke's own direction (p0 -> p3), then turned and scaled.
    // TOUR keep-line-shape/turn-and-magnify
    // The piece is read from the end that stays; the stroke may run the other way. It is
    // turned back to the stroke's own direction, and its handles become offsets d0 and d3
    // from the chord's 1/3 and 2/3 points, the form a stroke stores.
    const stroke_points = start_line.dragged_end === "p3" ? piece : { p0: piece.p3, p1: piece.p2, p2: piece.p1, p3: piece.p0 };
    let d0 = v3_sub(stroke_points.p1, v3_scale(v3_add(v3_scale(stroke_points.p0, 2), stroke_points.p3), 1 / 3));
    let d3 = v3_sub(stroke_points.p2, v3_scale(v3_add(stroke_points.p0, v3_scale(stroke_points.p3, 2)), 1 / 3));
    // TOUR keep-line-shape/turn-and-magnify
    // The piece still points where the start line pointed; the pen is somewhere else. Its
    // offsets are turned by the smallest rotation that takes its chord onto the new chord, so
    // the line does not twist about its own chord. Where T is held the piece's chord is shorter
    // or longer than the pen distance, so the offsets are also scaled by pen / reach(T): this
    // is magnify. Where T is not held the chord already matches the pen, and the scale is 1.
    if (piece_chord_length >= COLLINEAR_EPSILON && pen_distance >= COLLINEAR_EPSILON) {
      const from = v3_scale(piece_chord, 1 / piece_chord_length);
      const to = v3_scale(new_chord, 1 / pen_distance);
      const flip_axis = fallback_perpendicular(from);
      const scale = is_held ? pen_distance / piece_chord_length : 1;
      d0 = v3_scale(v3_rotate_between_directions(d0, from, to, flip_axis), scale);
      d3 = v3_scale(v3_rotate_between_directions(d3, from, to, flip_axis), scale);
    }
    // A piece of a one-handle line is a one-handle line: equal offsets, exactly.
    // TOUR keep-line-shape/turn-and-magnify
    // A one-handle line is a quadratic, and a piece of a quadratic is a quadratic, so its two
    // offsets should come out equal on their own. They are averaged anyway, because rounding
    // would leave them a hair apart and the one-handle rule needs them equal exactly.
    if (stroke.has_one_handle === true) {
      d0 = v3_scale(v3_add(d0, d3), 0.5);
      d3 = { ...d0 };
    }
    // TOUR keep-line-shape/turn-and-magnify
    // Only the handle offsets are written: the stroke's ends are its vertices, and the dragged
    // one was already moved. The offsets were turned in world space and are stored back in
    // bone space here.
    set_stroke_world_handle_offsets(stroke, tablet_document, { d0, d3 });
    if (piece_end <= 0) continue;
    // TOUR keep-line-shape/pins-at-t-over-t
    // A pinned point keeps its spot on the curve. It sat at start t on the start curve; the
    // new line is the piece [0, T] stretched over t in [0, 1], so the same spot is now at
    // start t / T. Only pin.t is written here; the pin pass moves the point there on the next
    // render. The min(1, ...) only guards rounding: T never goes below the outermost pin.
    // T is 0 only for a line with no pins trimmed all the way, and then there is nothing to do.
    for (const start_pin of start_line.pins) {
      const pin = tablet_document.vertex_pins.find((candidate) => candidate.vertex === start_pin.vertex && candidate.host_stroke === stroke.id);
      if (pin === undefined) continue;
      const t_from_staying_end = Math.min(1, start_pin.t_from_staying_end / piece_end);
      pin.t = start_line.dragged_end === "p3" ? t_from_staying_end : 1 - t_from_staying_end;
    }
  }
  // TOUR keep-line-shape/knot-order
  // The lines now have their shapes, but a smooth knot needs its two lines to leave it in one
  // direction. Moving one end turns the line at both ends, so the knots at the vertex and at
  // the far ends of its lines are re-aimed.
  const touched_vertices = new Set<VertexId>([vertex_id]);
  for (const stroke of tablet_document.strokes) {
    if (stroke.p0_vertex === vertex_id) touched_vertices.add(stroke.p3_vertex);
    if (stroke.p3_vertex === vertex_id) touched_vertices.add(stroke.p0_vertex);
  }
  const touched_knots = tablet_document.smooth_knots.filter((knot) => touched_vertices.has(knot.vertex));
  const takes_part = (knot: SmoothKnot): boolean => knot.stroke_a === leading_stroke || knot.stroke_b === leading_stroke;
  // The knots without the dragged line first, stroke_a leading. One of them can still reach
  // the dragged line through a one-handle follower (enforce_smooth_knot chains along those),
  // so its continued shape is kept aside and put back before it leads its own knots.
  const leader = leading_stroke === null ? null : stroke_by_id(tablet_document, leading_stroke);
  // TOUR keep-line-shape/knot-order
  // Order matters: each knot re-aims its follower, and the last write wins. The leading line
  // must win at its own knots, but a knot it is not part of can still reach it through a
  // chain of one-handle followers (both offsets of a one-handle line move together) and bend
  // it. So its continued offsets are kept aside first.
  const leader_offsets = leader === null ? null : { d0: { ...leader.d0 }, d3: { ...leader.d3 } };
  // TOUR keep-line-shape/knot-order
  // The knots without the leading line go first, stroke_a leading. With no leading line (a
  // point selected alone) that is every knot, and the move ends here.
  for (const knot of touched_knots) {
    if (!takes_part(knot)) enforce_smooth_knot(tablet_document, knot, knot.stroke_a);
  }
  if (leader === null || leader_offsets === null) return;
  // TOUR keep-line-shape/knot-order
  // The leading line gets both continued offsets back, whatever the knots before did to it...
  leader.d0 = leader_offsets.d0;
  leader.d3 = leader_offsets.d3;
  // TOUR keep-line-shape/knot-order
  // ...and only then leads its own knots, so it ends the frame with exactly the shape this
  // move gave it, and its neighbours follow it. (Found at vertex 1386 of z-anatomy-man,
  // a chain through lines 2216, 2223 and 2240.)
  for (const knot of touched_knots) {
    if (takes_part(knot)) enforce_smooth_knot(tablet_document, knot, leader.id);
  }
}

// The scan step of continue_parameter, and how far it goes before it gives up and holds.
const CONTINUE_SCAN_STEP = 1 / 64;
const CONTINUE_SCAN_MAX_T = 1e4;
const CONTINUE_BISECTIONS = 60;

// The T where `curve` (its p0 the end that stays), continued past t = 1 or trimmed below
// it, is `distance` away from its p0. T stays inside [t_low, t_high] around t = 1, where the
// distance from p0 only grows with t, so T moves with the pen and never jumps:
// - t_high is the limit (Q6): the first t from 1 on where the curve stops getting further
//   from p0;
// - t_low is the first t going back from 1 where the curve stops getting closer to p0,
//   raised to `t_floor` (the outermost pinned point, Q7).
// Outside the interval T is held at the bound (`is_held`) and the caller magnifies the piece
// by pen distance / distance at T, which is 1 at the bound. A curve already coming back
// toward p0 at t = 1 has both bounds at 1: T = 1 for the whole drag (pure magnify).
// (Plan: ~/notes/tasks/autodraw_keep_line_shape/plan-keep-line-shape.md, "Shape so far".)
// TOUR keep-line-shape/choosing-t
// Why bounds at all: between t_low and t_high the distance from the end that stays only grows
// with t, so there is one T for each pen distance and it moves smoothly with the pen. Past
// t_high the curve turns back (a curl), and below t_low it moves away again, so a plain
// search could land on another branch and the line would jump. Holding T at the bound and
// magnifying keeps the line whole; at the bound the magnify factor is exactly 1, so going
// from cut to magnify has no step.
//
// The early return is the one case with no room at all: at t = 1 the curve already comes
// back toward the end that stays, so both bounds are 1 and the line only magnifies for the
// whole drag. It is tested exactly on the control points, not on a scan, so a line right
// at the edge does not flicker between the two rules.
//
// The trim walks back from 1 and the grow walks out from 1, in small steps, and bisects
// only inside the step where the answer is. reach is the distance from the end that stays,
// going_out has the sign of its slope.
function continue_parameter(curve: StrokeControlPoints, distance: number, t_floor: number): { t: number; is_held: boolean } {
  // Growing at t = 1 iff (P3 - P0).(P3 - P2) > 0: the sign of going_out(1), exactly.
  if (v3_dot(v3_sub(curve.p3, curve.p0), v3_sub(curve.p3, curve.p2)) <= 0) return { t: 1, is_held: true };
  const reach = (t: number): number => v3_length(v3_sub(bezier_point(curve, t), curve.p0));
  // Half the derivative of reach squared: above 0 while the curve gets further from p0.
  const going_out = (t: number): number => v3_dot(v3_sub(bezier_point(curve, t), curve.p0), bezier_tangent(curve, t));
  // The t in [low, high] where `is_past` turns true (false at low, true at high).
  const bisect = (low: number, high: number, is_past: (t: number) => boolean): number => {
    for (let i = 0; i < CONTINUE_BISECTIONS; i++) {
      const middle = (low + high) / 2;
      if (is_past(middle)) high = middle;
      else low = middle;
    }
    return high;
  };
  const reaches = (t: number): boolean => reach(t) >= distance;
  // The largest t in [low, high] with reach(t) <= distance (true at low, false at high).
  const bisect_down = (low: number, high: number): number => {
    for (let i = 0; i < CONTINUE_BISECTIONS; i++) {
      const middle = (low + high) / 2;
      if (reach(middle) <= distance) low = middle;
      else high = middle;
    }
    return low;
  };
  if (reach(1) > distance) {
    // Trim: walk back from the dragged end, inside [t_low, 1], to the t at the distance.
    // reach only shrinks along the walk, so the first step that gets there holds it.
    let high = 1;
    for (;;) {
      let low = Math.max(0, high - CONTINUE_SCAN_STEP);
      let at_bound = false;
      if (going_out(low) <= 0) {
        // The curve stops getting closer to p0 in this step: t_low.
        low = bisect(low, high, (t) => going_out(t) > 0);
        at_bound = true;
      }
      if (low <= t_floor) {
        low = t_floor;
        at_bound = true;
      }
      if (reach(low) <= distance) return { t: bisect_down(low, high), is_held: false };
      if (at_bound || low <= 0) return { t: low, is_held: true };
      high = low;
    }
  }
  let low = 1;
  for (;;) {
    const step = low < 4 ? CONTINUE_SCAN_STEP : low * CONTINUE_SCAN_STEP;
    const high = low + step;
    if (going_out(high) <= 0) {
      const limit = bisect(low, high, (t) => going_out(t) <= 0);
      if (reaches(limit)) return { t: bisect(low, limit, reaches), is_held: false };
      return { t: limit, is_held: true };
    }
    if (reaches(high)) return { t: bisect(low, high, reaches), is_held: false };
    if (high > CONTINUE_SCAN_MAX_T) return { t: high, is_held: true };
    low = high;
  }
}

// The piece [0, t] of a cubic as a cubic, by blossoming: B(0,0,0), B(0,0,t), B(0,t,t),
// B(t,t,t). t above 1 continues the curve past its end.
// TOUR keep-line-shape/cutting-the-piece
// Once T is chosen, the line becomes the piece [0, T] of its start curve. The piece of a
// cubic is again a cubic, and its control points come straight from the blossom, for T
// below 1 (a trim) and above 1 (the same polynomial, carried on) alike. So the new line is
// exactly part of the old one, not a fit, and the old part keeps its shape to rounding.
// p0 is the end that stays, so the piece starts where the line still starts.
function bezier_piece(curve: StrokeControlPoints, t: number): StrokeControlPoints {
  return { p0: curve.p0, p1: bezier_blossom(curve, 0, 0, t), p2: bezier_blossom(curve, 0, t, t), p3: bezier_blossom(curve, t, t, t) };
}

// The blossom (polar form) of a cubic: de Casteljau with a different t at each level.
function bezier_blossom(curve: StrokeControlPoints, a: number, b: number, c: number): V3 {
  const q0 = v3_lerp(curve.p0, curve.p1, a), q1 = v3_lerp(curve.p1, curve.p2, a), q2 = v3_lerp(curve.p2, curve.p3, a);
  const r0 = v3_lerp(q0, q1, b), r1 = v3_lerp(q1, q2, b);
  return v3_lerp(r0, r1, c);
}

// The four world-space bezier control points of a stroke.
export type StrokeControlPoints = { p0: V3; p1: V3; p2: V3; p3: V3 };

// A length in meters (a chord, a handle, a handle across a unit direction).
const COLLINEAR_EPSILON = 1e-10;
// The sine of the angle between two unit vectors below which they count as parallel.
const PARALLEL_UNIT_VECTORS_EPSILON = 1e-9;

// Deterministic unit vector perpendicular to u (for degenerate strokes that
// have no plane of their own).
export function fallback_perpendicular(u: V3): V3 {
  const with_y = v3_cross(u, v3(0, 1, 0));
  if (v3_length(with_y) > PARALLEL_UNIT_VECTORS_EPSILON) return v3_normalize(with_y);
  return v3_normalize(v3_cross(u, v3(1, 0, 0)));
}

// Unit chord direction p0 -> p3 (a fixed axis when the endpoints coincide).
function chord_direction(p0: V3, p3: V3): V3 {
  const chord = v3_sub(p3, p0);
  return v3_length(chord) > COLLINEAR_EPSILON ? v3_normalize(chord) : v3(1, 0, 0);
}

// Component of an offset perpendicular to the unit chord direction.
function perpendicular_to_chord(u: V3, offset: V3): V3 {
  return v3_sub(offset, v3_scale(u, v3_dot(offset, u)));
}

// Unit normal of the stroke's plane (plan-tablet-planar-handle-drags.html
// Q6): cross(chord, d0), else cross(chord, d3), else — a straight stroke has
// no plane of its own — the plane through the chord that faces the camera
// (camera_forward with its along-chord part removed), else any perpendicular.
export function stroke_plane_normal(stroke: Stroke, tablet_document: TabletDocument, camera_forward: V3): V3 {
  const ends_and_offsets = stroke_world_ends_and_offsets(stroke, tablet_document, bone_turns_of_side(tablet_document, false));
  return plane_normal_of_ends_and_offsets(ends_and_offsets, camera_forward);
}

// stroke_plane_normal of world ends and offsets.
function plane_normal_of_ends_and_offsets(ends_and_offsets: StrokeWorldEndsAndOffsets, camera_forward: V3): V3 {
  const u = chord_direction(ends_and_offsets.p0, ends_and_offsets.p3);
  for (const candidate of [v3_cross(u, ends_and_offsets.d0), v3_cross(u, ends_and_offsets.d3)]) {
    if (v3_length(candidate) > COLLINEAR_EPSILON) return v3_normalize(candidate);
  }
  const facing_camera = perpendicular_to_chord(u, camera_forward);
  if (v3_length(facing_camera) > PARALLEL_UNIT_VECTORS_EPSILON) return v3_normalize(facing_camera);
  return fallback_perpendicular(u);
}

// The angle between the stroke plane's normal (either direction: which way it points
// depends only on which end is p0) and the line from the chord's middle to the eye, in
// turns, 0 to 0.25. On the mirrored side the stroke is mirrored through the midline
// first, with that side's bone turns (stroke_control_points_of_side). A straight stroke
// has no plane of its own: null.
export function stroke_view_angle_turns(stroke: Stroke, tablet_document: TabletDocument, eye: V3, is_mirrored_side: boolean): number | null {
  const ends_and_offsets = stroke_world_ends_and_offsets(stroke, tablet_document, bone_turns_of_side(tablet_document, is_mirrored_side));
  const { p0, p3, d0, d3 } = ends_and_offsets;
  const u = chord_direction(p0, p3);
  const is_straight = v3_length(v3_cross(u, d0)) <= COLLINEAR_EPSILON && v3_length(v3_cross(u, d3)) <= COLLINEAR_EPSILON;
  if (is_straight) return null;
  let chord_middle = v3_scale(v3_add(p0, p3), 0.5);
  // Not straight, so the normal comes from the handles and the camera direction passed is never used.
  let normal = plane_normal_of_ends_and_offsets(ends_and_offsets, v3(0, 0, 1));
  if (is_mirrored_side) {
    // Mirroring the plane mirrors its normal (up to its sign, which does not count here).
    chord_middle = v3(-chord_middle.x, chord_middle.y, chord_middle.z);
    normal = v3(-normal.x, normal.y, normal.z);
  }
  const view_line = v3_normalize(v3_sub(eye, chord_middle));
  const alignment = Math.min(1, Math.abs(v3_dot(normal, view_line)));
  return Math.acos(alignment) / (2 * Math.PI);
}

// Whether the picture view draws the stroke whole on one side at this eye: always drawn
// (the full limit, which needs no angle, so a straight stroke counts too), or the eye
// within its limit (its drawn_whole_facing_within_turns).
// No limit, a limit of 0, or a straight stroke below the full limit: not whole, only its
// contour pieces.
export function stroke_is_drawn_whole_in_picture(
  stroke: Stroke, tablet_document: TabletDocument, eye: V3, is_mirrored_side: boolean,
): boolean {
  if (stroke_is_always_drawn(stroke)) return true;
  const limit_turns = stroke.drawn_whole_facing_within_turns;
  if (limit_turns === undefined || limit_turns <= 0) return false;
  const angle_turns = stroke_view_angle_turns(stroke, tablet_document, eye, is_mirrored_side);
  if (angle_turns === null) return false;
  return angle_turns <= limit_turns;
}

// With d0 = d3 = 0 the control points land at the 1/3 and 2/3 points of a
// straight line. As the stored side draws them, the page's bone turns included.
export function stroke_control_points(stroke: Stroke, tablet_document: TabletDocument): StrokeControlPoints {
  return stroke_control_points_of_side(stroke, tablet_document, false);
}

// The control points one side is drawn from, before any mirroring: the mirrored side of a
// document mirrored across the midline turns its bones the other way (DocumentBoneTurns),
// and the caller mirrors the result across x = 0 as before. With no bone turned the two
// sides give the same points.
export function stroke_control_points_of_side(stroke: Stroke, tablet_document: TabletDocument, is_mirrored_side: boolean): StrokeControlPoints {
  const { p0, p3, d0, d3 } = stroke_world_ends_and_offsets(stroke, tablet_document, bone_turns_of_side(tablet_document, is_mirrored_side));
  const p1 = v3_add(v3_scale(v3_add(v3_scale(p0, 2), p3), 1 / 3), d0);
  const p2 = v3_add(v3_scale(v3_add(p0, v3_scale(p3, 2)), 1 / 3), d3);
  return { p0, p1, p2, p3 };
}

// The point's mirror image across the midline (x negated).
export function mirrored_across_midline(point: V3): V3 {
  return { x: -point.x, y: point.y, z: point.z };
}

// The control points where one side draws them: on the mirrored side its own points
// (stroke_control_points_of_side), mirrored across x = 0.
export function stroke_drawn_control_points_of_side(stroke: Stroke, tablet_document: TabletDocument, is_mirrored_side: boolean): StrokeControlPoints {
  const points = stroke_control_points_of_side(stroke, tablet_document, is_mirrored_side);
  if (!is_mirrored_side) return points;
  return {
    p0: mirrored_across_midline(points.p0), p1: mirrored_across_midline(points.p1),
    p2: mirrored_across_midline(points.p2), p3: mirrored_across_midline(points.p3),
  };
}

// The single handle (has_one_handle) where one side draws it, as stroke_drawn_control_points_of_side.
export function stroke_drawn_single_handle_point_of_side(stroke: Stroke, tablet_document: TabletDocument, is_mirrored_side: boolean): V3 {
  const point = stroke_single_handle_point_of_side(stroke, tablet_document, is_mirrored_side);
  if (!is_mirrored_side) return point;
  return mirrored_across_midline(point);
}

// Whether the stroke has a mirrored picture: the document is mirrored across the midline
// and the stroke is neither in the centre plane nor one-sided. (The picture view may still
// leave it out on that side, stroke_is_drawn_whole_in_picture.)
export function stroke_has_mirrored_picture(stroke: Stroke, tablet_document: TabletDocument): boolean {
  return tablet_document.is_mirrored_across_midline === true && stroke.midline !== true && stroke.is_one_sided !== true;
}

// Whether the patch's fill has a mirrored picture: the document is mirrored across the
// midline and the patch is not one-sided.
export function patch_has_mirrored_picture(patch: Patch, tablet_document: TabletDocument): boolean {
  return tablet_document.is_mirrored_across_midline === true && patch.is_one_sided !== true;
}

// Swing `follower` into the plane spanned by the unit chord direction u and
// `leader` (plan Q2): its along-chord component and its perpendicular length
// are kept, and the perpendicular part lands on the side of the chord it was
// already on (project onto the new plane, restore length). A leader on the
// chord (or ~0) defines no plane — the follower comes back unchanged.
export function swing_offset_into_plane(u: V3, leader: V3, follower: V3): V3 {
  const leader_perpendicular = perpendicular_to_chord(u, leader);
  if (v3_length(leader_perpendicular) < COLLINEAR_EPSILON) return follower;
  const v = v3_normalize(leader_perpendicular);
  const along = v3_dot(follower, u);
  const follower_perpendicular = perpendicular_to_chord(u, follower);
  const side = v3_dot(follower_perpendicular, v) < 0 ? -1 : 1;
  return v3_add(v3_scale(u, along), v3_scale(v, side * v3_length(follower_perpendicular)));
}

// Re-express four explicit world control points in offset form, with d3 swung
// into the plane of d0 (the representation is coplanar by contract). Exact for
// planar inputs.
export function stroke_handles_from_control_points(p0: V3, p1: V3, p2: V3, p3: V3): { d0: V3; d3: V3 } {
  const u = chord_direction(p0, p3);
  const d0 = v3_sub(p1, v3_scale(v3_add(v3_scale(p0, 2), p3), 1 / 3));
  const d3 = v3_sub(p2, v3_scale(v3_add(p0, v3_scale(p3, 2)), 1 / 3));
  return { d0, d3: swing_offset_into_plane(u, d0, d3) };
}

export function bezier_point(points: StrokeControlPoints, t: number): V3 {
  const s = 1 - t;
  const b0 = s * s * s, b1 = 3 * s * s * t, b2 = 3 * s * t * t, b3 = t * t * t;
  return v3_add(
    v3_add(v3_scale(points.p0, b0), v3_scale(points.p1, b1)),
    v3_add(v3_scale(points.p2, b2), v3_scale(points.p3, b3)),
  );
}

export function bezier_tangent(points: StrokeControlPoints, t: number): V3 {
  const s = 1 - t;
  return v3_add(
    v3_add(
      v3_scale(v3_sub(points.p1, points.p0), 3 * s * s),
      v3_scale(v3_sub(points.p2, points.p1), 6 * s * t),
    ),
    v3_scale(v3_sub(points.p3, points.p2), 3 * t * t),
  );
}

// A new vertex at `world_position` on the source vertex's bone, with the source's junction
// width and fade stored as its own numbers (a source pinned to a stroke gives the numbers
// it reads from its host there).
function add_vertex_copy(tablet_document: TabletDocument, source_vertex_id: VertexId, world_position: V3): VertexId {
  const source = vertex_by_id(tablet_document, source_vertex_id);
  const copy_id = add_vertex(tablet_document, world_position, source.bone_id);
  const copy = vertex_by_id(tablet_document, copy_id);
  store_vertex_junction_value(copy, "width", vertex_junction_value(tablet_document, source_vertex_id, "width"));
  store_vertex_junction_value(copy, "fade", vertex_junction_value(tablet_document, source_vertex_id, "fade"));
  if (source.moved_shape_offset !== undefined) copy.moved_shape_offset = { ...source.moved_shape_offset };
  return copy_id;
}

// What a copied stroke takes from its source besides its shape and its ends (copy_layer_strokes,
// duplicate_strokes): the middle width and fade offsets, the inhibited, hidden, one-sided and
// one-handle flags, the facing within limit, the line color and the moved shape's handles.
function copy_stroke_look(source: Stroke, copy: Stroke): void {
  if (source.moved_shape_handle_offsets !== undefined) copy.moved_shape_handle_offsets = structuredClone(source.moved_shape_handle_offsets);
  if (source.width_middle_offsets !== undefined) copy.width_middle_offsets = [...source.width_middle_offsets];
  if (source.is_inhibited === true) copy.is_inhibited = true;
  if (source.is_hidden === true) copy.is_hidden = true;
  if (source.is_one_sided === true) copy.is_one_sided = true;
  if (source.has_one_handle === true) copy.has_one_handle = true;
  if (source.drawn_whole_facing_within_turns !== undefined) copy.drawn_whole_facing_within_turns = source.drawn_whole_facing_within_turns;
  if (source.line_color !== undefined) copy.line_color = { ...source.line_color };
  if (source.fade_middle_offsets !== undefined) copy.fade_middle_offsets = [...source.fade_middle_offsets];
}

// Copy each of the strokes (the sketchpad's duplicate button): the same shape and look on
// the same layer, on new end vertices moved by `world_shift`. Two of the strokes sharing an
// end vertex share its copy, and a smooth knot between two of them is copied. Not carried:
// names, vertex pins (the copies' ends are free), closes_onto_stroke, on_surface (the
// shifted copy is off the surface), converted_from_reference_bone, patches, and the midline
// flags of strokes and vertices (enforce_midline would pull a flagged copy back onto x = 0,
// undoing the shift).
// Returns old stroke id -> copied stroke id.
export function duplicate_strokes(tablet_document: TabletDocument, stroke_ids: readonly StrokeId[], world_shift: V3): Map<StrokeId, StrokeId> {
  const copied_vertex = new Map<VertexId, VertexId>();
  const copied_stroke = new Map<StrokeId, StrokeId>();
  function copy_vertex(vertex_id: VertexId): VertexId {
    const existing = copied_vertex.get(vertex_id);
    if (existing !== undefined) return existing;
    const source_position = vertex_position(tablet_document, vertex_id);
    const copy_id = add_vertex_copy(tablet_document, vertex_id, v3_add(source_position, world_shift));
    copied_vertex.set(vertex_id, copy_id);
    return copy_id;
  }
  for (const stroke_id of stroke_ids) {
    const source = stroke_by_id(tablet_document, stroke_id);
    // The handle offsets are stored in the space of the end vertices' bone, which the copies
    // are on too: a shift leaves them as they are.
    const copy_id = add_stroke(
      tablet_document, copy_vertex(source.p0_vertex), copy_vertex(source.p3_vertex), { ...source.d0 }, { ...source.d3 }, source.layer,
    );
    copy_stroke_look(source, stroke_by_id(tablet_document, copy_id));
    copied_stroke.set(stroke_id, copy_id);
  }
  // A snapshot: the copied knots are appended to the array being walked.
  for (const knot of [...tablet_document.smooth_knots]) {
    const stroke_a = copied_stroke.get(knot.stroke_a);
    const stroke_b = copied_stroke.get(knot.stroke_b);
    if (stroke_a === undefined || stroke_b === undefined) continue;
    tablet_document.smooth_knots.push({ vertex: copy_vertex(knot.vertex), stroke_a, stroke_b });
  }
  return copied_stroke;
}

// What extrude_loop made: the new loop (the copies, in the order of the loop's lines),
// old vertex -> its copy, the joining line at each old vertex, and the side patches.
export type ExtrudedLoop = {
  new_loop: StrokeId[];
  new_vertex_of: Map<VertexId, VertexId>;
  joining_line_of: Map<VertexId, StrokeId>;
  side_patches: PatchId[];
};

// Extrude a closed loop of whole lines (plan-tablet-extrude-a-loop-of-lines.md Q1, Q2, Q8):
// the lines are copied, with the smooth knots between them (duplicate_strokes), each old
// vertex gets a straight joining line to its copy, and each old line a side patch of
// itself, its copy and the two joining lines at its ends. A cap (a patch whose border is
// exactly the loop's lines) moves to the new loop: its border becomes the copies. Every
// other patch is left as it is, so a ring in the middle of a tube keeps both its patches
// and its lines get a third one. The new loop starts on top of the old one; the drag
// moves it. The joining lines get no smooth knots (Q8). `loop_stroke_ids` come from
// loop_to_extrude (patch.ts): whole lines, two at every vertex, no midline flags.
export function extrude_loop(tablet_document: TabletDocument, loop_stroke_ids: readonly StrokeId[]): ExtrudedLoop {
  const copy_of = duplicate_strokes(tablet_document, loop_stroke_ids, v3(0, 0, 0));
  const new_loop = loop_stroke_ids.map((id) => copy_of.get(id)!);
  // The copy of a line's start vertex is the start vertex of the line's copy.
  const new_vertex_of = new Map<VertexId, VertexId>();
  for (const id of loop_stroke_ids) {
    const line = stroke_by_id(tablet_document, id);
    const copy = stroke_by_id(tablet_document, copy_of.get(id)!);
    new_vertex_of.set(line.p0_vertex, copy.p0_vertex);
    new_vertex_of.set(line.p3_vertex, copy.p3_vertex);
  }
  // A cap is found before the side patches are added: they border the loop's lines too.
  const loop_set = new Set(loop_stroke_ids);
  const caps = tablet_document.patches.filter(
    (patch) => patch.strokes.length === loop_set.size && patch.strokes.every((id) => loop_set.has(id)),
  );
  // Each joining line on the layer of the first loop line that ends at its vertex.
  const joining_line_of = new Map<VertexId, StrokeId>();
  for (const id of loop_stroke_ids) {
    const line = stroke_by_id(tablet_document, id);
    for (const vertex of [line.p0_vertex, line.p3_vertex]) {
      if (joining_line_of.has(vertex)) continue;
      joining_line_of.set(vertex, add_straight_stroke(tablet_document, vertex, new_vertex_of.get(vertex)!, line.layer));
    }
  }
  const side_patches: PatchId[] = [];
  for (const id of loop_stroke_ids) {
    const line = stroke_by_id(tablet_document, id);
    const side_patch_id = add_patch(tablet_document, [
      id, joining_line_of.get(line.p3_vertex)!, copy_of.get(id)!, joining_line_of.get(line.p0_vertex)!,
    ]);
    const side_patch = tablet_document.patches.find((patch) => patch.id === side_patch_id)!;
    // In a loop of lines of two layers a joining line can be on another layer than this one.
    store_patch_layer_unless_all_lines_are_on_it(side_patch, line.layer, tablet_document);
    side_patches.push(side_patch_id);
  }
  for (const cap of caps) cap.strokes = cap.strokes.map((id) => copy_of.get(id)!);
  return { new_loop, new_vertex_of, joining_line_of, side_patches };
}

// Copy every stroke of `from_layer` onto `to_layer`, with the patches, pins and smooth
// knots built on those strokes (plan-skin-from-skull-wrap.md Q4). The copies get fresh
// vertex and stroke ids and share nothing with the originals; vertex and stroke names are
// not copied (they name things on the source layer), nor is converted_from_reference_bone
// of strokes and patches (a copy is hand-made); the midline flags, the junction widths
// and fade and the strokes' middle offsets are.
// Returns old vertex id -> copied vertex id.
export function copy_layer_strokes(tablet_document: TabletDocument, from_layer: Layer, to_layer: Layer): Map<VertexId, VertexId> {
  const copied_vertex = new Map<VertexId, VertexId>();
  const copied_stroke = new Map<StrokeId, StrokeId>();
  function copy_vertex(vertex_id: VertexId): VertexId {
    const existing = copied_vertex.get(vertex_id);
    if (existing !== undefined) return existing;
    const source = vertex_by_id(tablet_document, vertex_id);
    // The numbers the source has, also when it reads them from its host: a copy whose host
    // is copied too is pinned below and drops them again.
    const copy_id = add_vertex_copy(tablet_document, vertex_id, vertex_world_position(tablet_document, source));
    const copy = vertex_by_id(tablet_document, copy_id);
    if (source.midline === true) copy.midline = true;
    copied_vertex.set(vertex_id, copy_id);
    return copy_id;
  }
  // Snapshots of the source arrays: the copies are appended to the arrays being walked.
  for (const source of tablet_document.strokes.filter((stroke) => stroke.layer === from_layer)) {
    const copy_id = add_stroke(
      tablet_document, copy_vertex(source.p0_vertex), copy_vertex(source.p3_vertex), { ...source.d0 }, { ...source.d3 }, to_layer,
    );
    const copy = stroke_by_id(tablet_document, copy_id);
    if (source.midline === true) copy.midline = true;
    if (source.on_surface === true) copy.on_surface = true;
    copy_stroke_look(source, copy);
    // closes_onto_stroke is not carried: it names a stroke of the source layer.
    copied_stroke.set(source.id, copy_id);
  }
  for (const pin of [...tablet_document.vertex_pins]) {
    const host_stroke = copied_stroke.get(pin.host_stroke);
    if (host_stroke === undefined) continue;
    const pinned_copy = copy_vertex(pin.vertex);
    clear_vertex_junction_values(vertex_by_id(tablet_document, pinned_copy));
    tablet_document.vertex_pins.push({ vertex: pinned_copy, host_stroke, t: pin.t });
  }
  for (const knot of [...tablet_document.smooth_knots]) {
    const stroke_a = copied_stroke.get(knot.stroke_a), stroke_b = copied_stroke.get(knot.stroke_b);
    if (stroke_a === undefined || stroke_b === undefined) continue;
    tablet_document.smooth_knots.push({ vertex: copy_vertex(knot.vertex), stroke_a, stroke_b });
  }
  const copied_patch = new Map<PatchId, PatchId>();
  for (const patch of [...tablet_document.patches]) {
    if (patch_layer(patch, tablet_document) !== from_layer) continue;
    // A line of another layer is not copied, so the copy would have a hole in its edge.
    if (patch.strokes.some((stroke_id) => !copied_stroke.has(stroke_id))) continue;
    const copy_id = add_patch(tablet_document, patch.strokes.map((stroke_id) => copied_stroke.get(stroke_id)!));
    const copy = tablet_document.patches.find((candidate) => candidate.id === copy_id)!;
    if (patch.fill_color !== undefined) copy.fill_color = { ...patch.fill_color };
    if (patch.is_one_sided === true) copy.is_one_sided = true;
    copied_patch.set(patch.id, copy_id);
  }
  for (const pin of [...tablet_document.vertex_surface_pins]) {
    const patch = copied_patch.get(pin.patch);
    if (patch === undefined) continue;
    tablet_document.vertex_surface_pins.push({ vertex: copy_vertex(pin.vertex), patch, u: pin.u, v: pin.v });
  }
  return copied_vertex;
}
