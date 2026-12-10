// Checks POST /api/document-named-vertex (vite.config.ts) against a running server of this
// checkout: after a move the document file differs from before in exactly that one vertex's
// position; a midline point gets x = 0; a paired point at x < 0, a name that is not a body
// landmark and a bad body are refused and leave the file as it was. The document is put back
// byte for byte at the end (also when a check fails).
// Only for an untracked test copy (default tmp-body-landmarks-with-points), never the main model.
// Usage (from tablet/):
//   node tmp/check_named_vertex_route.mjs <port> [<document name>]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const [port, document_name = "tmp-body-landmarks-with-points"] = process.argv.slice(2);
if (port === undefined) throw new Error("usage: node tmp/check_named_vertex_route.mjs <port> [<document name>]");
if (document_name === "skull-zanatomy") throw new Error("refusing to test against the main model");
const tablet_directory = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const document_path = path.join(tablet_directory, "documents", `${document_name}.json`);
const original_bytes = fs.readFileSync(document_path);
let failures = 0;

function check(is_true, message) {
  console.log(`${is_true ? "ok  " : "FAIL"} ${message}`);
  if (!is_true) failures += 1;
}

async function post_move(body) {
  const response = await fetch(`http://localhost:${port}/api/document-named-vertex?document=${encodeURIComponent(document_name)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: response.status, answer: await response.json().catch(() => null) };
}

// Every path in `a` and `b` whose values differ, as "a.b.c" texts.
function differing_paths(a, b, at = "") {
  if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) return Object.is(a, b) ? [] : [at];
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].flatMap((key) => differing_paths(a[key], b[key], at === "" ? key : `${at}.${key}`));
}

function read_file() {
  return JSON.parse(fs.readFileSync(document_path, "utf8"));
}

function vertex_index_of(file, name) {
  return file.document.vertices.findIndex((vertex) => vertex.name === name);
}

try {
  const before = read_file();
  // A paired point moved.
  const knee_index = vertex_index_of(before, "knee");
  const knee_before = before.document.vertices[knee_index].position;
  const knee_after = { x: knee_before.x + 0.0123, y: knee_before.y - 0.0045, z: knee_before.z + 0.0067 };
  let result = await post_move({ vertex_name: "knee", position: knee_after });
  check(result.status === 200, `move knee: status ${result.status} ${JSON.stringify(result.answer)}`);
  let after = read_file();
  let paths = differing_paths(before, after);
  check(paths.length === 3 && paths.every((p) => p.startsWith(`document.vertices.${knee_index}.position.`)), `move knee: changed only ${paths.join(", ")}`);
  check(JSON.stringify(after.document.vertices[knee_index].position) === JSON.stringify(knee_after), `knee position now ${JSON.stringify(after.document.vertices[knee_index].position)}`);
  const file_text = fs.readFileSync(document_path, "utf8");
  check(file_text === JSON.stringify(after, null, 1), "the file is written as JSON with indent 1, no trailing newline");

  // A midline point moved with x != 0: x is set to 0.
  const midline_before = read_file();
  const navel_index = vertex_index_of(midline_before, "navel_height");
  const navel_before = midline_before.document.vertices[navel_index].position;
  result = await post_move({ vertex_name: "navel_height", position: { x: 0.05, y: navel_before.y + 0.01, z: navel_before.z } });
  check(result.status === 200 && result.answer.position.x === 0, `move navel_height with x 0.05: status ${result.status}, x saved ${result.answer?.position?.x}`);
  after = read_file();
  paths = differing_paths(midline_before, after);
  check(paths.length === 1 && paths[0] === `document.vertices.${navel_index}.position.y`, `move navel_height: changed only ${paths.join(", ")}`);

  // Refusals leave the file alone.
  const refusal_before = fs.readFileSync(document_path);
  result = await post_move({ vertex_name: "knee", position: { x: -0.01, y: 0, z: 0 } });
  check(result.status === 422, `paired point at x < 0 refused: status ${result.status} ${JSON.stringify(result.answer)}`);
  result = await post_move({ vertex_name: "menton", position: { x: 0, y: 0, z: 0 } });
  check(result.status === 422, `a name that is not a body landmark refused: status ${result.status} ${JSON.stringify(result.answer)}`);
  result = await post_move({ vertex_name: "knee", position: { x: 0.1, y: "a", z: 0 } });
  check(result.status === 400, `a bad position refused: status ${result.status}`);
  result = await post_move("not json");
  check(result.status === 400, `a body that is not JSON refused: status ${result.status}`);
  check(fs.readFileSync(document_path).equals(refusal_before), "the refusals left the file as it was");

  const day_copies = fs.readdirSync(path.dirname(document_path)).filter((file_name) => file_name.startsWith(`${document_name}.before-puts-`));
  check(day_copies.length >= 1, `safety copy of the day: ${day_copies.join(", ")}`);
} finally {
  fs.writeFileSync(document_path, original_bytes);
  console.log(`put ${document_path} back as it was`);
}
console.log(failures === 0 ? "all checks passed" : `${failures} checks FAILED`);
process.exitCode = failures === 0 ? 0 : 1;
