// The view settings of one page, saved on the server (plan-mirror-switch-and-saved-view-settings
// Q5-Q7): tablet/page_view_settings/<name>.json (vite.config.ts serves it, not in git), one
// file per page. A drawing page, the plain sketchpad and each document link are each their
// own page (page_view_settings_name). The page opens on the saved settings and writes them
// again when one changes (src/sketchpad.ts).
//   GET  /api/page-view-settings/<name>  -> the saved record, {} when there is none yet
//   POST /api/page-view-settings/<name>  -> body = the whole record
// Adding a setting: one field in PageViewSettings, its default in default_page_view_settings,
// its check in page_view_settings_over_defaults, and the place in sketchpad.ts that uses it. A
// file written before the field existed gets the default; no format version, no migration.
import { CUT_NAMES, CrossSectionCuts, no_cuts } from "./cross_section";
import { ALL_LAYERS, Layer } from "./document";
import { OrbitCamera } from "./camera";
import { ReferenceAngleSettings, default_reference_angle_settings } from "./reference_angle";
import { SHADING_LEVEL_COUNT_DEFAULT, SHADING_LEVEL_COUNT_HIGHEST, SHADING_LEVEL_COUNT_LOWEST } from "./render";

export type PageViewSettings = {
  // The layer new strokes go to; "first_layer_with_strokes" = decided once the document has
  // loaded.
  active_layer: Layer | "first_layer_with_strokes";
  layers_with_eye_on: Layer[]; // the layer panel's eye switches that are on
  // Every layer the app had when the settings were saved. A layer that is not in it is newer
  // than the file: missing from layers_with_eye_on then does not mean it was switched off.
  layers_when_saved: Layer[];
  mirrored_side_is_shown: boolean; // the "mirror" switch
  reference_visible: boolean; // the "ref" button
  eyeball_visible: boolean; // the "eyes" button
  reference_alpha: number; // the reference opacity slider
  cross_section_is_on: boolean; // the "cut" panel's switch
  cross_section_cuts: CrossSectionCuts; // the "cut" panel's six sliders
  surface_drawn: boolean; // the "surf" button
  patches_shaded: boolean; // the "shade" button
  is_picture_view: boolean; // the "picture" button; on a drawing page the saved view (view_state.ts) wins over it
  shading_level_count: number; // the "levels" box: the picture view's number of shading levels
  shadow_lightness: number; // the "shadow" slider: the darkest level, 0 = brush color .. 1 = background color
  low_res_look_is_on: boolean; // the "low-res" button: the picture view with few pixels and full shadows
  layer_panel_is_folded: boolean; // the layer panel's "layers" header
  reference_angle: ReferenceAngleSettings; // the "angle" button, and that view's size and camera
};

// What a page opens on before it has saved anything: the page's own first-opening values
// (src/drawing_pages.ts, draw/main.ts), and today's starts for the rest.
export type PageViewSettingsFirstOpening = {
  active_layer: Layer | "first_layer_with_strokes";
  hidden_layers: Layer[];
  patches_shaded_at_start: boolean;
};

// The settings of a page that saves them (SketchpadSetup.saved_page_view_settings).
// saves_are_on = false after a failed load: a save then could replace a good file with
// the defaults.
export type SavedPageViewSettings = {
  name: string;
  settings: PageViewSettings;
  saves_are_on: boolean;
};

// The layers of the app when settings files had no `layers_when_saved` yet.
const LAYERS_BEFORE_LAYERS_WHEN_SAVED: readonly Layer[] = ["skull", "skin", "arm", "leg"];

// The POST waits this long after the last change, so a slider drag writes once.
const PAGE_VIEW_SETTINGS_SAVE_DELAY_MS = 500;
// A server that does not answer within this long counts as a failed load: the page opens
// on the defaults instead of waiting.
const PAGE_VIEW_SETTINGS_LOAD_TIMEOUT_MS = 1500;
// Mirrors is_safe_document_name in vite.config.ts.
const PAGE_VIEW_SETTINGS_NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
// A longer name keeps this many characters, then "_" and the 8 hex digits of its hash.
const PAGE_VIEW_SETTINGS_NAME_KEPT_LENGTH = 55;

export function default_page_view_settings(first_opening: PageViewSettingsFirstOpening): PageViewSettings {
  return {
    active_layer: first_opening.active_layer,
    layers_with_eye_on: ALL_LAYERS.filter((layer) => !first_opening.hidden_layers.includes(layer)),
    layers_when_saved: [...ALL_LAYERS],
    mirrored_side_is_shown: true,
    reference_visible: true,
    eyeball_visible: false,
    reference_alpha: 1,
    cross_section_is_on: false,
    cross_section_cuts: no_cuts(),
    surface_drawn: true,
    patches_shaded: first_opening.patches_shaded_at_start,
    is_picture_view: false,
    shading_level_count: SHADING_LEVEL_COUNT_DEFAULT,
    shadow_lightness: 0,
    low_res_look_is_on: true,
    layer_panel_is_folded: false,
    reference_angle: default_reference_angle_settings(),
  };
}

function is_layer(value: unknown): value is Layer {
  return ALL_LAYERS.some((layer) => layer === value);
}

function is_finite_number(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function is_orbit_camera(value: unknown): value is OrbitCamera {
  if (typeof value !== "object" || value === null) return false;
  const { pivot, yaw, pitch, distance } = value as Record<string, unknown>;
  if (typeof pivot !== "object" || pivot === null) return false;
  const { x, y, z } = pivot as Record<string, unknown>;
  return [x, y, z, yaw, pitch, distance].every(is_finite_number);
}

function is_reference_angle_settings(value: unknown): value is ReferenceAngleSettings {
  if (typeof value !== "object" || value === null) return false;
  const { is_shown, width, height, camera } = value as Record<string, unknown>;
  if (typeof is_shown !== "boolean") return false;
  if (!is_finite_number(width) || !is_finite_number(height)) return false;
  return camera === null || is_orbit_camera(camera);
}

// The saved record (any JSON) field by field over the defaults: a field that is missing or
// not of its kind keeps the default (logged when it is there but wrong).
export function page_view_settings_over_defaults(name: string, saved: unknown, defaults: PageViewSettings): PageViewSettings {
  const settings: PageViewSettings = { ...defaults, layers_with_eye_on: [...defaults.layers_with_eye_on] };
  if (typeof saved !== "object" || saved === null || Array.isArray(saved)) {
    console.error(`view settings ${name}: the saved file is not a JSON object, the defaults are used`, saved);
    return settings;
  }
  const fields = saved as Record<string, unknown>;
  const ignored_field_names: string[] = [];
  function take_boolean(field_name: "mirrored_side_is_shown" | "reference_visible" | "eyeball_visible" | "cross_section_is_on" | "surface_drawn" | "patches_shaded" | "is_picture_view" | "low_res_look_is_on" | "layer_panel_is_folded"): void {
    const value = fields[field_name];
    if (value === undefined) return;
    if (typeof value === "boolean") settings[field_name] = value;
    else ignored_field_names.push(field_name);
  }
  if (fields.active_layer !== undefined) {
    // "first_layer_with_strokes" too: a setting changed before the document loaded saves it.
    if (is_layer(fields.active_layer) || fields.active_layer === "first_layer_with_strokes") settings.active_layer = fields.active_layer;
    else ignored_field_names.push("active_layer");
  }
  if (fields.layers_with_eye_on !== undefined) {
    if (Array.isArray(fields.layers_with_eye_on)) {
      const saved_layers_with_eye_on: unknown[] = fields.layers_with_eye_on;
      let layers_when_saved: readonly unknown[] = LAYERS_BEFORE_LAYERS_WHEN_SAVED;
      if (Array.isArray(fields.layers_when_saved)) layers_when_saved = fields.layers_when_saved;
      settings.layers_with_eye_on = ALL_LAYERS.filter((layer) => {
        if (!layers_when_saved.includes(layer)) return defaults.layers_with_eye_on.includes(layer);
        return saved_layers_with_eye_on.includes(layer);
      });
      if (fields.layers_with_eye_on.some((value) => !is_layer(value))) ignored_field_names.push("layers_with_eye_on (some entries)");
    } else {
      ignored_field_names.push("layers_with_eye_on");
    }
  }
  take_boolean("mirrored_side_is_shown");
  take_boolean("reference_visible");
  take_boolean("eyeball_visible");
  take_boolean("surface_drawn");
  take_boolean("patches_shaded");
  take_boolean("is_picture_view");
  take_boolean("low_res_look_is_on");
  take_boolean("layer_panel_is_folded");
  if (fields.reference_angle !== undefined) {
    if (is_reference_angle_settings(fields.reference_angle)) settings.reference_angle = fields.reference_angle;
    else ignored_field_names.push("reference_angle");
  }
  if (fields.reference_alpha !== undefined) {
    if (is_finite_number(fields.reference_alpha)) settings.reference_alpha = fields.reference_alpha;
    else ignored_field_names.push("reference_alpha");
  }
  if (fields.shading_level_count !== undefined) {
    const value = fields.shading_level_count;
    if (Number.isInteger(value) && (value as number) >= SHADING_LEVEL_COUNT_LOWEST && (value as number) <= SHADING_LEVEL_COUNT_HIGHEST) settings.shading_level_count = value as number;
    else ignored_field_names.push("shading_level_count");
  }
  if (fields.shadow_lightness !== undefined) {
    const value = fields.shadow_lightness;
    if (is_finite_number(value) && value >= 0 && value <= 1) settings.shadow_lightness = value;
    else ignored_field_names.push("shadow_lightness");
  }
  take_boolean("cross_section_is_on");
  if (fields.cross_section_cuts !== undefined) {
    if (typeof fields.cross_section_cuts === "object" && fields.cross_section_cuts !== null) {
      settings.cross_section_cuts = no_cuts();
      for (const cut_name of CUT_NAMES) {
        const saved_cut: unknown = (fields.cross_section_cuts as Record<string, unknown>)[cut_name];
        if (is_finite_number(saved_cut)) settings.cross_section_cuts[cut_name] = saved_cut;
        else if (saved_cut !== undefined && saved_cut !== null) ignored_field_names.push(`cross_section_cuts.${cut_name}`);
      }
    } else {
      ignored_field_names.push("cross_section_cuts");
    }
  }
  if (ignored_field_names.length > 0) console.error(`view settings ${name}: ignored the saved ${ignored_field_names.join(", ")} (not a valid value), the defaults are used there`, saved);
  return settings;
}

// FNV-1a, 32 bits, as 8 hex digits.
function fnv1a_hex(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

// The file name of a page's settings: its localStorage key prefix (`autodraw_tablet`,
// `autodraw_<page with - as _>`, `autodraw_document_<name>`), cut to the server's 64
// characters when longer: the first 55, "_", and a hash of the whole name, so two long
// names that share their start still get two files.
export function page_view_settings_name(storage_key_prefix: string): string {
  if (PAGE_VIEW_SETTINGS_NAME_PATTERN.test(storage_key_prefix)) return storage_key_prefix;
  return `${storage_key_prefix.slice(0, PAGE_VIEW_SETTINGS_NAME_KEPT_LENGTH)}_${fnv1a_hex(storage_key_prefix)}`;
}

function page_view_settings_url(name: string): string {
  return `/api/page-view-settings/${encodeURIComponent(name)}`;
}

// The page's saved settings over the defaults. A server that answers with an error, or not
// within PAGE_VIEW_SETTINGS_LOAD_TIMEOUT_MS, gives the defaults with the saves off (logged);
// no file yet ({}) gives the defaults with the saves on.
export async function load_page_view_settings(name: string, defaults: PageViewSettings): Promise<SavedPageViewSettings> {
  const abort_controller = new AbortController();
  const timeout = window.setTimeout(() => abort_controller.abort(), PAGE_VIEW_SETTINGS_LOAD_TIMEOUT_MS);
  try {
    const response = await fetch(page_view_settings_url(name), { cache: "no-store", signal: abort_controller.signal });
    if (!response.ok) {
      console.error(`view settings ${name}: GET answered ${response.status}, the defaults are used and nothing is saved this session`, await response.text());
      return { name, settings: defaults, saves_are_on: false };
    }
    const saved: unknown = await response.json();
    return { name, settings: page_view_settings_over_defaults(name, saved, defaults), saves_are_on: true };
  } catch (error) {
    console.error(`view settings ${name}: GET failed (or took over ${PAGE_VIEW_SETTINGS_LOAD_TIMEOUT_MS} ms), the defaults are used and nothing is saved this session`, error);
    return { name, settings: defaults, saves_are_on: false };
  } finally {
    window.clearTimeout(timeout);
  }
}

// The writes of one page: the text last written (or opened on), so an unchanged record is
// not written again, and the record waiting for its delay.
export type PageViewSettingsWriter = {
  name: string;
  saves_are_on: boolean;
  last_written_text: string;
  waiting_text: string | null;
  timer: number | null;
};

export function create_page_view_settings_writer(saved: SavedPageViewSettings): PageViewSettingsWriter {
  return { name: saved.name, saves_are_on: saved.saves_are_on, last_written_text: JSON.stringify(saved.settings), waiting_text: null, timer: null };
}

async function post_page_view_settings(name: string, text: string, keepalive: boolean): Promise<void> {
  try {
    const response = await fetch(page_view_settings_url(name), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: text,
      keepalive,
    });
    if (!response.ok) console.error(`view settings ${name}: POST answered ${response.status}`, await response.text());
  } catch (error) {
    console.error(`view settings ${name}: POST failed`, error);
  }
}

// Writes `settings` PAGE_VIEW_SETTINGS_SAVE_DELAY_MS after the last call; nothing when they
// equal what was written last, or the saves are off.
export function schedule_page_view_settings_write(writer: PageViewSettingsWriter, settings: PageViewSettings): void {
  if (!writer.saves_are_on) return;
  const text = JSON.stringify(settings);
  if (writer.timer !== null) window.clearTimeout(writer.timer);
  writer.timer = null;
  if (text === writer.last_written_text) {
    writer.waiting_text = null;
    return;
  }
  writer.waiting_text = text;
  writer.timer = window.setTimeout(() => flush_page_view_settings_write(writer, /* keepalive */ false), PAGE_VIEW_SETTINGS_SAVE_DELAY_MS);
}

// Writes the waiting record now, if any (the page is hidden or closing: keepalive lets the
// request outlive the page).
export function flush_page_view_settings_write(writer: PageViewSettingsWriter, keepalive: boolean): void {
  if (writer.timer !== null) window.clearTimeout(writer.timer);
  writer.timer = null;
  const text = writer.waiting_text;
  if (text === null) return;
  writer.waiting_text = null;
  writer.last_written_text = text;
  void post_page_view_settings(writer.name, text, keepalive);
}
