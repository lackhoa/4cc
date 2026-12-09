// What the bone list page (pages/bone-list/, plan-which-bone-each-drawn-piece-belongs-to.md
// Q4, Q8) shows of a drawing: one row per reference bone, in the converter's order, with the
// number of lines and patches carrying its name (converted_from_reference_bone), how it was
// last made (bone_making_record.ts) and, under each block, the bones the block stands for.
// Pure: only type imports and pure modules, so a script can run it on a file as the page does.

import type { BoneMaking, TabletDocument } from "./document";
import { bone_making_of } from "./bone_making_record";
import { BONE_BLOCKS, SET_BONE_NAMES, is_arm_bone_name } from "./limb_bone_names";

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
