// Checks the search for where an on-surface line crosses patch borders
// (plan-five-sided-patch-surface.md step 4), on made-up flat patches in the z = 0 plane.
// Run from tablet/: npx tsx tmp/check_split_patches.ts
import { StrokeId, add_straight_stroke, set_stroke_world_handle_offsets, stroke_by_id } from "../src/document";
import { v3 } from "../src/math";
import { SplitCrossing, on_surface_line_crossings, split_part_refusal, split_parts } from "../src/patch_split";
import { build_document, expect, finish } from "./merge_patches_test_documents";

// Squares side by side along x, each 4 wide: square k is [4k, 4k + 4] x [0, 4].
// Lines are named "left k", "bottom k", "top k", and "right k" (= "left k+1").
function squares(count: number) {
  const built = build_document();
  const bottom = Array.from({ length: count + 1 }, (_, k) => built.point(4 * k, 0));
  const top = Array.from({ length: count + 1 }, (_, k) => built.point(4 * k, 4));
  const names = new Map<StrokeId, string>();
  const name = (id: StrokeId, text: string) => { names.set(id, text); return id; };
  const uprights = bottom.map((b, k) => name(built.line(b, top[k]), `x=${4 * k}`));
  for (let k = 0; k < count; k++) {
    const b = name(built.line(bottom[k], bottom[k + 1]), `bottom ${k}`);
    const t = name(built.line(top[k], top[k + 1]), `top ${k}`);
    built.patch([b, uprights[k + 1], t, uprights[k]]);
  }
  const vertex_names = new Map<number, string>();
  bottom.forEach((v, k) => vertex_names.set(v, `(${4 * k},0)`));
  top.forEach((v, k) => vertex_names.set(v, `(${4 * k},4)`));
  return { built, doc: built.doc, names, vertex_names };
}

type Squares = ReturnType<typeof squares>;

function on_surface_line(s: Squares, from: [number, number], to: [number, number]): StrokeId {
  const id = add_straight_stroke(s.doc, s.built.point(...from), s.built.point(...to), "skull");
  stroke_by_id(s.doc, id).on_surface = true;
  return id;
}

const round = (x: number) => Math.round(x * 100) / 100;

// One crossing as text: the border place, the patches before/after (by index), and whether run on.
function describe(s: Squares, crossing: SplitCrossing): string {
  const patch_index = (id: number | null) => (id === null ? "-" : String(s.doc.patches.findIndex((p) => p.id === id)));
  const place = crossing.border.kind === "vertex"
    ? `corner ${s.vertex_names.get(crossing.border.vertex) ?? `v${crossing.border.vertex}`}`
    : `${s.names.get(crossing.border.stroke)} @ (${round(crossing.position.x)},${round(crossing.position.y)})`;
  return `${place} ${patch_index(crossing.before)}>${patch_index(crossing.after)}${crossing.run_on ? " run on" : ""}`;
}

function crossings_of(s: Squares, line: StrokeId): string[] {
  return on_surface_line_crossings(s.doc, line).map((c) => describe(s, c));
}

{
  const s = squares(1);
  const line = on_surface_line(s, [-1, 2], [5, 2]);
  expect("one patch, both ends past it", crossings_of(s, line), ["x=0 @ (0,2) ->0", "x=4 @ (4,2) 0>-"]);
}

{
  const s = squares(2);
  const line = on_surface_line(s, [-1, 2], [9, 2]);
  expect("two patches side by side", crossings_of(s, line), ["x=0 @ (0,2) ->0", "x=4 @ (4,2) 0>1", "x=8 @ (8,2) 1>-"]);
}

{
  const s = squares(2);
  const line = on_surface_line(s, [-1, 2], [6, 3]);
  // The end at (6, 3) runs on along (7, 1) per unit of x: it arrives at (8, 3.29).
  expect("ending inside a patch", crossings_of(s, line), ["x=0 @ (0,2.14) ->0", "x=4 @ (4,2.71) 0>1", "x=8 @ (8,3.29) 1>- run on"]);
}

{
  const s = squares(1);
  const line = on_surface_line(s, [1, 1], [3, 2]);
  expect("both ends inside one patch", crossings_of(s, line), ["x=0 @ (0,0.5) ->0 run on", "x=4 @ (4,2.5) 0>- run on"]);
}

{
  const s = squares(1);
  const line = on_surface_line(s, [2, 0], [2.5, 5]);
  expect("an end held on the rim", crossings_of(s, line), ["bottom 0 @ (2,0) ->0", "top 0 @ (2.4,4) 0>-"]);
}

{
  const s = squares(1);
  const line = on_surface_line(s, [-1, -1], [5, 5]);
  expect("crossing at a corner", crossings_of(s, line), ["corner (0,0) ->0", "corner (4,4) 0>-"]);
}

{
  const s = squares(2);
  const line = on_surface_line(s, [2, 1], [2, 3]);
  // A U: out of square 0 into square 1 and back. Handles at (7, 1) and (7, 3).
  set_stroke_world_handle_offsets(stroke_by_id(s.doc, line), s.doc, { d0: v3(5, -2 / 3, 0), d3: v3(5, 2 / 3, 0) });
  const got = crossings_of(s, line);
  expect("crossing one border twice: the borders", got.map((text) => text.replace(/ @ .*? /, " ")), [
    "x=0 ->0 run on", "x=4 0>1", "x=4 1>0", "x=0 0>- run on",
  ]);
}

{
  // An end that already is a corner: kept as it is.
  const s = squares(1);
  const corner = s.doc.patches[0] && stroke_by_id(s.doc, s.doc.patches[0].strokes[0]).p0_vertex; // (0,0)
  const id = add_straight_stroke(s.doc, corner, s.built.point(5, 3), "skull");
  stroke_by_id(s.doc, id).on_surface = true;
  const crossings = on_surface_line_crossings(s.doc, id);
  expect("an end on a corner: the line's own vertex", crossings[0].border, { kind: "vertex", vertex: corner });
  expect("an end on a corner: all", crossings.map((c) => describe(s, c)), ["corner (0,0) ->0", "x=4 @ (4,2.4) 0>-"]);
}

{
  // Q22 A: the U above dips into square 1 and back. Every crossing cuts; the dip's part has
  // both ends on one border line and is refused, the two parts on square 0 are not.
  const s = squares(2);
  const line = on_surface_line(s, [2, 1], [2, 3]);
  set_stroke_world_handle_offsets(stroke_by_id(s.doc, line), s.doc, { d0: v3(5, -2 / 3, 0), d3: v3(5, 2 / 3, 0) });
  const parts = split_parts(on_surface_line_crossings(s.doc, line));
  expect("a dip into the neighbour: the parts", parts.map((part) => `${s.doc.patches.findIndex((p) => p.id === part.patch)}: ${split_part_refusal(s.doc, part) ?? "ok"}`), [
    "0: ok", "1: both ends of the line are on one border line", "0: ok",
  ]);
}

{
  // Q21 A: two patches that share no border line and lie over each other in a strip
  // (square 1 starts at x = 3.5, a hair above square 0, as on the skull). The crossing is
  // on square 0's own border only, so the part on square 1 is refused.
  const built = build_document();
  const names = new Map<StrokeId, string>();
  const square = (x0: number, z: number, name: string) => {
    const [a, b, c, d] = [built.point(x0, 0, z), built.point(x0 + 4, 0, z), built.point(x0 + 4, 4, z), built.point(x0, 4, z)];
    const lines = [built.line(a, b), built.line(b, c), built.line(c, d), built.line(d, a)];
    names.set(lines[1], `${name} right`);
    names.set(lines[3], `${name} left`);
    built.patch(lines);
  };
  square(0, 0, "square 0");
  square(3.5, 0.001, "square 1");
  const line = add_straight_stroke(built.doc, built.point(-1, 2), built.point(9, 2), "skull");
  stroke_by_id(built.doc, line).on_surface = true;
  const crossings = on_surface_line_crossings(built.doc, line);
  expect("patches over each other: the crossings", crossings.map((c) => (c.border.kind === "line" ? `${names.get(c.border.stroke)} @ ${round(c.position.x)}` : "a corner")), [
    "square 0 left @ 0", "square 0 right @ 4", "square 1 right @ 7.5",
  ]);
  expect("patches over each other: the parts", split_parts(crossings).map((part) => `${built.doc.patches.findIndex((p) => p.id === part.patch)}: ${split_part_refusal(built.doc, part) ?? "ok"}`), [
    "0: ok", "1: an end of the line is not on the patch's border",
  ]);
}

{
  // A line not on surface has no crossings.
  const s = squares(1);
  const line = on_surface_line(s, [-1, 2], [5, 2]);
  delete stroke_by_id(s.doc, line).on_surface;
  expect("not on surface: nothing", crossings_of(s, line), []);
}

finish();

