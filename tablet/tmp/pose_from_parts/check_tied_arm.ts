// posed_copy_from_parts on every head and arm of the dribble: the same numbers as the usual copy, sources unchanged, shared lines refuse a write;
// and null once the arm is tied to the rest of her (in memory only). Run: npx tsx tmp/pose_from_parts/check_tied_arm.ts
import fs from "node:fs";
import { build_all_patches, document_with_both_halves_stored, posed_copy_from_parts, posed_copy_of, prepare_both_halves_at_rest } from "../../src/posed_copy";
import { ball_of_animations, animations_that_are_on, held_pose_values_at_frame } from "../../src/animation";
const read = (): any => { const file = JSON.parse(fs.readFileSync("documents/character-1.json", "utf8")); return file.document ?? file; };
const dribble = read().animations.find((a: any) => a.name === "dribble"); const values = Array.from({ length: dribble.frame_count }, (_, f) => held_pose_values_at_frame(dribble, f) as any);
const distinct = (list: any[]) => [...new Map(list.map((x) => [JSON.stringify(x), x])).values()];
const heads = distinct(values.map((v) => ({ yaw_turns: v.head_yaw_turns, nod_turns: v.head_nod_turns, roll_turns: v.head_roll_turns }))).filter((h) => h.yaw_turns || h.nod_turns || h.roll_turns);
const arms = distinct(values.map((v) => ({ elbow_turns: v.arm_elbow_turns, forearm_twist_turns: v.arm_forearm_twist_turns, wrist_turns: v.arm_wrist_turns })));
const zero = { yaw_turns: 0, nod_turns: 0, roll_turns: 0 }, zero_arm = { elbow_turns: 0, forearm_twist_turns: 0, wrist_turns: 0 };
let failures = 0; const check = (ok: boolean, what: string) => { console.log(ok ? "ok  " : "FAIL", what); if (!ok) failures++; };
const numbers = (d: any) => JSON.stringify([d.vertices, d.strokes.map((s: any) => [s.id, s.d0, s.d3, s.moved_shape_handle_offsets ?? 0])]);
function rest_with(tie: ((d: any) => void) | null): any { const d = read(); const rest: any = document_with_both_halves_stored(d, ball_of_animations(animations_that_are_on(d.animations))); tie?.(rest); prepare_both_halves_at_rest(rest); return rest; }
const arm_only = (rest: any, arm: any) => { const c = posed_copy_of(rest, { head: zero, right_arm: arm }); build_all_patches(c); return c; };
const pair = (arm_copy: any, head: any) => { const c = posed_copy_of(arm_copy, { head, right_arm: zero_arm }); build_all_patches(c); return c; };
const rest = rest_with(null); const arm_copies = arms.map((a) => arm_only(rest, a));
let compared = 0, wrong = 0, sources_changed = 0; let last: any = null;
for (const head of heads) {
  const source = pair(arm_copies[0], head); const before = numbers(source);
  for (let a = 1; a < arms.length; a++) { const arm_before = numbers(arm_copies[a]); const parts = posed_copy_from_parts(source, arm_copies[a]); compared++; if (parts === null || numbers(parts) !== numbers(pair(arm_copies[a], head))) wrong++; if (numbers(source) !== before || numbers(arm_copies[a]) !== arm_before) sources_changed++; last = parts; }
}
check(compared === heads.length * (arms.length - 1) && wrong === 0, `${compared} pairs (${heads.length} heads, ${arms.length} arms) have the usual copy's numbers`); check(sources_changed === 0, "no source copy was changed");
let threw = false; try { last.strokes[5].d0 = { x: 1, y: 1, z: 1 }; } catch { threw = true; } check(threw, "a write to a shared line throws");
const moved = new Set<number>(); arm_copies[1].vertices.forEach((v: any, i: number) => { if (v.position.x !== arm_copies[0].vertices[i].position.x) moved.add(v.id); });
const free_line = (d: any, layer: string) => { const pinned = new Set(d.vertex_pins.flatMap((p: any) => [p.vertex]).concat(d.vertex_surface_pins.map((p: any) => p.vertex))); const sides = new Set(d.patches.flatMap((p: any) => p.strokes)); return d.strokes.find((s: any) => s.layer === layer && !s.on_surface && !sides.has(s.id) && !pinned.has(s.p3_vertex) && !pinned.has(s.p0_vertex) && (layer !== "arm" || moved.has(s.p0_vertex))); };
const ties: Record<string, (d: any) => void> = {
  "a hair line ends on a forearm point": (d) => { free_line(d, "hair").p3_vertex = [...moved][0]; },
  "a hair point is pinned to an arm line": (d) => { d.vertex_pins = [...d.vertex_pins, { ...d.vertex_pins[0], vertex: free_line(d, "hair").p3_vertex, host_stroke: d.strokes.find((s: any) => s.layer === "arm" && moved.has(s.p0_vertex)).id }]; },
  "a hair point is pinned to an arm surface": (d) => { const arm = new Set(d.strokes.filter((s: any) => s.layer === "arm").map((s: any) => s.id)); d.vertex_surface_pins = [...d.vertex_surface_pins, { ...d.vertex_surface_pins[0], vertex: free_line(d, "hair").p3_vertex, patch: d.patches.find((p: any) => p.strokes.every((id: number) => arm.has(id) && moved.has(d.strokes.find((s: any) => s.id === id).p0_vertex))).id, u: 0.5, v: 0.5 }]; },
  "a moving arm surface has a hair line as a side": (d) => { const by_id = new Map<number, any>(d.strokes.map((s: any) => [s.id, s])); const patch = d.patches.find((p: any) => p.strokes.every((id: number) => by_id.get(id).layer === "arm" && moved.has(by_id.get(id).p0_vertex))); by_id.get(patch.strokes[0]).layer = "hair"; },
};
for (const [what, tie] of Object.entries(ties)) { const r = rest_with(tie); const parts = posed_copy_from_parts(pair(arm_only(r, arms[0]), heads[0]), arm_only(r, arms[1])); check(parts === null, `null when ${what}`); }
console.log(failures === 0 ? "all passed" : `${failures} failed`); process.exit(failures === 0 ? 0 : 1);
