// Adds the large bones of plan-bones-as-imported-meshes.md Q4 to a document's list of
// imported meshes (ImportedMesh): upper arm, forearm, thigh, lower leg, kneecap, hip bone,
// collarbone, shoulder blade, the twelve ribs and the three parts of the breastbone; since
// Q11 also the sacrum, the coccyx and the costal cartilages of the first ten ribs (37
// objects; the hyoid stays a reference bone). Only the stored side (`.l`) and midline
// objects are listed; the other side is the mirror image. An input that already has a
// list gets it replaced by this one.
// Prints the list and every object of the skeleton file it leaves out, grouped.
// The document is read and written by the app's own read and write; the written file must
// differ from the input only by the `imported_meshes` key (strokes, patches and the `bones`
// table untouched, Q7), else nothing is written. Run from tablet/:
//   npx tsx tmp/add_large_bones_as_imported_meshes.ts <input document path> <output document path>
import { readFileSync, writeFileSync } from "node:fs";
import { default_camera } from "../src/camera";
import { ImportedMesh, empty_document } from "../src/document";
import { apply_document_state, serialize_document_state } from "../src/persistence";

const SKELETON_FILE_NAME = "z-anatomy-body-skeleton.obj";
const SKELETON_FILE_PATH = `${import.meta.dirname}/../../data/reference-models/${SKELETON_FILE_NAME}`;

// The object names, as on the `o` lines of the skeleton file.
const LARGE_BONE_OBJECT_NAMES = [
  "Humerus.l", // upper arm
  "Radius.l", // forearm
  "Ulna.l",
  "Femur.l", // thigh
  "Tibia.l", // lower leg
  "Fibula.l",
  "Patella.l", // kneecap
  "Hip bone.l", // pelvis
  "Sacrum", // the back of the pelvis, midline (Q11)
  "Coccyx",
  "Clavicle.l", // collarbone
  "Scapula.l", // shoulder blade
  "First rib.l",
  "Second rib.l",
  "Third rib.l",
  "Fourth rib.l",
  "Fifth rib.l",
  "Sixth rib.l",
  "Seventh rib.l",
  "Eighth rib.l",
  "Ninth rib.l",
  "Tenth rib.l",
  "Eleventh rib.l",
  "Twelfth rib.l",
  "Costal cartilage of first rib.l", // the cartilages of the first ten ribs (Q11)
  "Costal cartilage of second rib.l",
  "Costal cartilage of third rib.l",
  "Costal cartilage of fourth rib.l",
  "Costal cartilage of fifth rib.l",
  "Costal cartilage of sixth rib.l",
  "Costal cartilage of seventh rib.l",
  "Costal cartilage of eighth rib.l",
  "Costal cartilage of ninth rib.l",
  "Costal cartilage of tenth rib.l",
  "Manubrium of sternum", // breastbone, midline
  "Body of sternum",
  "Xiphoid process",
];

const [input_path, output_path] = process.argv.slice(2);
if (input_path === undefined || output_path === undefined) throw new Error("usage: npx tsx tmp/add_large_bones_as_imported_meshes.ts <input document path> <output document path>");

const object_names_of_file = readFileSync(SKELETON_FILE_PATH, "utf8").split("\n").filter((line) => line.startsWith("o ")).map((line) => line.slice(2).trim());
console.log(`${SKELETON_FILE_NAME}: ${object_names_of_file.length} objects`);
const missing_object_names = LARGE_BONE_OBJECT_NAMES.filter((object_name) => !object_names_of_file.includes(object_name));
if (missing_object_names.length > 0) throw new Error(`not objects of ${SKELETON_FILE_NAME}: ${missing_object_names.join(", ")}`);

// What is left out, by group: the other side's objects are only counted.
const left_out_by_group: Record<string, string[]> = { vertebrae: [], hand: [], foot: [], other: [] };
let mirrored_side_object_count = 0;
for (const object_name of object_names_of_file) {
  if (LARGE_BONE_OBJECT_NAMES.includes(object_name)) continue;
  if (object_name.endsWith(".r")) {
    mirrored_side_object_count++;
    continue;
  }
  const is_vertebra = object_name.startsWith("Vertebra ") || object_name.startsWith("Atlas") || object_name.startsWith("Axis");
  const is_hand_bone = object_name.includes("of hand") || object_name.includes("metacarpal") || /^(Scaphoid|Lunate|Triquetrum|Pisiform|Trapezium|Trapezoid|Capitate|Hamate) bone/.test(object_name);
  const is_foot_bone = object_name.includes("of foot") || object_name.includes("metatarsal") || /^(Calcaneus|Talus|Cuboid bone|Navicular bone|Medial cuneiform|Intermediate cuneiform|Lateral cuneiform)/.test(object_name);
  if (is_vertebra) left_out_by_group.vertebrae.push(object_name);
  else if (is_hand_bone) left_out_by_group.hand.push(object_name);
  else if (is_foot_bone) left_out_by_group.foot.push(object_name);
  else left_out_by_group.other.push(object_name);
}

console.log(`\nimported meshes (${LARGE_BONE_OBJECT_NAMES.length}):`);
for (const object_name of LARGE_BONE_OBJECT_NAMES) console.log(`  ${object_name}`);
console.log(`\nleft out (${mirrored_side_object_count} ".r" objects not counted below: each is the mirror image of its ".l" one):`);
for (const [group, object_names] of Object.entries(left_out_by_group)) console.log(`  ${group} (${object_names.length}): ${object_names.join(", ")}`);

const input_text = readFileSync(input_path, "utf8");
const tablet_document = empty_document();
const camera = default_camera();
if (!apply_document_state(input_text, tablet_document, camera)) throw new Error(`could not read ${input_path}`);
if (tablet_document.imported_meshes !== undefined) console.log(`\n${input_path} already lists ${tablet_document.imported_meshes.length} imported meshes; the list is replaced`);

// The app's read and write must give back the input as it is, so that the only change the
// output has is the new list.
const input_text_written_by_app = serialize_document_state(tablet_document, camera);
if (input_text_written_by_app !== input_text && tablet_document.imported_meshes === undefined) throw new Error(`${input_path} does not read and write back byte-identical; nothing written`);

const imported_meshes: ImportedMesh[] = LARGE_BONE_OBJECT_NAMES.map((object_name) => ({ reference_file: SKELETON_FILE_NAME, object_name }));
tablet_document.imported_meshes = imported_meshes;
const output_text = serialize_document_state(tablet_document, camera);

// The output with the key taken out must be the input.
const output_without_list = JSON.parse(output_text);
delete output_without_list.document.imported_meshes;
const input_without_list = JSON.parse(input_text);
delete input_without_list.document.imported_meshes;
if (JSON.stringify(output_without_list, null, 1) !== JSON.stringify(input_without_list, null, 1)) throw new Error("the output differs from the input by more than the imported_meshes key; nothing written");
console.log(`\ncheck: the output without "imported_meshes" is the input (${input_text.length} bytes; strokes ${tablet_document.strokes.length}, patches ${tablet_document.patches.length}, bones ${tablet_document.bones.length})`);

writeFileSync(output_path, output_text);
console.log(`wrote ${output_path}: ${output_text.length} bytes, ${imported_meshes.length} imported meshes`);
