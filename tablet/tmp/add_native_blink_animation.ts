// Writes the native head's idle loop (tmp/native_blink_animation.ts, named `idle_blink`) into
// a document file's `animations`: an entry of the same name is replaced, every other entry is
// kept. The file goes through the app's own load and save (apply_document_state,
// serialize_document_state), and is written only when everything but `animations` comes out
// exactly as it went in (refused otherwise, for example for a file of an older format
// version, which the load converts). Re-running is a no-op.
//   npx tsx tmp/add_native_blink_animation.ts <document path>
// Node-only (no dev server).
import fs from "node:fs";
import { default_camera } from "../src/camera";
import { TabletDocument, empty_document } from "../src/document";
import { apply_document_state, serialize_document_state } from "../src/persistence";
import { native_blink_animation } from "./native_blink_animation";

function refuse(reason: string): never {
  console.error(`refused: ${reason}; the file is not changed`);
  process.exit(1);
}

// The file's text with `document.animations` taken out, for comparing everything else.
function document_text_without_animations(text: string): string {
  const parsed = JSON.parse(text);
  delete parsed.document.animations;
  return JSON.stringify(parsed);
}

const document_path = process.argv[2];
if (document_path === undefined) {
  console.error("usage: npx tsx tmp/add_native_blink_animation.ts <document path>");
  process.exit(2);
}
const original_text = fs.readFileSync(document_path, "utf8");
const tablet_document: TabletDocument = empty_document();
const camera = default_camera();
if (!apply_document_state(original_text, tablet_document, camera)) refuse(`${document_path} does not load`);
console.log(`loaded ${document_path}: ${tablet_document.animations.length} animation(s): ${tablet_document.animations.map((animation) => animation.name).join(", ")}`);

const animation = native_blink_animation();
const same_name_index = tablet_document.animations.findIndex((candidate) => candidate.name === animation.name);
if (same_name_index === -1) {
  tablet_document.animations.push(animation);
  console.log(`added animation ${animation.name}`);
} else {
  tablet_document.animations[same_name_index] = animation;
  console.log(`replaced animation ${animation.name} (entry ${same_name_index})`);
}
const new_text = serialize_document_state(tablet_document, camera);
if (new_text === original_text) {
  console.log(`${document_path} already holds this animation; nothing written`);
  process.exit(0);
}
if (document_text_without_animations(new_text) !== document_text_without_animations(original_text)) {
  refuse("loading and saving the file changes more than its animations");
}

// The loaded result is what was meant to be stored.
const reloaded_document: TabletDocument = empty_document();
if (!apply_document_state(new_text, reloaded_document, default_camera())) refuse("the new text does not load");
const reloaded_animation = reloaded_document.animations.find((candidate) => candidate.name === animation.name);
if (JSON.stringify(reloaded_animation) !== JSON.stringify(animation)) refuse("the reloaded animation differs from the one written");

fs.writeFileSync(document_path, new_text);
const original_line_count = original_text.split("\n").length;
const new_line_count = new_text.split("\n").length;
console.log(`wrote ${document_path}: ${reloaded_document.animations.length} animation(s), ${original_line_count} -> ${new_line_count} lines`);
