// The fitted body of fit-body-to-figure-drawing: the man's body fitted under the character's
// head by the page's marks and his limbs turned onto the drawing's (src/body_onto_head.ts), the
// lines and patches of its skin, arms and legs drawn over both views of the drawing, and the
// whole character written as a trial document.
// For the model pane it also gives the other half of each skin mark: the spot on the
// unwarped man that the fit moves onto the mark, with the surface the spots lie on: the skin of
// his trunk, arms and legs.
// A fit takes most of a second, so it runs after an edit, not during a drag, and only while
// its lines are shown. Writing always reads both documents again and fits anew.
import { FIRST_BODY_PATCH_ID } from "../../src/body_skin_marks";
import { BodyOntoHeadFit, FIRST_BODY_STROKE, LARGEST_LIMB_BONE_BEND_WORLD, character_document_from_fit, fit_body_onto_head, limb_bones_bent_too_much, measure_fitted_limb_bones } from "../../src/body_onto_head";
import { default_camera } from "../../src/camera";
import { Layer, Patch, TabletDocument, empty_document, mirrored_across_midline, patch_layer } from "../../src/document";
import { load_body_skeleton_obj_world } from "../../src/drawing_page_meshes";
import { FigureDrawingFrame, FigureDrawingMarksFile, FigureSkinMarkName, front_pixel_of_world, side_pixel_of_world } from "../../src/figure_drawing_frame";
import { V2, V3 } from "../../src/math";
import { patch_surface_grid, stroke_drawn_polyline_of_side } from "../../src/patch";
import { apply_document_state, replace_document_on_server, serialize_document_state } from "../../src/persistence";
import { ManPart, ManSurface } from "./man_tap";

// Her head without a body: `head-corrected` itself already holds the fitted one.
const CHARACTER_HEAD_DOCUMENT_NAME = "head-corrected-head-only";
const FITTED_BODY_TRIAL_DOCUMENT_NAME = "fitted-body-trial";
const FITTED_LINE_STYLE = "rgba(220, 38, 38, 0.8)";
const FITTED_PATCH_STYLE = "rgba(220, 38, 38, 0.18)";
const FITTED_LINE_WIDTH_CANVAS_PIXELS = 1.2;
const SAMPLES_PER_LINE = 12;
// NOTE: the tint is one path, filled again at every draw; a cell for every cell of the grids (about
// 170,000 in the front view) blocks the page for many seconds.
const GRID_STEPS_PER_TINTED_CELL = 4;
// The model pane sorts every triangle of the man's skin when the model is turned, so it gets every second step.
const GRID_STEPS_PER_SKIN_CELL = 2;
const MM_PER_METER = 1000;
const LAYERS_OVER_DRAWING: readonly Layer[] = ["skin", "arm", "leg"];

export type FittedTrunkOptions = {
  page_name: string;
  man_document_name: string;
  marks_file: () => FigureDrawingMarksFile | null; // null = not loaded yet
  on_changed: () => void; // the lines or a message changed: draw
};

// The man's half of the skin marks.
export type SkinSpotOnMan = { mark_name: FigureSkinMarkName; world_position: V3 };
export type SkinSpotsOnMan = { spots: SkinSpotOnMan[]; surface: ManSurface };

export type FittedTrunk = {
  set_shown: (is_shown: boolean) => void;
  // The marks changed: fits again, after the page has drawn the change.
  marks_changed: () => void;
  // The man's document changed on the server: reads it again, then fits again.
  load_documents: () => Promise<void>;
  write_trial_document: () => Promise<void>;
  draw: (context: CanvasRenderingContext2D, is_front_view: boolean, canvas_scale: number) => void;
  // As the last fit found them, a new object after each fit; null while the body is not shown.
  skin_spots_on_man: () => SkinSpotsOnMan | null;
  // The skin of his trunk, arms and legs, unwarped, also while the body is not shown; null = not loaded.
  man_skin: () => ManSurface | null;
  // The last fit, as skin_spots_on_man: also null when it failed.
  fit: () => BodyOntoHeadFit | null;
  messages: () => string[];
};

type FittedCharacter = { fit: BodyOntoHeadFit; character: TabletDocument; patches_over_drawing: Patch[]; bent_bones_text: string; frame: FigureDrawingFrame; milliseconds: number };
type BoneVertices = ReadonlyMap<string, readonly V3[]>;
type PatchesOverDrawing = { front: Path2D; side: Path2D };
type LinesOverDrawing = { front: V2[][]; side: V2[][] };
type LoadedDocuments = { man: TabletDocument; head: TabletDocument; man_skin: ManSurface; bone_vertices: BoneVertices | null };

async function document_from_server(document_name: string): Promise<TabletDocument> {
  const response = await fetch(`/api/documents/${encodeURIComponent(document_name)}`, { cache: "no-store" });
  if (!response.ok) throw new Error(`document ${document_name}: HTTP ${response.status}`);
  const loaded_document = empty_document();
  if (!apply_document_state(await response.text(), loaded_document, default_camera())) throw new Error(`document ${document_name} is unreadable`);
  return loaded_document;
}

// Every bone's corners by object name; null when the skeleton could not be read.
async function load_bone_vertices(page_name: string): Promise<BoneVertices | null> {
  const skeleton = await load_body_skeleton_obj_world(page_name);
  if (skeleton === null) return null;
  const bone_vertices = new Map<string, V3[]>();
  skeleton.triangle_indices.forEach((vertex_index, corner) => {
    const object_name = skeleton.triangle_object_names[Math.floor(corner / 3)];
    const positions = bone_vertices.get(object_name) ?? [];
    positions.push(skeleton.positions[vertex_index]);
    bone_vertices.set(object_name, positions);
  });
  return bone_vertices;
}

// The warning of a limb bone the fit bends too much; "" when there is none.
function bent_bones_text(bone_vertices: BoneVertices | null, fit: BodyOntoHeadFit): string {
  if (bone_vertices === null) return "";
  const bent_bones = limb_bones_bent_too_much(measure_fitted_limb_bones(bone_vertices, fit));
  if (bent_bones.length === 0) return "";
  const bends = bent_bones.map((bone) => `${bone.bone_name} by ${(bone.bend * MM_PER_METER).toFixed(1)} mm`);
  return `WARNING: the marks bend a limb bone more than ${LARGEST_LIMB_BONE_BEND_WORLD * MM_PER_METER} mm: ${bends.join(", ")}`;
}

// The character's body patches of the layers drawn over the drawing.
function body_patches_over_drawing(documents: LoadedDocuments, character: TabletDocument): Patch[] {
  // NOTE: the character has the head's patches first, then the man's body patches.
  const body_patches = character.patches.slice(documents.head.patches.length);
  return body_patches.filter((patch) => LAYERS_OVER_DRAWING.includes(patch_layer(patch, character)));
}

// Both halves of the skin of the man's trunk, arms and legs, unwarped.
function skin_of_man(man: TabletDocument): ManSurface {
  const stored_half: V3[] = [];
  const stored_half_parts: ManPart[] = [];
  for (const patch of man.patches) {
    if (patch.id < FIRST_BODY_PATCH_ID) continue;
    const part = part_of_skin_layer(patch_layer(patch, man));
    const grid = patch_surface_grid(patch, man);
    if (part === null || grid === null) continue;
    const positions = every_nth_step(grid.positions, GRID_STEPS_PER_SKIN_CELL).map((line) => every_nth_step(line, GRID_STEPS_PER_SKIN_CELL));
    for (let i = 0; i + 1 < positions.length; i++) {
      for (let j = 0; j + 1 < positions[i].length; j++) {
        const a = positions[i][j];
        const b = positions[i][j + 1];
        const c = positions[i + 1][j + 1];
        const d = positions[i + 1][j];
        stored_half.push(a, b, c, a, c, d);
        stored_half_parts.push(part, part);
      }
    }
  }
  return {
    corner_positions: [...stored_half, ...stored_half.map(mirrored_across_midline)],
    triangle_parts: [...stored_half_parts, ...stored_half_parts],
  };
}

function part_of_skin_layer(layer: Layer): ManPart | null {
  if (layer === "skin") return "trunk";
  if (layer === "arm" || layer === "leg") return layer;
  return null;
}

function skin_spots_of_fit(man_skin: ManSurface, fit: BodyOntoHeadFit): SkinSpotsOnMan {
  const spots = fit.skin_marks.map((placed) => ({ mark_name: placed.mark.name, world_position: placed.placed_landmark.template_position }));
  return { spots, surface: man_skin };
}

function fitted_character(documents: LoadedDocuments, marks_file: FigureDrawingMarksFile): FittedCharacter {
  const started_at = performance.now();
  const fit = fit_body_onto_head(documents.man, documents.head, marks_file);
  const character = character_document_from_fit(documents.man, documents.head, fit);
  return {
    fit,
    character,
    patches_over_drawing: body_patches_over_drawing(documents, character),
    bent_bones_text: bent_bones_text(documents.bone_vertices, fit),
    frame: fit.frame,
    milliseconds: performance.now() - started_at,
  };
}

// Both halves in the front view; in the side view the mirrored half lies on the stored one.
function lines_over_drawing(fitted: FittedCharacter): LinesOverDrawing {
  const lines: LinesOverDrawing = { front: [], side: [] };
  for (const stroke of fitted.character.strokes) {
    if (!LAYERS_OVER_DRAWING.includes(stroke.layer)) continue;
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

function every_nth_step<T>(items: readonly T[], steps: number): T[] {
  return items.filter((_, index) => index % steps === 0 || index === items.length - 1);
}

function add_grid_to_path(path: Path2D, positions: readonly V3[][], pixel_of_world: (position: V3) => V2): void {
  const pixels = every_nth_step(positions, GRID_STEPS_PER_TINTED_CELL).map((line) => every_nth_step(line, GRID_STEPS_PER_TINTED_CELL).map(pixel_of_world));
  for (let i = 0; i + 1 < pixels.length; i++) {
    for (let j = 0; j + 1 < pixels[i].length; j++) {
      add_cell_to_path(path, [pixels[i][j], pixels[i][j + 1], pixels[i + 1][j + 1], pixels[i + 1][j]]);
    }
  }
}

// Both halves in the front view, as for the lines.
function patches_over_drawing(fitted: FittedCharacter): PatchesOverDrawing {
  const patches: PatchesOverDrawing = { front: new Path2D(), side: new Path2D() };
  for (const patch of fitted.patches_over_drawing) {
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
  let skin_spots: SkinSpotsOnMan | null = null;
  let last_fit: BodyOntoHeadFit | null = null;
  let refit_is_pending = false;
  let document_message = "";
  let fit_message = "";
  let bone_message = "";
  let write_message = "";

  function log_failure(what: string, error: unknown): string {
    console.error(`${options.page_name}: ${what} failed`, error);
    return `${what} failed: ${error instanceof Error ? error.message : String(error)}`;
  }

  function show_fitted_character(man_skin: ManSurface, fitted: FittedCharacter): void {
    lines = lines_over_drawing(fitted);
    patches = patches_over_drawing(fitted);
    skin_spots = skin_spots_of_fit(man_skin, fitted.fit);
    last_fit = fitted.fit;
    bone_message = fitted.bent_bones_text;
    fit_message = `fitted in ${fitted.milliseconds.toFixed(0)} ms`;
    console.log(`${options.page_name}: body ${fit_message}`);
  }

  function refit(): void {
    refit_is_pending = false;
    const marks_file = options.marks_file();
    if (!is_shown || documents === null || marks_file === null) return;
    try {
      show_fitted_character(documents.man_skin, fitted_character(documents, marks_file));
    } catch (error) {
      lines = null;
      patches = null;
      skin_spots = null;
      last_fit = null;
      bone_message = "";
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
    const [man, head, bone_vertices] = await Promise.all([
      document_from_server(options.man_document_name),
      document_from_server(CHARACTER_HEAD_DOCUMENT_NAME),
      load_bone_vertices(options.page_name),
    ]);
    const body_line_count = man.strokes.filter((stroke) => stroke.id >= FIRST_BODY_STROKE).length;
    document_message = `man: ${options.man_document_name}.json, ${body_line_count} body lines`;
    console.log(`${options.page_name}: ${document_message}`);
    return { man, head, man_skin: skin_of_man(man), bone_vertices };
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
      bone_message = fitted.bent_bones_text;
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
      if (!is_shown) {
        fit_message = "";
        bone_message = "";
      }
      options.on_changed();
      marks_changed();
    },
    marks_changed,
    load_documents,
    write_trial_document,
    draw,
    skin_spots_on_man: () => (is_shown ? skin_spots : null),
    man_skin: () => documents?.man_skin ?? null,
    fit: () => (is_shown ? last_fit : null),
    messages: () => [bone_message, write_message, document_message, fit_message].filter((message) => message !== ""),
  };
}
