// One-off: rewrite every documents/*.json as document format version 7 the way the app
// does it (apply_document_state converts on load, serialize_document_state is what a save
// writes), keeping the files as they were in tmp/before-style-units/. Then loads each
// written file again and checks that a version 7 file comes back unchanged (no second
// conversion). Run from tablet/: tsx tmp/convert_documents_to_version_7.ts
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { default_camera } from "../src/camera";
import { empty_document } from "../src/document";
import { apply_document_state, serialize_document_state } from "../src/persistence";

const DOCUMENTS_DIRECTORY = "documents";
const BACKUP_DIRECTORY = "tmp/before-style-units";

function loaded_and_saved(json: string): string {
  const tablet_document = empty_document();
  const camera = default_camera();
  if (!apply_document_state(json, tablet_document, camera)) throw new Error("load failed");
  return serialize_document_state(tablet_document, camera);
}

mkdirSync(BACKUP_DIRECTORY, { recursive: true });
let failures = 0;
for (const file_name of readdirSync(DOCUMENTS_DIRECTORY).filter((name) => name.endsWith(".json")).sort()) {
  const file_path = `${DOCUMENTS_DIRECTORY}/${file_name}`;
  const backup_path = `${BACKUP_DIRECTORY}/${file_name}`;
  const before = readFileSync(file_path, "utf8");
  const version_before = JSON.parse(before).version;
  if (version_before === 7) {
    console.log(`${file_name}: already version 7, left alone`);
    continue;
  }
  // A backup is never overwritten: a second run must not replace the old file with a
  // converted one.
  if (!existsSync(backup_path)) copyFileSync(file_path, backup_path);
  const converted = loaded_and_saved(before);
  writeFileSync(file_path, converted);
  const reloaded = loaded_and_saved(converted);
  const comes_back_unchanged = reloaded === converted;
  if (!comes_back_unchanged) failures += 1;
  console.log(`${file_name}: version ${version_before} -> ${JSON.parse(converted).version}, ${before.length} -> ${converted.length} chars, reload unchanged: ${comes_back_unchanged}`);
}
console.log(failures === 0 ? "all converted documents reload unchanged" : `${failures} document(s) changed on reload`);
process.exit(failures === 0 ? 0 : 1);
