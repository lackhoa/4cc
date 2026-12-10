// The output of the two head fits as the pages compute them, for comparing before and after
// a change to the fit code (plan-body-landmarks.md step 4):
//  - fit-head-to-loomis-girl (and fit-hairline-to-loomis-girl): fitted_document_from_landmarks
//    on documents/skull-zanatomy.json with fit-landmarks/loomis-school-girl.json;
//  - fit-head-to-native-head: native_head_fit on documents/skull-zanatomy.json (prepared
//    by scan_head_prepared_for_native_fit) and documents/native-head.json with
//    fit-landmarks/native-head.json; and its write button's
//    corrected_head_document_from_landmarks, whose refusal is printed.
// Writes each fitted document's full text (vertices, stroke handles, stored landmark_fits)
// into <output directory> and prints its sha256. Run it before and after the change and
// compare the files byte for byte. Reads only; writes nothing under documents/.
// Usage (from tablet/):
//   npx --no-install tsx tmp/check_head_fits_unchanged.ts <output directory>
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { default_camera } from "../src/camera";
import { corrected_head_document_from_landmarks, corrected_head_document_text } from "../src/corrected_head_document";
import { TabletDocument, empty_document } from "../src/document";
import { fitted_document_from_landmarks } from "../src/landmark_fit";
import { FitLandmarksFile } from "../src/loomis_girl_plate";
import { NativeHeadLandmarksFile, native_head_fit, scan_head_prepared_for_native_fit } from "../src/native_head_fit";
import { apply_document_state, serialize_document_state } from "../src/persistence";

const TABLET_DIRECTORY = `${import.meta.dirname}/..`;

function read_document(name: string): TabletDocument {
  const path = `${TABLET_DIRECTORY}/documents/${name}.json`;
  const tablet_document = empty_document();
  if (!apply_document_state(readFileSync(path, "utf8"), tablet_document, default_camera())) throw new Error(`could not read ${path}`);
  console.log(`read ${path}: ${tablet_document.vertices.length} vertices, ${tablet_document.strokes.length} strokes`);
  return tablet_document;
}

function write_and_hash(output_directory: string, file_name: string, text: string): void {
  const path = `${output_directory}/${file_name}`;
  writeFileSync(path, text);
  const hash = createHash("sha256").update(text).digest("hex");
  console.log(`${file_name}: ${text.length} bytes, sha256 ${hash}`);
}

function main(): void {
  const [output_directory] = process.argv.slice(2);
  if (output_directory === undefined) throw new Error("usage: npx --no-install tsx tmp/check_head_fits_unchanged.ts <output directory>");
  mkdirSync(output_directory, { recursive: true });

  const scan_head = read_document("skull-zanatomy");
  const native_head = read_document("native-head");

  const loomis_file = JSON.parse(readFileSync(`${TABLET_DIRECTORY}/fit-landmarks/loomis-school-girl.json`, "utf8")) as FitLandmarksFile;
  const loomis_fitted = fitted_document_from_landmarks(scan_head, loomis_file);
  if (loomis_fitted === null) throw new Error("the Loomis girl fit has no warp");
  write_and_hash(output_directory, "loomis-school-girl-fit.json", serialize_document_state(loomis_fitted, default_camera()));

  const native_file = JSON.parse(readFileSync(`${TABLET_DIRECTORY}/fit-landmarks/native-head.json`, "utf8")) as NativeHeadLandmarksFile;
  // What the page fit-head-to-native-head shows. Its write path
  // (corrected_head_document_from_landmarks) adds only a check on top, which can refuse.
  const native_fit = native_head_fit(scan_head_prepared_for_native_fit(scan_head), native_head, native_file, native_file.stiffness);
  if (native_fit.fitted_document === null) throw new Error("the native head fit has no warp");
  console.log(`native head fit: ${native_fit.placed_landmarks.length} landmarks placed, ${native_fit.unplaced_landmark_messages.length} not placed`);
  write_and_hash(output_directory, "native-head-fit.json", serialize_document_state(native_fit.fitted_document, default_camera()));
  write_and_hash(output_directory, "native-head-fit-placed-landmarks.json", JSON.stringify(native_fit, (key, value) => (key === "fitted_document" ? undefined : value), 1));
  try {
    const corrected = corrected_head_document_from_landmarks(scan_head, native_head, native_file);
    write_and_hash(output_directory, "native-head-corrected-document.json", corrected_head_document_text(corrected.corrected_head));
  } catch (error) {
    console.log(`corrected_head_document_from_landmarks refused: ${(error as Error).message}`);
  }
}

main();
