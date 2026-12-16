// Which body-skeleton bones are arm bones and which are leg bones, by name. Pure data (no
// imports), so the dev server (vite.config.ts) can use it as the pages do; moved here from
// drawing_page_meshes.ts, which re-exports it.

// The bones of the arms in the body skeleton, by .obj object name with its `.l` / `.r` side
// suffix removed (each side has its own mesh, by the suffix: STORED_SIDE_OBJECT_SUFFIX): the shoulder blade, the arm and forearm bones,
// and the eight carpals. The metacarpals and the hand phalanges are matched by substring in
// is_arm_bone_name. The clavicle is not an arm bone here: it stays with the trunk.
const ARM_BONE_NAMES = new Set([
  "Scapula",
  "Humerus",
  "Radius",
  "Ulna",
  "Scaphoid bone",
  "Lunate bone",
  "Triquetrum bone",
  "Pisiform bone",
  "Trapezium bone",
  "Trapezoid bone",
  "Capitate bone",
  "Hamate bone",
]);

// An arm bone: in ARM_BONE_NAMES, a metacarpal ("First metacarpal bone" ...), or a phalanx
// "... finger of hand" (the foot's bones say "metatarsal" / "of foot").
export function is_arm_bone_name(object_name: string): boolean {
  const name_without_side = object_name.replace(/\.[lr]$/, "");
  if (ARM_BONE_NAMES.has(name_without_side)) return true;
  if (name_without_side.includes("metacarpal")) return true;
  return name_without_side.endsWith("of hand");
}

// The bones of the legs in the body skeleton, by .obj object name with its `.l` / `.r` side
// suffix removed (each side has its own mesh, by the suffix: STORED_SIDE_OBJECT_SUFFIX): the thigh and leg bones, and the tarsals. The
// metatarsals and the foot phalanges are matched by substring in is_leg_bone_name. The hip
// bone is not a leg bone here: it stays with the trunk, as the pelvis.
const LEG_BONE_NAMES = new Set([
  "Femur",
  "Patella",
  "Tibia",
  "Fibula",
  "Calcaneus",
  "Talus",
  "Cuboid bone",
  "Navicular bone",
  "Medial cuneiform bone",
  "Intermediate cuneiform bone",
  "Lateral cuneiform bone",
  "Sesamoid bones of foot",
]);

// A leg bone: in LEG_BONE_NAMES, a metatarsal ("First metatarsal bone" ...), or a phalanx
// "... of foot".
export function is_leg_bone_name(object_name: string): boolean {
  const name_without_side = object_name.replace(/\.[lr]$/, "");
  if (LEG_BONE_NAMES.has(name_without_side)) return true;
  if (name_without_side.includes("metatarsal")) return true;
  return name_without_side.endsWith("of foot");
}

export type LimbName = "arm" | "leg";
// A part of a limb, the piece that turns as a whole about the joint above it (src/limb_turns.ts).
export type LimbPartName = "upper_arm" | "forearm" | "hand" | "thigh" | "shin" | "foot";

// The limb part a bone belongs to; null for a trunk or head bone and for the scapula, which lies
// on the trunk. The patella goes with the shin: its ligament ties it to the tibia.
export function limb_part_of_bone_name(object_name: string): LimbPartName | null {
  const name_without_side = object_name.replace(/\.[lr]$/, "");
  if (name_without_side === "Scapula") return null;
  if (name_without_side === "Humerus") return "upper_arm";
  if (name_without_side === "Radius" || name_without_side === "Ulna") return "forearm";
  if (is_arm_bone_name(object_name)) return "hand";
  if (name_without_side === "Femur") return "thigh";
  if (name_without_side === "Patella" || name_without_side === "Tibia" || name_without_side === "Fibula") return "shin";
  if (is_leg_bone_name(object_name)) return "foot";
  return null;
}

// A left arm or leg bone (`.l`): the bones whose one-bone page is a window onto the main
// model (main_model_bone_part.ts).
export function is_left_limb_bone_name(object_name: string): boolean {
  return object_name.endsWith(".l") && (is_arm_bone_name(object_name) || is_leg_bone_name(object_name));
}

// The order of a limb's rows in the bone list of the convert-bone-to-patches page, from the
// body outward: its stored side's (`.l`, STORED_SIDE_OBJECT_SUFFIX) bones and its block. Names
// the file does not have (the thumb and the big toe have no middle phalanx) are simply never
// matched. Moved here from that page, so the main model page's "set bone" offers the same names.
export function bone_list_order_of_limb(limb: "arm" | "leg"): string[] {
  const ordinals = ["first", "second", "third", "fourth", "fifth"];
  const capitalized_ordinals = ordinals.map((ordinal) => ordinal[0].toUpperCase() + ordinal.slice(1));
  const phalanx_segments = ["Proximal", "Middle", "Distal"];
  let names: string[] = [];
  if (limb === "arm") {
    const metacarpals = capitalized_ordinals.map((ordinal) => `${ordinal} metacarpal bone`);
    const finger_phalanges = ordinals.flatMap((ordinal) => phalanx_segments.map((segment) => `${segment} phalanx of ${ordinal} finger of hand`));
    names = ["Scapula", "Humerus", "Radius", "Ulna", "wrist_block", ...metacarpals, ...finger_phalanges];
  } else {
    const metatarsals = capitalized_ordinals.map((ordinal) => `${ordinal} metatarsal bone`);
    const toe_phalanges = ordinals.flatMap((ordinal) => phalanx_segments.map((segment) => `${segment} phalanx of ${ordinal} finger of foot`));
    names = ["Femur", "Patella", "Tibia", "Fibula", "Talus", "Calcaneus", "midfoot_block", ...metatarsals, "Sesamoid bones of foot", ...toe_phalanges];
  }
  return names.map((name) => {
    if (name.endsWith("_block")) return name;
    return name + ".l";
  });
}

// The two blocks: one drawn shape that stands for several small bones of the stored side
// (plan-which-bone-each-drawn-piece-belongs-to.md Q8), by .obj object name with its `.l`
// (STORED_SIDE_OBJECT_SUFFIX). Moved here from the convert-bone-to-patches page, which converts
// each as one row, so the bone list page shows under each block the bones it stands for.
export const BONE_BLOCKS: { name: string; member_object_names: string[]; limb: "arm" | "leg" }[] = [
  {
    name: "wrist_block",
    member_object_names: ["Scaphoid bone", "Lunate bone", "Triquetrum bone", "Pisiform bone", "Trapezium bone", "Trapezoid bone", "Capitate bone", "Hamate bone"].map((name) => name + ".l"),
    limb: "arm",
  },
  {
    name: "midfoot_block",
    member_object_names: ["Navicular bone", "Cuboid bone", "Medial cuneiform bone", "Intermediate cuneiform bone", "Lateral cuneiform bone"].map((name) => name + ".l"),
    limb: "leg",
  },
];

// The bone names the main model page's "set bone" offers
// (plan-which-bone-each-drawn-piece-belongs-to.md step 3): the converter's rows of both limbs in
// its order, 24 arm and 27 leg, without the two middle phalanges the body skeleton does not have.
// NOTE: not offered: the `.r` side (the main model stores the left side, the right is its mirror
// picture), the trunk's bones (clavicle, hip bone, ribs, spine, skull: no one-bone page or
// converter row takes them) and the bones inside the two blocks (the carpals, the midfoot).
export const SET_BONE_NAMES: string[] = [...bone_list_order_of_limb("arm"), ...bone_list_order_of_limb("leg")].filter((name) => !name.startsWith("Middle phalanx of first finger"));
