// Which regions of the body skin are arm skin and which are leg skin, by .obj object name
// with its `.l` / `.r` side suffix removed. Every other region is trunk skin: the shoulder
// blade area, the hollow under the collarbone, the buttock, the hip and the groin are
// trunk skin. Pure data (no imports), like limb_bone_names.ts.

// The arm skin: the deltoid to the fingers.
export const ARM_SKIN_REGION_NAMES: ReadonlySet<string> = new Set([
  "Deltoid region",
  "Anterior region of arm",
  "Posterior region of arm",
  "Medial bicipital groove",
  "Lateral bicipital groove",
  "Anterior region of elbow",
  "Posterior region of elbow",
  "Cubital fossa",
  "Anterior region of forearm",
  "Posterior region of forearm",
  "Medial border of forearm",
  "Lateral border of forearm",
  "Anterior region of wrist",
  "Posterior region of wrist",
  "Radial foveola", // the hollow at the base of the thumb
  "Dorsum of hand",
  "Palm",
  "Dorsal surfaces of digits of hand",
  "Palmar surfaces of digits of hand",
]);

// The leg skin: the thigh to the toes.
export const LEG_SKIN_REGION_NAMES: ReadonlySet<string> = new Set([
  "Femoral triangle", // the upper front of the thigh, below the groin
  "Anterior region of thigh",
  "Posterior region of thigh",
  "Anterior region of knee",
  "Posterior region of knee",
  "Popliteal fossa",
  "Anterior region of leg",
  "Posterior region of leg",
  "Anterior region of ankle",
  "Medial malleolus",
  "Lateral malleolus",
  "Medial retromalleolar region",
  "Lateral retromalleolar region",
  "Heel region",
  "Dorsum of foot",
  "Sole",
  "Metatarsal region",
  "Hallucial eminence",
  "Medial border of foot",
  "Lateral border of foot",
  "Medial part of longitudinal arch of foot",
  "Lateral part of longitudinal arch of foot",
  "Proximal transverse arch of foot",
  "Distal transverse arch of foot",
  "Dorsal surfaces of digits of foot",
  "Plantar surfaces of digits of foot",
]);

export function is_arm_skin_region_name(object_name: string): boolean {
  return ARM_SKIN_REGION_NAMES.has(object_name.replace(/\.[lr]$/, ""));
}

export function is_leg_skin_region_name(object_name: string): boolean {
  return LEG_SKIN_REGION_NAMES.has(object_name.replace(/\.[lr]$/, ""));
}
