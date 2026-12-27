// Dev-server plugin: serves the git-tracked reference models (data/reference-models/,
// copies of the Google Drive originals -- the C++ driver still reads those) and persists
// tablet documents as git-tracked JSON in tablet/documents/ (plan-skull-reference.md).
//   GET  /reference/<file>        -> ../data/reference-models/<file>
//   POST /reference/<mesh>.landmarks.txt -> overwrite that sidecar with the body
//   GET  /api/documents           -> [{ name, mtime_ms, revision }]
//   GET  /api/documents/<name>    -> stored JSON, header X-Revision
//   POST /api/documents/<name>    -> write body to documents/<name>.json
//                                    (after document_backup, see document_backup.ts);
//                                    header X-Base-Revision in, X-Revision out; 409 when
//                                    the file on disk is not the revision the save is based on
//   GET|HEAD /api/main-model-bone?bone=<exact bone name> -> the bone's part of the main model
//                                    (documents/z-anatomy-man.json, src/main_model_bone_part.ts)
//                                    as a document file, header X-Revision (of the part); left
//                                    arm and leg bones only (src/limb_bone_names.ts). The one-bone
//                                    page (src/test_bone_shape_cuts_page.ts) loads and polls it.
//   POST /api/main-model-bone?bone=<name> -> body = the page's document file; its document
//                                    replaces the bone's part in the main model's file (after the
//                                    day's safety copy and document_backup). X-Base-Revision in
//                                    (the part's), X-Revision out; 409 when the bone's part is not
//                                    the revision the save is based on, 422 when the main model
//                                    cannot take the part (main_model_bone_part.ts says why)
//   POST /api/document-named-vertex?document=<name> -> body = { vertex_name, position }; moves
//                                    the one vertex of documents/<name>.json with that body
//                                    landmark name and changes nothing else (after the day's
//                                    safety copy and document_backup); 422 when refused
//                                    (handle_document_named_vertex_save says when)
//   GET  /api/fit-landmarks/<name> -> fit-landmarks/<name>.json (src/loomis_girl_plate.ts), 404 when there is none
//   POST /api/fit-landmarks/<name> -> write body to fit-landmarks/<name>.json (after document_backup)
//   GET  /api/view-state/<page>    -> view_state/<page>.json, {} when there is none (src/view_state.ts)
//   POST /api/view-state/<page>?user=<name> -> body = that user's entry, written into
//                                    view_state/<page>.json beside the other users' entries
//   GET  /api/page-view-settings/<page> -> page_view_settings/<page>.json, {} when there is none
//                                    (src/page_view_settings.ts)
//   POST /api/page-view-settings/<page> -> write body to page_view_settings/<page>.json
//   POST /api/bone-merge-remarks  -> write body (one send of the test-bone-merge-rules page) to
//                                    bone_merge_remarks/<date and time>-<bone>.json; answers
//                                    { file_name }
//   POST /api/paintovers          -> body = { name, render_png_data_url, view } (the drawing page's
//                                    "Paint over" button); makes a new paint-over folder
//                                    tmp/paintovers/<YYYY-MM-DD-HHMMSS>-<name>/ with render.png and
//                                    view.json; answers { folder_name }
//   GET  /api/paintovers/latest   -> { folder_name } of the newest paint-over folder (the last by
//                                    name), 404 when there is none
//   GET  /api/paintovers/latest/render.png -> the newest folder's render (the paint-over page)
//   POST /api/paintovers/latest/painting -> body = the bytes of a PNG (the iPad Shortcut "Send to
//                                    autodraw"); written as paintover.png in the newest folder, or
//                                    paintover-2.png, -3, ... (never overwrites); answers plain text
//                                    "Saved on the PC: <folder_name>/<file name>"
//   POST /api/animation-video     -> body = AnimationVideoRequest (src/video_player.ts); runs
//                                    export_video.mjs on this server's own page and answers with
//                                    the MP4, also kept as tmp/videos/<name>-<fps>-fps.mp4; 409
//                                    while another one is made
// A document's `revision` is the SHA-256 of its file's bytes: computed here only, never
// written to disk, and compared for equality only. A bone part's revision is the SHA-256 of
// the part's document as JSON (the camera left out: the main model's camera is not the page's).

import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { IncomingMessage, ServerResponse } from "node:http";
import { Plugin, defineConfig } from "vite";
import checker from "vite-plugin-checker";
import { default_document_backup_root, document_backup } from "./document_backup";
import type { TabletDocument } from "./src/document";
import type { AnimationVideoRequest } from "./src/video_player";
import { is_left_limb_bone_name } from "./src/limb_bone_names";
import { local_day_text, set_bone_making } from "./src/bone_making_record";
import { BonePartRefused, MAIN_MODEL_DOCUMENT_NAME, bone_part_of_main_model, replace_bone_part_of_main_model } from "./src/main_model_bone_part";
import { BODY_LANDMARK_NAMES, BodyLandmarkName } from "./src/body_landmarks";
import { body_landmark_is_on_midline } from "./src/figure_drawing_frame";

const documents_directory = path.join(path.dirname(fileURLToPath(import.meta.url)), "documents");
const fit_landmarks_directory = path.join(path.dirname(fileURLToPath(import.meta.url)), "fit-landmarks");
const reference_models_directory = path.join(path.dirname(fileURLToPath(import.meta.url)), "../data/reference-models");
// Not git-tracked (.gitignore): each page's saved view per user, written about once a second.
const view_state_directory = path.join(path.dirname(fileURLToPath(import.meta.url)), "view_state");
// Not git-tracked (.gitignore): each page's saved view settings (layers, toggles, sliders).
const page_view_settings_directory = path.join(path.dirname(fileURLToPath(import.meta.url)), "page_view_settings");
// Not git-tracked (.gitignore): the remarks sent from the test-bone-merge-rules page, one
// file per send.
const bone_merge_remarks_directory = path.join(path.dirname(fileURLToPath(import.meta.url)), "bone_merge_remarks");
// Not git-tracked (tmp/ is in .gitignore): one folder per press of "Paint over", holding the
// render, its view and the paintings sent back from the iPad.
const paintovers_directory = path.join(path.dirname(fileURLToPath(import.meta.url)), "tmp", "paintovers");

// Not git-tracked (tmp/ is in .gitignore): the exported videos, one per document and frame rate.
const videos_directory = path.join(path.dirname(fileURLToPath(import.meta.url)), "tmp", "videos");

// Document names come from URLs — restrict to a safe charset so they can never
// escape the documents directory.
function is_safe_document_name(name: string): boolean {
  return /^[A-Za-z0-9_-]{1,64}$/.test(name);
}

function send_json(response: ServerResponse, status: number, body: unknown): void {
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json");
  response.end(JSON.stringify(body));
}

function handle_reference_request(request: IncomingMessage, response: ServerResponse): void {
  const file_name = decodeURIComponent(request.url!.slice("/reference/".length));
  if (file_name !== path.basename(file_name)) {
    send_json(response, 400, { error: "bad reference file name" });
    return;
  }
  const file_path = path.join(reference_models_directory, file_name);
  if (!fs.existsSync(file_path)) {
    send_json(response, 404, { error: `no reference model ${file_name}` });
    return;
  }
  response.setHeader("Content-Type", "application/octet-stream");
  response.end(fs.readFileSync(file_path));
}

// Pages write landmarks back (skull-ball picks the glabella); only `.landmarks.txt`
// sidecars are writable, the meshes never are.
function handle_reference_landmarks_save(request: IncomingMessage, response: ServerResponse): void {
  const file_name = decodeURIComponent(request.url!.slice("/reference/".length));
  if (file_name !== path.basename(file_name) || !file_name.endsWith(".landmarks.txt")) {
    send_json(response, 400, { error: "only <mesh>.landmarks.txt files can be written" });
    return;
  }
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    fs.writeFileSync(path.join(reference_models_directory, file_name), Buffer.concat(chunks));
    send_json(response, 200, { ok: true });
  });
}

function compute_document_revision(file_bytes: Buffer): string {
  return crypto.createHash("sha256").update(file_bytes).digest("hex");
}

// What the list remembers per document: pages poll the list every 2 s, and a file whose
// modified time and size are unchanged is not hashed again.
type ListedDocumentRevision = { mtime_ms: number; size: number; revision: string };
const listed_revision_by_document_name = new Map<string, ListedDocumentRevision>();

function handle_document_list(response: ServerResponse): void {
  if (!fs.existsSync(documents_directory)) fs.mkdirSync(documents_directory);
  // Only names a page can open: not the main model's safety copies ("z-anatomy-man.before-puts-<day>").
  const entries = fs.readdirSync(documents_directory)
    .filter((file_name) => file_name.endsWith(".json") && is_safe_document_name(file_name.slice(0, -".json".length)))
    .map((file_name) => {
      const name = file_name.slice(0, -".json".length);
      const file_path = path.join(documents_directory, file_name);
      const stat = fs.statSync(file_path);
      let listed = listed_revision_by_document_name.get(name);
      if (listed === undefined || listed.mtime_ms !== stat.mtimeMs || listed.size !== stat.size) {
        listed = { mtime_ms: stat.mtimeMs, size: stat.size, revision: compute_document_revision(fs.readFileSync(file_path)) };
        listed_revision_by_document_name.set(name, listed);
      }
      return { name, mtime_ms: stat.mtimeMs, revision: listed.revision };
    });
  send_json(response, 200, entries);
}

function handle_document_load(name: string, response: ServerResponse): void {
  const file_path = path.join(documents_directory, `${name}.json`);
  if (!fs.existsSync(file_path)) {
    send_json(response, 404, { error: `no document ${name}` });
    return;
  }
  // The revision is of the very bytes sent.
  const file_bytes = fs.readFileSync(file_path);
  response.setHeader("Content-Type", "application/json");
  response.setHeader("X-Revision", compute_document_revision(file_bytes));
  response.end(file_bytes);
}

function handle_document_save(name: string, request: IncomingMessage, response: ServerResponse): void {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    const body_bytes = Buffer.concat(chunks);
    try {
      JSON.parse(body_bytes.toString("utf8")); // refuse to persist a corrupt payload
    } catch {
      send_json(response, 400, { error: "body is not valid JSON" });
      return;
    }
    if (!fs.existsSync(documents_directory)) fs.mkdirSync(documents_directory);
    const file_path = path.join(documents_directory, `${name}.json`);
    // A save replaces only the file it is based on: the sender names the revision it
    // loaded (or last saved), and anything else on disk means someone else wrote in
    // between. No header is right only for a file that does not exist yet. The other
    // server process (dev / preview) can still write between this check and the rename.
    if (fs.existsSync(file_path)) {
      const revision_on_disk = compute_document_revision(fs.readFileSync(file_path));
      if (request.headers["x-base-revision"] !== revision_on_disk) {
        console.error(`refused to save document ${name}: based on revision ${request.headers["x-base-revision"]}, the file is ${revision_on_disk}`);
        send_json(response, 409, { error: `document ${name} changed since this save's base revision`, revision: revision_on_disk });
        return;
      }
    }
    // Before the write: the backup holds the documents as they were before this edit.
    document_backup(documents_directory, fit_landmarks_directory, default_document_backup_root());
    // Temp file + rename: a reader never sees a half-written document.
    const temporary_path = `${file_path}.tmp-${process.pid}`;
    try {
      fs.writeFileSync(temporary_path, body_bytes);
      fs.renameSync(temporary_path, file_path);
    } catch (error) {
      console.error(`writing document ${name} failed`, error);
      send_json(response, 500, { error: `writing document ${name} failed: ${error}` });
      return;
    }
    response.setHeader("X-Revision", compute_document_revision(body_bytes));
    send_json(response, 200, { ok: true, mtime_ms: fs.statSync(file_path).mtimeMs });
  });
}

function handle_document_delete(name: string, response: ServerResponse): void {
  const file_path = path.join(documents_directory, `${name}.json`);
  if (!fs.existsSync(file_path)) {
    send_json(response, 404, { error: "no such document" });
    return;
  }
  fs.unlinkSync(file_path);
  send_json(response, 200, { ok: true });
}

// ---- the one-bone page's window onto the main model (plan-put-a-bone-drawing-into-the-main-model.md Q7)

const main_model_file_path = path.join(documents_directory, `${MAIN_MODEL_DOCUMENT_NAME}.json`);

// The main model's file as stored: { version, camera, document }.
type MainModelFile = { version: number; camera: unknown; document: TabletDocument };

// The parsed main model, kept while its modified time and size are unchanged: each open
// one-bone page asks for its part every 2 s. Never changed in place (a put parses the file
// again).
let main_model_read: { mtime_ms: number; size: number; file: MainModelFile } | null = null;

function main_model_file(): MainModelFile {
  const stat = fs.statSync(main_model_file_path);
  if (main_model_read === null || main_model_read.mtime_ms !== stat.mtimeMs || main_model_read.size !== stat.size) {
    main_model_read = { mtime_ms: stat.mtimeMs, size: stat.size, file: JSON.parse(fs.readFileSync(main_model_file_path, "utf8")) };
  }
  return main_model_read.file;
}

function bone_part_revision(part: TabletDocument): string {
  return crypto.createHash("sha256").update(JSON.stringify(part)).digest("hex");
}

// GET: the part as a document file, `camera` the main model's (the page keeps its own view).
// HEAD: the revision alone (the page's poll).
function handle_main_model_bone_load(bone_name: string, request: IncomingMessage, response: ServerResponse): void {
  if (!fs.existsSync(main_model_file_path)) {
    send_json(response, 404, { error: `no main model (documents/${MAIN_MODEL_DOCUMENT_NAME}.json)` });
    return;
  }
  const file = main_model_file();
  const part = bone_part_of_main_model(file.document, bone_name);
  response.setHeader("X-Revision", bone_part_revision(part));
  response.setHeader("Content-Type", "application/json");
  if (request.method === "HEAD") {
    response.end();
    return;
  }
  response.end(JSON.stringify({ version: file.version, camera: file.camera, document: part }, null, 1));
}

// The body's document replaces the bone's part of the main model. Synchronous from the
// revision check to the rename, so no other put of this server comes in between.
function handle_main_model_bone_save(bone_name: string, request: IncomingMessage, response: ServerResponse): void {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    let page_part: TabletDocument;
    try {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      page_part = body.document;
      const lists = [page_part.vertices, page_part.vertex_pins, page_part.vertex_surface_pins, page_part.smooth_knots, page_part.strokes, page_part.patches];
      const counters = [page_part.next_vertex_id, page_part.next_stroke_id, page_part.next_patch_id];
      if (body.version !== 7 || !lists.every(Array.isArray) || !counters.every(Number.isInteger)) throw new Error("not a version 7 document file");
      page_part.spheres ??= [];
      page_part.animations ??= [];
    } catch (error) {
      send_json(response, 400, { error: `body is not a document file: ${error}` });
      return;
    }
    if (!fs.existsSync(main_model_file_path)) {
      send_json(response, 404, { error: `no main model (documents/${MAIN_MODEL_DOCUMENT_NAME}.json)` });
      return;
    }
    const main_model_bytes = fs.readFileSync(main_model_file_path);
    let file: MainModelFile;
    try {
      file = JSON.parse(main_model_bytes.toString("utf8"));
    } catch (error) {
      console.error(`${MAIN_MODEL_DOCUMENT_NAME} is not JSON, nothing put`, error);
      send_json(response, 500, { error: `${MAIN_MODEL_DOCUMENT_NAME} is not JSON: ${error}` });
      return;
    }
    const old_part = bone_part_of_main_model(file.document, bone_name);
    const old_part_revision = bone_part_revision(old_part);
    // As handle_document_save: the page names the part it loaded (or last saved). Another part
    // means the bone changed elsewhere, or the main model's counters moved (the main model
    // page added something), so the page's new ids might be taken.
    if (request.headers["x-base-revision"] !== old_part_revision) {
      console.error(`refused to put ${bone_name} into ${MAIN_MODEL_DOCUMENT_NAME}: based on part revision ${request.headers["x-base-revision"]}, the part is ${old_part_revision}`);
      send_json(response, 409, { error: `${bone_name} in the main model changed since this save's base revision`, revision: old_part_revision });
      return;
    }
    let left_out: string[];
    try {
      left_out = replace_bone_part_of_main_model(file.document, bone_name, page_part).left_out;
    } catch (error) {
      // Anything else is a part the checks above let through malformed: refused alike,
      // and the server keeps running.
      const message = error instanceof BonePartRefused ? error.message : `the part could not be put: ${error}`;
      console.error(`refused to put ${bone_name} into ${MAIN_MODEL_DOCUMENT_NAME}: ${message}`);
      send_json(response, 422, { error: message });
      return;
    }
    if (left_out.length > 0) console.warn(`putting ${bone_name} into ${MAIN_MODEL_DOCUMENT_NAME} left out: ${left_out.join("; ")}`);
    // A put that really changes the part makes the bone "edited by hand" today
    // (bone_making_record.ts); a put of the part as it was leaves the record alone.
    const new_part = bone_part_of_main_model(file.document, bone_name);
    const new_part_revision = bone_part_revision(new_part);
    if (new_part_revision !== old_part_revision) set_bone_making(file.document, bone_name, "edited by hand", new Date());
    // Before the first put of each day: the main model as it was, beside it (not git-tracked,
    // not listed, not in the backups).
    const safety_copy_path = path.join(documents_directory, `${MAIN_MODEL_DOCUMENT_NAME}.before-puts-${local_day_text(new Date())}.json`);
    try {
      if (!fs.existsSync(safety_copy_path)) {
        fs.writeFileSync(safety_copy_path, main_model_bytes);
        console.log(`main model safety copy: ${safety_copy_path}`);
      }
    } catch (error) {
      console.error(`writing the main model's safety copy failed, nothing put`, error);
      send_json(response, 500, { error: `writing the main model's safety copy failed: ${error}` });
      return;
    }
    document_backup(documents_directory, fit_landmarks_directory, default_document_backup_root());
    const temporary_path = `${main_model_file_path}.tmp-${process.pid}`;
    try {
      fs.writeFileSync(temporary_path, JSON.stringify(file, null, 1));
      fs.renameSync(temporary_path, main_model_file_path);
    } catch (error) {
      console.error(`writing ${MAIN_MODEL_DOCUMENT_NAME} failed`, error);
      send_json(response, 500, { error: `writing ${MAIN_MODEL_DOCUMENT_NAME} failed: ${error}` });
      return;
    }
    console.log(`put ${bone_name} into ${MAIN_MODEL_DOCUMENT_NAME}: ${old_part.strokes.length} -> ${new_part.strokes.length} lines, ${old_part.patches.length} -> ${new_part.patches.length} patches${new_part_revision === old_part_revision ? ", part unchanged" : ""}`);
    response.setHeader("X-Revision", new_part_revision);
    send_json(response, 200, { ok: true, mtime_ms: fs.statSync(main_model_file_path).mtimeMs });
  });
}

// ---- one named body point of a document (POST /api/document-named-vertex) ------------------

// One named body point of documents/<name>.json moved: the file is read, the one vertex with
// that name gets the new position, the file is written back; nothing else in it changes. The
// marks page (pages/fit-body-to-figure-drawing/) moves the model's side of a body landmark
// with it (plan-body-landmarks.md Q8 = A).
// Body: { vertex_name, position: {x, y, z} }, the vertex's stored position. The route takes
// only a vertex on a root bone whose parent_from_bone is the identity (the 18 body points are
// on bone "skull", which is), so the stored position is the world position and the side
// rules hold in world x:
//   - the name must be one of BODY_LANDMARK_NAMES and name exactly one vertex (else 422);
//   - a midline vertex (its `midline` flag, or a midline body landmark) gets x = 0 (clamped,
//     the drag's x is dropped);
//   - a paired vertex with x < 0 is refused (422): the stored side is x >= 0, the page clamps
//     its drag there, so a negative x is a page bug, not a move to correct here.
// Synchronous from the read to the rename, so no other write of this server comes in between.
// Before the first write of each day: documents/<name>.before-puts-<day>.json (git-ignored,
// as the main model bone route).
const IDENTITY_MATRIX_16 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

type NamedVertexMove = { vertex_name: string; position: { x: number; y: number; z: number } };

function handle_document_named_vertex_save(document_name: string, request: IncomingMessage, response: ServerResponse): void {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    let move: NamedVertexMove;
    try {
      move = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const coordinates = [move.position?.x, move.position?.y, move.position?.z];
      if (typeof move.vertex_name !== "string" || !coordinates.every((coordinate) => typeof coordinate === "number" && Number.isFinite(coordinate))) throw new Error("want { vertex_name, position: {x, y, z} }");
    } catch (error) {
      send_json(response, 400, { error: `body is not a named vertex move: ${error}` });
      return;
    }
    const refuse = (message: string): void => {
      console.error(`refused to move vertex "${move.vertex_name}" of ${document_name}: ${message}`);
      send_json(response, 422, { error: message });
    };
    if (!(BODY_LANDMARK_NAMES as readonly string[]).includes(move.vertex_name)) {
      refuse("not a body landmark name (src/body_landmarks.ts BODY_LANDMARK_NAMES)");
      return;
    }
    const document_path = path.join(documents_directory, `${document_name}.json`);
    if (!fs.existsSync(document_path)) {
      send_json(response, 404, { error: `no document ${document_name}` });
      return;
    }
    const document_bytes = fs.readFileSync(document_path);
    const document_text = document_bytes.toString("utf8");
    let file: { version: number; document: TabletDocument };
    try {
      file = JSON.parse(document_text);
    } catch (error) {
      console.error(`${document_name} is not JSON, nothing moved`, error);
      send_json(response, 500, { error: `${document_name} is not JSON: ${error}` });
      return;
    }
    // NOTE: the file is written as JSON.stringify(file, null, 1), as every route here writes
    // documents. A file written otherwise would change as a whole, so it is refused.
    if (JSON.stringify(file, null, 1) !== document_text) {
      refuse(`documents/${document_name}.json is not as this server writes it (JSON with indent 1): written back it would change beyond the one vertex`);
      return;
    }
    const named_vertices = file.document.vertices.filter((vertex) => vertex.name === move.vertex_name);
    if (named_vertices.length !== 1) {
      refuse(`${named_vertices.length} vertices are named "${move.vertex_name}", want exactly 1`);
      return;
    }
    const vertex = named_vertices[0];
    const bone = file.document.bones.find((candidate) => candidate.id === vertex.bone_id);
    const is_world_frame_bone = bone !== undefined && bone.parent_id === "" && bone.parent_from_bone.length === 16 && IDENTITY_MATRIX_16.every((value, index) => bone.parent_from_bone[index] === value);
    if (!is_world_frame_bone) {
      refuse(`the vertex is on bone "${vertex.bone_id}", not a root bone whose frame is the world frame`);
      return;
    }
    const is_midline = vertex.midline === true || body_landmark_is_on_midline(move.vertex_name as BodyLandmarkName);
    if (!is_midline && move.position.x < 0) {
      refuse(`x ${move.position.x} < 0: a paired point is stored on the x >= 0 side`);
      return;
    }
    const position_before = vertex.position;
    let new_x = move.position.x;
    if (is_midline) new_x = 0;
    vertex.position = { x: new_x, y: move.position.y, z: move.position.z };
    const safety_copy_path = path.join(documents_directory, `${document_name}.before-puts-${local_day_text(new Date())}.json`);
    try {
      if (!fs.existsSync(safety_copy_path)) {
        fs.writeFileSync(safety_copy_path, document_bytes);
        console.log(`document safety copy: ${safety_copy_path}`);
      }
    } catch (error) {
      console.error(`writing the safety copy of ${document_name} failed, nothing moved`, error);
      send_json(response, 500, { error: `writing the safety copy failed: ${error}` });
      return;
    }
    document_backup(documents_directory, fit_landmarks_directory, default_document_backup_root());
    const temporary_path = `${document_path}.tmp-${process.pid}`;
    try {
      fs.writeFileSync(temporary_path, JSON.stringify(file, null, 1));
      fs.renameSync(temporary_path, document_path);
    } catch (error) {
      console.error(`writing ${document_name} failed`, error);
      send_json(response, 500, { error: `writing ${document_name} failed: ${error}` });
      return;
    }
    const position_text = (p: { x: number; y: number; z: number }): string => `(${p.x.toFixed(4)}, ${p.y.toFixed(4)}, ${p.z.toFixed(4)})`;
    console.log(`moved vertex ${vertex.id} "${move.vertex_name}" of ${document_name}: ${position_text(position_before)} -> ${position_text(vertex.position)}${is_midline ? " (midline, x = 0)" : ""}`);
    send_json(response, 200, { ok: true, vertex_id: vertex.id, position: vertex.position, mtime_ms: fs.statSync(document_path).mtimeMs });
  });
}

function handle_fit_landmarks_load(name: string, response: ServerResponse): void {
  const file_path = path.join(fit_landmarks_directory, `${name}.json`);
  if (!fs.existsSync(file_path)) {
    send_json(response, 404, { error: `no fit landmarks ${name}` });
    return;
  }
  response.setHeader("Content-Type", "application/json");
  response.end(fs.readFileSync(file_path));
}

// The last write wins: one page edits a landmark file, and it saves on every edit.
function handle_fit_landmarks_save(name: string, request: IncomingMessage, response: ServerResponse): void {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    const body_bytes = Buffer.concat(chunks);
    try {
      JSON.parse(body_bytes.toString("utf8")); // refuse to persist a corrupt payload
    } catch {
      send_json(response, 400, { error: "body is not valid JSON" });
      return;
    }
    // Before the write: the backup holds the landmarks as they were before this edit.
    document_backup(documents_directory, fit_landmarks_directory, default_document_backup_root());
    const file_path = path.join(fit_landmarks_directory, `${name}.json`);
    // Temp file + rename: a reader never sees a half-written file.
    const temporary_path = `${file_path}.tmp-${process.pid}`;
    try {
      if (!fs.existsSync(fit_landmarks_directory)) fs.mkdirSync(fit_landmarks_directory);
      fs.writeFileSync(temporary_path, body_bytes);
      fs.renameSync(temporary_path, file_path);
    } catch (error) {
      console.error(`writing fit landmarks ${name} failed`, error);
      send_json(response, 500, { error: `writing fit landmarks ${name} failed: ${error}` });
      return;
    }
    send_json(response, 200, { ok: true });
  });
}

function handle_view_state_load(page_name: string, response: ServerResponse): void {
  const file_path = path.join(view_state_directory, `${page_name}.json`);
  if (!fs.existsSync(file_path)) {
    send_json(response, 200, {});
    return;
  }
  response.setHeader("Content-Type", "application/json");
  response.end(fs.readFileSync(file_path));
}

// Read-modify-write: the body replaces this user's entry, the other users' entries stay.
// No document_backup: a page writes its view about once a second, and the file is not a
// drawing. The other server process (dev / preview) can still write between the read and
// the rename; the last write wins.
function handle_view_state_save(page_name: string, user_name: string, request: IncomingMessage, response: ServerResponse): void {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    let entry: unknown;
    try {
      entry = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch (error) {
      console.error(`refused view state of page ${page_name}, user ${user_name}: body is not valid JSON`, error);
      send_json(response, 400, { error: "body is not valid JSON" });
      return;
    }
    const entry_is_object = typeof entry === "object" && entry !== null && !Array.isArray(entry);
    if (!entry_is_object) {
      console.error(`refused view state of page ${page_name}, user ${user_name}: body is not a JSON object`);
      send_json(response, 400, { error: "body is not a JSON object" });
      return;
    }
    const file_path = path.join(view_state_directory, `${page_name}.json`);
    let entry_by_user_name: Record<string, unknown> = {};
    if (fs.existsSync(file_path)) {
      // An unreadable file is left as it is: writing would drop the other users' entries.
      try {
        entry_by_user_name = JSON.parse(fs.readFileSync(file_path, "utf8"));
      } catch (error) {
        console.error(`view state file ${file_path} is not valid JSON, not written`, error);
        send_json(response, 500, { error: `view state file of page ${page_name} is not valid JSON: ${error}` });
        return;
      }
    }
    entry_by_user_name[user_name] = entry;
    // Temp file + rename: a reader never sees a half-written file.
    const temporary_path = `${file_path}.tmp-${process.pid}`;
    try {
      if (!fs.existsSync(view_state_directory)) fs.mkdirSync(view_state_directory);
      fs.writeFileSync(temporary_path, JSON.stringify(entry_by_user_name, null, 2));
      fs.renameSync(temporary_path, file_path);
    } catch (error) {
      console.error(`writing view state of page ${page_name}, user ${user_name} failed`, error);
      send_json(response, 500, { error: `writing view state of page ${page_name} failed: ${error}` });
      return;
    }
    send_json(response, 200, { ok: true });
  });
}

function handle_page_view_settings_load(page_name: string, response: ServerResponse): void {
  const file_path = path.join(page_view_settings_directory, `${page_name}.json`);
  if (!fs.existsSync(file_path)) {
    send_json(response, 200, {});
    return;
  }
  response.setHeader("Content-Type", "application/json");
  response.end(fs.readFileSync(file_path));
}

// The body replaces the whole file. No document_backup: the file is not a drawing.
function handle_page_view_settings_save(page_name: string, request: IncomingMessage, response: ServerResponse): void {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    let settings: unknown;
    try {
      settings = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch (error) {
      console.error(`refused view settings of page ${page_name}: body is not valid JSON`, error);
      send_json(response, 400, { error: "body is not valid JSON" });
      return;
    }
    const settings_is_object = typeof settings === "object" && settings !== null && !Array.isArray(settings);
    if (!settings_is_object) {
      console.error(`refused view settings of page ${page_name}: body is not a JSON object`);
      send_json(response, 400, { error: "body is not a JSON object" });
      return;
    }
    const file_path = path.join(page_view_settings_directory, `${page_name}.json`);
    // Temp file + rename: a reader never sees a half-written file.
    const temporary_path = `${file_path}.tmp-${process.pid}`;
    try {
      if (!fs.existsSync(page_view_settings_directory)) fs.mkdirSync(page_view_settings_directory);
      fs.writeFileSync(temporary_path, JSON.stringify(settings, null, 2));
      fs.renameSync(temporary_path, file_path);
    } catch (error) {
      console.error(`writing view settings of page ${page_name} failed`, error);
      send_json(response, 500, { error: `writing view settings of page ${page_name} failed: ${error}` });
      return;
    }
    send_json(response, 200, { ok: true });
  });
}

// One send of the test-bone-merge-rules page: a JSON object with a string `bone`. Written as
// bone_merge_remarks/<date and time>-<bone>.json, the time in UTC with milliseconds and no
// colons, the bone with every character but letters, digits, `.`, `-` and `_` turned into `_`.
// Never replaces a file: the name of a file that is there already gets `-2`, `-3`, ...
function handle_bone_merge_remarks_save(request: IncomingMessage, response: ServerResponse): void {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    let remarks: unknown;
    try {
      remarks = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch (error) {
      console.error("refused bone merge remarks: body is not valid JSON", error);
      send_json(response, 400, { error: "body is not valid JSON" });
      return;
    }
    const remarks_is_object = typeof remarks === "object" && remarks !== null && !Array.isArray(remarks);
    if (!remarks_is_object) {
      console.error("refused bone merge remarks: body is not a JSON object");
      send_json(response, 400, { error: "body is not a JSON object" });
      return;
    }
    const bone = (remarks as { bone?: unknown }).bone;
    if (typeof bone !== "string" || bone === "") {
      console.error("refused bone merge remarks: no bone name");
      send_json(response, 400, { error: "the body has no bone name (field `bone`)" });
      return;
    }
    const time_text = new Date().toISOString().replace(/:/g, "-").replace("Z", "");
    const bone_text = bone.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 64);
    const base_name = `${time_text}-${bone_text}`;
    let file_name = `${base_name}.json`;
    let copy_number = 2;
    while (fs.existsSync(path.join(bone_merge_remarks_directory, file_name))) {
      file_name = `${base_name}-${copy_number}.json`;
      copy_number++;
    }
    const file_path = path.join(bone_merge_remarks_directory, file_name);
    // Temp file + rename: a reader never sees a half-written file.
    const temporary_path = `${file_path}.tmp-${process.pid}`;
    try {
      if (!fs.existsSync(bone_merge_remarks_directory)) fs.mkdirSync(bone_merge_remarks_directory);
      fs.writeFileSync(temporary_path, JSON.stringify(remarks, null, 2));
      fs.renameSync(temporary_path, file_path);
    } catch (error) {
      console.error(`writing bone merge remarks ${file_name} failed`, error);
      send_json(response, 500, { error: `writing bone merge remarks ${file_name} failed: ${error}` });
      return;
    }
    console.log(`wrote bone merge remarks ${file_name}`);
    send_json(response, 200, { file_name });
  });
}

// ---- paint-over folders (POST /api/paintovers, /api/paintovers/latest...) --------------------

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function is_png_bytes(bytes: Buffer): boolean {
  return bytes.length > PNG_SIGNATURE.length && bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE);
}

function send_plain_text(response: ServerResponse, status: number, text: string): void {
  response.statusCode = status;
  response.setHeader("Content-Type", "text/plain; charset=utf-8");
  response.end(text);
}

// The newest paint-over folder: the last by name (names start with the local date and time).
// A folder still being made has a name starting with "." and is never the newest.
function newest_paintover_folder_name(): string | null {
  if (!fs.existsSync(paintovers_directory)) return null;
  const folder_names = fs.readdirSync(paintovers_directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort();
  if (folder_names.length === 0) return null;
  return folder_names[folder_names.length - 1];
}

// "2026-12-21-181200": the local date and time, which sorts as it reads.
function local_time_for_folder_name(time: Date): string {
  const two_digits = (value: number): string => value.toString().padStart(2, "0");
  const day_text = `${time.getFullYear()}-${two_digits(time.getMonth() + 1)}-${two_digits(time.getDate())}`;
  return `${day_text}-${two_digits(time.getHours())}${two_digits(time.getMinutes())}${two_digits(time.getSeconds())}`;
}

// The folder is made under a name starting with "." and renamed once render.png and view.json
// are in it, so the paint-over page never sees a folder without its render.
function handle_paintover_create(request: IncomingMessage, response: ServerResponse): void {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    let body: { name?: unknown; render_png_data_url?: unknown; view?: unknown };
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch (error) {
      console.error("refused paint-over: body is not valid JSON", error);
      send_json(response, 400, { error: "body is not valid JSON" });
      return;
    }
    if (typeof body.name !== "string" || !is_safe_document_name(body.name)) {
      console.error(`refused paint-over: bad name ${JSON.stringify(body.name)}`);
      send_json(response, 400, { error: "bad name (letters, digits, - and _)" });
      return;
    }
    const data_url_prefix = "data:image/png;base64,";
    if (typeof body.render_png_data_url !== "string" || !body.render_png_data_url.startsWith(data_url_prefix)) {
      console.error("refused paint-over: render_png_data_url is not a PNG data URL");
      send_json(response, 400, { error: "render_png_data_url is not a PNG data URL" });
      return;
    }
    const render_bytes = Buffer.from(body.render_png_data_url.slice(data_url_prefix.length), "base64");
    if (!is_png_bytes(render_bytes)) {
      console.error("refused paint-over: the render's bytes are not a PNG");
      send_json(response, 400, { error: "the render's bytes are not a PNG" });
      return;
    }
    const base_folder_name = `${local_time_for_folder_name(new Date())}-${body.name}`;
    let folder_name = base_folder_name;
    let copy_number = 2;
    while (fs.existsSync(path.join(paintovers_directory, folder_name))) {
      folder_name = `${base_folder_name}-${copy_number}`;
      copy_number++;
    }
    const folder_path = path.join(paintovers_directory, folder_name);
    const temporary_folder_path = path.join(paintovers_directory, `.${folder_name}.tmp-${process.pid}`);
    try {
      fs.mkdirSync(temporary_folder_path, { recursive: true });
      fs.writeFileSync(path.join(temporary_folder_path, "render.png"), render_bytes);
      fs.writeFileSync(path.join(temporary_folder_path, "view.json"), JSON.stringify(body.view, null, 2));
      fs.renameSync(temporary_folder_path, folder_path);
    } catch (error) {
      console.error(`making paint-over folder ${folder_name} failed`, error);
      send_json(response, 500, { error: `making paint-over folder ${folder_name} failed: ${error}` });
      return;
    }
    console.log(`made paint-over folder ${folder_name} (render ${render_bytes.length} bytes)`);
    send_json(response, 200, { folder_name });
  });
}

function handle_paintover_latest(response: ServerResponse): void {
  const folder_name = newest_paintover_folder_name();
  if (folder_name === null) {
    send_json(response, 404, { error: "no paint-over folder yet" });
    return;
  }
  response.setHeader("Cache-Control", "no-store");
  send_json(response, 200, { folder_name });
}

function handle_paintover_latest_render(response: ServerResponse): void {
  const folder_name = newest_paintover_folder_name();
  if (folder_name === null) {
    send_plain_text(response, 404, "no paint-over folder yet");
    return;
  }
  response.setHeader("Content-Type", "image/png");
  response.setHeader("Cache-Control", "no-store");
  response.end(fs.readFileSync(path.join(paintovers_directory, folder_name, "render.png")));
}

// The body is the PNG itself, whatever the Content-Type says: the iPad Shortcut sends the file
// as the request body. Answers plain text, which the Shortcut shows in a notification.
function handle_paintover_painting_save(request: IncomingMessage, response: ServerResponse): void {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    const painting_bytes = Buffer.concat(chunks);
    if (!is_png_bytes(painting_bytes)) {
      console.error(`refused paint-over painting: ${painting_bytes.length} bytes that are not a PNG (Content-Type ${request.headers["content-type"]})`);
      send_plain_text(response, 400, `Not saved: the ${painting_bytes.length} bytes sent are not a PNG. Share the painting as PNG.`);
      return;
    }
    const folder_name = newest_paintover_folder_name();
    if (folder_name === null) {
      console.error("refused paint-over painting: no paint-over folder yet");
      send_plain_text(response, 404, "Not saved: no paint-over folder yet. Press \"Paint over\" on the PC first.");
      return;
    }
    const folder_path = path.join(paintovers_directory, folder_name);
    let file_name = "paintover.png";
    let copy_number = 2;
    while (fs.existsSync(path.join(folder_path, file_name))) {
      file_name = `paintover-${copy_number}.png`;
      copy_number++;
    }
    const file_path = path.join(folder_path, file_name);
    // Temp file + rename: a reader never sees a half-written file.
    const temporary_path = `${file_path}.tmp-${process.pid}`;
    try {
      fs.writeFileSync(temporary_path, painting_bytes);
      fs.renameSync(temporary_path, file_path);
    } catch (error) {
      console.error(`writing paint-over painting ${folder_name}/${file_name} failed`, error);
      send_plain_text(response, 500, `Not saved: writing ${folder_name}/${file_name} failed: ${error}`);
      return;
    }
    console.log(`saved paint-over painting ${folder_name}/${file_name} (${painting_bytes.length} bytes)`);
    send_plain_text(response, 200, `Saved on the PC: ${folder_name}/${file_name}`);
  });
}

// ---- a video of a document's loops (POST /api/animation-video) -------------------------------

const LONGEST_ANIMATION_VIDEO_SECONDS = 60; // every picture of it is held in memory
let animation_video_is_being_made = false;

function is_number_in_range(value: unknown, smallest: number, largest: number): boolean {
  return typeof value === "number" && value >= smallest && value <= largest;
}

function is_animation_video_request(body: Partial<AnimationVideoRequest>): body is AnimationVideoRequest {
  return typeof body.document_name === "string" && is_safe_document_name(body.document_name)
    && typeof body.view_query === "string"
    && is_number_in_range(body.seconds, 0.1, LONGEST_ANIMATION_VIDEO_SECONDS)
    && is_number_in_range(body.frames_per_second, 1, 120)
    && is_number_in_range(body.width, 100, 8000)
    && is_number_in_range(body.height, 100, 8000)
    && is_number_in_range(body.pixel_ratio, 0.1, 8);
}

function handle_animation_video(request: IncomingMessage, response: ServerResponse): void {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    let body: Partial<AnimationVideoRequest>;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch (error) {
      console.error("refused animation video: body is not valid JSON", error);
      send_json(response, 400, { error: "body is not valid JSON" });
      return;
    }
    if (!is_animation_video_request(body)) {
      console.error(`refused animation video: bad request ${JSON.stringify(body)}`);
      send_json(response, 400, { error: `bad request (a video is at most ${LONGEST_ANIMATION_VIDEO_SECONDS} s long)` });
      return;
    }
    if (animation_video_is_being_made) {
      send_json(response, 409, { error: "another one is being made, try again when it is done" });
      return;
    }
    make_animation_video(body, request.socket.localPort!, response);
  });
}

function make_animation_video(video_request: AnimationVideoRequest, port: number, response: ServerResponse): void {
  // Only the query comes from the browser: the page opened is always this server's own.
  const link = new URL(`http://localhost:${port}/draw/`);
  link.search = video_request.view_query;
  // The plain sketchpad's address does not say which document it shows.
  if (!link.searchParams.has("page")) link.searchParams.set("document", video_request.document_name);
  const output_path = path.join(videos_directory, `${video_request.document_name}-${video_request.frames_per_second}-fps.mp4`);
  const script_arguments = [
    path.join(tablet_directory, "export_video.mjs"), link.href, String(video_request.seconds),
    "--fps", String(video_request.frames_per_second), "--out", output_path,
    "--size", `${Math.round(video_request.width)}x${Math.round(video_request.height)}`, "--pixel-ratio", String(video_request.pixel_ratio),
  ];
  console.log(`making a video of ${video_request.document_name}, ${video_request.seconds.toFixed(2)} s`);
  animation_video_is_being_made = true;
  const started_at_ms = performance.now();
  const export_process = spawn(process.execPath, script_arguments, { windowsHide: true, stdio: ["ignore", "inherit", "pipe"] });
  let error_text = "";
  export_process.stderr.on("data", (chunk: Buffer) => { error_text += chunk.toString("utf8"); });
  // NOTE: "close" also comes after a process that could not start.
  export_process.on("error", (error) => { error_text += String(error); });
  export_process.on("close", (exit_code) => {
    animation_video_is_being_made = false;
    if (exit_code !== 0) {
      console.error(`video of ${video_request.document_name} failed (exit code ${exit_code}): ${error_text}`);
      send_json(response, 500, { error: error_text.trim().split("\n").at(-1) });
      return;
    }
    console.log(`made ${output_path} in ${((performance.now() - started_at_ms) / 1000).toFixed(1)} s`);
    response.setHeader("Content-Type", "video/mp4");
    response.end(fs.readFileSync(output_path));
  });
}

function tablet_api_middleware(request: IncomingMessage, response: ServerResponse, next: () => void): void {
  const url = request.url ?? "";
  if (url === "/api/bone-merge-remarks" && request.method === "POST") {
    handle_bone_merge_remarks_save(request, response);
    return;
  }
  if (url === "/api/animation-video" && request.method === "POST") {
    handle_animation_video(request, response);
    return;
  }
  // Parsed as a URL: the paint-over page asks for the render with a query string, so the
  // browser does not show an older one from its cache.
  if (url.startsWith("/api/paintovers")) {
    const paintover_path = new URL(url, "http://localhost").pathname;
    if (paintover_path === "/api/paintovers" && request.method === "POST") {
      handle_paintover_create(request, response);
      return;
    }
    if (paintover_path === "/api/paintovers/latest" && request.method === "GET") {
      handle_paintover_latest(response);
      return;
    }
    if (paintover_path === "/api/paintovers/latest/render.png" && request.method === "GET") {
      handle_paintover_latest_render(response);
      return;
    }
    if (paintover_path === "/api/paintovers/latest/painting" && request.method === "POST") {
      handle_paintover_painting_save(request, response);
      return;
    }
  }
  if (url.startsWith("/api/page-view-settings/")) {
    const page_name = decodeURIComponent(url.slice("/api/page-view-settings/".length));
    if (!is_safe_document_name(page_name)) {
      console.error(`refused view settings request ${request.method} ${url}: bad page name`);
      send_json(response, 400, { error: "bad page name" });
      return;
    }
    if (request.method === "GET") {
      handle_page_view_settings_load(page_name, response);
      return;
    }
    if (request.method === "POST") {
      handle_page_view_settings_save(page_name, request, response);
      return;
    }
  }
  // Parsed as a URL, not sliced like the routes below: a POST carries `?user=`.
  if (url.startsWith("/api/view-state/")) {
    const parsed_url = new URL(url, "http://localhost");
    const page_name = decodeURIComponent(parsed_url.pathname.slice("/api/view-state/".length));
    if (!is_safe_document_name(page_name)) {
      console.error(`refused view state request ${request.method} ${url}: bad page name`);
      send_json(response, 400, { error: "bad page name" });
      return;
    }
    if (request.method === "GET") {
      handle_view_state_load(page_name, response);
      return;
    }
    if (request.method === "POST") {
      const user_name = parsed_url.searchParams.get("user");
      if (user_name === null || !is_safe_document_name(user_name)) {
        console.error(`refused view state request ${request.method} ${url}: missing or bad user name`);
        send_json(response, 400, { error: "missing or bad user name (?user=, letters, digits, - and _)" });
        return;
      }
      handle_view_state_save(page_name, user_name, request, response);
      return;
    }
  }
  if (url.startsWith("/reference/") && request.method === "GET") {
    handle_reference_request(request, response);
    return;
  }
  if (url.startsWith("/reference/") && request.method === "POST") {
    handle_reference_landmarks_save(request, response);
    return;
  }
  if (url === "/api/documents" && request.method === "GET") {
    handle_document_list(response);
    return;
  }
  if (url.startsWith("/api/main-model-bone?")) {
    const bone_name = new URL(url, "http://localhost").searchParams.get("bone") ?? "";
    if (!is_left_limb_bone_name(bone_name)) {
      console.error(`refused main model bone request ${request.method} ${url}: not a left arm or leg bone`);
      send_json(response, 400, { error: "not a left arm or leg bone (?bone=<exact name>, ending .l)" });
      return;
    }
    if (request.method === "GET" || request.method === "HEAD") {
      handle_main_model_bone_load(bone_name, request, response);
      return;
    }
    if (request.method === "POST") {
      handle_main_model_bone_save(bone_name, request, response);
      return;
    }
  }
  if (url.startsWith("/api/document-named-vertex?") && request.method === "POST") {
    const document_name = new URL(url, "http://localhost").searchParams.get("document") ?? "";
    if (!is_safe_document_name(document_name)) {
      send_json(response, 400, { error: "bad document name (?document=<name>)" });
      return;
    }
    handle_document_named_vertex_save(document_name, request, response);
    return;
  }
  if (url.startsWith("/api/fit-landmarks/")) {
    const name = decodeURIComponent(url.slice("/api/fit-landmarks/".length));
    if (!is_safe_document_name(name)) {
      send_json(response, 400, { error: "bad fit landmarks name" });
      return;
    }
    if (request.method === "GET") {
      handle_fit_landmarks_load(name, response);
      return;
    }
    if (request.method === "POST") {
      handle_fit_landmarks_save(name, request, response);
      return;
    }
  }
  if (url.startsWith("/api/documents/")) {
    const name = decodeURIComponent(url.slice("/api/documents/".length));
    if (!is_safe_document_name(name)) {
      send_json(response, 400, { error: "bad document name" });
      return;
    }
    if (request.method === "GET") {
      handle_document_load(name, response);
      return;
    }
    if (request.method === "POST") {
      handle_document_save(name, request, response);
      return;
    }
    if (request.method === "DELETE") {
      handle_document_delete(name, response);
      return;
    }
  }
  next();
}

// Redirects (302) a page folder address without the final slash, `/draw` or
// `/pages/<name>`, to the same address with the slash, keeping the query
// string. Only GET and HEAD, and only when `<path>/index.html` exists in the
// source tree; everything else goes on to `next()`.
function redirect_page_address_without_final_slash_middleware(request: IncomingMessage, response: ServerResponse, next: () => void): void {
  if (request.method !== "GET" && request.method !== "HEAD") {
    next();
    return;
  }
  const parsed_url = new URL(request.url ?? "", "http://localhost");
  const page_path = parsed_url.pathname;
  const is_page_path = page_path === "/draw" || /^\/pages\/[A-Za-z0-9_-]+$/.test(page_path);
  if (!is_page_path) {
    next();
    return;
  }
  const index_file = path.join(tablet_directory, page_path, "index.html");
  if (!fs.existsSync(index_file)) {
    next();
    return;
  }
  response.statusCode = 302;
  response.setHeader("Location", `${page_path}/${parsed_url.search}`);
  response.end();
}

// The same API on both servers: `vite` (dev, hot-reloading — the agent's
// sandbox) and `vite preview` (serves the built dist/ to the iPad; only a
// rebuild — "deploy" — changes what it serves).
function tablet_server_plugin(): Plugin {
  return {
    name: "tablet-server",
    configureServer(server) {
      server.middlewares.use(redirect_page_address_without_final_slash_middleware);
      server.middlewares.use(tablet_api_middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(redirect_page_address_without_final_slash_middleware);
      server.middlewares.use(tablet_api_middleware);
    },
  };
}

// Preview has no live reload, so a rebuild would sit unseen until a manual refresh.
// Build only: every page gets a script that polls dist/build-id.txt and reloads when
// the page's own id in it changes; the reload waits for a held pointer
// button so a drawing stroke is never cut, and for unsaved edits to be saved. Dev
// already hot-reloads and is left alone.
// A page's id is a hash of its built HTML. That names the page's scripts and styles, whose
// file names hold a hash of their content and of what they import. So a build that changes
// nothing for a page leaves its id as it was. Files the page only fetches (documents,
// /reference/ meshes) are not in the id.
const PAGE_BUILD_ID_PLACEHOLDER = "__PAGE_BUILD_ID__";
const PAGE_FILE_NAME_PLACEHOLDER = "__PAGE_FILE_NAME__";
function reload_on_rebuild_plugin(): Plugin {
  return {
    name: "reload-on-rebuild",
    apply: "build",
    generateBundle: {
      // After Vite's own step, which puts the finished HTML files into the bundle.
      order: "post",
      handler(_options, bundle) {
        const build_id_by_page: Record<string, string> = {};
        for (const file of Object.values(bundle)) {
          if (file.type !== "asset" || !file.fileName.endsWith(".html")) continue;
          const html = file.source.toString();
          if (!html.includes(PAGE_BUILD_ID_PLACEHOLDER)) throw new Error(`${file.fileName} has no reload script`);
          const build_id = crypto.createHash("sha256").update(html).digest("hex").slice(0, 16);
          build_id_by_page[file.fileName] = build_id;
          file.source = html.replace(PAGE_BUILD_ID_PLACEHOLDER, build_id).replace(PAGE_FILE_NAME_PLACEHOLDER, file.fileName);
        }
        if (Object.keys(build_id_by_page).length === 0) throw new Error("no built page found: open pages would never reload");
        this.emitFile({ type: "asset", fileName: "build-id.txt", source: JSON.stringify(build_id_by_page, null, 2) });
      },
    },
    transformIndexHtml() {
      return [{
        tag: "script",
        injectTo: "body",
        children: `
          (() => {
            let pointer_is_down = false;
            window.addEventListener("pointerdown", () => { pointer_is_down = true; }, true);
            window.addEventListener("pointerup", () => { pointer_is_down = false; }, true);
            let reload_is_pending = false;
            setInterval(async () => {
              try {
                const response = await fetch("/build-id.txt", { cache: "no-store" });
                if (response.ok) {
                  const build_id = (await response.json())["${PAGE_FILE_NAME_PLACEHOLDER}"];
                  // Set anew each time: a second build can bring back the page that is open.
                  reload_is_pending = build_id !== undefined && build_id !== "${PAGE_BUILD_ID_PLACEHOLDER}";
                }
              } catch {}
              // A sketchpad page with unsaved edits (window.tablet_has_unsaved_edits,
              // src/sketchpad.ts) is not reloaded until they are saved.
              const has_unsaved_edits = typeof window.tablet_has_unsaved_edits === "function" && window.tablet_has_unsaved_edits();
              if (reload_is_pending && !pointer_is_down && !has_unsaved_edits) location.reload();
            }, 2000);
          })();`,
      }];
    },
  };
}

// The git branch of the checkout this config lives in (not the process cwd), read once at
// server start / build time.
// branch_name is null when git cannot be read or HEAD is detached; short_commit_hash is
// null when git cannot be read.
// AUTODRAW_BRANCH_OVERRIDE, when set and not empty, replaces the branch name; it exists
// for checking the master and test-branch looks without switching branches.
type CheckoutBranch = { branch_name: string | null; short_commit_hash: string | null };

function run_git(directory: string, arguments_list: string[]): string | null {
  try {
    return execFileSync("git", arguments_list, { cwd: directory, windowsHide: true, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

function read_checkout_branch(directory: string): CheckoutBranch {
  const override = process.env.AUTODRAW_BRANCH_OVERRIDE;
  const short_commit_hash = run_git(directory, ["rev-parse", "--short", "HEAD"]);
  if (override !== undefined && override !== "") return { branch_name: override, short_commit_hash };
  const abbreviated_ref = run_git(directory, ["rev-parse", "--abbrev-ref", "HEAD"]);
  // A detached HEAD reads as the literal "HEAD".
  if (abbreviated_ref === null || abbreviated_ref === "" || abbreviated_ref === "HEAD") return { branch_name: null, short_commit_hash };
  return { branch_name: abbreviated_ref, short_commit_hash };
}

// What the warning calls a checkout that is not master. Anything unknown is a test
// branch too: a missing name never passes for master.
function test_branch_label(checkout: CheckoutBranch): string {
  if (checkout.branch_name !== null) return checkout.branch_name;
  if (checkout.short_commit_hash !== null) return `detached HEAD ${checkout.short_commit_hash}`;
  return "unknown branch (git not readable)";
}

function escape_html_attribute(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Off master, every page (dev and build) gets src/test_branch_warning.ts and the meta tag
// carrying the branch label it shows: a red frame and badge, a warning favicon and a
// "[<branch>] " title prefix. On master the pages are left exactly as written.
// Order "pre": the script tag is added before Vite processes the HTML, so the build
// bundles it like a script written in the page.
function test_branch_warning_plugin(directory: string): Plugin {
  const checkout = read_checkout_branch(directory);
  const is_test_branch = checkout.branch_name !== "master";
  const label = test_branch_label(checkout);
  return {
    name: "test-branch-warning",
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        if (!is_test_branch) return html;
        const tags = `<meta name="autodraw-test-branch" content="${escape_html_attribute(label)}">\n`
          + `<script type="module" src="/src/test_branch_warning.ts"></script>\n`;
        return html.replace("</head>", `${tags}</head>`);
      },
    },
  };
}

// Multi-page build: the main menu at /, the drawing view at /draw/, and every document
// page under pages/ (pages/<name>/index.html = document <name> = URL /pages/<name>/).
const tablet_directory = path.dirname(fileURLToPath(import.meta.url));
const pages_directory = path.join(tablet_directory, "pages");
const page_inputs: Record<string, string> = {
  menu: path.join(tablet_directory, "index.html"),
  draw: path.join(tablet_directory, "draw/index.html"),
};
for (const entry of fs.readdirSync(pages_directory, { withFileTypes: true })) {
  const page_html = path.join(pages_directory, entry.name, "index.html");
  if (entry.isDirectory() && fs.existsSync(page_html)) page_inputs[`page-${entry.name}`] = page_html;
}

export default defineConfig({
  // Multi-page app: a path with no page answers 404 instead of falling back to the main menu.
  appType: "mpa",
  // Type errors surface in dev (tsc --watch in the dev server: terminal +
  // browser overlay); the build itself doesn't type-check, so it stays fast.
  plugins: [tablet_server_plugin(), reload_on_rebuild_plugin(), test_branch_warning_plugin(tablet_directory), checker({ typescript: true, enableBuild: false })],
  build: { rollupOptions: { input: page_inputs } },
});
