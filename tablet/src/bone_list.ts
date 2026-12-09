// What the bone list page (pages/bone-list/, plan-which-bone-each-drawn-piece-belongs-to.md
// Q4, Q8) shows of a drawing: one row per reference bone, in the converter's order, with the
// number of lines and patches carrying its name (converted_from_reference_bone), how it was
// last made (bone_making_record.ts) and, under each block, the bones the block stands for.
// Pure: only type imports and pure modules, so a script can run it on a file as the page does.

import type { BoneMaking, TabletDocument } from "./document";
import { ALL_LAYERS } from "./document";
import { bone_making_of } from "./bone_making_record";
import { BONE_BLOCKS, SET_BONE_NAMES, is_arm_bone_name } from "./limb_bone_names";
import { bone_names_by_point } from "./main_model_bone_part";
import type { LinkedSelection } from "./view_link";

export type BoneListRow = {
  bone_name: string;
  limb: "arm" | "leg";
  line_count: number;
  patch_count: number;
  making: BoneMaking | null; // null = "not known": no entry in the file
  // The bones a block stands for (BONE_BLOCKS); null for a bone that is not a block.
  block_member_names: string[] | null;
};

// The rows: the converter's 51 (SET_BONE_NAMES: both limbs in its order, the two blocks among
// them), whether or not the drawing has pieces of them.
export const BONE_LIST_NAMES: string[] = SET_BONE_NAMES;

// The limb, and so the layer, a row's name belongs to: the block's own, else the arm for an
// arm bone (is_arm_bone_name). Every name of BONE_LIST_NAMES is an arm or a leg bone.
export function limb_of_bone_list_name(bone_name: string): "arm" | "leg" {
  const block = BONE_BLOCKS.find((candidate) => candidate.name === bone_name);
  if (block !== undefined) return block.limb;
  return is_arm_bone_name(bone_name) ? "arm" : "leg";
}

export function bone_list_rows(tablet_document: TabletDocument): BoneListRow[] {
  const line_count_by_name = new Map<string, number>();
  const patch_count_by_name = new Map<string, number>();
  const count = (counts: Map<string, number>, name: string | undefined): void => {
    if (name === undefined) return;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  };
  for (const stroke of tablet_document.strokes) count(line_count_by_name, stroke.converted_from_reference_bone);
  for (const patch of tablet_document.patches) count(patch_count_by_name, patch.converted_from_reference_bone);
  return BONE_LIST_NAMES.map((bone_name) => ({
    bone_name,
    limb: limb_of_bone_list_name(bone_name),
    line_count: line_count_by_name.get(bone_name) ?? 0,
    patch_count: patch_count_by_name.get(bone_name) ?? 0,
    making: bone_making_of(tablet_document, bone_name),
    block_member_names: BONE_BLOCKS.find((block) => block.name === bone_name)?.member_object_names ?? null,
  }));
}

// The problems the bone list shows (plan Q6, Q7, step 6): what is out of order in the bone
// names of a drawing. Pieces set to "no bone" (is_set_to_no_bone) are never a problem. They
// never block a save; the page only lists them, each with links that select the pieces.
export type BoneListProblemKind =
  | "name_without_row" // a name the list has no row for (not one of BONE_LIST_NAMES)
  | "line_without_name" // a line on the arm or leg layer with no name (Q7: only those two layers)
  | "patch_of_two_bones" // a patch whose lines carry two or more names
  | "line_on_other_layer" // a line whose name's limb (limb_of_bone_list_name) is not its layer
  | "point_of_two_bones"; // a point where lines of two or more bones end (allowed, only listed)

export type BoneListProblem = {
  kind: BoneListProblemKind;
  stroke_ids: number[];
  patch_ids: number[];
  vertex_ids: number[];
  // Per patch or point, by id, the names it is between (patch_of_two_bones,
  // point_of_two_bones), as text for the page.
  names_by_piece: Map<number, string[]>;
  // name_without_row: the names themselves.
  names_without_row: string[];
};

export const BONE_LIST_PROBLEM_KINDS: BoneListProblemKind[] = ["name_without_row", "line_without_name", "patch_of_two_bones", "line_on_other_layer", "point_of_two_bones"];

function empty_problem(kind: BoneListProblemKind): BoneListProblem {
  return { kind, stroke_ids: [], patch_ids: [], vertex_ids: [], names_by_piece: new Map(), names_without_row: [] };
}

// The number a problem counts: its lines, patches and points together.
export function problem_piece_count(problem: BoneListProblem): number {
  return problem.stroke_ids.length + problem.patch_ids.length + problem.vertex_ids.length;
}

// Every kind, in BONE_LIST_PROBLEM_KINDS order, also those with nothing found.
export function bone_list_problems(tablet_document: TabletDocument): BoneListProblem[] {
  const row_names = new Set(BONE_LIST_NAMES);
  const by_kind = new Map(BONE_LIST_PROBLEM_KINDS.map((kind) => [kind, empty_problem(kind)]));
  const problem = (kind: BoneListProblemKind): BoneListProblem => by_kind.get(kind)!;

  const unknown_names = new Set<string>();
  for (const stroke of tablet_document.strokes) {
    const name = stroke.converted_from_reference_bone;
    if (name === undefined) {
      const is_limb_layer = stroke.layer === "arm" || stroke.layer === "leg";
      if (is_limb_layer && stroke.is_set_to_no_bone !== true) problem("line_without_name").stroke_ids.push(stroke.id);
      continue;
    }
    if (!row_names.has(name)) {
      // Its limb is not known, so it is not also judged for its layer.
      problem("name_without_row").stroke_ids.push(stroke.id);
      unknown_names.add(name);
      continue;
    }
    if (limb_of_bone_list_name(name) !== stroke.layer) problem("line_on_other_layer").stroke_ids.push(stroke.id);
  }
  for (const patch of tablet_document.patches) {
    const name = patch.converted_from_reference_bone;
    if (name !== undefined && !row_names.has(name)) {
      problem("name_without_row").patch_ids.push(patch.id);
      unknown_names.add(name);
    }
  }
  problem("name_without_row").names_without_row = [...unknown_names];

  const stroke_by_id = new Map(tablet_document.strokes.map((stroke) => [stroke.id, stroke]));
  for (const patch of tablet_document.patches) {
    if (patch.is_set_to_no_bone === true) continue;
    const names: string[] = [];
    for (const stroke_id of patch.strokes) {
      const name = stroke_by_id.get(stroke_id)?.converted_from_reference_bone;
      if (name !== undefined && !names.includes(name)) names.push(name);
    }
    if (names.length < 2) continue;
    problem("patch_of_two_bones").patch_ids.push(patch.id);
    problem("patch_of_two_bones").names_by_piece.set(patch.id, names);
  }

  for (const [vertex_id, names] of bone_names_by_point(tablet_document)) {
    if (names.length < 2) continue;
    problem("point_of_two_bones").vertex_ids.push(vertex_id);
    problem("point_of_two_bones").names_by_piece.set(vertex_id, names);
  }
  return BONE_LIST_PROBLEM_KINDS.map((kind) => by_kind.get(kind)!);
}

// What one link of a problem selects, and its text. The main model page selects lines of one
// layer only, one patch and two points at most (view_link.ts LinkedSelection), so a problem
// gets one link per layer for its lines, and one link per patch and per point.
export type ProblemSelection = { label: string; selection: LinkedSelection };

export function problem_selections(problem: BoneListProblem, tablet_document: TabletDocument): ProblemSelection[] {
  const stroke_by_id = new Map(tablet_document.strokes.map((stroke) => [stroke.id, stroke]));
  const selections: ProblemSelection[] = [];
  for (const layer of ALL_LAYERS) {
    const stroke_ids = problem.stroke_ids.filter((stroke_id) => stroke_by_id.get(stroke_id)!.layer === layer);
    if (stroke_ids.length === 0) continue;
    const label = `the ${stroke_ids.length} ${stroke_ids.length === 1 ? "line" : "lines"} on the ${layer} layer`;
    selections.push({ label, selection: { layer, stroke_ids, patch_id: null, vertex_ids: [] } });
  }
  for (const patch_id of problem.patch_ids) {
    const patch = tablet_document.patches.find((candidate) => candidate.id === patch_id)!;
    // A patch is on the layer of its first line (document.ts patch_layer).
    const layer = stroke_by_id.get(patch.strokes[0])!.layer;
    const names = problem.names_by_piece.get(patch_id);
    const label = names === undefined ? `patch ${patch_id}` : `patch ${patch_id} (${names.join(", ")})`;
    selections.push({ label, selection: { layer, stroke_ids: [], patch_id, vertex_ids: [] } });
  }
  for (const vertex_id of problem.vertex_ids) {
    // The layer of the first named line ending on the point: there it can be selected.
    const line = tablet_document.strokes.find((stroke) => stroke.converted_from_reference_bone !== undefined && (stroke.p0_vertex === vertex_id || stroke.p3_vertex === vertex_id))!;
    const names = problem.names_by_piece.get(vertex_id) ?? [];
    selections.push({ label: `point ${vertex_id} (${names.join(", ")})`, selection: { layer: line.layer, stroke_ids: [], patch_id: null, vertex_ids: [vertex_id] } });
  }
  return selections;
}
