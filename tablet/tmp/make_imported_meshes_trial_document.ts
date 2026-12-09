// Makes the trial document of plan-bones-as-imported-meshes.md step 2: a copy of this
// checkout's main model (documents/skull-zanatomy.json) under the name
// `tmp-imported-meshes-trial`, with a list of imported meshes: two leg bones, an arm bone,
// a rib, the hip bone (stored side) and a midline bone. Run from tablet/:
//   npx tsx tmp/make_imported_meshes_trial_document.ts
import { readFileSync, writeFileSync } from "node:fs";
import { default_camera } from "../src/camera";
import { ImportedMesh, empty_document } from "../src/document";
import { apply_document_state, serialize_document_state } from "../src/persistence";

const MAIN_MODEL_PATH = `${import.meta.dirname}/../documents/skull-zanatomy.json`;
const TRIAL_DOCUMENT_PATH = `${import.meta.dirname}/../documents/tmp-imported-meshes-trial.json`;

const tablet_document = empty_document();
const camera = default_camera();
if (!apply_document_state(readFileSync(MAIN_MODEL_PATH, "utf8"), tablet_document, camera)) throw new Error(`could not read ${MAIN_MODEL_PATH}`);
const imported_meshes: ImportedMesh[] = ["Femur.l", "Tibia.l", "Humerus.l", "Fifth rib.l", "Hip bone.l", "Body of sternum"].map((object_name) => ({ reference_file: "z-anatomy-body-skeleton.obj", object_name }));
tablet_document.imported_meshes = imported_meshes;
const json = serialize_document_state(tablet_document, camera);
writeFileSync(TRIAL_DOCUMENT_PATH, json);
console.log(`wrote ${TRIAL_DOCUMENT_PATH}: ${json.length} bytes, ${imported_meshes.length} imported meshes, mirrored across midline: ${tablet_document.is_mirrored_across_midline === true}`);
