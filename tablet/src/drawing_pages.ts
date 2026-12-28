// The drawing pages: the sketchpad (src/sketchpad.ts) opened on one document with one
// layer setup. One record per page; the page itself is the generic `/draw/?page=<page_name>`
// (draw/main.ts), and the front page (index.html, src/front_page_drawing_list.ts) lists
// every record. Adding a drawing page = adding a record here.
import { ImportedMesh, Layer } from "./document";
import { ReferenceMesh } from "./reference";
import { load_body_skeleton_arms_mesh_of_mirrored_side, load_body_skeleton_arms_mesh_of_stored_side, load_body_skeleton_legs_mesh_of_mirrored_side, load_body_skeleton_legs_mesh_of_stored_side, load_body_skeleton_trunk_mesh, load_body_skin_arms_mesh, load_body_skin_legs_mesh, load_body_skin_trunk_mesh, load_eyeball_mesh_in_skull_frame, load_skin_reference_mesh, load_skull_mandible_teeth_mesh } from "./drawing_page_meshes";

// Loads a mesh in world units; null = it could not be loaded. Called with the page name,
// which only labels console errors.
export type ReferenceMeshLoader = (page_name: string) => Promise<ReferenceMesh | null>;

// A ReferenceMeshLoader that also takes the document's imported meshes (ImportedMesh): the
// reference bones they name are part of the drawing, so it leaves those out, both sides.
// A loader without any of those bones just takes the page name.
export type ReferenceMeshWithoutImportedMeshesLoader = (page_name: string, imported_meshes: readonly ImportedMesh[]) => Promise<ReferenceMesh | null>;

// The reference bones of one layer, one mesh per side of the midline: the stored side
// (+x, the side a mirrored document stores) and the mirrored side, which the sketchpad
// hides while its "mirror" switch is off. `mirrored_side` null = the stored side's mesh is
// all there is (it may hold both sides, which the switch then leaves on).
export type LayerReferenceMeshLoaders = {
  stored_side: ReferenceMeshWithoutImportedMeshesLoader;
  mirrored_side: ReferenceMeshWithoutImportedMeshesLoader | null;
};

export type DrawingPage = {
  page_name: string; // `/draw/?page=<page_name>`; also gives the page its localStorage keys
  document_name: string; // the one document the page opens (no switching)
  // The layer the page opens on the first time: new strokes go here; the layer panel switches
  // to the others. Like hidden_layers and patches_shaded_at_start, a first-opening value:
  // after that the page opens on its saved view settings (src/page_view_settings.ts).
  active_layer: Layer;
  // A layer other than the active one is shown and can be edited while its eye switch in the
  // layer panel is on, hidden (neither drawn nor picked) while it is off.
  hidden_layers: Layer[]; // the layers whose eye switch is off when the page first opens; [] = all on
  load_reference_mesh: ReferenceMeshLoader | null; // null = no mesh behind the drawing, no "ref" button
  // The layer the reference mesh and the body mesh (and the eyeballs) belong to: drawn only
  // while that layer is shown. null = no layer, they follow the "ref" button alone.
  reference_mesh_layer: Layer | null;
  // The layer whose shaded patches are coloured by their surface difference to the reference
  // mesh and the body mesh (SketchpadSetup.difference_shading_reference_layer); null = none.
  difference_shading_reference_layer: Layer | null;
  // The layers whose shaded patches are measured against the reference mesh and the body mesh
  // alone, never against the layer's own bones
  // (SketchpadSetup.layers_measured_against_page_meshes_only). [] = none.
  layers_measured_against_page_meshes_only: Layer[];
  // The parts of the body mesh that belong to a layer of their own: drawn with the reference
  // while that layer is shown, both sides whatever the "mirror" switch says. {} = none.
  layer_body_mesh_parts: Partial<Record<Layer, ReferenceMeshLoader>>;
  // The rest of the body, shown and hidden with the reference by the "ref" button
  // (plan-body-reference-model.md Q2). Kept apart from `load_reference_mesh`, which the
  // skin wrap projects onto (sketchpad.ts wrap_skull_onto_skin). null = the head alone.
  load_body_mesh: ReferenceMeshWithoutImportedMeshesLoader | null;
  load_eyeball_mesh: ReferenceMeshLoader | null; // non-null = the "eyes" command (command palette) shows it with the reference
  // The reference bones of a layer: drawn with the reference while that layer's lines are
  // shown (the active layer, or a layer whose eye switch is on). {} = none.
  layer_reference_meshes: Partial<Record<Layer, LayerReferenceMeshLoaders>>;
  // A mesh a layer's shaded patches are measured against (difference_shading.ts) that is
  // never drawn: loaded the first time the layer is shown, with its `layer_reference_meshes`.
  // So a page can measure a layer as another page does without showing that page's
  // reference (z-anatomy-man-skin-draw's skull layer against z-anatomy-man-skull-draw's skull). Measured on both sides
  // of the midline. {} = none.
  layer_measuring_only_meshes: Partial<Record<Layer, ReferenceMeshLoader>>;
  shows_opacity_slider: boolean; // the reference opacity slider
  patches_shaded_at_start: boolean; // the "shade" button is on when the page first opens
  description_html: string; // the front page's line after the name (trusted HTML: `<code>` etc.)
};

export const DRAWING_PAGES: DrawingPage[] = [
  // Document `z-anatomy-man` (plan-sketchpad-landmarks.md): the sketchpad over the Z-Anatomy
  // skull + mandible + upper teeth in the Frankfurt frame, whose named vertices are the
  // landmarks imported from the reference `.landmarks.txt` files
  // (`tmp/import_landmarks_into_document.ts`).
  {
    page_name: "z-anatomy-man-skull-draw",
    document_name: "z-anatomy-man",
    active_layer: "skull",
    // The skin drawing lives in the same document; it belongs to the z-anatomy-man-skin-draw page. The
    // page opens on the skull alone.
    hidden_layers: ["skin", "arm", "leg", "hair", "clothes"],
    load_reference_mesh: load_skull_mandible_teeth_mesh,
    reference_mesh_layer: "skull", // the skull and the trunk bones go with the skull layer
    difference_shading_reference_layer: "skull",
    layers_measured_against_page_meshes_only: [],
    layer_body_mesh_parts: {},
    load_body_mesh: load_body_skeleton_trunk_mesh, // the bones below the skull, the arms and legs apart
    load_eyeball_mesh: null,
    layer_reference_meshes: {
      // none for the skull layer: the trunk's reference bones are the body mesh
      // scapula to hand, femur to foot; each side its own mesh
      arm: { stored_side: load_body_skeleton_arms_mesh_of_stored_side, mirrored_side: load_body_skeleton_arms_mesh_of_mirrored_side },
      leg: { stored_side: load_body_skeleton_legs_mesh_of_stored_side, mirrored_side: load_body_skeleton_legs_mesh_of_mirrored_side },
    },
    layer_measuring_only_meshes: {}, // the skull + mandible is the reference mesh here, drawn
    shows_opacity_slider: false,
    patches_shaded_at_start: true,
    description_html: "the same drawing view over the Z-Anatomy skull + mandible + upper teeth (Frankfurt frame), document <code>z-anatomy-man</code> with the reference landmarks as named vertices.",
  },
  // Page `z-anatomy-man-skin-draw` (plan-skin-over-skull-study.md): the sketchpad drawing the skin over
  // the finished skull. It opens the SAME document as z-anatomy-man-skull-draw, `z-anatomy-man`: the skull
  // strokes + landmarks live on its `skull` layer (shown in grey while the skin is the active
  // layer; the layer panel switches to it), the skin goes on
  // the `skin` layer. The reference is the Z-Anatomy skin mesh in the skull's Frankfurt frame,
  // its mouth and eyebrow regions colored, the eyeballs behind a toggle.
  // Both pages save the whole file. They may be open together: a save based on an older
  // revision of the file is refused (`base_revision`, src/persistence.ts), and an idle page
  // takes over what the other one saved.
  {
    page_name: "z-anatomy-man-skin-draw",
    document_name: "z-anatomy-man",
    // The skull is done: the page opens drawing skin over it, the skull strokes in grey
    // until the layer panel switches to the skull (Q4/Q10).
    active_layer: "skin",
    hidden_layers: [],
    load_reference_mesh: load_skin_reference_mesh,
    // The reference skin in three parts, each shown with its layer: the head and the trunk
    // with the skin layer, the arms and the legs with theirs.
    reference_mesh_layer: "skin",
    difference_shading_reference_layer: null, // the list below takes its place
    // The whole reference skin, hidden parts included, is the reference of all three (the
    // trunk's measuring mesh is the whole body skin).
    layers_measured_against_page_meshes_only: ["skin", "arm", "leg"],
    load_body_mesh: load_body_skin_trunk_mesh,
    layer_body_mesh_parts: { arm: load_body_skin_arms_mesh, leg: load_body_skin_legs_mesh },
    load_eyeball_mesh: load_eyeball_mesh_in_skull_frame,
    // The skeleton under the skin, each layer's bones shown with that layer as on z-anatomy-man-skull-draw.
    // The page has no body-skeleton body mesh, so the skull layer brings all the trunk's
    // reference bones, both sides in one mesh. The arm and leg bones are only drawn: those
    // layers are measured against the skin.
    layer_reference_meshes: {
      skull: { stored_side: load_body_skeleton_trunk_mesh, mirrored_side: null },
      arm: { stored_side: load_body_skeleton_arms_mesh_of_stored_side, mirrored_side: load_body_skeleton_arms_mesh_of_mirrored_side },
      leg: { stored_side: load_body_skeleton_legs_mesh_of_stored_side, mirrored_side: load_body_skeleton_legs_mesh_of_mirrored_side },
    },
    // The skull layer's cranium and jaw patches are measured against the skull + mandible +
    // upper teeth, as on z-anatomy-man-skull-draw, where that is the reference mesh: with the trunk bones
    // alone they would be measured against far bones and come out in full colour. Not drawn:
    // the page shows the skin over the skull drawing, not the scan skull.
    layer_measuring_only_meshes: { skull: load_skull_mandible_teeth_mesh },
    shows_opacity_slider: true,
    patches_shaded_at_start: false,
    description_html: "the skin drawn over the finished skull: the same <code>z-anatomy-man</code> document as z-anatomy-man-skull-draw (skull layer in grey) over the Z-Anatomy skin mesh, with opacity slider and eyeballs.",
  },
  // Document `native-head`, the head drawing ported from the native C++ editor. The document
  // is stored one-sided and mirrored across the midline (`is_mirrored_across_midline`,
  // src/document.ts), so the sketchpad draws the other side itself. No reference mesh,
  // overlay or landmarks: just the drawing.
  {
    page_name: "native-head-draw",
    document_name: "native-head",
    // Every stroke of the ported head is on the `skin` layer; nothing is hidden or grey.
    active_layer: "skin",
    hidden_layers: [],
    load_reference_mesh: null,
    reference_mesh_layer: null,
    difference_shading_reference_layer: null,
    layers_measured_against_page_meshes_only: [],
    layer_body_mesh_parts: {},
    load_body_mesh: null,
    load_eyeball_mesh: null,
    layer_reference_meshes: {},
    layer_measuring_only_meshes: {},
    shows_opacity_slider: false,
    patches_shaded_at_start: false,
    description_html: "the same drawing view on document <code>native-head</code>: the head from the native editor, one side stored and the other mirrored.",
  },
  // Document `character-1` (plan-native-head-topology.md, step 5): the scan head
  // `z-anatomy-man` copied, mirrored, its centre plane closed and warped to the native
  // head's proportions (tmp/make_corrected_head_document.ts), with the native features
  // copied in as loose skin strokes (tmp/copy_native_features_into_corrected_head.ts).
  // Under the head is her whole body, bones included: the man's, fitted to the figure drawing
  // (src/body_onto_head.ts).
  // The skin is drawn here; the skull came along unchanged and opens in grey (Q2, Q3); the
  // layer panel switches to it.
  // No scan mesh: the scan's skin no longer matches the warped head.
  {
    page_name: "character-1-draw",
    document_name: "character-1",
    active_layer: "skin",
    hidden_layers: [],
    load_reference_mesh: null,
    reference_mesh_layer: null,
    difference_shading_reference_layer: null,
    layers_measured_against_page_meshes_only: [],
    layer_body_mesh_parts: {},
    load_body_mesh: null,
    load_eyeball_mesh: null,
    layer_reference_meshes: {},
    layer_measuring_only_meshes: {},
    shows_opacity_slider: false,
    patches_shaded_at_start: false,
    description_html: "the corrected head with her whole fitted body, document <code>character-1</code>: the scan head warped to the native head's proportions, the man's body fitted under it to the figure drawing, one side stored and the other mirrored, the skull layer in grey, no reference mesh.",
  },
  // Document `contour-stub-minimal`: two patches that share one thick stroke (width 0.8 mm,
  // the others 0.5 mm) and meet at a small angle along it. In the picture view (key `v`) the
  // outline crosses from one patch to the other along the shared stroke, and that piece is
  // drawn with the stroke's own width.
  {
    page_name: "contour-stub-minimal-draw",
    document_name: "contour-stub-minimal",
    active_layer: "skin",
    hidden_layers: [],
    load_reference_mesh: null,
    reference_mesh_layer: null,
    difference_shading_reference_layer: null,
    layers_measured_against_page_meshes_only: [],
    layer_body_mesh_parts: {},
    load_body_mesh: null,
    load_eyeball_mesh: null,
    layer_reference_meshes: {},
    layer_measuring_only_meshes: {},
    shows_opacity_slider: false,
    patches_shaded_at_start: false,
    description_html: "two patches sharing one thick stroke, document <code>contour-stub-minimal</code>: in the picture view the outline crosses from one patch to the other along the shared stroke.",
  },
];

// The record of `page_name`; null when there is none.
export function find_drawing_page(page_name: string): DrawingPage | null {
  return DRAWING_PAGES.find((page) => page.page_name === page_name) ?? null;
}

// `autodraw_<page name with - as _>`: each page keeps its own remembered document, camera,
// and crash buffer. These are the keys the pages had as their own folders
// (`autodraw_z_anatomy_man_skull_draw`, `autodraw_z_anatomy_man_skin_draw`, `autodraw_native_head_draw`). The prefix
// also names the page's view settings file on the server (src/page_view_settings.ts).
export function drawing_page_storage_key_prefix(page: DrawingPage): string {
  return `autodraw_${page.page_name.replace(/-/g, "_")}`;
}

export function drawing_page_url(page: DrawingPage): string {
  return `/draw/?page=${encodeURIComponent(page.page_name)}`;
}

// `/draw/?document=<name>`: any document, no record (draw/main.ts).
export function document_link_url(document_name: string): string {
  return `/draw/?document=${encodeURIComponent(document_name)}`;
}
