// Small documents built in code for the "merge patches" checks (check_merge_patches_step1.ts,
// check_merge_patches_step2.ts). Straight lines between points in the z = 0 plane, or
// around a square tube along z.
import { SKULL_BONE_ID, StrokeId, TabletDocument, VertexId, add_patch, add_straight_stroke, add_vertex, empty_document, smooth_strokes } from "../src/document";
import { resolve_patch_fill } from "../src/patch";
import { v3 } from "../src/math";

export type BuiltDocument = {
  doc: TabletDocument;
  point: (x: number, y: number, z?: number) => VertexId;
  line: (a: VertexId, b: VertexId) => StrokeId;
  patch: (strokes: StrokeId[], bone?: string) => number;
};

export function build_document(): BuiltDocument {
  const doc = empty_document();
  return {
    doc,
    point: (x, y, z = 0) => add_vertex(doc, v3(x, y, z), SKULL_BONE_ID),
    line: (a, b) => add_straight_stroke(doc, a, b, "skull"),
    patch: (strokes, bone) => {
      const id = add_patch(doc, strokes);
      if (bone !== undefined) doc.patches[doc.patches.length - 1].converted_from_reference_bone = bone;
      return id;
    },
  };
}

let failures = 0;
let passes = 0;
export function expect(label: string, actual: unknown, wanted: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(wanted);
  if (ok) passes++;
  else failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${label}: ${JSON.stringify(actual)}${ok ? "" : ` (wanted ${JSON.stringify(wanted)})`}`);
}
export function expect_true(label: string, actual: boolean): void {
  expect(label, actual, true);
}
export function finish(): void {
  console.log(`\n${passes} passed, ${failures} failed`);
  if (failures > 0) process.exit(1);
}

export function filled_patch_count(doc: TabletDocument): number {
  return doc.patches.filter((patch) => resolve_patch_fill(patch, doc) !== null).length;
}

export function counts(doc: TabletDocument): { patches: number; lines: number; points: number } {
  return { patches: doc.patches.length, lines: doc.strokes.length, points: doc.vertices.length };
}

// A square tube along z: `rings` rings of 4 points (z = 0, 1, 2, ...), each ring 4 lines
// around, 4 lengthwise lines between neighbouring rings, and a quad patch in each cell.
// The lengthwise lines are smooth-knotted where they meet at a ring, as the bone converter
// writes them (main model Femur.l), so a patch made of two cells still has 4 sides.
export type Tube = {
  built: BuiltDocument;
  ring_points: VertexId[][]; // [ring][corner]
  ring_lines: StrokeId[][]; // [ring][side]: ring_points[r][k] to ring_points[r][k + 1]
  lengthwise_lines: StrokeId[][]; // [row between ring r and r + 1][corner k]
  cell_patches: number[][]; // [row][side]
};

export function build_tube(rings: number, bone?: string): Tube {
  const built = build_document();
  const corners: [number, number][] = [[1, 1], [-1, 1], [-1, -1], [1, -1]];
  const ring_points = Array.from({ length: rings }, (_, r) => corners.map(([x, y]) => built.point(x, y, r)));
  const ring_lines = ring_points.map((points) => points.map((point, k) => built.line(point, points[(k + 1) % 4])));
  const lengthwise_lines = Array.from({ length: rings - 1 }, (_, r) => ring_points[r].map((point, k) => built.line(point, ring_points[r + 1][k])));
  const cell_patches = lengthwise_lines.map((row, r) => row.map((_, k) => built.patch([ring_lines[r][k], lengthwise_lines[r][(k + 1) % 4], ring_lines[r + 1][k], lengthwise_lines[r][k]], bone)));
  for (let r = 1; r < rings - 1; r++) for (let k = 0; k < 4; k++) smooth_strokes(built.doc, lengthwise_lines[r - 1][k], lengthwise_lines[r][k]);
  return { built, ring_points, ring_lines, lengthwise_lines, cell_patches };
}
