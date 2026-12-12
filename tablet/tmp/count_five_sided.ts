// Lists the patches with five or more lines in a document file, to pick the trial copy.
// Run: npx tsx tmp/count_five_sided.ts <path>
import { readFileSync } from "node:fs";
const doc = JSON.parse(readFileSync(process.argv[2], "utf8")).document;
for (const p of doc.patches.filter((p: any) => p.strokes.length >= 5)) console.log(p.id, "layer", doc.strokes.find((s: any) => s.id === p.strokes[0]).layer);
console.log("patches", doc.patches.length, "five or more:", doc.patches.filter((p: any) => p.strokes.length >= 5).map((p: any) => `${p.id}(${p.strokes.length})`).join(" "));
