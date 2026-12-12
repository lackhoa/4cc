// Reads documents/five-sided-trial.json after step 7's browser check: patch 88 gone,
// the new patches, their side counts and fill, and the line count. Run: npx tsx tmp/inspect_trial_split.ts
import { readFileSync } from "node:fs";
import { TabletDocument } from "../src/document";
import { resolve_patch_fill } from "../src/patch";
const doc = JSON.parse(readFileSync("documents/five-sided-trial.json", "utf8")).document as TabletDocument;
const newest = [...doc.patches].sort((a, b) => b.id - a.id).slice(0, 4);
console.log("patches", doc.patches.length, "strokes", doc.strokes.length, "has 88", doc.patches.some((p) => p.id === 88));
for (const p of newest) console.log(p.id, "lines", p.strokes.join(","), "filled", resolve_patch_fill(p, doc) !== null);
