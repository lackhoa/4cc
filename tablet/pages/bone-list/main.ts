// Page `bone-list` (plan-which-bone-each-drawn-piece-belongs-to.md Q4, Q8, step 5): one row per
// reference bone of the main model, what src/bone_list.ts counts of it. It reads the drawing
// with one GET and never writes it.
//   /pages/bone-list/                     the main model (MAIN_MODEL_DOCUMENT_NAME)
//   /pages/bone-list/?document=<name>     another drawing, e.g. a copy of the main model to try
//                                         things on
import "../../pages.css";
import { default_camera } from "../../src/camera";
import { empty_document } from "../../src/document";
import { BoneListRow, bone_list_rows } from "../../src/bone_list";
import { MAIN_MODEL_DOCUMENT_NAME } from "../../src/main_model_bone_part";
import { apply_document_state } from "../../src/persistence";

const PAGE_NAME = "bone-list";
const DOCUMENT_NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/; // mirrors is_safe_document_name in vite.config.ts
// The bone's own page (src/test_bone_shape_cuts_page.ts), a window onto the main model.
const BONE_PAGE_PATH = "/pages/test-bone-shape-cuts/";

const load_status = document.getElementById("load_status") as HTMLParagraphElement;
const bone_table = document.getElementById("bone_table") as HTMLTableElement;
const bone_table_body = document.getElementById("bone_table_body") as HTMLTableSectionElement;

function show_status(text: string, is_error: boolean): void {
  load_status.textContent = text;
  load_status.classList.toggle("is_error", is_error);
}

function cell(text: string, class_name?: string): HTMLTableCellElement {
  const element = document.createElement("td");
  element.textContent = text;
  if (class_name !== undefined) element.className = class_name;
  return element;
}

// One bone's row, and for a block a second row with the bones it stands for.
function rows_of_bone(row: BoneListRow): HTMLTableRowElement[] {
  const table_row = document.createElement("tr");
  if (row.line_count === 0 && row.patch_count === 0) table_row.className = "is_empty";
  let made_text = "not known";
  let made_class = "not_known";
  if (row.making !== null) {
    made_text = row.making.made;
    made_class = row.making.made === "edited by hand" ? "made_by_hand" : "made_by_program";
  }
  const own_page_cell = document.createElement("td");
  // The bone's own page takes the left arm and leg bones only (vite.config.ts
  // /api/main-model-bone): a block has none.
  if (row.block_member_names === null) {
    const link = document.createElement("a");
    link.href = `${BONE_PAGE_PATH}?bone=${encodeURIComponent(row.bone_name)}`;
    link.textContent = "open";
    own_page_cell.append(link);
  } else {
    own_page_cell.textContent = "none (a block)";
  }
  table_row.append(
    cell(row.bone_name),
    cell(String(row.line_count), "number"),
    cell(String(row.patch_count), "number"),
    cell(made_text, made_class),
    cell(row.making?.changed_on ?? ""),
    own_page_cell,
  );
  if (row.block_member_names === null) return [table_row];
  const members_row = document.createElement("tr");
  members_row.className = "block_members";
  const members_cell = cell(`stands for: ${row.block_member_names.join(", ")}`);
  members_cell.colSpan = 6;
  members_row.append(members_cell);
  return [table_row, members_row];
}

function show_bone_table(rows: BoneListRow[]): void {
  const table_rows: HTMLTableRowElement[] = [];
  for (const limb of ["arm", "leg"] as const) {
    const heading = document.createElement("tr");
    heading.className = "limb_heading";
    const heading_cell = cell(limb === "arm" ? "left arm" : "left leg");
    heading_cell.colSpan = 6;
    heading.append(heading_cell);
    table_rows.push(heading);
    for (const row of rows.filter((candidate) => candidate.limb === limb)) table_rows.push(...rows_of_bone(row));
  }
  bone_table_body.replaceChildren(...table_rows);
  bone_table.hidden = false;
}

async function start(): Promise<void> {
  const document_name = new URLSearchParams(window.location.search).get("document") ?? MAIN_MODEL_DOCUMENT_NAME;
  if (!DOCUMENT_NAME_PATTERN.test(document_name)) {
    show_status(`Bad document name '${document_name}': letters, digits, - and _ only.`, true);
    return;
  }
  const drawing_label = document_name === MAIN_MODEL_DOCUMENT_NAME ? `the main model "${document_name}"` : `the drawing "${document_name}"`;
  show_status(`reading ${drawing_label} ...`, false);
  const response = await fetch(`/api/documents/${encodeURIComponent(document_name)}`, { cache: "no-store" });
  if (!response.ok) {
    show_status(`Could not read ${drawing_label}: the server answered HTTP ${response.status}.`, true);
    return;
  }
  const loaded_document = empty_document();
  if (!apply_document_state(await response.text(), loaded_document, default_camera())) {
    show_status(`${drawing_label} is not a drawing this app can read.`, true);
    return;
  }
  const rows = bone_list_rows(loaded_document);
  const rows_with_pieces = rows.filter((row) => row.line_count > 0 || row.patch_count > 0);
  const line_total = rows.reduce((sum, row) => sum + row.line_count, 0);
  const patch_total = rows.reduce((sum, row) => sum + row.patch_count, 0);
  show_status(`In ${drawing_label}: ${rows_with_pieces.length} of ${rows.length} bones have pieces, ${line_total} lines and ${patch_total} patches in all.`, false);
  console.log(`${PAGE_NAME}: read "${document_name}": ${rows_with_pieces.length} of ${rows.length} bones with pieces, ${line_total} lines, ${patch_total} patches`);
  show_bone_table(rows);
}

void start().catch((error: unknown) => {
  show_status(`Could not show the bone list: ${error instanceof Error ? error.message : String(error)}`, true);
  throw error;
});
