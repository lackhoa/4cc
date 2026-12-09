// Checks the model file's list of imported meshes (plan-bones-as-imported-meshes.md, step 1):
//   1. every document in documents/ reads and writes back byte-identical (the app's own
//      read, apply_document_state, and its own write, serialize_document_state), so a file
//      without the list reads as before and no new key appears in it;
//   2. a document with a list keeps it through write, read, write (byte-identical the second
//      time), through an undo snapshot (history.ts), and through a read into a document
//      that had a list before (the list does not leak from the previous document).
// Nothing under documents/ is written. Run from tablet/:
//   npx tsx tmp/imported_meshes_document_round_trip_check.ts [<more documents directory>...]
// Each extra directory (e.g. another checkout's tablet/documents) is only read, for part 1.
import { readdirSync, readFileSync } from "node:fs";
import { default_camera } from "../src/camera";
import { ImportedMesh, empty_document } from "../src/document";
import { begin_history_step, create_history_state, end_history_step, undo } from "../src/history";
import { apply_document_state, serialize_document_state } from "../src/persistence";

const DOCUMENTS_DIRECTORY = "documents";
let failure_count = 0;

function check(is_ok: boolean, what: string): void {
  console.log(`${is_ok ? "ok  " : "FAIL"} ${what}`);
  if (!is_ok) failure_count++;
}

function read_then_write(json: string): string {
  const tablet_document = empty_document();
  const camera = default_camera();
  if (!apply_document_state(json, tablet_document, camera)) throw new Error("read failed");
  return serialize_document_state(tablet_document, camera);
}

// 1. Every document as it is in the worktree, and in the directories given.
const documents_directories = [DOCUMENTS_DIRECTORY, ...process.argv.slice(2)];
function check_document_writes_back_byte_identical(file_path: string): void {
  const bytes_on_disk = readFileSync(file_path, "utf8");
  const bytes_written = read_then_write(bytes_on_disk);
  let difference = "";
  if (bytes_written !== bytes_on_disk) {
    let first_difference = 0;
    while (bytes_written[first_difference] === bytes_on_disk[first_difference]) first_difference++;
    difference = `: ${bytes_on_disk.length} bytes on disk, ${bytes_written.length} written, first difference at byte ${first_difference}: on disk ${JSON.stringify(bytes_on_disk.slice(first_difference, first_difference + 40))}, written ${JSON.stringify(bytes_written.slice(first_difference, first_difference + 40))}`;
  }
  check(bytes_written === bytes_on_disk, `${file_path} reads and writes back byte-identical (${bytes_on_disk.length} bytes)${difference}`);
}
for (const documents_directory of documents_directories) {
  for (const file_name of readdirSync(documents_directory).filter((name) => name.endsWith(".json")).sort()) {
    check_document_writes_back_byte_identical(`${documents_directory}/${file_name}`);
  }
}

// 2. A document with a list: the main model with three pointers.
const imported_meshes_of_trial: ImportedMesh[] = [
  { reference_file: "z-anatomy-body-skeleton.obj", object_name: "Femur.l" },
  { reference_file: "z-anatomy-body-skeleton.obj", object_name: "Hip bone.l" },
  { reference_file: "z-anatomy-body-skeleton.obj", object_name: "Body of sternum" },
];
const main_model_document = empty_document();
const main_model_camera = default_camera();
if (!apply_document_state(readFileSync(`${DOCUMENTS_DIRECTORY}/skull-zanatomy.json`, "utf8"), main_model_document, main_model_camera)) throw new Error("main model read failed");
main_model_document.imported_meshes = imported_meshes_of_trial.map((imported_mesh) => ({ ...imported_mesh }));
const first_write = serialize_document_state(main_model_document, main_model_camera);
check(first_write.includes("\"imported_meshes\""), "a document with a list writes the key");
const document_read_back = empty_document();
const camera_read_back = default_camera();
check(apply_document_state(first_write, document_read_back, camera_read_back), "the written document reads");
check(JSON.stringify(document_read_back.imported_meshes) === JSON.stringify(imported_meshes_of_trial), `the list reads back the same: ${JSON.stringify(document_read_back.imported_meshes)}`);
const second_write = serialize_document_state(document_read_back, camera_read_back);
check(second_write === first_write, `write, read, write is byte-identical (${first_write.length} bytes)`);

// Through an undo: the history snapshot keeps the list.
const history = create_history_state();
begin_history_step(history, document_read_back);
document_read_back.strokes.pop();
end_history_step(history, document_read_back, "test edit");
undo(history, document_read_back);
check(serialize_document_state(document_read_back, camera_read_back) === first_write, "after an edit and its undo the document writes the same bytes, list included");

// A document without the list read into the same document object: the old list is gone.
const document_without_list_json = readFileSync(`${DOCUMENTS_DIRECTORY}/native-head.json`, "utf8");
check(apply_document_state(document_without_list_json, document_read_back, camera_read_back), "a document without a list reads into the one that had a list");
check(document_read_back.imported_meshes === undefined, "the previous document's list does not stay");
check(serialize_document_state(document_read_back, camera_read_back) === document_without_list_json, "and it writes back byte-identical");

console.log(failure_count === 0 ? "all checks passed" : `${failure_count} check(s) FAILED`);
process.exit(failure_count === 0 ? 0 : 1);
