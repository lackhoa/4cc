// How each bone of a drawing was last made (plan-which-bone-each-drawn-piece-belongs-to.md
// Q9): TabletDocument.bone_making_by_name, by the bone name its lines and patches carry
// (converted_from_reference_bone). Who writes it:
//   - the convert-bone-to-patches page, writing a bone: "by program" + today;
//   - the main model page, at the end of each edit (sketchpad.ts end_edit_step): "edited by
//     hand" + today for every bone a line, point or patch of which the edit changed, added
//     or deleted (bones_changed_by_edit), "set bone" included (the losing and the gaining
//     bone);
//   - the server's put of a bone's own page (vite.config.ts): "edited by hand" + today for
//     that bone when the put really changes its part.
// A bone with no entry is "not known", protected on the converter page as "edited by hand".
// Pure: only type imports, so vite.config.ts can import this file.

import type { BoneMaking, BoneMakingKind, TabletDocument, VertexId } from "./document";

// Local date, as the backup folders and the main model's safety copies: "2026-12-09".
export function local_day_text(now: Date): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function set_bone_making(tablet_document: TabletDocument, bone_name: string, made: BoneMakingKind, now: Date): void {
  tablet_document.bone_making_by_name ??= {};
  tablet_document.bone_making_by_name[bone_name] = { made, changed_on: local_day_text(now) };
}

export function bone_making_of(tablet_document: TabletDocument, bone_name: string): BoneMaking | null {
  return tablet_document.bone_making_by_name?.[bone_name] ?? null;
}

// For the panels: "edited by hand, 2026-12-09", "by program, 2026-12-09" or "not known".
export function bone_making_text(tablet_document: TabletDocument, bone_name: string): string {
  const making = bone_making_of(tablet_document, bone_name);
  if (making === null) return "not known";
  return `${making.made}, ${making.changed_on}`;
}

// Whether two values parsed from JSON (or about to be written as JSON) hold the same thing,
// whatever the order of their keys.
function same_json_value(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const a_record = a as Record<string, unknown>;
  const b_record = b as Record<string, unknown>;
  const a_keys = Object.keys(a_record).filter((key) => a_record[key] !== undefined);
  const b_keys = Object.keys(b_record).filter((key) => b_record[key] !== undefined);
  if (a_keys.length !== b_keys.length) return false;
  return a_keys.every((key) => same_json_value(a_record[key], b_record[key]));
}

// The keys of the items that are in one list and not the other, or in both but not the same.
function changed_keys<T>(before: T[], after: T[], key_of: (item: T) => string | number): Set<string | number> {
  const before_by_key = new Map(before.map((item) => [key_of(item), item]));
  const after_by_key = new Map(after.map((item) => [key_of(item), item]));
  const keys = new Set<string | number>();
  for (const [key, item] of before_by_key) {
    const after_item = after_by_key.get(key);
    if (after_item === undefined || !same_json_value(item, after_item)) keys.add(key);
  }
  for (const key of after_by_key.keys()) {
    if (!before_by_key.has(key)) keys.add(key);
  }
  return keys;
}

// The bones one edit touched, from the document before it and after it: the names, before
// and after, of every line and patch that changed, came or went, and of every line ending on
// a point that changed, came or went. A pin or a smooth knot that changed, came or went
// counts for the lines, patches and points it holds.
export function bones_changed_by_edit(before: TabletDocument, after: TabletDocument): Set<string> {
  const bone_names = new Set<string>();
  const bone_names_by_stroke = new Map<number, string[]>();
  const bone_names_by_patch = new Map<number, string[]>();
  const bone_names_by_vertex = new Map<VertexId, string[]>();
  const add_to = (map: Map<number, string[]>, key: number, name: string | undefined) => {
    if (name === undefined) return;
    const names = map.get(key);
    if (names === undefined) map.set(key, [name]);
    else names.push(name);
  };
  for (const tablet_document of [before, after]) {
    for (const stroke of tablet_document.strokes) {
      add_to(bone_names_by_stroke, stroke.id, stroke.converted_from_reference_bone);
      add_to(bone_names_by_vertex, stroke.p0_vertex, stroke.converted_from_reference_bone);
      add_to(bone_names_by_vertex, stroke.p3_vertex, stroke.converted_from_reference_bone);
    }
    for (const patch of tablet_document.patches) add_to(bone_names_by_patch, patch.id, patch.converted_from_reference_bone);
  }
  const add_names = (names: string[] | undefined) => {
    for (const name of names ?? []) bone_names.add(name);
  };
  for (const stroke_id of changed_keys(before.strokes, after.strokes, (stroke) => stroke.id)) add_names(bone_names_by_stroke.get(stroke_id as number));
  for (const patch_id of changed_keys(before.patches, after.patches, (patch) => patch.id)) add_names(bone_names_by_patch.get(patch_id as number));
  for (const vertex_id of changed_keys(before.vertices, after.vertices, (vertex) => vertex.id)) add_names(bone_names_by_vertex.get(vertex_id as number));
  // A vertex has at most one pin of either kind, so a pin is known by its vertex.
  const changed_pin_vertex_ids = changed_keys(before.vertex_pins, after.vertex_pins, (pin) => pin.vertex);
  for (const pin of [...before.vertex_pins, ...after.vertex_pins]) {
    if (!changed_pin_vertex_ids.has(pin.vertex)) continue;
    add_names(bone_names_by_vertex.get(pin.vertex));
    add_names(bone_names_by_stroke.get(pin.host_stroke));
  }
  const changed_surface_pin_vertex_ids = changed_keys(before.vertex_surface_pins, after.vertex_surface_pins, (pin) => pin.vertex);
  for (const pin of [...before.vertex_surface_pins, ...after.vertex_surface_pins]) {
    if (!changed_surface_pin_vertex_ids.has(pin.vertex)) continue;
    add_names(bone_names_by_vertex.get(pin.vertex));
    add_names(bone_names_by_patch.get(pin.patch));
  }
  const knot_key = (knot: { vertex: number; stroke_a: number; stroke_b: number }) => `${knot.vertex} ${knot.stroke_a} ${knot.stroke_b}`;
  const changed_knot_keys = changed_keys(before.smooth_knots, after.smooth_knots, knot_key);
  for (const knot of [...before.smooth_knots, ...after.smooth_knots]) {
    if (!changed_knot_keys.has(knot_key(knot))) continue;
    add_names(bone_names_by_stroke.get(knot.stroke_a));
    add_names(bone_names_by_stroke.get(knot.stroke_b));
  }
  return bone_names;
}
