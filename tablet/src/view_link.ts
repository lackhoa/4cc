// A view link: the page's URL plus the view the page shows, so a link opens on the same
// picture. The sketchpad's "Copy camera angle" button and `window.debug_view_link()` write one
// (encode_view_link), and draw/main.ts reads one when the page opens (parse_view_pose); the
// sketchpad applies it after the document has loaded. Nothing here is saved in the document.
// The saved view of a page per user (src/view_state.ts) carries the same ViewPose fields.
//
// The query parameters, each optional (absent = the page's own default):
//   pivot=x,y,z     camera pivot, meters
//   yaw, pitch      camera angles, radians
//   dist            camera distance from the pivot, meters
//   eye_yaw         eye left-right slider, turns
//   eye_pitch       eye up-down slider, turns
//   blink           blink slider, 0 = open, 1 = shut
//   head_yaw, head_nod, head_roll   the head pose held in the pose panel, turns; any of them
//                   opens the panel on that pose, with the loops stopped
//   view            "picture" or "edit"
//   stroke          id of the one selected stroke
//   side            "mirrored" when that stroke is selected on its mirrored picture
//   select_layer    with strokes, patch, points: the pieces a link selects (LinkedSelection,
//                   the bone list page's problem links); the page makes this layer active
//   strokes=a,b,c   ids of the selected strokes
//   patch           id of the one selected patch
//   points=a,b      ids of at most two selected vertices
// Numbers are written to 4 significant digits.

import { ALL_LAYERS, Layer } from "./document";

export type ViewMode = "picture" | "edit";

// Pieces a link selects (pages/bone-list/, plan-which-bone-each-drawn-piece-belongs-to.md step
// 6): lines, at most one patch and at most two points (the sketchpad's selection holds no
// more), all on `layer`, which the page makes its active layer first: only the active layer's
// pieces can be selected. Never written by the page itself (current_view_pose), so a saved
// view never carries it.
export type LinkedSelection = { layer: Layer; stroke_ids: number[]; patch_id: number | null; vertex_ids: number[] };

export type LinkedHeadPose = { yaw_turns: number; nod_turns: number; roll_turns: number };

export type CameraPivot = { x: number; y: number; z: number };

export type ViewPose = {
  camera_pivot: CameraPivot | null;
  camera_yaw: number | null;
  camera_pitch: number | null;
  camera_distance: number | null;
  eye_yaw_turns: number | null;
  eye_pitch_turns: number | null;
  blink_weight: number | null;
  view_mode: ViewMode | null;
  selected_stroke_id: number | null;
  selected_stroke_is_on_mirrored_side: boolean;
  // Optional, so the saved views (ViewStateEntry) need not carry it; absent = none.
  linked_selection?: LinkedSelection;
  // Only in a copied link, never in a saved view.
  linked_head_pose?: LinkedHeadPose;
};

export type ViewPoseParseResult =
  | { kind: "view_pose"; view_pose: ViewPose }
  | { kind: "bad_view_parameter"; message: string };

// Every parameter name above: removed from the URL before the current view's are written,
// so a link copied after a deselect carries no stale `stroke`.
const VIEW_PARAMETER_NAMES = ["pivot", "yaw", "pitch", "dist", "eye_yaw", "eye_pitch", "blink", "head_yaw", "head_nod", "head_roll", "view", "stroke", "side", "select_layer", "strokes", "patch", "points"];

const SIGNIFICANT_DIGITS = 4;

export function empty_view_pose(): ViewPose {
  return {
    camera_pivot: null,
    camera_yaw: null,
    camera_pitch: null,
    camera_distance: null,
    eye_yaw_turns: null,
    eye_pitch_turns: null,
    blink_weight: null,
    view_mode: null,
    selected_stroke_id: null,
    selected_stroke_is_on_mirrored_side: false,
  };
}

// True when the pose carries at least one view field: a URL with no view parameters parses
// to a pose with none, and leaves the page to its saved or remembered view.
export function view_pose_has_any_field(view_pose: ViewPose): boolean {
  if (view_pose.camera_pivot !== null) return true;
  if (view_pose.camera_yaw !== null) return true;
  if (view_pose.camera_pitch !== null) return true;
  if (view_pose.camera_distance !== null) return true;
  if (view_pose.eye_yaw_turns !== null) return true;
  if (view_pose.eye_pitch_turns !== null) return true;
  if (view_pose.blink_weight !== null) return true;
  if (view_pose.view_mode !== null) return true;
  if (view_pose.selected_stroke_id !== null) return true;
  if (view_pose.linked_selection !== undefined) return true;
  if (view_pose.linked_head_pose !== undefined) return true;
  return false;
}

function rounded_number_text(value: number): string {
  // Number() drops the trailing zeros toPrecision leaves ("0.5000" -> "0.5").
  return String(Number(value.toPrecision(SIGNIFICANT_DIGITS)));
}

// `page_url` is the page's own URL (window.location.href); its other parameters (`page`,
// `document`, `layer`) stay as they are.
export function encode_view_link(page_url: string, view_pose: ViewPose): string {
  const url = new URL(page_url);
  for (const name of VIEW_PARAMETER_NAMES) url.searchParams.delete(name);
  const view_parameters: string[] = [];
  if (view_pose.camera_pivot !== null) {
    const pivot = view_pose.camera_pivot;
    const pivot_text = [pivot.x, pivot.y, pivot.z].map(rounded_number_text).join(",");
    view_parameters.push(`pivot=${pivot_text}`);
  }
  if (view_pose.camera_yaw !== null) view_parameters.push(`yaw=${rounded_number_text(view_pose.camera_yaw)}`);
  if (view_pose.camera_pitch !== null) view_parameters.push(`pitch=${rounded_number_text(view_pose.camera_pitch)}`);
  if (view_pose.camera_distance !== null) view_parameters.push(`dist=${rounded_number_text(view_pose.camera_distance)}`);
  if (view_pose.eye_yaw_turns !== null) view_parameters.push(`eye_yaw=${rounded_number_text(view_pose.eye_yaw_turns)}`);
  if (view_pose.eye_pitch_turns !== null) view_parameters.push(`eye_pitch=${rounded_number_text(view_pose.eye_pitch_turns)}`);
  if (view_pose.blink_weight !== null) view_parameters.push(`blink=${rounded_number_text(view_pose.blink_weight)}`);
  const linked_head_pose = view_pose.linked_head_pose;
  if (linked_head_pose !== undefined) {
    view_parameters.push(`head_yaw=${rounded_number_text(linked_head_pose.yaw_turns)}`);
    view_parameters.push(`head_nod=${rounded_number_text(linked_head_pose.nod_turns)}`);
    view_parameters.push(`head_roll=${rounded_number_text(linked_head_pose.roll_turns)}`);
  }
  if (view_pose.view_mode !== null) view_parameters.push(`view=${view_pose.view_mode}`);
  if (view_pose.selected_stroke_id !== null) view_parameters.push(`stroke=${view_pose.selected_stroke_id}`);
  if (view_pose.selected_stroke_id !== null && view_pose.selected_stroke_is_on_mirrored_side) view_parameters.push("side=mirrored");
  const linked_selection = view_pose.linked_selection;
  if (linked_selection !== undefined) {
    view_parameters.push(`select_layer=${linked_selection.layer}`);
    if (linked_selection.stroke_ids.length > 0) view_parameters.push(`strokes=${linked_selection.stroke_ids.join(",")}`);
    if (linked_selection.patch_id !== null) view_parameters.push(`patch=${linked_selection.patch_id}`);
    if (linked_selection.vertex_ids.length > 0) view_parameters.push(`points=${linked_selection.vertex_ids.join(",")}`);
  }
  // Written by hand, not through searchParams, so the commas of `pivot` stay readable
  // (searchParams would write %2C). The values are numbers and fixed words: nothing to escape.
  const other_parameters_text = url.searchParams.toString();
  const all_parameters = other_parameters_text === "" ? view_parameters : [other_parameters_text, ...view_parameters];
  url.search = "";
  url.hash = "";
  const query_text = all_parameters.join("&");
  if (query_text === "") return url.toString();
  return `${url.toString()}?${query_text}`;
}

// A number parameter: null when absent, a message when it is not a finite number.
function parse_number_parameter(parameters: URLSearchParams, name: string): number | null | string {
  const text = parameters.get(name);
  if (text === null) return null;
  const value = Number(text);
  if (text.trim() === "" || !Number.isFinite(value)) return `View parameter ${name}=${text} is not a number.`;
  return value;
}

export function parse_view_pose(search: string): ViewPoseParseResult {
  const parameters = new URLSearchParams(search);
  const view_pose = empty_view_pose();

  const pivot_text = parameters.get("pivot");
  if (pivot_text !== null) {
    const coordinates = pivot_text.split(",").map(Number);
    const pivot_is_three_numbers = coordinates.length === 3 && coordinates.every(Number.isFinite);
    if (!pivot_is_three_numbers) {
      return { kind: "bad_view_parameter", message: `View parameter pivot=${pivot_text} is not three numbers x,y,z.` };
    }
    view_pose.camera_pivot = { x: coordinates[0], y: coordinates[1], z: coordinates[2] };
  }

  const camera_yaw = parse_number_parameter(parameters, "yaw");
  if (typeof camera_yaw === "string") return { kind: "bad_view_parameter", message: camera_yaw };
  view_pose.camera_yaw = camera_yaw;
  const camera_pitch = parse_number_parameter(parameters, "pitch");
  if (typeof camera_pitch === "string") return { kind: "bad_view_parameter", message: camera_pitch };
  view_pose.camera_pitch = camera_pitch;
  const camera_distance = parse_number_parameter(parameters, "dist");
  if (typeof camera_distance === "string") return { kind: "bad_view_parameter", message: camera_distance };
  view_pose.camera_distance = camera_distance;
  const eye_yaw_turns = parse_number_parameter(parameters, "eye_yaw");
  if (typeof eye_yaw_turns === "string") return { kind: "bad_view_parameter", message: eye_yaw_turns };
  view_pose.eye_yaw_turns = eye_yaw_turns;
  const eye_pitch_turns = parse_number_parameter(parameters, "eye_pitch");
  if (typeof eye_pitch_turns === "string") return { kind: "bad_view_parameter", message: eye_pitch_turns };
  view_pose.eye_pitch_turns = eye_pitch_turns;
  const blink_weight = parse_number_parameter(parameters, "blink");
  if (typeof blink_weight === "string") return { kind: "bad_view_parameter", message: blink_weight };
  view_pose.blink_weight = blink_weight;

  const head_yaw_turns = parse_number_parameter(parameters, "head_yaw");
  if (typeof head_yaw_turns === "string") return { kind: "bad_view_parameter", message: head_yaw_turns };
  const head_nod_turns = parse_number_parameter(parameters, "head_nod");
  if (typeof head_nod_turns === "string") return { kind: "bad_view_parameter", message: head_nod_turns };
  const head_roll_turns = parse_number_parameter(parameters, "head_roll");
  if (typeof head_roll_turns === "string") return { kind: "bad_view_parameter", message: head_roll_turns };
  if (head_yaw_turns !== null || head_nod_turns !== null || head_roll_turns !== null) {
    view_pose.linked_head_pose = { yaw_turns: head_yaw_turns ?? 0, nod_turns: head_nod_turns ?? 0, roll_turns: head_roll_turns ?? 0 };
  }

  const view_mode_text = parameters.get("view");
  if (view_mode_text !== null) {
    if (view_mode_text !== "picture" && view_mode_text !== "edit") {
      return { kind: "bad_view_parameter", message: `View parameter view=${view_mode_text}: give picture or edit.` };
    }
    view_pose.view_mode = view_mode_text;
  }

  const stroke_text = parameters.get("stroke");
  if (stroke_text !== null) {
    const stroke_id = Number(stroke_text);
    if (stroke_text.trim() === "" || !Number.isInteger(stroke_id)) {
      return { kind: "bad_view_parameter", message: `View parameter stroke=${stroke_text} is not a stroke id.` };
    }
    view_pose.selected_stroke_id = stroke_id;
  }

  const side_text = parameters.get("side");
  if (side_text !== null) {
    if (side_text !== "mirrored") return { kind: "bad_view_parameter", message: `View parameter side=${side_text}: the only side is mirrored.` };
    view_pose.selected_stroke_is_on_mirrored_side = true;
  }

  const linked_selection = parse_linked_selection(parameters);
  if (typeof linked_selection === "string") return { kind: "bad_view_parameter", message: linked_selection };
  if (linked_selection !== null) view_pose.linked_selection = linked_selection;

  return { kind: "view_pose", view_pose };
}

// A list of ids "a,b,c": null when absent, a message when an item is not an integer.
function parse_id_list_parameter(parameters: URLSearchParams, name: string): number[] | null | string {
  const text = parameters.get(name);
  if (text === null) return null;
  const ids = text.split(",").map((item) => (item.trim() === "" ? NaN : Number(item)));
  if (!ids.every(Number.isInteger)) return `View parameter ${name}=${text} is not a list of ids a,b,c.`;
  return ids;
}

// select_layer with strokes, patch, points (LinkedSelection): null when none of them is there,
// a message when one is wrong or comes without the others it needs.
function parse_linked_selection(parameters: URLSearchParams): LinkedSelection | null | string {
  const layer_text = parameters.get("select_layer");
  const stroke_ids = parse_id_list_parameter(parameters, "strokes");
  if (typeof stroke_ids === "string") return stroke_ids;
  const vertex_ids = parse_id_list_parameter(parameters, "points");
  if (typeof vertex_ids === "string") return vertex_ids;
  const patch_text = parameters.get("patch");
  let patch_id: number | null = null;
  if (patch_text !== null) {
    patch_id = Number(patch_text);
    if (patch_text.trim() === "" || !Number.isInteger(patch_id)) return `View parameter patch=${patch_text} is not a patch id.`;
  }
  const has_pieces = stroke_ids !== null || vertex_ids !== null || patch_id !== null;
  if (layer_text === null) return has_pieces ? "View parameters strokes, patch and points need select_layer=<layer> with them." : null;
  const layer = ALL_LAYERS.find((candidate) => candidate === layer_text);
  if (layer === undefined) return `View parameter select_layer=${layer_text}: the layers are ${ALL_LAYERS.join(", ")}.`;
  if (vertex_ids !== null && vertex_ids.length > 2) return `View parameter points=${parameters.get("points")}: two points at most can be selected.`;
  return { layer, stroke_ids: stroke_ids ?? [], patch_id, vertex_ids: vertex_ids ?? [] };
}
