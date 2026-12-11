// The sketchpad page (`/draw/`), three ways:
//   /draw/                                  the plain sketchpad: the height-normalized `skull.obj`
//                                           behind the drawing, documents switchable, the
//                                           `autodraw_tablet_*` localStorage keys.
//   /draw/?page=<page name>                 a drawing page of src/drawing_pages.ts: its document,
//                                           layers and reference mesh.
//   /draw/?document=<name>[&layer=<layer>]  any document without a record: no reference mesh, the other
//                                           layers shown in grey; without `layer`, new strokes go
//                                           to the first layer that has strokes.
// Any of the three can also carry a view (camera, eye sliders, picture or edit view, the
// selected stroke): the parameters of src/view_link.ts, written by window.debug_view_link().
// A drawing page also saves its view on the server per user (src/view_state.ts):
// `?user=<name>` names the user, `default` without it. A view in the URL wins over the
// saved one. The plain sketchpad and the document links keep only the camera remembered in
// localStorage.
// Each of the three also saves its view settings (layers, toggles, sliders) on the server,
// one file per page (src/page_view_settings.ts), loaded here before the sketchpad starts.
// A document link's `?layer=` wins over its saved active layer.
// The URL is parsed here and only here; a bad one says so on the page instead of drawing.
import { ALL_LAYERS, Layer } from "../src/document";
import { load_imported_meshes_of_layer_and_side } from "../src/drawing_page_meshes";
import { DrawingPage, drawing_page_storage_key_prefix, find_drawing_page } from "../src/drawing_pages";
import { ReferenceMesh, fetch_reference_mesh } from "../src/reference";
import { default_page_view_settings, load_page_view_settings, page_view_settings_name } from "../src/page_view_settings";
import { ImportedMeshesLoad, LayerReferenceMeshLoads, start_sketchpad } from "../src/sketchpad";
import { ViewPose, parse_view_pose } from "../src/view_link";
import { DEFAULT_VIEW_STATE_USER_NAME, VIEW_STATE_NAME_PATTERN } from "../src/view_state";

const DOCUMENT_NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/; // mirrors is_safe_document_name in vite.config.ts

type DrawUrlRequest =
  | { kind: "plain_sketchpad" }
  | { kind: "drawing_page"; page: DrawingPage }
  | { kind: "document_link"; document_name: string; active_layer: Layer | "first_layer_with_strokes" }
  | { kind: "bad_url"; message: string };

function parse_layer(text: string): Layer | null {
  return ALL_LAYERS.find((layer) => layer === text) ?? null;
}

function parse_draw_url(search: string): DrawUrlRequest {
  const parameters = new URLSearchParams(search);
  const page_name = parameters.get("page");
  const document_name = parameters.get("document");
  const layer_text = parameters.get("layer");
  if (page_name !== null) {
    if (document_name !== null || layer_text !== null) {
      return { kind: "bad_url", message: "Give either ?page=<page name> or ?document=<name>[&layer=<layer>], not both." };
    }
    const page = find_drawing_page(page_name);
    if (page === null) return { kind: "bad_url", message: `No drawing page named '${page_name}' (src/drawing_pages.ts).` };
    return { kind: "drawing_page", page };
  }
  if (document_name !== null) {
    if (!DOCUMENT_NAME_PATTERN.test(document_name)) {
      return { kind: "bad_url", message: `Bad document name '${document_name}': letters, digits, - and _ only.` };
    }
    if (layer_text === null) return { kind: "document_link", document_name, active_layer: "first_layer_with_strokes" };
    const layer = parse_layer(layer_text);
    if (layer === null) return { kind: "bad_url", message: `No layer named '${layer_text}'; the layers are ${ALL_LAYERS.join(", ")}.` };
    return { kind: "document_link", document_name, active_layer: layer };
  }
  if (layer_text !== null) return { kind: "bad_url", message: "?layer= needs a ?document=<name> to go with it." };
  return { kind: "plain_sketchpad" };
}

function show_element(id: string): void {
  document.getElementById(id)!.hidden = false;
}

function hide_element(id: string): void {
  document.getElementById(id)!.hidden = true;
}

// Every kind of page draws the imported meshes of the document it opens. `page_name` only
// labels console errors.
function imported_meshes_load_of_page(page_name: string): ImportedMeshesLoad {
  return (layer, is_mirrored_side, imported_meshes, landmark_fits) => load_imported_meshes_of_layer_and_side(page_name, layer, is_mirrored_side, imported_meshes, landmark_fits);
}

async function start_plain_sketchpad(view_pose: ViewPose): Promise<void> {
  const storage_key_prefix = "autodraw_tablet";
  const first_opening = { active_layer: "skull" as const, hidden_layers: [], patches_shaded_at_start: false };
  const saved_page_view_settings = await load_page_view_settings(page_view_settings_name(storage_key_prefix), default_page_view_settings(first_opening));
  start_sketchpad({
    view_pose_from_link: view_pose,
    load_reference_mesh: () => fetch_reference_mesh("/reference/skull.obj"),
    reference_mesh_layer: null,
    load_imported_meshes: imported_meshes_load_of_page("plain sketchpad"),
    default_document_name: "untitled",
    storage_key_prefix,
    can_switch_documents: true,
    ...first_opening,
    saved_page_view_settings,
  });
}

async function start_drawing_page(page: DrawingPage, view_pose: ViewPose, view_state_user_name: string): Promise<void> {
  document.title = page.page_name;
  // Without a mesh the "ref" button has nothing to toggle; sketchpad.ts still wires it, so it stays, hidden.
  if (page.load_reference_mesh === null) hide_element("reference_button");
  if (page.load_eyeball_mesh !== null) show_element("eyeball_button");
  if (page.shows_opacity_and_clip_sliders) {
    show_element("reference_alpha");
    show_element("clip_offset");
  }
  const load_reference_mesh = page.load_reference_mesh;
  const load_body_mesh = page.load_body_mesh;
  const load_eyeball_mesh = page.load_eyeball_mesh;
  const load_layer_reference_meshes: Partial<Record<Layer, LayerReferenceMeshLoads>> = {};
  for (const layer of ALL_LAYERS) {
    const layer_reference_mesh_loaders = page.layer_reference_meshes[layer];
    if (layer_reference_mesh_loaders === undefined) continue;
    const load_mirrored_side = layer_reference_mesh_loaders.mirrored_side;
    load_layer_reference_meshes[layer] = {
      stored_side: (imported_meshes) => layer_reference_mesh_loaders.stored_side(page.page_name, imported_meshes),
      mirrored_side: load_mirrored_side === null ? null : (imported_meshes) => load_mirrored_side(page.page_name, imported_meshes),
    };
  }
  const load_layer_measuring_only_meshes: Partial<Record<Layer, () => Promise<ReferenceMesh | null>>> = {};
  for (const layer of ALL_LAYERS) {
    const layer_measuring_only_mesh_loader = page.layer_measuring_only_meshes[layer];
    if (layer_measuring_only_mesh_loader === undefined) continue;
    load_layer_measuring_only_meshes[layer] = () => layer_measuring_only_mesh_loader(page.page_name);
  }
  const load_layer_body_mesh_parts: Partial<Record<Layer, () => Promise<ReferenceMesh | null>>> = {};
  for (const layer of ALL_LAYERS) {
    const layer_body_mesh_part_loader = page.layer_body_mesh_parts[layer];
    if (layer_body_mesh_part_loader === undefined) continue;
    load_layer_body_mesh_parts[layer] = () => layer_body_mesh_part_loader(page.page_name);
  }
  const storage_key_prefix = drawing_page_storage_key_prefix(page);
  const saved_page_view_settings = await load_page_view_settings(
    page_view_settings_name(storage_key_prefix),
    default_page_view_settings({ active_layer: page.active_layer, hidden_layers: page.hidden_layers, patches_shaded_at_start: page.patches_shaded_at_start }),
  );
  start_sketchpad({
    view_pose_from_link: view_pose,
    view_state: { page_name: page.page_name, user_name: view_state_user_name },
    load_reference_mesh: async () => {
      if (load_reference_mesh === null) return null;
      return load_reference_mesh(page.page_name);
    },
    reference_mesh_layer: page.reference_mesh_layer,
    difference_shading_reference_layer: page.difference_shading_reference_layer,
    layers_measured_against_page_meshes_only: page.layers_measured_against_page_meshes_only,
    load_layer_body_mesh_parts,
    load_body_mesh: load_body_mesh === null ? undefined : (imported_meshes) => load_body_mesh(page.page_name, imported_meshes),
    load_eyeball_mesh: load_eyeball_mesh === null ? undefined : () => load_eyeball_mesh(page.page_name),
    load_layer_reference_meshes,
    load_imported_meshes: imported_meshes_load_of_page(page.page_name),
    load_layer_measuring_only_meshes,
    default_document_name: page.document_name,
    storage_key_prefix,
    can_switch_documents: false,
    patches_shaded_at_start: page.patches_shaded_at_start,
    active_layer: page.active_layer,
    hidden_layers: page.hidden_layers,
    saved_page_view_settings,
  });
}

// Its own localStorage keys per document: the remembered current document of a prefix wins
// over the default name (src/persistence.ts), so a shared prefix would open the last
// document linked instead of this one.
// The view settings file is named after the same prefix, so each document link has its own.
async function start_document_link(document_name: string, active_layer: Layer | "first_layer_with_strokes", view_pose: ViewPose): Promise<void> {
  document.title = document_name;
  hide_element("reference_button");
  const storage_key_prefix = `autodraw_document_${document_name}`;
  const saved_page_view_settings = await load_page_view_settings(
    page_view_settings_name(storage_key_prefix),
    default_page_view_settings({ active_layer, hidden_layers: [], patches_shaded_at_start: false }),
  );
  // An explicit `?layer=` in the link wins over the saved active layer.
  if (active_layer !== "first_layer_with_strokes") saved_page_view_settings.settings.active_layer = active_layer;
  start_sketchpad({
    view_pose_from_link: view_pose,
    load_reference_mesh: async () => null,
    reference_mesh_layer: null,
    load_imported_meshes: imported_meshes_load_of_page(document_name),
    default_document_name: document_name,
    storage_key_prefix,
    can_switch_documents: false,
    patches_shaded_at_start: false,
    active_layer,
    hidden_layers: [],
    saved_page_view_settings,
  });
}

// Instead of the sketchpad: the message and a way back to the menu.
function show_bad_url(message: string): void {
  document.title = "bad drawing link";
  const box = document.createElement("div");
  box.style.cssText = "padding: 24px; color: #e6e6ef; font: 16px/1.5 system-ui, sans-serif;";
  const text = document.createElement("p");
  text.textContent = message;
  const menu_link = document.createElement("a");
  menu_link.href = "/";
  menu_link.textContent = "back to the menu";
  menu_link.style.color = "#7ab8ff";
  box.append(text, menu_link);
  document.body.replaceChildren(box);
}

const request = parse_draw_url(window.location.search);
const view_pose_request = parse_view_pose(window.location.search);
const view_state_user_name = new URLSearchParams(window.location.search).get("user") ?? DEFAULT_VIEW_STATE_USER_NAME;
if (request.kind === "bad_url") {
  show_bad_url(request.message);
} else if (view_pose_request.kind === "bad_view_parameter") {
  show_bad_url(view_pose_request.message);
} else if (!VIEW_STATE_NAME_PATTERN.test(view_state_user_name)) {
  show_bad_url(`Bad user name '${view_state_user_name}': letters, digits, - and _ only.`);
} else {
  const view_pose = view_pose_request.view_pose;
  if (request.kind === "plain_sketchpad") void start_plain_sketchpad(view_pose);
  if (request.kind === "drawing_page") void start_drawing_page(request.page, view_pose, view_state_user_name);
  if (request.kind === "document_link") void start_document_link(request.document_name, request.active_layer, view_pose);
}
