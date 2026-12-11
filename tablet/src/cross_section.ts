// The cross-section (plan-hide-mirrored-side-of-reference.md): the box of the view that is
// drawn, set by up to six cuts, two per direction of the body. What lies outside it is cut
// away: not drawn (render.ts), and not there for the pen (the picks of sketchpad.ts).
import { V3 } from "./math";

// The box that stays drawn. A side without a cut is CROSS_SECTION_FAR away. Where a
// `CrossSection | null` is asked for, null = nothing is cut away.
export type CrossSection = { lowest: V3; highest: V3 };

// Farther than anything drawn (meters), and small enough for the shader's numbers.
const CROSS_SECTION_FAR = 1000;

// A cut is named after the end of the body it hides, from the outside in.
export const CUT_NAMES = ["right", "left", "front", "back", "top", "bottom"] as const;
export type CutName = (typeof CUT_NAMES)[number];

// Where each cut is along its direction, in world meters; null = off.
export type CrossSectionCuts = Record<CutName, number | null>;

// The three directions, each with its cut at the low end and its cut at the high end: +x is
// the body's left, +y its top, +z its front.
export type CrossSectionDirection = { axis: "x" | "y" | "z"; label: string; low_cut: CutName; high_cut: CutName };
export const CROSS_SECTION_DIRECTIONS: CrossSectionDirection[] = [
  { axis: "x", label: "side to side", low_cut: "right", high_cut: "left" },
  { axis: "z", label: "front to back", low_cut: "back", high_cut: "front" },
  { axis: "y", label: "top to bottom", low_cut: "bottom", high_cut: "top" },
];

export function no_cuts(): CrossSectionCuts {
  return { right: null, left: null, front: null, back: null, top: null, bottom: null };
}

// The box of `cuts`; null when all six are off.
export function cross_section_of_cuts(cuts: CrossSectionCuts): CrossSection | null {
  if (CUT_NAMES.every((name) => cuts[name] === null)) return null;
  return {
    lowest: { x: cuts.right ?? -CROSS_SECTION_FAR, y: cuts.bottom ?? -CROSS_SECTION_FAR, z: cuts.back ?? -CROSS_SECTION_FAR },
    highest: { x: cuts.left ?? CROSS_SECTION_FAR, y: cuts.top ?? CROSS_SECTION_FAR, z: cuts.front ?? CROSS_SECTION_FAR },
  };
}

// `cross_section` as seen through camera_of_side (edit_mode.ts): on the mirrored side what is
// stored stands for its mirrored picture, so the box is mirrored instead.
export function cross_section_of_side(cross_section: CrossSection | null, is_mirrored_side: boolean): CrossSection | null {
  if (cross_section === null || !is_mirrored_side) return cross_section;
  const { lowest, highest } = cross_section;
  return { lowest: { ...lowest, x: -highest.x }, highest: { ...highest, x: -lowest.x } };
}

export function is_cut_away(cross_section: CrossSection | null, point: V3): boolean {
  if (cross_section === null) return false;
  const { lowest, highest } = cross_section;
  return point.x < lowest.x || point.x > highest.x
    || point.y < lowest.y || point.y > highest.y
    || point.z < lowest.z || point.z > highest.z;
}

// The part of the straight segment from `start` to `end` that is drawn, its two ends as
// fractions of the segment (0 at `start`, 1 at `end`); null when all of it is cut away.
export function drawn_part_of_segment(cross_section: CrossSection, start: V3, end: V3): { from: number; to: number } | null {
  const { lowest, highest } = cross_section;
  let from = 0;
  let to = 1;
  for (const axis of ["x", "y", "z"] as const) {
    const step = end[axis] - start[axis];
    if (step === 0) {
      if (start[axis] < lowest[axis] || start[axis] > highest[axis]) return null;
      continue;
    }
    const at_lowest = (lowest[axis] - start[axis]) / step;
    const at_highest = (highest[axis] - start[axis]) / step;
    from = Math.max(from, Math.min(at_lowest, at_highest));
    to = Math.min(to, Math.max(at_lowest, at_highest));
    if (from > to) return null;
  }
  return { from, to };
}
