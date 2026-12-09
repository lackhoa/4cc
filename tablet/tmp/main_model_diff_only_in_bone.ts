// Scratch check after a browser save on the one-bone page: the main model changed only in
// one bone. Puts the bone's part of `before` back into `after`; the result must be `before`,
// byte for byte (as the server writes it, JSON.stringify(file, null, 1)).
// Run: npx tsx tmp/main_model_diff_only_in_bone.ts <before.json> <after.json> <bone name>
import fs from "node:fs";
import type { TabletDocument } from "../src/document";
import { bone_part_of_main_model, replace_bone_part_of_main_model } from "../src/main_model_bone_part";

// Several bones: "<bone>,<bone>".
const [before_path, after_path, bone_names_text] = process.argv.slice(2);
type DocumentFile = { version: number; camera: unknown; document: TabletDocument };
const before_text = fs.readFileSync(before_path, "utf8");
const before = JSON.parse(before_text) as DocumentFile;
const after = JSON.parse(fs.readFileSync(after_path, "utf8")) as DocumentFile;
const bone_names = bone_names_text.split(",");
for (const bone_name of bone_names) put_old_part_back(bone_name);

function put_old_part_back(bone_name: string): void {
const before_part = bone_part_of_main_model(before.document, bone_name);
const after_part = bone_part_of_main_model(after.document, bone_name);
const changed_vertices = after_part.vertices.filter((vertex) => {
  const old = before_part.vertices.find((candidate) => candidate.id === vertex.id);
  return old === undefined || JSON.stringify(old) !== JSON.stringify(vertex);
});
console.log(`${bone_name}: ${before_part.strokes.length} -> ${after_part.strokes.length} lines, ${before_part.patches.length} -> ${after_part.patches.length} patches; changed or new vertices: ${changed_vertices.map((vertex) => vertex.id).join(", ") || "none"}`);
const changed_strokes = after_part.strokes.filter((stroke) => JSON.stringify(stroke) !== JSON.stringify(before_part.strokes.find((candidate) => candidate.id === stroke.id)));
console.log(`${bone_name}: changed or new lines: ${changed_strokes.map((stroke) => stroke.id).join(", ") || "none"}`);

// The counters may have moved only if the part added items: put them back too.
replace_bone_part_of_main_model(after.document, bone_name, before_part);
}
after.document.next_vertex_id = before.document.next_vertex_id;
after.document.next_stroke_id = before.document.next_stroke_id;
after.document.next_patch_id = before.document.next_patch_id;
const same = JSON.stringify(after, null, 1) === before_text;
console.log(same ? `ok: outside ${bone_names_text}, the main model is unchanged (byte-equal after putting the old parts back)` : `FAIL: the main model differs outside ${bone_names_text}`);
process.exit(same ? 0 : 1);
