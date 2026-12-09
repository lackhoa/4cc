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

// A left arm or leg bone (`.l`): the bones whose one-bone page is a window onto the main
// model (main_model_bone_part.ts).
export function is_left_limb_bone_name(object_name: string): boolean {
  return object_name.endsWith(".l") && (is_arm_bone_name(object_name) || is_leg_bone_name(object_name));
}
