// Command line tool over the documents in documents/ (document.cmd runs it):
//   document show <document> patch|line|point <id>
//   document check <document>
//   document move-to-layer <document> <layer> [--patches <id>...] [--lines <id>...] [--dry-run]
// --server <address>: the page's server to load from and save to (default http://localhost:5173).
//
// An edit is saved through the page's server, so an open page takes it over, and a save over
// a version made meanwhile is refused. Before the save: the version loaded is copied to
// tmp/document-cli-backups/, and the edit is refused if it adds a problem (document_problems).
// Exit code 0 = done, 1 = refused or failed, or `check` found problems.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ALL_LAYERS, Layer, TabletDocument } from "./src/document";
import { PIECE_KINDS, PieceKind, document_problems, mark_bones_edited, move_to_layer, piece_text, reshaped_on_surface_lines } from "./src/document_commands";
import { MAIN_MODEL_DOCUMENT_NAME } from "./src/main_model_bone_part";

const USAGE = `usage:
  document show <document> patch|line|point <id>
  document check <document>
  document move-to-layer <document> ${ALL_LAYERS.join("|")} [--patches <id>...] [--lines <id>...] [--dry-run]
every command also takes --server <address>`;

const EDITABLE_DOCUMENT_VERSION = 7;
const backup_directory = path.join(path.dirname(fileURLToPath(import.meta.url)), "tmp", "document-cli-backups");

type DocumentFile = { version: number; camera: unknown; document: TabletDocument };

type LoadedDocument = {
  name: string;
  server: string;
  text: string; // the file as the server sent it
  revision: string;
  file: DocumentFile;
};

type CommandLine = {
  positionals: string[];
  patch_ids: number[];
  line_ids: number[];
  server: string;
  dry_run: boolean;
};

function parse_id(text: string): number {
  if (!/^\d+$/.test(text)) throw new Error(`"${text}" is not an id`);
  return Number(text);
}

function parse_command_line(words: string[]): CommandLine {
  const command_line: CommandLine = { positionals: [], patch_ids: [], line_ids: [], server: "http://localhost:5173", dry_run: false };
  let id_list: number[] | null = null; // the list the words after --patches / --lines go to
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (word === "--patches") {
      id_list = command_line.patch_ids;
    } else if (word === "--lines") {
      id_list = command_line.line_ids;
    } else if (word === "--dry-run") {
      command_line.dry_run = true;
      id_list = null;
    } else if (word === "--server") {
      i++;
      if (i >= words.length) throw new Error("--server needs an address");
      command_line.server = words[i].replace(/\/$/, "");
      id_list = null;
    } else if (word.startsWith("--")) {
      throw new Error(`unknown option ${word}\n${USAGE}`);
    } else if (id_list !== null) {
      id_list.push(parse_id(word));
    } else {
      command_line.positionals.push(word);
    }
  }
  return command_line;
}

async function fetch_from_server(server: string, url: string, options: RequestInit): Promise<Response> {
  try {
    return await fetch(url, options);
  } catch (error) {
    throw new Error(`the page's server at ${server} does not answer: ${error}`);
  }
}

function document_url(server: string, name: string): string {
  return `${server}/api/documents/${encodeURIComponent(name)}`;
}

export async function load_document(server: string, name: string): Promise<LoadedDocument> {
  const response = await fetch_from_server(server, document_url(server, name), {});
  if (!response.ok) throw new Error(`loading ${name} failed: ${response.status} ${await response.text()}`);
  const revision = response.headers.get("X-Revision");
  if (revision === null) throw new Error(`loading ${name} failed: the server sent no revision`);
  const text = await response.text();
  const file = JSON.parse(text) as DocumentFile;
  if (file.version !== EDITABLE_DOCUMENT_VERSION) {
    throw new Error(`${name} is in format version ${file.version}, this tool reads version ${EDITABLE_DOCUMENT_VERSION}: open it in the page and change something, which saves it as the current version`);
  }
  return { name, server, text, revision, file };
}

function back_up(loaded: LoadedDocument): void {
  fs.mkdirSync(backup_directory, { recursive: true });
  const time_text = new Date().toISOString().replace(/[:.]/g, "-");
  const backup_path = path.join(backup_directory, `${loaded.name}-${time_text}.json`);
  fs.writeFileSync(backup_path, loaded.text);
  console.log(`backup: ${backup_path.replaceAll("\\", "/")}`);
}

export async function save_document(loaded: LoadedDocument): Promise<void> {
  back_up(loaded);
  const response = await fetch_from_server(loaded.server, document_url(loaded.server, loaded.name), {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Base-Revision": loaded.revision },
    body: JSON.stringify(loaded.file, null, 1), // the page's own formatting
  });
  if (response.status === 409) throw new Error(`not saved: ${loaded.name} was changed while this ran. Run the command again.`);
  if (!response.ok) throw new Error(`saving ${loaded.name} failed: ${response.status} ${await response.text()}`);
  console.log(`saved ${loaded.name}`);
}

// Runs `edit` on the loaded document and saves it. `edit` returns whether it changed anything.
async function edit_and_save(loaded: LoadedDocument, dry_run: boolean, edit: (tablet_document: TabletDocument) => boolean): Promise<void> {
  const document_before = structuredClone(loaded.file.document);
  const problems_before = new Set(document_problems(loaded.file.document));
  const has_changed = edit(loaded.file.document);
  if (!has_changed) {
    console.log("nothing to change");
    return;
  }
  const new_problems = document_problems(loaded.file.document).filter((problem) => !problems_before.has(problem));
  if (new_problems.length > 0) throw new Error(`refused, nothing saved; after the edit:\n  ${new_problems.join("\n  ")}`);
  if (problems_before.size > 0) console.log(`(the document already had ${problems_before.size} problem(s), see: document check ${loaded.name})`);
  const reshaped_line_ids = reshaped_on_surface_lines(document_before, loaded.file.document);
  if (reshaped_line_ids.length > 0) console.log(`note: these lines lie on a surface and now follow another one: ${reshaped_line_ids.join(" ")}`);
  if (loaded.name === MAIN_MODEL_DOCUMENT_NAME) {
    const bone_names = mark_bones_edited(document_before, loaded.file.document);
    if (bone_names.length > 0) console.log(`marked "edited by hand": ${bone_names.join(", ")}`);
  }
  if (dry_run) {
    console.log("dry run: nothing saved");
    return;
  }
  await save_document(loaded);
}

async function run_show(command_line: CommandLine): Promise<void> {
  if (command_line.positionals.length !== 4) throw new Error(USAGE);
  const [, name, kind, id_text] = command_line.positionals;
  if (!PIECE_KINDS.includes(kind as PieceKind)) throw new Error(`"${kind}" is not one of ${PIECE_KINDS.join(", ")}`);
  const loaded = await load_document(command_line.server, name);
  console.log(piece_text(loaded.file.document, kind as PieceKind, parse_id(id_text)));
}

async function run_check(command_line: CommandLine): Promise<void> {
  if (command_line.positionals.length !== 2) throw new Error(USAGE);
  const loaded = await load_document(command_line.server, command_line.positionals[1]);
  const problems = document_problems(loaded.file.document);
  if (problems.length === 0) {
    console.log(`${loaded.name}: no problems (${loaded.file.document.patches.length} patches, ${loaded.file.document.strokes.length} lines)`);
    return;
  }
  console.log(`${loaded.name}: ${problems.length} problem(s)`);
  for (const problem of problems) console.log(`  ${problem}`);
  process.exitCode = 1;
}

async function run_move_to_layer(command_line: CommandLine): Promise<void> {
  if (command_line.positionals.length !== 3) throw new Error(USAGE);
  const [, name, layer] = command_line.positionals;
  if (!ALL_LAYERS.includes(layer as Layer)) throw new Error(`"${layer}" is not one of ${ALL_LAYERS.join(", ")}`);
  if (command_line.patch_ids.length === 0 && command_line.line_ids.length === 0) throw new Error("name what to move: --patches <id>... or --lines <id>...");
  const loaded = await load_document(command_line.server, name);
  await edit_and_save(loaded, command_line.dry_run, (tablet_document) => {
    const moved_line_ids = move_to_layer(tablet_document, layer as Layer, command_line.patch_ids, command_line.line_ids);
    if (moved_line_ids.length > 0) console.log(`moving to the ${layer} layer: line ${moved_line_ids.join(" ")}`);
    return moved_line_ids.length > 0;
  });
}

async function main(): Promise<void> {
  const command_line = parse_command_line(process.argv.slice(2));
  const command = command_line.positionals[0];
  if (command === "show") await run_show(command_line);
  else if (command === "check") await run_check(command_line);
  else if (command === "move-to-layer") await run_move_to_layer(command_line);
  else throw new Error(USAGE);
}

const is_run_directly = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (is_run_directly) {
  main().catch((error: Error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
