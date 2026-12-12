// Prints the average point of each given patch's line ends in documents/five-sided-trial.json,
// to point the browser camera at it. Run: npx tsx tmp/patch_centres.ts 1052 1073
import { readFileSync } from "node:fs";
import { TabletDocument, stroke_by_id, vertex_position } from "../src/document";

const doc = JSON.parse(readFileSync("documents/five-sided-trial.json", "utf8")).document as TabletDocument;
for (const id of process.argv.slice(2).map(Number)) {
  const p = doc.patches.find((q) => q.id === id)!;
  const pts = p.strokes.flatMap((s) => { const st = stroke_by_id(doc, s)!; return [vertex_position(doc, st.p0_vertex), vertex_position(doc, st.p3_vertex)]; });
  const c = pts.reduce((a, b) => ({ x: a.x + b.x / pts.length, y: a.y + b.y / pts.length, z: a.z + b.z / pts.length }), { x: 0, y: 0, z: 0 });
  console.log(id, "lines", p.strokes.length, "centre", JSON.stringify(c));
}
