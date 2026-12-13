// Node check for the auto patch search (src/auto_patch.ts,
// ~/notes/tasks/autodraw_auto_patch/plan-auto-patch.md step 2). Kept out of tmp/ so it is not
// lost like tmp/check_patch_close.ts was. Run from tablet/:
//   node_modules/.bin/esbuild checks/check_auto_patch.ts --bundle --platform=node --format=esm --outfile=tmp/check_auto_patch.mjs && node tmp/check_auto_patch.mjs
// The last part counts, on a copy of skull-zanatomy in memory, how often the search gives a
// patch back when one of its lines is taken as the closing line. Those are numbers, not
// pass or fail.

import { readFileSync } from "node:fs";
import { default_camera } from "../src/camera";
import { SKULL_BONE_ID, StrokeId, TabletDocument, VertexPin, add_patch, add_straight_stroke, add_stroke, add_vertex, empty_document, pin_vertex_to_stroke, stroke_by_id } from "../src/document";
import { add_auto_patches, auto_patch_sides } from "../src/auto_patch";
import { chain_into_loop } from "../src/patch";
import { apply_document_state } from "../src/persistence";
import { v3 } from "../src/math";

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : `: ${detail}`}`);
}

function fixture() {
  const doc = empty_document();
  const point = (x: number, y: number) => add_vertex(doc, v3(x, y, 0), SKULL_BONE_ID);
  const line = (a: number, b: number) => add_straight_stroke(doc, a, b, "skull");
  const pinned = (x: number, y: number, host: StrokeId) => {
    const vertex = point(x, y);
    pin_vertex_to_stroke(doc, vertex, host);
    return vertex;
  };
  return { doc, point, line, pinned };
}

function sides_text(doc: TabletDocument, line: StrokeId): string {
  return auto_patch_sides(doc, line).map((side) => ("strokes" in side ? `patch [${side.strokes.join(",")}]` : `refused (${side.reason})`)).join("; ") || "no loop";
}

function same_set(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && [...a].sort((x, y) => x - y).every((value, i) => value === [...b].sort((x, y) => x - y)[i]);
}

// Figure steps 1-3: a ring of loose lines, the line that closes it makes a patch (Q1 A).
{
  const { doc, point, line } = fixture();
  const a = point(0, 0), b = point(4, 0), c = point(4, 4), d = point(0, 4);
  const ab = line(a, b), bc = line(b, c), cd = line(c, d);
  const da = line(d, a);
  const text = sides_text(doc, da);
  const made = add_auto_patches(doc, da);
  check("loose square closed by its fourth line makes one patch", made.length === 1 && same_set(doc.patches[0].strokes, [ab, bc, cd, da]), text);
  check("the closing line is the patch's first line (its layer)", doc.patches[0]?.strokes[0] === da);
}

// A loose triangle makes a patch too (the old feature refused it).
{
  const { doc, point, line } = fixture();
  const a = point(0, 0), b = point(4, 0), c = point(2, 3);
  line(a, b);
  line(b, c);
  const ca = line(c, a);
  check("loose triangle makes one patch", add_auto_patches(doc, ca).length === 1, sides_text(doc, ca));
}

// Figure steps 4-6: three lines out from a square patch's side; the third closes a loop beside it.
{
  const { doc, point, line } = fixture();
  const a = point(0, 0), b = point(4, 0), c = point(4, 4), d = point(0, 4);
  const ab = line(a, b), bc = line(b, c), cd = line(c, d), da = line(d, a);
  add_patch(doc, [ab, bc, cd, da]);
  const e = point(8, 0), f = point(8, 4);
  const be = line(b, e), ef = line(e, f);
  const fc = line(f, c);
  const text = sides_text(doc, fc);
  const made = add_auto_patches(doc, fc);
  check("loop beside a patch makes one patch", made.length === 1 && same_set(doc.patches[1].strokes, [fc, bc, be, ef]), text);
}

// Ends pinned inside a patch's side.
{
  const { doc, point, line, pinned } = fixture();
  const a = point(0, 0), b = point(4, 0), c = point(4, 4), d = point(0, 4);
  const ab = line(a, b), bc = line(b, c), cd = line(c, d), da = line(d, a);
  add_patch(doc, [ab, bc, cd, da]);
  const p = pinned(1, 0, ab), q = pinned(3, 0, ab);
  const x = point(1, -3), y = point(3, -3);
  line(p, x);
  line(x, y);
  const yq = line(y, q);
  const text = sides_text(doc, yq);
  check("loop on pinned points of a side makes one patch", add_auto_patches(doc, yq).length === 1, text);
  const read = chain_into_loop(doc.patches[1]?.strokes.map((id) => stroke_by_id(doc, id)) ?? [], doc);
  const host = read?.find((piece) => piece.stroke.id === ab);
  check("  it uses only the part of the side between the pins", host !== undefined && Math.abs(Math.min(host.start.t, host.end.t) - 0.25) < 1e-6 && Math.abs(Math.max(host.start.t, host.end.t) - 0.75) < 1e-6);
}

// Figure steps 7-8: a line across a patch, between two points of its border: both loops lie on it.
{
  const { doc, point, line } = fixture();
  const a = point(0, 0), b = point(4, 0), c = point(4, 4), d = point(0, 4);
  const ab = line(a, b), bc = line(b, c), cd = line(c, d), da = line(d, a);
  add_patch(doc, [ab, bc, cd, da]);
  const ac = line(a, c);
  check("line across a patch, corner to corner, makes nothing", add_auto_patches(doc, ac).length === 0, sides_text(doc, ac));
}

// A V drawn on top of a patch, closed back onto its side.
{
  const { doc, point, line } = fixture();
  const a = point(0, 0), b = point(4, 0), c = point(4, 4), d = point(0, 4);
  const ab = line(a, b), bc = line(b, c), cd = line(c, d), da = line(d, a);
  add_patch(doc, [ab, bc, cd, da]);
  const e = point(2, 2);
  line(a, e);
  const eb = line(e, b);
  check("a V on top of a patch makes nothing", add_auto_patches(doc, eb).length === 0, sides_text(doc, eb));
}

// Figure steps 9-10 (Q2 A): a foot line cuts a bare triangle in two: a patch on each side.
{
  const { doc, point, line, pinned } = fixture();
  const a = point(0, 0), b = point(4, 0), v = point(1, 3);
  const ab = line(a, b);
  line(a, v);
  line(b, v);
  const f = pinned(1, 0, ab);
  const vf = line(v, f);
  const text = sides_text(doc, vf);
  check("foot line across a bare triangle makes two patches", add_auto_patches(doc, vf).length === 2, text);
}

// Q2 A: a line between opposite corners of a bare ring of four.
{
  const { doc, point, line } = fixture();
  const a = point(0, 0), b = point(4, 0), c = point(4, 4), d = point(0, 4);
  line(a, b);
  line(b, c);
  line(c, d);
  line(d, a);
  const ac = line(a, c);
  check("diagonal of a bare square makes two patches", add_auto_patches(doc, ac).length === 2, sides_text(doc, ac));
}

// Of two loops on one side, the one with fewer parts wins.
{
  const { doc, point, line } = fixture();
  const a = point(0, 0), b = point(4, 0), c = point(4, 4), d = point(0, 4), e = point(-4, 2);
  const ab = line(a, b), bc = line(b, c);
  line(d, e);
  line(e, a);
  const cd = line(c, d);
  const da = line(d, a);
  // ab bc cd + da (4 parts) beats ab bc cd + de ea (5 parts) on the same side; the other
  // side of da has de ea (3 parts).
  const sides = auto_patch_sides(doc, da);
  const made = sides.filter((side) => "strokes" in side).map((side) => ("strokes" in side ? side.strokes : []));
  check("fewer parts wins on a side", made.some((strokes) => same_set(strokes, [da, ab, bc, cd])), sides_text(doc, da));
}

// Parts inside a surface (on two patches) are never used: a closing line whose only loop
// runs along a shared line makes nothing.
{
  const { doc, point, line } = fixture();
  const a = point(0, 0), b = point(4, 0), c = point(4, 4), d = point(0, 4), e = point(8, 0), f = point(8, 4);
  const ab = line(a, b), bc = line(b, c), cd = line(c, d), da = line(d, a), be = line(b, e), ef = line(e, f), fc = line(f, c);
  add_patch(doc, [ab, bc, cd, da]);
  add_patch(doc, [bc, be, ef, fc]);
  const g = point(4, 8);
  line(c, g);
  // Fin: c-g out of the surface, g back to b would need bc (shared): no loop that way.
  const gb = line(g, b);
  const sides = auto_patch_sides(doc, gb);
  const uses_bc = sides.some((side) => side.loop.some((piece) => piece.stroke.id === bc));
  check("a shared line is never part of a loop", !uses_bc, sides_text(doc, gb));
}

// A patch stores lines, not parts: a ring of two curved lines, cut by a line between a point
// on each, has the same three lines on both sides. One patch only.
{
  const { doc, point, pinned } = fixture();
  const a = point(0, 0), b = point(4, 0);
  const upper = add_stroke(doc, a, b, v3(0, 3, 0), v3(0, 3, 0), "skull");
  const lower = add_stroke(doc, a, b, v3(0, -3, 0), v3(0, -3, 0), "skull");
  const p = pinned(2, 2.25, upper), q = pinned(2, -2.25, lower);
  const pq = add_straight_stroke(doc, p, q, "skull");
  const text = sides_text(doc, pq);
  const made = add_auto_patches(doc, pq);
  check("ring of two lines cut in two makes one patch", made.length === 1, text);
  const read = chain_into_loop([pq, upper, lower].map((id) => stroke_by_id(doc, id)), doc);
  console.log(`     read back of {pq, upper, lower}: ${read === null ? "null" : read.map((piece) => `${piece.stroke.id}[${piece.start.t.toFixed(2)}-${piece.end.t.toFixed(2)}]`).join(" ")}`);
}

// A closing line on the midline of a mirrored document: only the stored side has lines.
{
  const { doc, point, line } = fixture();
  doc.is_mirrored_across_midline = true;
  const a = point(0, 0), b = point(3, 0), c = point(3, 4), d = point(0, 4);
  line(a, b);
  line(b, c);
  line(c, d);
  const da = line(d, a);
  check("closing line on the midline makes the stored side's patch", add_auto_patches(doc, da).length === 1, sides_text(doc, da));
}

// A line with no loop through it.
{
  const { doc, point, line } = fixture();
  const a = point(0, 0), b = point(4, 0), c = point(4, 4);
  line(a, b);
  const bc = line(b, c);
  check("a line that closes nothing makes nothing", add_auto_patches(doc, bc).length === 0 && auto_patch_sides(doc, bc).length === 0);
}

// skull-zanatomy, read-only, in memory: for each patch, take the patch away, name one of its
// lines the closing line, and see whether the search gives the patch back.
{
  const source = empty_document();
  if (!apply_document_state(readFileSync("documents/skull-zanatomy.json", "utf8"), source, default_camera())) throw new Error("load failed");
  const counts = { back: 0, other: 0, refused: 0, nothing: 0, no_line: 0 };
  const reasons = new Map<string, number>();
  let slowest = 0;
  const started = performance.now();
  for (const patch of source.patches) {
    const doc = structuredClone(source);
    doc.patches = doc.patches.filter((other) => other.id !== patch.id);
    // A closing line is new: no pin on it and no other patch along it.
    const pinned_hosts = new Set(doc.vertex_pins.map((pin: VertexPin) => pin.host_stroke));
    const free_line = patch.strokes.find((id) => !pinned_hosts.has(id) && !doc.patches.some((other) => other.strokes.includes(id)));
    if (free_line === undefined) {
      counts.no_line++;
      continue;
    }
    const before = performance.now();
    const sides = auto_patch_sides(doc, free_line);
    slowest = Math.max(slowest, performance.now() - before);
    const made = sides.filter((side) => "strokes" in side);
    if (made.some((side) => "strokes" in side && same_set(side.strokes, patch.strokes))) counts.back++;
    else if (made.length > 0) counts.other++;
    else if (sides.length > 0) {
      counts.refused++;
      for (const side of sides) if ("reason" in side) reasons.set(side.reason.replace(/\d+/g, "N"), (reasons.get(side.reason.replace(/\d+/g, "N")) ?? 0) + 1);
    } else counts.nothing++;
  }
  console.log(`skull-zanatomy, ${source.patches.length} patches: given back ${counts.back}, another patch ${counts.other}, refused ${counts.refused}, no loop ${counts.nothing}, no usable line (every line pinned or on another patch) ${counts.no_line}`);
  console.log(`  refusals: ${[...reasons].map(([reason, n]) => `${reason} ${n}`).join("; ") || "none"}`);
  console.log(`  slowest search ${slowest.toFixed(1)} ms, all ${(performance.now() - started).toFixed(0)} ms`);
}

console.log(failures === 0 ? "all checks pass" : `${failures} checks FAIL`);
if (failures > 0) process.exitCode = 1;
