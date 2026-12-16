// The fitted trunk of fit-body-to-figure-drawing: the man's body fitted under the character's
// head by the page's marks (src/body_onto_head.ts), its skin lines and patches drawn over both
// views of the drawing, and the whole character written as a trial document.
// Of the arms and legs only the patches an outline mark took its edge from are drawn: the fit
// keeps the man's pose, so the limbs do not lie on the drawing's limbs.
// A fit takes most of a second, so it runs after an edit, not during a drag, and only while
// its lines are shown. Writing always reads both documents again and fits anew.
import { FIRST_BODY_PATCH_ID } from "../../src/body_outline_marks";
import { BodyOntoHeadFit, FIRST_BODY_STROKE, character_document_from_fit, fit_body_onto_head } from "../../src/body_onto_head";
import { default_camera } from "../../src/camera";
import { Patch, TabletDocument, empty_document, patch_layer } from "../../src/document";
import { FigureDrawingFrame, FigureDrawingMarksFile, front_pixel_of_world, side_pixel_of_world } from "../../src/figure_drawing_frame";
import { V2, V3 } from "../../src/math";
import { patch_surface_grid, stroke_drawn_polyline_of_side } from "../../src/patch";
import { apply_document_state, replace_document_on_server, serialize_document_state } from "../../src/persistence";

const CHARACTER_HEAD_DOCUMENT_NAME = "head-corrected";
const FITTED_BODY_TRIAL_DOCUMENT_NAME = "fitted-body-trial";
const FITTED_LINE_STYLE = "rgba(220, 38, 38, 0.8)";
const FITTED_PATCH_STYLE = "rgba(220, 38, 38, 0.18)";
const FITTED_LINE_WIDTH_CANVAS_PIXELS = 1.2;
const SAMPLES_PER_LINE = 12;

export type FittedTrunkOptions = {
  page_name: string;
  man_document_name: string;
  marks_file: () => FigureDrawingMarksFile | null; // null = not loaded yet
  on_changed: () => void; // the lines or a message changed: draw
};

export type FittedTrunk = {
  set_shown: (is_shown: boolean) => void;
  // The marks changed: fits again, after the page has drawn the change.
  marks_changed: () => void;
  // The man's document changed on the server: reads it again, then fits again.
  load_documents: () => Promise<void>;
  write_trial_document: () => Promise<void>;
  draw: (context: CanvasRenderingContext2D, is_front_view: boolean, canvas_scale: number) => void;
  messages: () => string[];
};

type FittedCharacter = { character: TabletDocument; drawn_patches: Patch[]; frame: FigureDrawingFrame; milliseconds: number };
type PatchesOverDrawing = { front: Path2D; side: Path2D };
type LinesOverDrawing = { front: V2[][]; side: V2[][] };
type LoadedDocuments = { man: TabletDocument; head: TabletDocument };

async function document_from_server(document_name: string): Promise<TabletDocument> {
  const response = await fetch(`/api/documents/${encodeURIComponent(document_name)}`, { cache: "no-store" });
  if (!response.ok) throw new Error(`document ${document_name}: HTTP ${response.status}`);
  const loaded_document = empty_document();
  if (!apply_document_state(await response.text(), loaded_document, default_camera())) throw new Error(`document ${document_name} is unreadable`);
  return loaded_document;
}

// The trunk's skin patches, and the arm and leg patches an outline mark took its edge from.
function patches_outline_marks_can_show(documents: LoadedDocuments, fit: BodyOntoHeadFit, character: TabletDocument): Patch[] {
  const patch_ids_under_marks = new Set([...fit.outline_marks, ...fit.repeated_outline_marks].map((placed) => placed.edge_point.patch_id));
  const body_patches_of_man = documents.man.patches.filter((patch) => patch.id >= FIRST_BODY_PATCH_ID);
  // NOTE: the character has the head's patches first, then the man's body patches in his order.
  const body_patches_of_character = character.patches.slice(documents.head.patches.length);
  return body_patches_of_character.filter((patch, index) => {
    return patch_layer(patch, character) === "skin" || patch_ids_under_marks.has(body_patches_of_man[index].id);
  });
}

function fitted_character(documents: LoadedDocuments, marks_file: FigureDrawingMarksFile): FittedCharacter {
  const started_at = performance.now();
  const fit = fit_body_onto_head(documents.man, documents.head, marks_file);
  const character = character_document_from_fit(documents.man, documents.head, fit);
  const drawn_patches = patches_outline_marks_can_show(documents, fit, character);
  return { character, drawn_patches, frame: fit.frame, milliseconds: performance.now() - started_at };
}

// Both halves in the front view; in the side view the mirrored half lies on the stored one.
function skin_lines_over_drawing(fitted: FittedCharacter): LinesOverDrawing {
  const lines: LinesOverDrawing = { front: [], side: [] };
  for (const stroke of fitted.character.strokes) {
    if (stroke.layer !== "skin") continue;
    const stored_side = stroke_drawn_polyline_of_side(stroke, fitted.character, SAMPLES_PER_LINE, false);
    lines.front.push(stored_side.map((position) => front_pixel_of_world(fitted.frame, position)));
    lines.side.push(stored_side.map((position) => side_pixel_of_world(fitted.frame, position)));
    if (stroke.is_one_sided === true) continue;
    const mirrored_side = stroke_drawn_polyline_of_side(stroke, fitted.character, SAMPLES_PER_LINE, true);
    lines.front.push(mirrored_side.map((position) => front_pixel_of_world(fitted.frame, position)));
  }
  return lines;
}

// Every cell goes round the same way, so cells that overlap fill once (the nonzero rule)
// and the whole body gets one even tint.
function add_cell_to_path(path: Path2D, corners: readonly V2[]): void {
  const [a, b, c, d] = corners;
  const doubled_area = (c.x - a.x) * (d.y - b.y) - (d.x - b.x) * (c.y - a.y);
  const ordered_corners = doubled_area >= 0 ? [a, b, c, d] : [d, c, b, a];
  path.moveTo(ordered_corners[0].x, ordered_corners[0].y);
  for (const corner of ordered_corners.slice(1)) path.lineTo(corner.x, corner.y);
  path.closePath();
}

function add_grid_to_path(path: Path2D, positions: readonly V3[][], pixel_of_world: (position: V3) => V2): void {
  const pixels = positions.map((line) => line.map(pixel_of_world));
  for (let i = 0; i + 1 < pixels.length; i++) {
    for (let j = 0; j + 1 < pixels[i].length; j++) {
      add_cell_to_path(path, [pixels[i][j], pixels[i][j + 1], pixels[i + 1][j + 1], pixels[i + 1][j]]);
    }
  }
}

// Both halves in the front view, as for the lines.
function patches_over_drawing(fitted: FittedCharacter): PatchesOverDrawing {
  const patches: PatchesOverDrawing = { front: new Path2D(), side: new Path2D() };
  for (const patch of fitted.drawn_patches) {
    const grid = patch_surface_grid(patch, fitted.character);
    if (grid === null) continue;
    add_grid_to_path(patches.front, grid.positions, (position) => front_pixel_of_world(fitted.frame, position));
    add_grid_to_path(patches.front, grid.positions, (position) => front_pixel_of_world(fitted.frame, { ...position, x: -position.x }));
    add_grid_to_path(patches.side, grid.positions, (position) => side_pixel_of_world(fitted.frame, position));
  }
  return patches;
}

export function create_fitted_trunk(options: FittedTrunkOptions): FittedTrunk {
  let documents: LoadedDocuments | null = null;
  let is_shown = false;
  let lines: LinesOverDrawing | null = null;
  let patches: PatchesOverDrawing | null = null;
  let refit_is_pending = false;
  let document_message = "";
  let fit_message = "";
  let write_message = "";

  function log_failure(what: string, error: unknown): string {
    console.error(`${options.page_name}: ${what} failed`, error);
    return `${what} failed: ${error instanceof Error ? error.message : String(error)}`;
  }

  function show_fitted_character(fitted: FittedCharacter): void {
    lines = skin_lines_over_drawing(fitted);
    patches = patches_over_drawing(fitted);
    fit_message = `fitted in ${fitted.milliseconds.toFixed(0)} ms`;
    console.log(`${options.page_name}: trunk ${fit_message}`);
  }

  function refit(): void {
    refit_is_pending = false;
    const marks_file = options.marks_file();
    if (!is_shown || documents === null || marks_file === null) return;
    try {
      show_fitted_character(fitted_character(documents, marks_file));
    } catch (error) {
      lines = null;
      patches = null;
      fit_message = log_failure("the fit", error);
    }
    options.on_changed();
  }

  // NOTE: the timer inside the animation frame lets the browser show the moved mark first.
  function marks_changed(): void {
    if (!is_shown || refit_is_pending) return;
    refit_is_pending = true;
    requestAnimationFrame(() => setTimeout(refit, 0));
  }

  async function read_documents(): Promise<LoadedDocuments> {
    const [man, head] = await Promise.all([document_from_server(options.man_document_name), document_from_server(CHARACTER_HEAD_DOCUMENT_NAME)]);
    const body_line_count = man.strokes.filter((stroke) => stroke.id >= FIRST_BODY_STROKE).length;
    document_message = `man: ${options.man_document_name}.json, ${body_line_count} body lines`;
    console.log(`${options.page_name}: ${document_message}`);
    return { man, head };
  }

  async function load_documents(): Promise<void> {
    try {
      documents = await read_documents();
    } catch (error) {
      document_message = log_failure("reading the man and her head", error);
    }
    options.on_changed();
    marks_changed();
  }

  async function write_trial_document(): Promise<void> {
    const marks_file = options.marks_file();
    if (marks_file === null) {
      write_message = `${FITTED_BODY_TRIAL_DOCUMENT_NAME} not written: the marks are not loaded yet`;
      options.on_changed();
      return;
    }
    const marks_of_this_write = structuredClone(marks_file);
    write_message = `writing ${FITTED_BODY_TRIAL_DOCUMENT_NAME}…`;
    options.on_changed();
    try {
      documents = await read_documents();
      const fitted = fitted_character(documents, marks_of_this_write);
      await replace_document_on_server(FITTED_BODY_TRIAL_DOCUMENT_NAME, serialize_document_state(fitted.character, default_camera()));
      write_message = `${FITTED_BODY_TRIAL_DOCUMENT_NAME} written ${new Date().toLocaleTimeString()}`;
    } catch (error) {
      write_message = log_failure(`writing ${FITTED_BODY_TRIAL_DOCUMENT_NAME}`, error);
    }
    options.on_changed();
    marks_changed();
  }

  function draw(context: CanvasRenderingContext2D, is_front_view: boolean, canvas_scale: number): void {
    if (!is_shown || lines === null || patches === null) return;
    context.fillStyle = FITTED_PATCH_STYLE;
    context.fill(is_front_view ? patches.front : patches.side);
    context.strokeStyle = FITTED_LINE_STYLE;
    context.lineWidth = FITTED_LINE_WIDTH_CANVAS_PIXELS / canvas_scale;
    context.beginPath();
    for (const line of is_front_view ? lines.front : lines.side) {
      context.moveTo(line[0].x, line[0].y);
      for (const pixel of line.slice(1)) context.lineTo(pixel.x, pixel.y);
    }
    context.stroke();
  }

  return {
    set_shown: (shown) => {
      is_shown = shown;
      if (!is_shown) fit_message = "";
      options.on_changed();
      marks_changed();
    },
    marks_changed,
    load_documents,
    write_trial_document,
    draw,
    messages: () => [write_message, document_message, fit_message].filter((message) => message !== ""),
  };
}
