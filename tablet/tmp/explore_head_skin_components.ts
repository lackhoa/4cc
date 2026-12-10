// Exploration: after the search grid turned the inward pieces round, which pieces still
// have sampled triangles that face inward by the ray-parity test, and what are they.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse_obj_mesh_raw, reference_mesh_from_positions } from "../src/reference";
import { build_mesh_search_grid, welded_vertex_of_corner } from "../src/mesh_search_grid";
import { ray_crossings } from "../src/mesh_outward_winding";

const here = path.dirname(fileURLToPath(import.meta.url));
const file_name = process.argv[2] ?? "z-anatomy-head-skin_head.obj";
const raw = parse_obj_mesh_raw(fs.readFileSync(path.join(here, "../../data/reference-models", file_name), "utf8"))!;
const grid = build_mesh_search_grid(reference_mesh_from_positions(raw.positions, raw.triangle_indices));
const corners = grid.corners;
const triangle_count = grid.triangle_count;
const vertex_of_corner = welded_vertex_of_corner(corners, triangle_count);
// pieces as in mesh_outward_winding (recomputed here plainly)
const edge_users = new Map<string, number[]>();
for (let t = 0; t < triangle_count; t++) for (let c = 0; c < 3; c++) {
  const u = vertex_of_corner[3 * t + c], v = vertex_of_corner[3 * t + (c + 1) % 3];
  const key = `${Math.min(u, v)},${Math.max(u, v)}`;
  if (!edge_users.has(key)) edge_users.set(key, []);
  edge_users.get(key)!.push(t);
}
const parent = Array.from({ length: triangle_count }, (_, t) => t);
const find = (t: number): number => { while (parent[t] !== t) { parent[t] = parent[parent[t]]; t = parent[t]; } return t; };
for (const ts of edge_users.values()) if (ts.length === 2) parent[find(ts[0])] = find(ts[1]);
const pieces = new Map<number, number[]>();
for (let t = 0; t < triangle_count; t++) { const r = find(t); if (!pieces.has(r)) pieces.set(r, []); pieces.get(r)!.push(t); }
const tips: [number, number, number][] = [[0.0123, 0.0071, -0.0097], [-0.031, 0.022, 0.017], [0.019, -0.027, 0.029]];
function faces_inward(t: number): boolean {
  const at = t * 9;
  const ab = [corners[at + 3] - corners[at], corners[at + 4] - corners[at + 1], corners[at + 5] - corners[at + 2]];
  const ac = [corners[at + 6] - corners[at], corners[at + 7] - corners[at + 1], corners[at + 8] - corners[at + 2]];
  let n = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
  const l = Math.hypot(n[0], n[1], n[2]); n = n.map((x) => x / l);
  const o = [0, 1, 2].map((k) => (corners[at + k] + corners[at + 3 + k] + corners[at + 6 + k]) / 3 + n[k] * 0.02);
  let votes = 0;
  for (const tip of tips) if (ray_crossings(corners, triangle_count, o[0], o[1], o[2], n[0] + tip[0], n[1] + tip[1], n[2] + tip[2]) % 2 === 1) votes++;
  return votes >= 2;
}
let shown = 0;
for (const ts of pieces.values()) {
  const step = Math.max(1, Math.floor(ts.length / 9));
  let inward = 0, sampled = 0;
  for (let i = 0; i < ts.length; i += step) { sampled++; if (faces_inward(ts[i])) inward++; }
  const names = [...new Set(ts.map((t) => raw.triangle_object_names[t]))];
  const xs = ts.map((t) => corners[t * 9]);
  const mean_x = xs.reduce((a, b) => a + b, 0) / xs.length;
  // closed: every edge of the piece has a partner in the piece
  const in_piece = new Set(ts);
  let is_closed = true;
  for (const t of ts) for (let c = 0; c < 3; c++) {
    const u = vertex_of_corner[3 * t + c], v = vertex_of_corner[3 * t + (c + 1) % 3];
    const users = edge_users.get(`${Math.min(u, v)},${Math.max(u, v)}`)!;
    if (users.filter((other) => other !== t && in_piece.has(other)).length === 0) is_closed = false;
  }
  let volume = 0;
  for (const t of ts) {
    const a = t * 9;
    volume += corners[a] * (corners[a + 4] * corners[a + 8] - corners[a + 5] * corners[a + 7]) - corners[a + 1] * (corners[a + 3] * corners[a + 8] - corners[a + 5] * corners[a + 6]) + corners[a + 2] * (corners[a + 3] * corners[a + 7] - corners[a + 4] * corners[a + 6]);
  }
  const kind = is_closed ? `closed, volume ${(volume / 6).toFixed(0)}` : "open";
  if (is_closed && volume < 0) console.log(`  left with negative volume after the fix: piece of ${ts.length} triangles (${names.slice(0, 3).join(", ")}), volume ${(volume / 6).toFixed(0)}, mean x ${mean_x.toFixed(1)}, ${inward}/${sampled} samples inward`);
  if (inward * 2 > sampled && shown++ < 25) console.log(`piece of ${ts.length} triangles (${names.slice(0, 3).join(", ")}), ${kind}, mean x ${mean_x.toFixed(1)}: ${inward}/${sampled} samples inward`);
}
console.log(`${pieces.size} pieces, ${shown} with an inward sample`);
