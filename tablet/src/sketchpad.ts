// autodraw tablet — iPad drawing companion prototype.
// Sketchpad rework (plan step 7): strokes are single cubics put down with the
// armed line tool and shaped afterwards; endpoints live in a shared vertex
// table so joined strokes can never tear. Bare pen drags orbit (Q27/Q35); a drag
// starting on a selected line moves the selected lines in the camera plane;
// vertex/handle drags reshape. In style mode
// (the style panel open) a pen drag on any line changes its width instead, and
// nothing is reshaped.
// Finger = camera throughout (1-finger orbit, 2-finger pan/zoom).
//
// The whole editor is `start_sketchpad(setup)`: one page calls it with its own
// reference mesh, document name and localStorage keys (plan-sketchpad-landmarks.md
// Q66/Q67) — `draw/main.ts` is the plain sketchpad and, with `?page=<name>`, every
// drawing page of `src/drawing_pages.ts` (z-anatomy-man-skull-draw: the same editor over the
// Z-Anatomy skull). The page's HTML supplies the canvas and the toolbar buttons by id.

import { HotkeyAction, hotkey_action_of_key_press, is_nudge_action, keyboard_is_typing_into_a_field, leave_field_on_escape_or_enter, text_with_hotkey } from "./keymap";
import { open_command_palette, toolbar_button_commands } from "./command_palette";
import { OrbitCamera, camera_basis, camera_eye, camera_orbit, camera_pen_ray, camera_screen_projector, camera_snap_to_axis_view, camera_view_projection, camera_world_to_screen, camera_with_pixel_limit, camera_world_units_per_pixel, camera_world_units_per_pixel_at_position, default_camera, starting_camera_snap_state } from "./camera";
import { ALL_LAYERS, BoneTurn, EYEBALL_BONE_ID, MIRRORED_EYEBALL_BONE_ID, pose_key, nearest_point_on_stroke_world, Layer, bone_by_id, Patch, extrude_loop, set_vertex_world_position, SKULL_BONE_ID, set_blink_weight, set_moved_shape_mix, document_has_moved_shape, set_bone_turns, StrokeId, StrokeWidths, TabletDocument, VertexId, VertexPin, add_patch, add_straight_stroke, add_vertex,bezier_point, copy_layer_strokes, delete_stroke, first_layer_with_strokes, pin_vertex_to_stroke, vertex_can_pin_to_stroke, vertex_ends_midline_stroke, detach_stroke_end_from_shared_vertex, stroke_end_can_detach_from_shared_vertex, empty_document, enforce_midline, garbage_collect_vertices, move_vertex, move_vertex_continuing_lines, StartLine, start_lines_at_vertex, patch_layer, pin_by_vertex, reflect_new_stroke_onto_stored_side, smooth_knot_between_strokes, smooth_knots_at_vertex, smooth_strokes, split_stroke, straighten_strokes, Stroke, transfer_stroke_style, stroke_by_id, stroke_control_points, stroke_is_inhibited, set_stroke_inhibited, set_stroke_control_value, store_stroke_profile, stroke_fade_profile_or_null, stroke_width_profile, stroke_width_at, stroke_handle_bone_id, bone_is_eyeball, patch_is_on_eyeball, sphere_is_on_eyeball, Sphere, strongest_stroke_width_index_at, StrokeProfileKind, make_stroke_untouched, set_vertex_junction_value, vertex_junction_value, stroke_control_value_is_editable, stroke_end_vertex, stroke_is_touched, stroke_fade_profile, stroke_width_control_value_influence_at, set_strokes_have_one_handle, duplicate_strokes, set_strokes_always_drawn, set_stroke_drawn_whole_facing_within_turns, stroke_view_angle_turns, stroke_drawn_control_points_of_side, stroke_drawn_single_handle_point_of_side, stroke_has_mirrored_picture, patch_has_mirrored_picture, mirrored_across_midline, unsmooth_strokes, unpin_vertices, vertex_by_id, vertex_is_pinned, surface_pin_by_vertex, drop_surface_pins_of_missing_patches, vertex_is_on_layers, vertex_is_on_midline, vertex_position, vertex_world_position, world_from_bone } from "./document";
import { CONTROL_POINT_PICK_RADIUS_PIXELS, EditState, HandleMode, STROKE_PICK_RADIUS_PIXELS, TAP_MAX_MOVEMENT_PIXELS, begin_edit_state, camera_of_side, move_handle_position, pen_is_on_move_handle, camera_plane_drag, distance_along_loop_normal, edit_nudge_handle, edit_pen_down, edit_pen_move, edit_pen_up, vertex_can_merge_into, merge_vertex_into, nearest_point_on_segment, nearest_t_on_stroke_screen, mirrored_vertex_positions, pick_stroke, pick_stroke_point, pick_vertex, screen_of_side } from "./edit_mode";
import { begin_history_step, cancel_history_step, clear_history, create_history_state, end_history_step, jump_history, redo, undo } from "./history";
import { add_auto_patches, auto_patch_sides, merge_closing_line } from "./auto_patch";
import { ORBIT_RADIANS_PER_PIXEL, attach_gestures } from "./gestures";
import { create_reference_angle, current_reference_angle_settings, set_reference_angle_shown } from "./reference_angle";
import { LineToolState, line_pen_down, line_pen_move, line_pen_up } from "./line_tool";
import { apply_split_patch } from "./patch_divide";
import { merge_adjacent_strokes, stroke_merge_refusal_reason } from "./stroke_merge";
import { lines_between_patches, merge_patches_across_lines, merge_patches_refusal_reason, merge_two_patches_refusal_reason } from "./patch_merge";
import { SPHERE_COLOR, SphereOutlineSinks, append_sphere_outline_ribbons, socket_bowl_drawn_grids, sphere_drawn_grids, sphere_drawn_sides } from "./sphere";
import { DrawnThing, DrawnThingKind, DrawnThingNames, DrawnThingTag, drawn_things_at } from "./what_is_drawn";
import { BALL_BONE_ID } from "./ball";
import { BallPose, BodyPose, HeadPose, ball_center, ball_poses_equal, body_pose_key, body_poses_equal, build_all_patches, document_with_both_halves_stored, head_is_at_rest, head_poses_equal, posed_copy_from_parts, posed_copy_of, prepare_both_halves_at_rest, right_arm_is_at_rest } from "./posed_copy";
import { posed_right_arm_bones } from "./posed_arm_bones";
import { parts_that_come_off_in_poses, rest_in_shape, turned_copy_of } from "./turned_copy";
import { DocumentChange, PatchGeometry, is_turned_copy, SurfaceGrid, loop_normal, loop_to_extrude, append_grid_mesh_with_normals, append_flat_grid_mesh_with_normals, append_one_level_shaded_grid_mesh, append_patch_geometry_mesh_with_normals, append_patch_geometry_mesh_with_normals_and_point_colors, append_grid_mesh_with_normals_and_point_colors, begin_patch_geometry_check_pass, cached_mirrored_grid, cached_patch_geometry, document_patch_geometry_cache, drop_unused_patch_strokes, PatchPick, pick_patch, patch_junction_vertices, patches_with_junction_at_vertex, ProjectedGrid, project_grid, resolve_patch_fill, pin_is_locked, patch_by_id, point_is_visible_past_surfaces, stroke_bounds_a_patch, update_pinned_vertex_positions, settle_lines_after_vertex_drag, drag_surface_pin, nearest_point_on_patch, pin_vertex_to_surface, refit_on_surface_stroke_control_points, vertex_can_pin_to_selected_surface, set_on_surface_samples_trusted, trusted_version_of_last_edit, trusted_version_of_strokes } from "./patch";
import { CROSS_SECTION_DIRECTIONS, CrossSection, CrossSectionCuts, CrossSectionDirection, CutName, cross_section_of_cuts, cross_section_of_side, drawn_part_of_segment, is_cut_away } from "./cross_section";
import { SurfacePartials, extract_placed_contour_chains, surface_partials, surface_partials_moved } from "./contour";
import { surface_from_rest_of_grid } from "./turned_from_rest";
import {
  BorderContours, BorderPieceLook, CardBorderSide, BorderSurface, KeptBorderPieces, OutlinePullBorders, append_border_contour_ribbons, border_contours_of, kept_border_pieces_new, outline_pull_borders_of,
  outline_pull_borders_of_stroke,
} from "./boundary_contour";
import { ContourWidthBlend, add_contour_chains_to_card, append_contour_ribbons_with_blend, cached_contour_width_blend, create_contour_width_blend_cache } from "./contour_width";
import { describe_selection } from "./selection_readout";
import { LinkedSelection, ViewPose, empty_view_pose, encode_view_link, view_pose_has_any_field } from "./view_link";
import { PageViewSettings, PageViewSettingsWriter, SavedPageViewSettings, create_page_view_settings_writer, default_page_view_settings, flush_page_view_settings_write, schedule_page_view_settings_write } from "./page_view_settings";
import { VIEW_STATE_WRITE_INTERVAL_MS, ViewStateEntry, fetch_view_state_entry, post_view_state_entry, view_state_device_name } from "./view_state";
import { ALWAYS_DRAWN_FACING_WITHIN_TURNS, DEFAULT_JUNCTION_WIDTH, stroke_is_always_drawn, stroke_is_drawn_whole_in_picture } from "./document";
import { ImportedMesh, LandmarkFit } from "./document";
import { Mat4, V2, V3, mat4_transform_point, v3, v3_add, v3_cross, v3_dot, v3_length, v3_lerp, v3_normalize, v3_scale, v3_sub } from "./math";
import { MeshProjectionMethod, project_vertex_onto_mesh } from "./mesh_projection";
import { WORLD_PER_MM } from "./reference_skull_view";
import { RibbonTint, append_stroke_ribbon, drawn_stroke_points, mixed_color, polyline_length_fractions, ribbon_camera_basis, ribbon_milliseconds, stroke_length_fraction_at } from "./ribbon";
import {
  KeptOutlineCardRibbons, add_card_ribbon, add_kept_outline_card_ribbons, begin_card_ribbon_frame, begin_outline_card_frame, create_card_stroke_ribbons,
  create_outline_card_ribbons, finish_card_ribbon_frame, kept_outline_card_ribbons_since,
} from "./card_stroke_ribbons";
import { push_vertex_floats, FLOATS_PER_SHADED_VERTEX, FLOATS_PER_VERTEX, Rgb, VertexSink, create_vertex_sink, push_shaded_surface_vertex, reset_vertex_sink, vertex_sink_view } from "./vertex_sink";
import { ReferenceMesh, reference_vertices_from_meshes } from "./reference";
import { fit_strokes, fit_vertex, search_grids_of_reference_meshes } from "./auto_fit";
import { MeshSearchGrid } from "./mesh_search_grid";
import { DifferenceShadingMeshes, DifferenceShadingReferences, GridPointDifferenceColors, cached_surface_grid_difference_colors, difference_shading_meshes_of_layer, new_difference_shading_budget, on_search_grid_ready } from "./difference_shading";
import { MAIN_MODEL_DOCUMENT_NAME, name_lines_of_edit_after_bones } from "./main_model_bone_part";
import { SET_BONE_NAMES } from "./limb_bone_names";
import { bone_making_text, bones_changed_by_edit, set_bone_making } from "./bone_making_record";
import { FrameJudge, add_drawn_frames, create_frame_judge, frames_played_by_loops } from "./animation_as_authored";
import { add_frame_to_speed_readout, create_speed_readout, show_judged_frame_count } from "./speed_readout";
import { AnimationVideoResult, animation_video_length, request_animation_video, show_animation_video } from "./video_player";
import { FetchedDocument, apply_fetched_document, create_persistence_state, fetch_current_document, fetch_document_if_changed_elsewhere, flush_autosave, fork_document_to_conflict_copy, has_unsaved_edits, list_documents_from_server, load_current_document_on_startup, remember_camera, rename_document, schedule_autosave, switch_document } from "./persistence";
import { AnimationLoopPart, AnimationPoseBox, AnimationPoseValues, DocumentAnimation, LoopBall, POSE_VALUES_AT_REST, animation_has_poses, animation_with_poses, animations_that_are_on, animations_need_posed_copy, ball_of_animations, held_pose_values_at_frame, loop_frame_at_time, pose_box_index_at_frame, pose_boxes_of_animation, animation_seconds_playing, animations_set_moved_shape_mix, animation_playback_edit_started, animation_playback_pen_or_slider_down, animation_playback_pen_or_slider_up, animation_playback_play, animation_playback_stop, animation_playback_wait, create_animation_playback, pose_values_of_animations } from "./animation";
import { NEW_POSE_FRAME_COUNT, PoseValueName, animation_with_in_between_inserted, animation_with_pose_cut, animation_with_pose_inserted, animation_with_pose_length, animation_with_pose_value, animation_without_pose, animations_with_one_chosen, animations_with_one_replaced, loop_part_after_edit, new_animation, unused_animation_name } from "./animation_edit";
import { NeighborPose, create_pose_panel } from "./pose_panel";
import { BACKGROUND_COLOR, SHADING_LEVEL_COUNT_HIGHEST, SHADING_LEVEL_COUNT_LOWEST, FloatRange, VertexRange, create_line_renderer, draw_reference_model_translucent, render_frame, set_card_ribbon_camera, set_outline_card_ribbons, set_eyeball_stroke_meshes, set_imported_model_camera_forward, set_imported_model_vertices, set_lines_hidden, set_only_reference_drawn, set_overlay_lines, set_overlay_triangles, set_posed_arm_bones_vertices, set_preview_line, set_inside_only_surface_ranges, set_reference_model_shading, set_reference_model_vertices, set_skin_surface_ranges, set_stroke_mesh, set_surface_camera_forward, set_surface_side_light, set_surface_shading_levels, set_surface_mesh, set_surface_mesh_ranges } from "./render";

// The camera as the contour ribbons read it (the eye the chains are found from, the screen
// plane they are widened in, the view rays they are pulled along, the pixel limit of their
// width), by value: the camera object is changed in place. The pixel limit is what changes
// with the view, style mode and the canvas height while the camera stands still.
type ContourCameraKey = {
  pivot_x: number; pivot_y: number; pivot_z: number; yaw: number; pitch: number; distance: number; is_orthographic: boolean;
  line_half_width_limit_per_depth: number | null;
};

function contour_camera_key_of(camera: OrbitCamera): ContourCameraKey {
  return {
    pivot_x: camera.pivot.x, pivot_y: camera.pivot.y, pivot_z: camera.pivot.z,
    yaw: camera.yaw, pitch: camera.pitch, distance: camera.distance, is_orthographic: camera.is_orthographic === true,
    line_half_width_limit_per_depth: camera.line_half_width_limit_per_depth ?? null,
  };
}

function contour_camera_keys_equal(a: ContourCameraKey, b: ContourCameraKey): boolean {
  return a.pivot_x === b.pivot_x && a.pivot_y === b.pivot_y && a.pivot_z === b.pivot_z
    && a.yaw === b.yaw && a.pitch === b.pitch && a.distance === b.distance && a.is_orthographic === b.is_orthographic
    && a.line_half_width_limit_per_depth === b.line_half_width_limit_per_depth;
}

// One patch side's outline ribbons on the card and what they were drawn from.
type KeptContourRibbons = { camera: ContourCameraKey; blend: ContourWidthBlend; color: Rgb; ribbons: KeptOutlineCardRibbons };

// One picture of the scene on the page: the main view or the reference angle. `canvas` is
// the one the user sees it on; its height in CSS pixels sizes the markers and thin lines.
type DrawnView = {
  camera: OrbitCamera; canvas: HTMLCanvasElement; kept_contour_ribbons: WeakMap<SurfaceGrid, KeptContourRibbons>;
  // The border pieces of the last frames (boundary_contour.ts KeptBorderPieces) and the camera
  // they were drawn at: a new camera starts a new set.
  kept_border_pieces: KeptBorderPieces; kept_border_pieces_camera: ContourCameraKey | null;
};

// What a view was last drawn with.
type DrawnFrame = { view_projection: Mat4; cross_section: CrossSection | null; eye: V3 };

// One vertex moved by wrap_skull_onto_skin: how it reached the mesh and how far it went.
type WrapRow = { vertex: VertexId; method: MeshProjectionMethod; push_mm: number };

// The loads of one layer's reference bones, one mesh per side: the stored side (+x, the side a
// mirrored document stores) and the mirrored side (null = the stored side's mesh is all there
// is). Each takes the document's imported meshes (ImportedMesh): the reference bones they
// name, and those bones' other sides, are left out.
export type LayerReferenceMeshLoads = {
  stored_side: (imported_meshes: readonly ImportedMesh[]) => Promise<ReferenceMesh | null>;
  mirrored_side: ((imported_meshes: readonly ImportedMesh[]) => Promise<ReferenceMesh | null>) | null;
};

// The load of the document's imported meshes of one layer on one side of the midline, as one
// mesh; the document's landmark fits (LandmarkFit) move them. null = the layer has none.
export type ImportedMeshesLoad = (layer: Layer, is_mirrored_side: boolean, imported_meshes: readonly ImportedMesh[], landmark_fits: readonly LandmarkFit[]) => Promise<ReferenceMesh | null>;

// What differs between the pages that run the sketchpad.
export type SketchpadSetup = {
  // The mesh behind the drawing, already in world units; null = none (fetch failed).
  load_reference_mesh: () => Promise<ReferenceMesh | null>;
  // The rest of the body (plan-body-reference-model.md step 3), shown whenever the reference
  // is; undefined = the page has none. Its own mesh, so `reference_mesh` stays the head
  // alone for wrap_skull_onto_skin. Takes the document's imported meshes, which it leaves out.
  load_body_mesh?: (imported_meshes: readonly ImportedMesh[]) => Promise<ReferenceMesh | null>;
  // A second mesh shown with the reference while the page's optional `#eyeball_button`
  // is armed (plan-skin-over-skull-study.md Q9); undefined = the page has none.
  load_eyeball_mesh?: () => Promise<ReferenceMesh | null>;
  // The reference bones of a layer: drawn with the reference while that layer's lines are
  // shown (the active layer, or a layer whose eye switch is on). Each is loaded the first
  // time its layer is shown; undefined = the page has none. One mesh per side of the
  // midline: the mirrored side's is hidden with the mirror picture of the lines ("mirror"
  // switch, mirrored_side_is_drawn_now).
  load_layer_reference_meshes?: Partial<Record<Layer, LayerReferenceMeshLoads>>;
  // The document's imported meshes of a layer (ImportedMesh). They are part of the drawing:
  // drawn opaque while that layer's lines are shown, whatever the "ref" button and the
  // opacity slider say; never in the picture view. Loaded the first time the layer is shown;
  // undefined = the page leaves them out.
  load_imported_meshes?: ImportedMeshesLoad;
  // A mesh a layer's shaded patches are measured against (difference_shading.ts) but which
  // is never drawn (drawing_pages.ts layer_measuring_only_meshes): z-anatomy-man-skin-draw's skull layer
  // is measured against the skull + mandible, as on z-anatomy-man-skull-draw. Loaded the first time its
  // layer is shown, with the layer's `load_layer_reference_meshes`; it takes no imported
  // meshes, so it is loaded once and not again when they change. Undefined = none.
  load_layer_measuring_only_meshes?: Partial<Record<Layer, () => Promise<ReferenceMesh | null>>>;
  // The layer that `load_reference_mesh` and `load_body_mesh` (and the eyeballs with them)
  // belong to: they are drawn only while that layer is shown. null = no layer, they
  // follow the "ref" button alone.
  reference_mesh_layer: Layer | null;
  // The layer whose shaded patches are coloured by their surface difference to
  // `load_reference_mesh` and `load_body_mesh` (difference_shading.ts). Separate from
  // `reference_mesh_layer`, which says when they are drawn. A layer's
  // `load_layer_reference_meshes` are its reference whatever this says, except on the layers
  // of `layers_measured_against_page_meshes_only`. Undefined = null: no layer.
  difference_shading_reference_layer?: Layer | null;
  // The layers whose shaded patches are measured against `load_reference_mesh` and
  // `load_body_mesh` alone, shown or not, never against the layer's own bones: z-anatomy-man-skin-draw's
  // skin, arm and leg layers, all drawn skin there. Undefined = none.
  layers_measured_against_page_meshes_only?: readonly Layer[];
  // The parts of the body mesh that belong to a layer of their own (z-anatomy-man-skin-draw's arm and leg
  // skin): drawn with the reference while that layer is shown, both sides whatever the
  // "mirror" switch says. Loaded when the page starts; only drawn, the patches are measured
  // against the meshes above. Undefined = none.
  load_layer_body_mesh_parts?: Partial<Record<Layer, () => Promise<ReferenceMesh | null>>>;
  default_document_name: string; // opened when localStorage remembers no current document
  storage_key_prefix: string; // localStorage keys `<prefix>_current_document`, `<prefix>_crash_buffer`, `<prefix>_camera`, `<prefix>_new_line_width`
  // True: the docs panel lists every server document plus "new…"/"rename…". False: the
  // page is tied to its one document, the panel only names it.
  can_switch_documents: boolean;
  // True when the page knows `default_document_name` has no file yet and shows the page
  // without it (test-bone-shape-cuts before its "make the drawing" button): the missing
  // file is still not a new document and autosave stays OFF, but it is logged instead of
  // alerted. Undefined = false: a document that does not load is alerted.
  missing_document_is_expected?: boolean;
  // Where `default_document_name` is loaded from and saved to, instead of its file
  // /api/documents/<name>: the one-bone page's part of the main model
  // (/api/main-model-bone?bone=, vite.config.ts). The page then always opens that document.
  // A fork from the conflict bar still goes to a file. Undefined = the file.
  document_url?: string;
  // `patches_shaded_at_start`, `active_layer` and `hidden_layers` are what the page opens on
  // the first time: once it has saved view settings (`saved_page_view_settings`), the saved
  // values win.
  patches_shaded_at_start: boolean; // the "shade" button is on when the page opens
  // Layers (plan-skin-over-skull-study.md Q4/Q10): new strokes go to
  // `active_layer`, the layer the page opens on; the page's optional `#layer_panel` switches
  // to any other layer. A layer other than the active one is shown and can be edited while its
  // eye switch in the panel is on, hidden while it is off.
  // "first_layer_with_strokes": decided once the document has loaded
  // (`first_layer_with_strokes`, src/document.ts); a link that names only a document.
  active_layer: Layer | "first_layer_with_strokes";
  // The layers whose eye switch is off when the page opens; every other layer's is on.
  hidden_layers: Layer[];
  // A page that embeds the sketchpad beside other views (fit-hairline-to-loomis-girl,
  // plan-hairline-reference-plate Q26/Q27): called with the document after it loaded and
  // after every history step (an edit, undo, redo, a reload from the server), never for
  // a camera move. The document is the sketchpad's own, read it, don't keep it.
  on_document_edited?: (tablet_document: TabletDocument) => void;
  // False while another view of the page owns the keyboard (the one last touched): the
  // sketchpad's window key listeners (undo, nudge, axis view, reference) do nothing.
  owns_keyboard?: () => boolean;
  // The view a link opened the page with (src/view_link.ts, parsed by draw/main.ts), applied
  // once the document has loaded; its null fields leave the page's own default.
  // Undefined = no link (a page that embeds the sketchpad).
  view_pose_from_link?: ViewPose;
  // The page's saved view on the server (src/view_state.ts): `page_name` names the file,
  // `user_name` the entry this tab reads at start and writes while the view changes.
  // Undefined = no saved view: the camera is remembered in localStorage only.
  view_state?: { page_name: string; user_name: string };
  // The page's saved view settings (src/page_view_settings.ts), loaded by the page before it
  // starts the sketchpad: the layers, the toggles and the sliders open as saved, and every
  // change writes them again (unless `saves_are_on` is false). Undefined = the page saves
  // none: it opens on the defaults of the three fields above (default_page_view_settings).
  saved_page_view_settings?: SavedPageViewSettings;
  // Lines and triangles the page draws over the drawing (test-bone-shape-cuts: the program's
  // patches, plan-bone-patches-from-simple-shape-refined-by-cuts.md step 9), never picked,
  // never saved, not in the history. The lines: 6 numbers per point (x, y, z in world units,
  // r, g, b), as the edit overlay takes them, on top of everything. The triangles: 9 numbers
  // per corner in the patches' fill layout (vertex_sink.ts FLOATS_PER_SHADED_VERTEX: position,
  // base color, unit normal), drawn with the patches' fills: lit, and hidden behind what is in
  // front of them. Asked for on every frame that builds the fills or the overlay; the page
  // asks for a frame when they change (the function start_sketchpad returns).
  // Undefined = none.
  comparison_overlay?: () => { line_vertices: number[]; triangle_vertices: number[] };
};

// Ported from the desktop app (driver.kc default_line_color = gray 0.03
// linear -> 0.196 sRGB; we write sRGB straight to the framebuffer).
const STROKE_COLOR = { r: 0.196, g: 0.196, b: 0.196 };
const LOW_RES_LOOK_PIXEL_ROWS = 540; // the picture view's height with the "low-res" button on
const POSES_ARE_BUILT_WITHIN_MS = 1500; // no new pose for this long: the first round of the loops is over
const HIGHLIGHT_COLOR = { r: 1.0, g: 0.65, b: 0.2 };
const PATCH_HIGHLIGHT_COLOR = { r: 0.75, g: 0.5, b: 0.2 }; // the selected patch's fill (plan-patch-subcurve-boundary.md Q11)
// The hot patch's fill: SURFACE_COLOR halfway toward HOT_COLOR, a pale yellow-green
// that stands out from the blue-gray surface but stays quieter than the selected orange.
const PATCH_HOT_COLOR = { r: 0.72, g: 0.78, b: 0.55 };
const HOT_COLOR = { r: 1.0, g: 1.0, b: 0.4 }; // what the hovering pen would hit
// What the selected vertex is pinned to: its host stroke, or the fill of its host patch.
// The host stroke keeps its own color and fade, moved part of the way toward a deep teal:
// a hint, so it does not read as a selected line (Khoa, 2026-12-14: the old bright cyan
// felt like selecting the line instead of the vertex).
const PIN_HOST_STROKE_TINT = { r: 0.1, g: 0.6, b: 0.75 };
const PIN_HOST_STROKE_TINT_AMOUNT = 0.7;
const PIN_HOST_PATCH_COLOR = { r: 0.45, g: 0.72, b: 0.85 };
const PREVIEW_COLOR = { r: 0.6, g: 0.75, b: 1.0 };
const ANCHOR_COLOR = { r: 1.0, g: 1.0, b: 1.0 };
const HANDLE_COLOR = { r: 0.45, g: 0.8, b: 1.0 }; // the cut handles
// The one point picked: the selected handle of the selected line, or a selected vertex. The
// line itself is HIGHLIGHT_COLOR and its unpicked handles ANCHOR_COLOR (Khoa, 2026-12-14:
// an orange handle on the orange line was hard to see).
const SELECTED_POINT_COLOR = { r: 0.45, g: 0.8, b: 1.0 };
const HANDLE_LINE_COLOR = { r: 0.5, g: 0.5, b: 0.55 };
const KNOT_COLOR = { r: 0.55, g: 1.0, b: 0.55 }; // smooth knots (smooth_knots)
const MOVE_HANDLE_COLOR = { r: 0.85, g: 0.55, b: 1.0 }; // the selected line's move handle (move_handle_position)
const SURFACE_COLOR = { r: 0.45, g: 0.55, b: 0.7 };
// A layer other than the active one (e.g. the skull under the skin on the skin page) draws in
// its own colours, so it reads as the thing drawn over, not the thing being drawn.
const OTHER_LAYER_STROKE_COLOR = { r: 0.4, g: 0.27, b: 0.13 };
const OTHER_LAYER_SURFACE_COLOR = { r: 0.66, g: 0.6, b: 0.48 };
// An inhibited stroke (stroke_is_inhibited) in the edit view: a gray most of the way from
// STROKE_COLOR to the background.
const INHIBITED_STROKE_COLOR = { r: 0.33, g: 0.33, b: 0.33 };
// An untouched line (not stroke_is_touched: no middle offsets of its own, its middles follow
// its junctions) in the edit view while style mode is on, so it stands apart from the touched
// lines, which keep their own color. A slate blue, between STROKE_COLOR and
// INHIBITED_STROKE_COLOR in darkness.
const UNTOUCHED_STROKE_COLOR = { r: 0.2, g: 0.27, b: 0.42 };
// The edit view outside style mode draws no line thinner than
// this (the default width), so a thin or inhibited line can be seen and tapped. The four
// width numbers of `widths` are raised one by one, which raises the whole width curve
// between them.
const EDIT_VIEW_LOWEST_DRAWN_WIDTH = DEFAULT_JUNCTION_WIDTH;
// The pixel limit: the edit view outside style mode draws no line wider than this many CSS
// pixels across, so lines do not cover the details when the camera is close
// (plan-line-width-when-zoomed-in.md). Each point of a line is measured at its own depth.
const EDIT_VIEW_PIXEL_LIMIT = 3;
// Style mode in the edit view draws the real widths instead, so bringing a width below the
// default shows on screen (plan-native-head-blink.md Q9); only a line thinner than this many CSS
// pixels across is drawn this wide, so a width of 0 still shows as a hairline. The same for a
// hot or selected line in the picture view, so it keeps its width when it is picked
// (plan-selected-line-keeps-its-width.md Q1). Measured at
// the camera's orbit distance (camera_world_units_per_pixel): a line nearer the eye is drawn
// a little wider, a farther one a little thinner.
const HAIRLINE_PIXELS = 1;

// The cross-section's sliders go this far past everything the page can show, at each end, as
// a fraction of its size in that direction.
const CROSS_SECTION_SLIDER_MARGIN = 0.02;
// The edges of the box the cross-section keeps, drawn over everything while its panel is
// open and it is on: a violet that nothing else on the page draws in, this many CSS pixels wide.
const CROSS_SECTION_BOX_COLOR = { r: 0.7, g: 0.35, b: 1.0 };
const CROSS_SECTION_BOX_EDGE_WIDTH_PIXELS = 2;
// The dark ring around a cut handle, so the dot reads on a light bone as on the background.
const CUT_HANDLE_RING_COLOR = { r: 0.08, g: 0.08, b: 0.1 };
const CUT_HANDLE_RING_PIXELS = 1.5;

function widths_with_lowest_drawn_width(widths: StrokeWidths, lowest_drawn_width: number): StrokeWidths {
  if (widths.every((width) => width >= lowest_drawn_width)) return widths;
  return [
    Math.max(widths[0], lowest_drawn_width),
    Math.max(widths[1], lowest_drawn_width),
    Math.max(widths[2], lowest_drawn_width),
    Math.max(widths[3], lowest_drawn_width),
  ];
}
const ANCHOR_SIZE_PIXELS = 12;
const HANDLE_SIZE_PIXELS = 9;
const HOT_SIZE_SCALE = 1.5; // hot markers grow by this much

// Returns a function that asks for one frame, for a page whose comparison_overlay changed.
export function start_sketchpad(setup: SketchpadSetup): () => void {
  const canvas = document.getElementById("canvas") as HTMLCanvasElement;
  // The stencil buffer is for the eyeball lines' depth pass (render.ts draw_eyeball_lines).
  const gl = canvas.getContext("webgl", { stencil: true });
  if (!gl) {
    document.body.textContent = "WebGL not available";
    throw new Error("WebGL not available");
  }

  const camera = default_camera();
  const tablet_document = empty_document();
  // What the drawing passes read: the stored document, except inside a frame that shows a head
  // pose (render_now), which draws the pose's copy. Everything else, picking and editing first of
  // all, reads tablet_document. The copy keeps the stored ids, so a selected item is marked in it.
  let drawn_document = tablet_document;
  const renderer = create_line_renderer(gl);
  const persistence = create_persistence_state(setup.default_document_name, setup.storage_key_prefix, setup.document_url ?? null);
  const history = create_history_state();
  // Until the startup load below has finished, the page takes no input but the menu button:
  // no pen, mouse, keys, buttons, sliders, undo or redo. An edit made before the load went
  // into the empty drawing, and its undo entry outlived the load, so an undo after the load
  // brought the empty drawing back and the autosave wrote it over the file (reproduced
  // 2026-12-09, tmp/edit_before_document_load_check.mjs). Capture phase on the window:
  // before every other handler, which then does not run. Autosave itself waits for the
  // load too (persistence.ts `ready`).
  let document_is_loading = true;
  for (const type of ["pointerdown", "keydown", "click", "input", "change"] as const) {
    window.addEventListener(type, (event) => {
      if (!document_is_loading) return;
      if (event.target instanceof Element && event.target.closest("#pages_button") !== null) return;
      event.stopImmediatePropagation();
      // A browser chord (Ctrl+R) or an F key still does what the browser does, as during an extrude.
      const is_browser_key = event instanceof KeyboardEvent && (event.ctrlKey || event.metaKey || event.altKey || /^F\d+$/.test(event.key));
      if (!is_browser_key) event.preventDefault();
      // A pen that went down on the canvas now and comes up after the load is no tap.
      if (event.type === "pointerdown" && event.target === canvas) pen_gesture_is_swallowed = true;
    }, true);
  }
  // The view settings the page opens on (src/page_view_settings.ts): the saved ones, or the
  // defaults of a page that saves none. The states below start from them;
  // current_page_view_settings reads them back for the write.
  let opening_page_view_settings = default_page_view_settings({
    active_layer: setup.active_layer,
    hidden_layers: setup.hidden_layers,
    patches_shaded_at_start: setup.patches_shaded_at_start,
  });
  if (setup.saved_page_view_settings !== undefined) opening_page_view_settings = setup.saved_page_view_settings.settings;
  let reference_mesh: ReferenceMesh | null = null;
  let reference_visible = opening_page_view_settings.reference_visible;
  // Shift+R: the reference alone, whatever the "ref" button says, to flip between it and the
  // model (Khoa, 2026-12-14). Not saved with the view.
  let reference_only = false;
  let body_mesh: ReferenceMesh | null = null; // setup.load_body_mesh, shown with reference_mesh
  const layer_body_mesh_parts = new Map<Layer, ReferenceMesh>(); // setup.load_layer_body_mesh_parts, those loaded so far
  let eyeball_mesh: ReferenceMesh | null = null; // loaded on the first arm of `#eyeball_button`
  let eyeball_visible = false;
  // setup.load_layer_reference_meshes: the layers whose loads (both sides) have started, and
  // the meshes loaded so far, one map per side (a mesh that failed to load is left out).
  const layer_reference_mesh_loads_started = new Set<Layer>();
  const layer_reference_meshes_of_stored_side = new Map<Layer, ReferenceMesh>();
  const layer_reference_meshes_of_mirrored_side = new Map<Layer, ReferenceMesh>();
  // setup.load_layer_measuring_only_meshes: the layers whose load has started, and the meshes
  // loaded so far. Kept apart from the maps above, which are drawn (visible_reference_meshes).
  // Not cleared by a reload of the imported meshes: these meshes do not depend on them.
  const layer_measuring_only_mesh_loads_started = new Set<Layer>();
  const layer_measuring_only_meshes = new Map<Layer, ReferenceMesh>();
  // setup.load_imported_meshes: the layers whose loads (both sides) have started, and the
  // meshes loaded so far, one map per side. Kept apart from the reference bones above: they
  // are part of the drawing (visible_imported_meshes).
  const layer_imported_mesh_loads_started = new Set<Layer>();
  const layer_imported_meshes_of_stored_side = new Map<Layer, ReferenceMesh>();
  const layer_imported_meshes_of_mirrored_side = new Map<Layer, ReferenceMesh>();
  // The document's imported meshes and landmark fits the body mesh and the layer meshes were
  // loaded with (imported_meshes_key_of_document, none = []), and a count of the reloads, so
  // a load started for an older list drops its mesh (reload_reference_meshes_when_imported_meshes_change).
  let imported_meshes_of_loaded_meshes = "[]";
  let reference_mesh_reload_count = 0;
  // Difference shading (difference_shading.ts): a layer's patches get their difference colors
  // only once every mesh they are measured against has settled (loaded or failed) at least
  // once. Measuring against some of them would read far points against the wrong mesh, slowly
  // (about 0.5 ms a point), and the colors would be thrown away when the rest arrive. The
  // page's reference and body meshes count for the layers measured against them
  // (layers_measured_against_page_meshes).
  // A reload keeps the old meshes until the new ones arrive, so it does not count again.
  // A layer's measuring-only mesh (setup.load_layer_measuring_only_meshes) counts for its
  // layer, loaded at the same moment as the layer's own meshes.
  const difference_shading_loads_pending_of_layer = new Map<Layer, number>();
  const layers_with_difference_shading_meshes_settled = new Set<Layer>();
  const layers_measured_against_page_meshes: Layer[] = [...(setup.layers_measured_against_page_meshes_only ?? [])];
  if (setup.difference_shading_reference_layer !== undefined && setup.difference_shading_reference_layer !== null) layers_measured_against_page_meshes.push(setup.difference_shading_reference_layer);
  function start_difference_shading_load_of_page_mesh(): void {
    for (const layer of layers_measured_against_page_meshes) start_difference_shading_mesh_load(layer);
  }
  function settle_difference_shading_load_of_page_mesh(): void {
    for (const layer of layers_measured_against_page_meshes) settle_difference_shading_mesh_load(layer);
  }
  function start_difference_shading_mesh_load(layer: Layer): void {
    difference_shading_loads_pending_of_layer.set(layer, (difference_shading_loads_pending_of_layer.get(layer) ?? 0) + 1);
  }
  function settle_difference_shading_mesh_load(layer: Layer): void {
    const pending = (difference_shading_loads_pending_of_layer.get(layer) ?? 1) - 1;
    difference_shading_loads_pending_of_layer.set(layer, pending);
    if (pending > 0) return;
    // The layer's own meshes start loading only when the layer is first shown: until then the
    // page's meshes alone are not all of it.
    const has_layer_meshes = setup.load_layer_reference_meshes !== undefined && setup.load_layer_reference_meshes[layer] !== undefined;
    if (has_layer_meshes && !layer_reference_mesh_loads_started.has(layer)) return;
    // The same for its imported meshes.
    if (setup.load_imported_meshes !== undefined && !layer_imported_mesh_loads_started.has(layer)) return;
    // The same for its measuring-only mesh.
    const has_measuring_only_mesh = setup.load_layer_measuring_only_meshes !== undefined && setup.load_layer_measuring_only_meshes[layer] !== undefined;
    if (has_measuring_only_mesh && !layer_measuring_only_mesh_loads_started.has(layer)) return;
    layers_with_difference_shading_meshes_settled.add(layer);
  }
  // The meshes' search grids are built in a worker (difference_shading.ts): a grid that
  // arrives lets the waiting patches be measured, in a frame that redraws the surfaces.
  on_search_grid_ready(request_difference_shading_render);
  // The reference meshes the page holds now, as difference_shading_meshes_of_layer reads them.
  function difference_shading_references_of_page(): DifferenceShadingReferences {
    return {
      page_meshes_layer: setup.difference_shading_reference_layer ?? null,
      layers_measured_against_page_meshes_only: setup.layers_measured_against_page_meshes_only ?? [],
      reference_mesh,
      body_mesh,
      layer_meshes_of_stored_side: layer_reference_meshes_of_stored_side,
      layer_meshes_of_mirrored_side: layer_reference_meshes_of_mirrored_side,
      layer_imported_meshes_of_stored_side,
      layer_imported_meshes_of_mirrored_side,
      layer_measuring_only_meshes, // measured, never drawn (load_measuring_only_mesh_of_layer)
    };
  }
  // A layer's reference surface: the meshes its patches are measured against by the
  // difference shading (the heatmap), and that the fit (auto_fit.ts) moves points onto. One
  // source for both, so a fitted point shows grey.
  // NOTE: a layer whose meshes have not all settled yet is measured against none
  // (start_difference_shading_mesh_load): today's blue.
  function reference_surface_meshes_of_layer(layer: Layer): DifferenceShadingMeshes {
    if (!layers_with_difference_shading_meshes_settled.has(layer)) return { stored_side: [], mirrored_side: [] };
    return difference_shading_meshes_of_layer(difference_shading_references_of_page(), layer);
  }
  // Reference opacity (plan-skin-over-skull-study.md Q6): the page's optional
  // `#reference_alpha` slider; below 1 the reference (eyeballs included) is drawn
  // translucent, sorted back to front (render.ts draw_reference_model_translucent).
  let reference_alpha = opening_page_view_settings.reference_alpha; // clamped to the slider's range below
  // The meshes whose vertices are on the GPU now (rebuild_reference_mesh), and those
  // vertices (for debug_frame_vertex_hash).
  let uploaded_reference_meshes: ReferenceMesh[] = [];
  let uploaded_reference_vertices: Float32Array = new Float32Array(0);
  // The document's imported meshes whose vertices are on the GPU now (rebuild_imported_mesh).
  let uploaded_imported_meshes: ReferenceMesh[] = [];
  let uploaded_posed_arm_bones: ReferenceMesh | null = null; // uploaded apart from them; null = none
  // The edit overlay's line and triangle vertices last sent to the GPU
  // (upload_edit_overlay), for debug_frame_vertex_hash.
  let uploaded_overlay_line_vertices: Float32Array = new Float32Array(0);
  let uploaded_overlay_triangle_vertices: Float32Array = new Float32Array(0);
  // The cross-section (cross_section.ts): the six cuts of the page's optional "cut" panel,
  // and the panel's switch, which keeps them. `cross_section` is the box the two make, null
  // while nothing is cut away: what is drawn, and all that the pen finds.
  let cross_section_is_on = opening_page_view_settings.cross_section_is_on;
  const cross_section_cuts: CrossSectionCuts = { ...opening_page_view_settings.cross_section_cuts };
  let cross_section: CrossSection | null = cross_section_is_on ? cross_section_of_cuts(cross_section_cuts) : null;
  // Where the cuts that are off sit (measured_cross_section_range), measured again when next
  // asked for after a mesh comes or goes or the panel opens.
  let cross_section_range: CrossSection | null = null;
  let cross_section_range_is_measured = false;
  // The cut handle the mouse is dragging (cut_handle_drag_begin).
  let cut_handle_drag: CutHandleDrag | null = null;
  let surface_drawn = opening_page_view_settings.surface_drawn; // "surf" button: off = no fill, the reference shows through everywhere
  let patches_shaded = opening_page_view_settings.patches_shaded; // "shade" button: off = a patch without its own fill color is filled flat in the background color
  let shading_level_count = opening_page_view_settings.shading_level_count; // "levels" box: the picture view's number of shading levels (render.ts set_surface_shading_levels)
  let shadow_lightness = opening_page_view_settings.shadow_lightness; // "shadow" slider: the darkest level, 0 = brush color .. 1 = background color
  // "low-res" button: on = the picture view is drawn on LOW_RES_LOOK_PIXEL_ROWS rows of pixels,
  // which the browser enlarges to the window. Only the resolution changes, no color; the edit
  // view stays as it is. Saved with the page view settings.
  // It is on by default, so a page without the button never shows it: there it could not be turned off.
  let low_res_look_is_on = opening_page_view_settings.low_res_look_is_on;
  const low_res_button = document.getElementById("low_res_button") as HTMLButtonElement | null;
  function low_res_look_is_shown(): boolean {
    return low_res_look_is_on && is_picture_view && low_res_button !== null;
  }
  function darkest_shading_level_color(): Rgb {
    const t = shadow_lightness;
    return { r: STROKE_COLOR.r + (BACKGROUND_COLOR.r - STROKE_COLOR.r) * t, g: STROKE_COLOR.g + (BACKGROUND_COLOR.g - STROKE_COLOR.g) * t, b: STROKE_COLOR.b + (BACKGROUND_COLOR.b - STROKE_COLOR.b) * t };
  }
  // "picture" button (plan-head-picture-from-contours-and-chosen-lines Q1): on = draw
  // and pick only the always drawn strokes (stroke_is_always_drawn), plus the computed contours. A view
  // state, never saved in the document but with the page view settings. Strokes the eye looks
  // at within their limit are drawn too (stroke_is_drawn_whole_in_picture,
  // plan-stroke-drawn-by-camera-angle).
  let is_picture_view = opening_page_view_settings.is_picture_view;
  // "mirror" button (plan-mirror-switch-and-saved-view-settings Q1-Q4): off = the edit
  // view of a document mirrored across the midline leaves out the mirrored side: the mirror
  // picture of its lines, fills, spheres and contours (not drawn, picked, hovered, labelled,
  // nor in the hidden-surface test) and the other side's arm and leg bones. A view switch:
  // the document stays mirrored, and the picture view shows both sides whatever it says.
  // Saved with the page view settings.
  let mirrored_side_is_shown = opening_page_view_settings.mirrored_side_is_shown;
  // Whether this frame draws and picks the mirrored side: the one question every drawing,
  // picking, hidden-surface and label site asks. The places where the flag means how the
  // stored data is written (the settle step, bone turns) read the document flag itself.
  function mirrored_side_is_drawn_now(): boolean {
    if (drawn_document.is_mirrored_across_midline !== true) return false;
    return is_picture_view || mirrored_side_is_shown;
  }
  // Whether this frame shades the patches and spheres: the "shade" button, except that the
  // picture view never shades (Khoa, 2026-12-12), so picture view can be switched on and off
  // without switching shading off and back on. The button keeps (and saves) its own setting.
  function patches_are_shaded_now(): boolean {
    return patches_shaded && !is_picture_view;
  }
  function stroke_mirrored_picture_is_drawn(stroke: Stroke): boolean {
    return mirrored_side_is_drawn_now() && stroke_has_mirrored_picture(stroke, drawn_document);
  }
  function patch_mirrored_picture_is_drawn(patch: Patch): boolean {
    return mirrored_side_is_drawn_now() && patch_has_mirrored_picture(patch, drawn_document);
  }
  // mirrored_vertex_positions of the drawn mirror picture: empty while it is not drawn.
  function drawn_mirrored_vertex_positions(): Map<VertexId, V3> {
    if (!mirrored_side_is_drawn_now()) return new Map();
    return mirrored_vertex_positions(drawn_document);
  }
  // Eye direction (plan-native-head-pose.md Q4): two pose numbers held by the page, in turns,
  // 0 when the page opens and never saved. They turn the document's `eyeball` bone through
  // set_bone_turns, which keeps them beside the document, where autosave, the crash buffer
  // and the history snapshots cannot see them: the file always holds the eye at rest. Set
  // by the page's optional `#eye_yaw_slider` / `#eye_pitch_slider`, shown only while the
  // document has the bone (refresh_eye_sliders).
  let eye_yaw_turns = 0;
  let eye_pitch_turns = 0;
  const eye_yaw_slider = document.getElementById("eye_yaw_slider") as HTMLInputElement | null;
  const eye_pitch_slider = document.getElementById("eye_pitch_slider") as HTMLInputElement | null;
  // Blink (plan-native-head-blink.md Q1): a third pose number, 0 = open, 1 = shut, held the
  // same way as the eye turns (set_blink_weight keeps it beside the document, never saved),
  // set by the page's optional `#blink_slider`. Starting an edit sets it back to 0 (Q5,
  // reset_pose_before_edit).
  let blink_weight = 0;
  const blink_slider = document.getElementById("blink_slider") as HTMLInputElement | null;
  // The mix between the rest shape and the moved shape (plan-hair-locks-made-by-claude Q4):
  // a pose number held as the blink is (set_moved_shape_mix), 0 = rest, set by the page's
  // optional `#moved_shape_slider`. Starting an edit sets it back to 0 (reset_pose_before_edit).
  let moved_shape_mix = 0;
  const moved_shape_slider = document.getElementById("moved_shape_slider") as HTMLInputElement | null;
  // The page's optional `#eye_button` shows and hides the three sliders; shown only while
  // the document has the bone. The sliders start hidden, and hiding them keeps the pose.
  const eye_button = document.getElementById("eye_button") as HTMLButtonElement | null;
  let eye_sliders_shown = false;
  // The loop (plan-native-head-animation.md steps 4-6): a document with at least one entry in
  // `animations` plays all of them side by side, each at its own length, setting the pose
  // values above (and their sliders) frame by frame. "The loop" below means all of them: they
  // start, pause and stop together. Whether they play, and since when, is decided by animation.ts
  // (animation_seconds_playing); apply_animation_frame_at_time applies it. Not saved: every
  // document that gains a loop (a load, a reload, an undo) starts playing it.
  const animation_playback = create_animation_playback();
  // The pose of head and arm the playing loops show; null = no loop moves them, or they are at rest for an
  // edit or the stop button, and the stored document is drawn.
  let shown_body_pose: BodyPose | null = null;
  // Where the ball of the playing loops is; null = there is none, or shown_body_pose is null.
  let shown_ball_pose: BallPose | null = null;
  // The pose values on screen, all of them, as set_pose_values last got them.
  let shown_pose_values: AnimationPoseValues = { ...POSE_VALUES_AT_REST };
  // The posed copies made since the stored drawing last changed, by body_pose_key. A copy kept
  // here keeps its built patches (patch.ts holds them per document object), about 26 MB when its head
  // is new, about 2 MB when it was put together from two other copies (posed_copy_from_parts): only the
  // poses of the animations that are on are kept, and the one on screen.
  // `turned_in_shape`: only of a turned copy, the shape it was made with; for another one it is made again.
  type KeptPosedCopy = { body_pose: BodyPose; copy: TabletDocument; turned_in_shape?: { blink_weight: number; moved_shape_mix: number } };
  const posed_copies = new Map<string, KeptPosedCopy>();
  // The posed bones (posed_arm_bones.ts) by body_pose_key with the head at rest, kept as the copies are.
  const posed_right_arm_bones_by_key = new Map<string, ReferenceMesh>();
  let both_halves_at_rest: TabletDocument | null = null; // what the copies are made from
  let posed_copies_ball_text: string | null = null; // the ball that is in them, as JSON
  const posed_copies_drawn_in_full = new WeakSet<TabletDocument>();
  let last_posed_copy_built_at_ms = -Infinity; // or first drawn in full, for the loops (hold_loops_back_while_poses_are_built)
  let posed_copies_history_snapshot: string | null = null; // the stored drawing they show
  let posed_copies_animations_text: string | null = null; // the animations in that snapshot, as JSON
  let poses_turn_finished_surfaces = true; // turned_copy.ts; only a check switches it off
  let last_turned_point_count = 0;
  // Of that drawing (turned_copy.ts parts_that_come_off_in_poses). Null: not asked since it last changed.
  let parts_that_come_off: string[] | null = null;
  // The simple view, for judging timing and poses: the surfaces and the lines the view draws whole,
  // without outlines and without the outline pull. She plays in it, and follows a dragged slider of the
  // pose panel in it (unless full_picture_button is on); stopped, held in a pose or at rest for an edit
  // she is drawn in full. Decided for each frame (render_now).
  let is_simple_view = false;
  // Set by export_video.mjs and by checks (debug_set_simple_view): this view whatever plays. Null = as above.
  let simple_view_asked_for: boolean | null = null;
  // The page's optional `#full_picture_button`, shown with the play button. Not saved.
  const full_picture_button = document.getElementById("full_picture_button") as HTMLButtonElement | null;
  let loops_play_in_full_picture = false;
  function simple_view_is_due(): boolean {
    if (simple_view_asked_for !== null) return simple_view_asked_for;
    if (loops_play_in_full_picture) return false;
    if (pose_panel_is_open && panel_slider_hold === "moved") return true;
    return document_had_animation && animation_playback.animation_play_is_on && !animation_playback.loop_is_paused_for_edit;
  }
  const SIMPLE_VIEW_SHADING_LEVEL_COUNT = 24; // so many that it looks smooth
  const NO_PULL_BORDERS: OutlinePullBorders = { stored_side: new Map(), mirrored_side: new Map() };
  function forget_posed_copies(): void {
    posed_copies.clear();
    posed_right_arm_bones_by_key.clear();
    both_halves_at_rest = null;
    parts_that_come_off = null;
  }
  function posed_copy_of_pose(body_pose: BodyPose): TabletDocument {
    // Another animation is chosen, or that is undone: its ball comes and goes with it.
    const ball = shown_loop_ball();
    const ball_text = JSON.stringify(ball);
    if (ball_text !== posed_copies_ball_text) {
      posed_copies_ball_text = ball_text;
      forget_posed_copies();
    }
    const kept = posed_copies.get(body_pose_key(body_pose));
    let copy = kept?.copy;
    const kept_shape = kept?.turned_in_shape;
    if (kept_shape !== undefined && (kept_shape.blink_weight !== blink_weight || kept_shape.moved_shape_mix !== moved_shape_mix)) copy = undefined;
    if (copy === undefined) {
      forget_posed_copies_not_in_an_animation(body_pose);
      if (both_halves_at_rest === null) {
        both_halves_at_rest = document_with_both_halves_stored(tablet_document, ball);
        prepare_both_halves_at_rest(both_halves_at_rest);
      }
      copy = build_posed_copy(both_halves_at_rest, body_pose);
      last_posed_copy_built_at_ms = performance.now();
    }
    // Its outlines are made now, which takes as long as making the pose.
    if (!is_simple_view && !posed_copies_drawn_in_full.has(copy)) {
      posed_copies_drawn_in_full.add(copy);
      last_posed_copy_built_at_ms = performance.now();
    }
    set_shown_pose_values_on_posed_copy(copy, body_pose);
    return copy;
  }
  // With head and arm both moved, the head is turned on the copy that has only the arm moved: a loop
  // pairs few arm poses with many head poses, and each arm pose is built once. The head is turned
  // once too: a later pair with that head takes it from the copy that has it.
  function build_posed_copy(at_rest: TabletDocument, body_pose: BodyPose): TabletDocument {
    if (poses_turn_finished_surfaces) {
      const turned = turned_copy_of(rest_in_shape(at_rest, blink_weight, moved_shape_mix), body_pose);
      last_turned_point_count = turned.turned_point_count;
      posed_copies.set(body_pose_key(body_pose), { body_pose, copy: turned.copy, turned_in_shape: { blink_weight, moved_shape_mix } });
      return turned.copy;
    }
    let copy: TabletDocument;
    if (head_is_at_rest(body_pose.head) || right_arm_is_at_rest(body_pose.right_arm)) {
      copy = posed_copy_of(at_rest, body_pose);
    } else {
      const arm_only_pose = with_head_at_rest(body_pose);
      let arm_only_copy = posed_copies.get(body_pose_key(arm_only_pose))?.copy;
      if (arm_only_copy === undefined) arm_only_copy = build_posed_copy(at_rest, arm_only_pose);
      build_all_patches(arm_only_copy);
      const same_head_copy = kept_copy_with_head(body_pose.head);
      let copy_from_parts: TabletDocument | null = null;
      if (same_head_copy !== null) copy_from_parts = posed_copy_from_parts(same_head_copy, arm_only_copy);
      copy = copy_from_parts ?? posed_copy_of(arm_only_copy, { head: body_pose.head, right_arm: body_pose_of_values(POSE_VALUES_AT_REST).right_arm });
    }
    posed_copies.set(body_pose_key(body_pose), { body_pose, copy });
    return copy;
  }
  // A kept copy with this head, turned, and the right arm moved in another way. Null: none.
  function kept_copy_with_head(head_pose: HeadPose): TabletDocument | null {
    for (const { body_pose, copy } of posed_copies.values()) {
      if (!right_arm_is_at_rest(body_pose.right_arm) && head_poses_equal(body_pose.head, head_pose)) return copy;
    }
    return null;
  }
  function with_head_at_rest(body_pose: BodyPose): BodyPose {
    return { head: body_pose_of_values(POSE_VALUES_AT_REST).head, right_arm: body_pose.right_arm };
  }
  // The bones of `next_body_pose` stay too: a turn of the head alone does not make them again.
  function forget_posed_copies_not_in_an_animation(next_body_pose: BodyPose): void {
    const keys_in_animations = new Set<string>();
    for (const animation of animations_that_are_on(tablet_document.animations)) {
      for (const box of pose_boxes_of_animation(animation)) {
        const body_pose = body_pose_of_values(held_pose_values_at_frame(animation, box.first_frame));
        keys_in_animations.add(body_pose_key(body_pose));
        keys_in_animations.add(body_pose_key(with_head_at_rest(body_pose))); // build_posed_copy
      }
    }
    for (const key of posed_copies.keys()) if (!keys_in_animations.has(key)) posed_copies.delete(key);
    keys_in_animations.add(body_pose_key(with_head_at_rest(next_body_pose)));
    for (const key of posed_right_arm_bones_by_key.keys()) if (!keys_in_animations.has(key)) posed_right_arm_bones_by_key.delete(key);
  }
  // The same object for the same arm pose: rebuild_imported_mesh uploads the bones when an object changes.
  function posed_right_arm_bones_of_pose(right_arm_mesh: ReferenceMesh, body_pose: BodyPose): ReferenceMesh {
    const key = body_pose_key(with_head_at_rest(body_pose));
    let posed_bones = posed_right_arm_bones_by_key.get(key);
    if (posed_bones === undefined) {
      posed_bones = posed_right_arm_bones(right_arm_mesh, tablet_document, body_pose.right_arm);
      posed_right_arm_bones_by_key.set(key, posed_bones);
    }
    return posed_bones;
  }
  function body_pose_of_values(pose_values: AnimationPoseValues): BodyPose {
    return {
      head: { yaw_turns: pose_values.head_yaw_turns, nod_turns: pose_values.head_nod_turns, roll_turns: pose_values.head_roll_turns },
      right_arm: {
        elbow_turns: pose_values.arm_elbow_turns,
        forearm_twist_turns: pose_values.arm_forearm_twist_turns,
        wrist_turns: pose_values.arm_wrist_turns,
      },
    };
  }
  // The ball of the animations that are on.
  function shown_loop_ball(): LoopBall | null {
    return ball_of_animations(animations_that_are_on(tablet_document.animations));
  }
  function ball_pose_of_values(pose_values: AnimationPoseValues): BallPose | null {
    if (shown_loop_ball() === null) return null;
    return { is_held: pose_values.ball_is_held === 1, height_above_floor: pose_values.ball_height_above_floor };
  }
  // The blink, the eye turns, the moved shape and the ball's place as the page shows them now: a kept
  // copy still has those it was last drawn with. Only what follows them is checked and built again.
  function set_shown_pose_values_on_posed_copy(copy: TabletDocument, body_pose: BodyPose): void {
    const last_drawn_pose = pose_key(copy);
    // A turned copy is made in its shape already (rest_in_shape).
    if (!is_turned_copy(copy)) {
      set_blink_weight(copy, blink_weight);
      set_moved_shape_mix(copy, moved_shape_mix);
    }
    // Both eyeballs are stored in the copy, so both get the turn itself, none a mirrored one.
    const eyeball_turn = { yaw_turns: eye_yaw_turns, pitch_turns: eye_pitch_turns };
    const bone_turns: BoneTurn[] = [{ bone_id: EYEBALL_BONE_ID, ...eyeball_turn }, { bone_id: MIRRORED_EYEBALL_BONE_ID, ...eyeball_turn }];
    const ball = shown_loop_ball();
    if (ball !== null && shown_ball_pose !== null) {
      const translation = ball_center(tablet_document, ball, shown_ball_pose, body_pose.right_arm);
      bone_turns.push({ bone_id: BALL_BONE_ID, yaw_turns: 0, pitch_turns: 0, translation });
    }
    set_bone_turns(copy, bone_turns);
    if (pose_key(copy) === last_drawn_pose) return;
    // The pinned points of a turned copy are in their place already.
    const pins_moved_vertices = !is_turned_copy(copy) && update_pinned_vertex_positions(copy);
    const change: DocumentChange = pins_moved_vertices ? "anything" : "only_the_pose";
    begin_patch_geometry_check_pass(document_patch_geometry_cache(copy), copy, change);
  }
  let document_had_animation = false; // what refresh_animation_playback saw last
  let pose_slider_is_held = false; // one of the pose sliders is grabbed by the pointer
  // The saved view (setup.view_state, src/view_state.ts). Writes start once the view the page
  // opens on is applied (view_state_writes_are_on), so the default camera of a tab still
  // loading never replaces the saved one. A write waits until VIEW_STATE_WRITE_INTERVAL_MS
  // after the previous one, and reads the view when it goes: the last change always lands.
  let view_state_writes_are_on = false;
  let view_state_write_timer: number | null = null;
  let view_state_last_write_ms = -Infinity;
  // The fields of the entry last written (or opened on), without saved_at and device: a
  // view that has not changed is not written again.
  let view_state_last_written_fields_text: string | null = null;
  // The page's optional `#animation_play_button`: play / stop, shown while the document has a loop.
  const animation_play_button = document.getElementById("animation_play_button") as HTMLButtonElement | null;
  // The page's optional `#pose_button` and the panel it opens (pose_panel.ts): the poses of one
  // animation, each held still to look at and change (hold_frame), and the document's animations.
  // While it is open the stored document stays at rest and every pose is drawn from a posed copy:
  // no pose gets into a history step or a save.
  const pose_button = document.getElementById("pose_button") as HTMLButtonElement | null;
  const pose_panel = document.getElementById("pose_panel") as HTMLDivElement | null;
  let pose_panel_is_open = false;
  // Whether the pointer holds one of the panel's sliders, and has changed its value since.
  let panel_slider_hold: "none" | "pressed" | "moved" = "none";
  // The box of the pose on screen, held or playing, an index into pose_boxes. Null: at rest after
  // an edit, or a pose of a link, and what the sliders make of either.
  let marked_pose_index: number | null = null;
  // The frame on screen, one of the marked box's. Without a marked box it means nothing.
  let shown_frame = 0;
  let pose_boxes: AnimationPoseBox[] = [];
  let pose_boxes_animation_text = ""; // the loop the boxes were made from, as JSON
  // The part of the edited animation that plays while the panel is open, null for all of it, and
  // the animation as it was when the part was set or last followed an edit. Not saved.
  let loop_part: AnimationLoopPart | null = null;
  let loop_part_animation: DocumentAnimation | null = null;
  // The page's optional `#mirror_button`: the mirrored side on/off (toggle_mirrored_side_shown),
  // shown while the document is mirrored (refresh_mirror_button).
  const mirror_button = document.getElementById("mirror_button") as HTMLButtonElement | null;
  // The page's optional "cut" button and the panel it opens (refresh_cross_section_panel).
  const cross_section_button = document.getElementById("cross_section_button") as HTMLButtonElement | null;
  const cross_section_panel = document.getElementById("cross_section_panel") as HTMLDivElement | null;
  const cross_section_switch = document.createElement("input");
  const cross_section_sliders = new Map<CutName, HTMLInputElement>();
  // Layers (plan-skin-over-skull-study.md): new strokes and their vertices go to
  // active_layer; hidden layers are not drawn, and not picked either. A vertex is on
  // the layers of its strokes (vertex_is_on_layers), a patch on its own (patch_layer).
  // Every layer that is drawn is pickable (pickable_layers): another layer than the active one
  // is drawn while its eye switch is on, hidden while it is off
  // (set_layers_from_active_layer_and_eyes). Making
  // a layer active shows it whatever its eye says, and changes no eye: with every eye off,
  // making another layer active hides the one left. The active layer can be hidden too, to
  // peek at what is under it (active_layer_is_hidden). The page's optional `#layer_panel`
  // switches both (the layer panel below).
  // The eyes say what is drawn in the picture view too (layer_is_drawn).
  // Until the document has loaded, a page that lets the document decide draws on the first layer.
  // (active_layer_waits_for_document: the view settings then still say
  // "first_layer_with_strokes", not that placeholder).
  let active_layer: Layer = ALL_LAYERS[0];
  const opening_active_layer = opening_page_view_settings.active_layer;
  let active_layer_waits_for_document = opening_active_layer === "first_layer_with_strokes";
  if (opening_active_layer !== "first_layer_with_strokes") active_layer = opening_active_layer;
  // The layers whose eye switch is on: at the start, as in the view settings (the page's
  // first opening: all but its `hidden_layers`).
  const layers_with_eye_on = new Set<Layer>(opening_page_view_settings.layers_with_eye_on);
  const hidden_layers = new Set<Layer>();
  // The active layer's eye was tapped off: until it is tapped on, or a layer is made active,
  // nothing can be edited. No layer is pickable then, so nothing can be selected; the armed
  // tools (set_armed_tool) and undo / redo / history jumps refuse
  // (editing_is_refused_while_active_layer_is_hidden). Not saved: the page opens with the
  // active layer shown.
  let active_layer_is_hidden = false;
  function set_layers_from_active_layer_and_eyes(): void {
    hidden_layers.clear();
    for (const layer of ALL_LAYERS) {
      if (layer === active_layer) {
        if (active_layer_is_hidden) hidden_layers.add(layer);
        continue;
      }
      if (!layers_with_eye_on.has(layer)) hidden_layers.add(layer);
    }
    load_meshes_of_shown_layers();
  }
  // Starts the load of the reference mesh of each shown layer that has one and is not
  // loaded yet; the frame after it arrives draws it (visible_reference_meshes). The layer's
  // imported meshes (load_imported_meshes_of_layer) and its measuring-only mesh
  // (load_measuring_only_mesh_of_layer) start with it.
  function load_meshes_of_shown_layers(): void {
    for (const layer of ALL_LAYERS) {
      if (hidden_layers.has(layer)) continue;
      // All the loads are started here, in one pass, before any can settle: the layer
      // counts as settled only once all have started (settle_difference_shading_mesh_load).
      load_drawn_reference_meshes_of_layer(layer);
      load_imported_meshes_of_layer(layer);
      load_measuring_only_mesh_of_layer(layer);
    }
  }
  // The measuring-only mesh of a layer (setup.load_layer_measuring_only_meshes), once. No
  // reload count check: it does not depend on the imported meshes, so a reload of those
  // must not drop it (it would never be loaded again).
  function load_measuring_only_mesh_of_layer(layer: Layer): void {
    if (setup.load_layer_measuring_only_meshes === undefined) return;
    if (layer_measuring_only_mesh_loads_started.has(layer)) return;
    const load_measuring_only_mesh = setup.load_layer_measuring_only_meshes[layer];
    if (load_measuring_only_mesh === undefined) return;
    layer_measuring_only_mesh_loads_started.add(layer);
    start_difference_shading_mesh_load(layer);
    void load_measuring_only_mesh().then((mesh) => {
      if (mesh !== null) layer_measuring_only_meshes.set(layer, mesh);
      settle_difference_shading_mesh_load(layer);
      request_render();
    });
  }
  // The layer's reference bones (setup.load_layer_reference_meshes), both sides, once per
  // list of imported meshes (reload_reference_meshes_when_imported_meshes_change).
  function load_drawn_reference_meshes_of_layer(layer: Layer): void {
    if (setup.load_layer_reference_meshes === undefined) return;
    if (layer_reference_mesh_loads_started.has(layer)) return;
    const layer_reference_mesh_loads = setup.load_layer_reference_meshes[layer];
    if (layer_reference_mesh_loads === undefined) return;
    layer_reference_mesh_loads_started.add(layer);
    const reload_count_at_start = reference_mesh_reload_count;
    const imported_meshes = tablet_document.imported_meshes ?? [];
    // Both loads are counted before either starts, so neither settles the layer alone.
    start_difference_shading_mesh_load(layer);
    if (layer_reference_mesh_loads.mirrored_side !== null) start_difference_shading_mesh_load(layer);
    void layer_reference_mesh_loads.stored_side(imported_meshes).then((mesh) => {
      settle_difference_shading_mesh_load(layer);
      if (reload_count_at_start !== reference_mesh_reload_count) return;
      if (mesh !== null) layer_reference_meshes_of_stored_side.set(layer, mesh);
      request_render();
    });
    if (layer_reference_mesh_loads.mirrored_side === null) return;
    void layer_reference_mesh_loads.mirrored_side(imported_meshes).then((mesh) => {
      settle_difference_shading_mesh_load(layer);
      if (reload_count_at_start !== reference_mesh_reload_count) return;
      if (mesh !== null) layer_reference_meshes_of_mirrored_side.set(layer, mesh);
      request_render();
    });
  }
  // The document's imported meshes of a layer (setup.load_imported_meshes), both sides, once
  // per list of imported meshes (reload_reference_meshes_when_imported_meshes_change).
  function load_imported_meshes_of_layer(layer: Layer): void {
    if (setup.load_imported_meshes === undefined) return;
    if (layer_imported_mesh_loads_started.has(layer)) return;
    layer_imported_mesh_loads_started.add(layer);
    load_imported_meshes_of_layer_and_side(setup.load_imported_meshes, layer, /* is_mirrored_side */ false, layer_imported_meshes_of_stored_side);
    load_imported_meshes_of_layer_and_side(setup.load_imported_meshes, layer, /* is_mirrored_side */ true, layer_imported_meshes_of_mirrored_side);
  }
  function load_imported_meshes_of_layer_and_side(load_imported_meshes: ImportedMeshesLoad, layer: Layer, is_mirrored_side: boolean, loaded_meshes_of_side: Map<Layer, ReferenceMesh>): void {
    const reload_count_at_start = reference_mesh_reload_count;
    start_difference_shading_mesh_load(layer);
    void load_imported_meshes(layer, is_mirrored_side, tablet_document.imported_meshes ?? [], tablet_document.landmark_fits ?? []).then((mesh) => {
      settle_difference_shading_mesh_load(layer);
      if (reload_count_at_start !== reference_mesh_reload_count) return;
      // No mesh also replaces a loaded one: the document may have lost its imported meshes
      // (another document opened, an undo).
      if (mesh === null) loaded_meshes_of_side.delete(layer);
      else loaded_meshes_of_side.set(layer, mesh);
      posed_right_arm_bones_by_key.clear();
      request_render();
    });
  }
  function load_body_mesh_with_imported_meshes_of_document(): void {
    if (setup.load_body_mesh === undefined) return;
    const reload_count_at_start = reference_mesh_reload_count;
    start_difference_shading_load_of_page_mesh();
    void setup.load_body_mesh(tablet_document.imported_meshes ?? []).then((mesh) => {
      settle_difference_shading_load_of_page_mesh();
      if (reload_count_at_start !== reference_mesh_reload_count) return;
      body_mesh = mesh;
      request_render();
    });
  }
  // The document's imported meshes are drawn, and left out of the body mesh and the layers'
  // reference bones; when the document's list differs from the one these were loaded with (a
  // document loaded or taken over, an undo), they all load again; so do they when its
  // landmark fits differ, which move the imported meshes. Until then the old meshes stay on
  // screen. A document without imported meshes never reloads.
  // The warps are solved in the loads, so once per reload, never per frame.
  function imported_meshes_key_of_document(): string {
    const imported_meshes = tablet_document.imported_meshes ?? [];
    if (imported_meshes.length === 0) return "[]";
    return JSON.stringify({ imported_meshes: imported_meshes, landmark_fits: tablet_document.landmark_fits ?? [] });
  }
  // Asked in every frame, but the key is long text (217 kB on character-1): made once per
  // document version, so a camera move does not make it.
  let imported_meshes_checked_in_version: number | null = null;
  function reload_reference_meshes_when_imported_meshes_change(): void {
    const version = trusted_version_of_last_edit(tablet_document);
    if (version !== null && version === imported_meshes_checked_in_version) return;
    imported_meshes_checked_in_version = version;
    const imported_meshes_of_document = imported_meshes_key_of_document();
    if (imported_meshes_of_document === imported_meshes_of_loaded_meshes) return;
    imported_meshes_of_loaded_meshes = imported_meshes_of_document;
    reference_mesh_reload_count++;
    layer_reference_mesh_loads_started.clear();
    layer_imported_mesh_loads_started.clear();
    load_meshes_of_shown_layers();
    load_body_mesh_with_imported_meshes_of_document();
  }
  set_layers_from_active_layer_and_eyes();
  // A view setting without a state of its own elsewhere: the layer panel folded.
  let layer_panel_is_folded = opening_page_view_settings.layer_panel_is_folded;
  // Writes the view settings (setup.saved_page_view_settings); null = the page saves none.
  let page_view_settings_writer: PageViewSettingsWriter | null = null;
  if (setup.saved_page_view_settings !== undefined) page_view_settings_writer = create_page_view_settings_writer(setup.saved_page_view_settings);
  // The view settings as the page shows them now.
  function current_page_view_settings(): PageViewSettings {
    let saved_active_layer: Layer | "first_layer_with_strokes" = active_layer;
    if (active_layer_waits_for_document) saved_active_layer = "first_layer_with_strokes";
    return {
      active_layer: saved_active_layer,
      layers_with_eye_on: ALL_LAYERS.filter((layer) => layers_with_eye_on.has(layer)),
      layers_when_saved: [...ALL_LAYERS],
      mirrored_side_is_shown,
      reference_visible,
      eyeball_visible,
      reference_alpha,
      cross_section_is_on,
      cross_section_cuts: { ...cross_section_cuts },
      surface_drawn,
      patches_shaded,
      is_picture_view,
      shading_level_count,
      shadow_lightness,
      low_res_look_is_on,
      layer_panel_is_folded,
      reference_angle: current_reference_angle_settings(reference_angle),
    };
  }
  // Called by every change of a view setting: the write goes out a little later
  // (src/page_view_settings.ts), and only when the settings differ from the last written.
  function schedule_page_view_settings_save(): void {
    if (page_view_settings_writer === null) return;
    schedule_page_view_settings_write(page_view_settings_writer, current_page_view_settings());
  }
  function visible_layers(): Set<Layer> {
    return new Set(ALL_LAYERS.filter((layer) => !hidden_layers.has(layer)));
  }
  // What you can see, you can edit; but with the active layer hidden, nothing.
  function pickable_layers(): Set<Layer> {
    if (active_layer_is_hidden) return new Set();
    return visible_layers();
  }
  // A pick of one kind of thing (a vertex, a line or a surface), which is `pick` run on a set
  // of layers: what it finds on the active layer, else what it finds on any pickable layer.
  function pick_active_layer_first<Picked>(pick: (layers: ReadonlySet<Layer>) => Picked | null): Picked | null {
    const layers = pickable_layers();
    if (layers.size === 0) return null;
    const picked_on_active_layer = pick(new Set([active_layer]));
    if (picked_on_active_layer !== null) return picked_on_active_layer;
    layers.delete(active_layer); // tried just above
    if (layers.size === 0) return null;
    return pick(layers);
  }
  // Whether the layer's strokes, contours, fills and spheres are drawn, in either view.
  function layer_is_drawn(layer: Layer): boolean {
    return !hidden_layers.has(layer);
  }
  let edit_state: EditState | null = null; // non-null = a stroke is selected (the primary)
  // Ctrl-tapped additions to the selection (plan-tablet-multi-select-patch.md
  // Q4): highlighted only, no handles; the patch/merge/smooth buttons and delete
  // act on primary + extras. Kept apart from EditState so the selection can
  // later widen to vertices/patches without touching stroke editing.
  let extra_selection: StrokeId[] = [];
  // Vertex selection (plan-sketchpad-landmarks.md Q63): a tap on any vertex — a
  // stroke endpoint or a landmark — selects it instead of a stroke. A plain tap
  // selects one kind and clears the other; a ctrl-tap keeps both
  // (plan-sketchpad-pin-vertex-to-selected-line.md Q1). While a stroke is selected
  // too, the stroke owns the pen, the nudge keys and the name / midline / pin
  // buttons, and the vertex is only marked (Q2): see sole_selected_vertex. Alone,
  // the selected vertex drags on the camera plane and is the target of the
  // name/delete buttons.
  let selected_vertex: VertexId | null = null;
  // Second vertex (plan-sketchpad-vertex-nudge-link.md Q79): ctrl-tap on another
  // vertex while one is selected. Only the add-line button reads it; nudge and
  // drag move the primary alone. Cleared wherever selected_vertex is.
  let extra_vertex: VertexId | null = null;
  // Patch selection (plan-patch-subcurve-boundary.md Q9-Q11): a tap on a fill
  // that hit no vertex and no stroke. Index into tablet_document.patches
  // (patches have no ids); exclusive with the stroke and vertex selections.
  // Cleared wherever the others are.
  let selected_patch: number | null = null;
  // Second patch: ctrl-tap on another fill while one is selected. Never set without
  // selected_patch, and cleared wherever that is. Index too.
  let extra_patch: number | null = null;
  // A line (its handle included), a vertex or a patch is selected; an armed tool does not
  // count. The extras are never set without their primary, but are read anyway. Decides
  // whether a selection key wins over a global key (keymap.ts).
  function something_is_selected(): boolean {
    return edit_state !== null || extra_selection.length > 0 || selected_vertex !== null || extra_vertex !== null || selected_patch !== null || extra_patch !== null;
  }
  // The side the selection is shown on (plan-tablet-select-mirrored-side Q2): true when the
  // last tap that selected something hit a mirrored picture. The selection itself is the
  // stored items either way. Set by select_tap_target; a tap on an item with no mirrored
  // picture leaves it, so does a selection made by a button. False again once nothing is
  // selected (request_render), and after a selection made on the stored side by the line
  // tool or a style-mode width grab. Not saved.
  // Only an item with a mirrored picture is shown on that side, the others where they are
  // (selected_stroke_is_shown_mirrored and its siblings). A selection shown on the
  // mirrored side is dragged and nudged there, the stored item moving the mirrored way
  // (edit_mode.ts camera_of_side); the armed pin and split taps still read the stored side.
  let selection_is_on_mirrored_side = false;
  let selected_vertex_drag_last_screen: V2 | null = null; // non-null while the pen drags the selected vertex
  // The strokes ending on the dragged selected vertex as they were at pen-down
  // (move_vertex_continuing_lines); null when no such drag is on.
  let selected_vertex_drag_start_lines: StartLine[] | null = null;
  // Armed tools: "line" creates strokes. "pin" waits for a tap on the selected
  // stroke's curve and creates a vertex pinned there. "split" waits for a tap on
  // the selected curve and splits it there into two strokes joined at a plain
  // junction. "pin_selected_vertex" waits for a tap on a line or a surface of any
  // visible layer and pins the selected vertex there (pick_pin_host).
  type ArmedTool = "line" | "pin" | "split" | "pin_selected_vertex";
  let armed_tool: ArmedTool | null = null;
  let line_state: LineToolState | null = null; // non-null while the line tool's pen is down
  let line_start_vertex: VertexId | null = null; // line tool armed from a selected vertex: the stroke starts there
  let pen_orbit_last_screen: V2 | null = null; // non-null while a bare pen drag orbits
  let frame_requested = false;
  // The patches' grids (and loft rails, mirrored grids) for frames and picks; request_render
  // begins a check pass (a patch whose inputs changed is built again), camera-only and hover
  // requests keep them. The document's own cache: the pin pass and the on-surface strokes
  // (project_onto_surface) read the same grids.
  const patch_geometry_cache = document_patch_geometry_cache(tablet_document);
  // The contour extractor's eye-independent part per cached grid (cached_surface_partials).
  const surface_partials_by_grid = new WeakMap<SurfaceGrid, SurfacePartials>();
  // The computed contours' width and fade at every grid corner, per cached patch fill
  // (contour_width.ts).
  const contour_width_blends = create_contour_width_blend_cache();
  // The border contours' eye-independent part (border_contours_of), and what it was built
  // from: per patch its geometry (null when the patch has no contours) and whether its
  // mirror image is followed too. Built again when any of that changes.
  type BorderContoursBuild = { border_contours: BorderContours; geometries: (PatchGeometry | null)[]; mirroring: boolean[] };
  // One per drawn document: each posed copy keeps its own.
  const border_contours_by_document = new WeakMap<TabletDocument, BorderContoursBuild>();
  // This frame's patch geometries and mirroring, compared with the ones above.
  const frame_contour_geometries: (PatchGeometry | null)[] = [];
  const frame_contour_mirroring: boolean[] = [];
  // Each patch side's contour ribbons as last drawn (plan-tablet-leg-layer-fast-again step
  // 7f), kept by the side's grid (a changed patch gets a new grid) and drawn again as they
  // are while the camera, the width blend and the color are the ones they were drawn with:
  // on a hover frame all of them, on a drag frame all but the dragged patches'. The chains
  // are found from the eye, so any camera move draws them all anew. Each view keeps its own
  // (DrawnView kept_contour_ribbons).
  const main_view: DrawnView = { camera, canvas, kept_contour_ribbons: new WeakMap(), kept_border_pieces: kept_border_pieces_new(), kept_border_pieces_camera: null };
  // The second view in the corner (reference_angle.ts, render_reference_angle).
  const reference_angle = create_reference_angle(canvas, camera, opening_page_view_settings.reference_angle, () => {
    reference_angle_is_stale = true;
    schedule_page_view_settings_save();
    request_camera_render();
  });
  const reference_angle_view: DrawnView = {
    camera: reference_angle.camera, canvas: reference_angle.canvas, kept_contour_ribbons: new WeakMap(), kept_border_pieces: kept_border_pieces_new(), kept_border_pieces_camera: null,
  };
  // Something it shows changed since it was drawn: its camera or size, or anything but the
  // main camera and what is hot (render_now). Every render request but those of the main
  // camera and the hovering mouse sets it.
  let reference_angle_is_stale = true;
  let reference_angle_hover_look = ""; // what was hot when it was drawn (render_now)
  // The view the camera-facing meshes (the lines, the edit overlay) are built for and drawn
  // in: the main view, except during render_reference_angle.
  let drawn_view = main_view;
  // How many patch sides the last frame took from kept_contour_ribbons, and drew anew.
  const kept_contour_ribbon_stats = { kept: 0, drawn: 0 };
  // Whether the frame being drawn has the camera of its view's last frame (append_contour_ribbons).
  let contour_camera_is_still = false;
  type FrameStrokeProfiles = { version: number | null; widths: StrokeWidths; fades: StrokeWidths | null };
  const frame_stroke_profiles_by_stroke = new WeakMap<Stroke, FrameStrokeProfiles>(); // frame_stroke_profiles
  // The outline pull (plan-line-not-hidden-by-own-patch): a line is drawn nearer the camera
  // where it lies on the outline of a drawn patch it bounds, and a contour chain all along.
  // The pieces of patch sides the pull reads (outline_pull_borders_of), over every patch drawn
  // on a visible layer, flat fills too, and what they were built from, as for the border
  // contours above. Built again when any of that changes.
  type OutlinePullBordersBuild = { outline_pull_borders: OutlinePullBorders; geometries: (PatchGeometry | null)[]; mirroring: boolean[] };
  const outline_pull_borders_by_document = new WeakMap<TabletDocument, OutlinePullBordersBuild>(); // as border_contours_by_document
  const frame_outline_pull_geometries: (PatchGeometry | null)[] = [];
  const frame_outline_pull_mirroring: boolean[] = [];
  // The strokes rebuild_stroke_mesh drew whole on each side this frame: their border
  // contours are not drawn again there.
  const strokes_drawn_on_stored_side = new Set<StrokeId>();
  const strokes_drawn_on_mirrored_side = new Set<StrokeId>();
  // Where the time of a render request and of a frame goes: milliseconds per part,
  // summed since the last reset, read by profiling scripts as `window.debug_frame_timings`
  // (reset with `window.debug_reset_frame_timings()`). performance.now() around each part
  // is cheap enough to leave in.
  type FrameTimings = { frame_count: number; full_request_count: number; camera_request_count: number; hover_request_count: number; milliseconds_by_part: Record<string, number> };
  let frame_timings: FrameTimings = { frame_count: 0, full_request_count: 0, camera_request_count: 0, hover_request_count: 0, milliseconds_by_part: {} };
  function add_frame_timing(part: string, started_ms: number): void {
    const elapsed_ms = performance.now() - started_ms;
    add_frame_milliseconds(part, elapsed_ms);
  }
  // For a part whose time was summed by the caller (the phases of a loop).
  function add_frame_milliseconds(part: string, milliseconds: number): void {
    frame_timings.milliseconds_by_part[part] = (frame_timings.milliseconds_by_part[part] ?? 0) + milliseconds;
  }
  function timed<T>(part: string, step: () => T): T {
    const started_ms = performance.now();
    const result = step();
    add_frame_timing(part, started_ms);
    return result;
  }
  // Pen tap detection (tap = select/deselect instead of moving anything).
  // Displacement from the down point, not path length — pencil taps jitter.
  let pen_down_screen: V2 | null = null;
  let pen_max_displacement_pixels = 0;
  // Below this displacement the pen gesture is a tap. Set at pen-down: smaller
  // when the pen lands on a control point or vertex, so its drag starts at once.
  let pen_tap_max_movement_pixels = TAP_MAX_MOVEMENT_PIXELS;
  // Hot item: what a tap at the hovering pen's position would select,
  // resolved every frame (the camera can move under a still pen) with the same
  // picks and priority as the tap (pick_tap_target), and drawn in
  // HOT_COLOR so the user knows before committing. In style mode only lines are hot
  // (what the pen-down grabs), drawn tinted (resolve_picked_profile_number).
  // `is_mirrored_side`: the hit was on the mirrored picture, and the item lights up there,
  // on the side under the pen, whatever side the selection is on.
  type HotItem =
    | { kind: "stroke"; stroke_id: StrokeId; is_mirrored_side: boolean }
    | { kind: "handle"; key: "p1" | "p2"; is_mirrored_side: boolean } // handle of the selected stroke, on the side it is shown
    | { kind: "move_handle"; is_mirrored_side: boolean } // the selected stroke's move handle, on the side it is shown
    | { kind: "vertex"; vertex: VertexId; is_mirrored_side: boolean } // any document vertex (endpoints, landmarks, pins)
    | { kind: "patch"; patch: number; is_mirrored_side: boolean }; // index into tablet_document.patches, drawn in PATCH_HOT_COLOR
  // What the armed pin_selected_vertex tool's tap pins the vertex to (pick_pin_host).
  type PinHost = Extract<HotItem, { kind: "stroke" | "patch" }>;
  let hover_screen: V2 | null = null; // null while the pen is down or off the canvas
  let hot_item: HotItem | null = null;
  // The cut handle under the hovering mouse, or the one being dragged (cut_handle_at). It is
  // asked before everything else, so while one is hot `hot_item` is null.
  let hot_cut: CutName | null = null;
  // The running width drag (stroke_width_drag_begin).
  let stroke_width_drag: StrokeWidthDrag | null = null;
  // One of the style panel's `raw` (width) or `fade` numbers.
  type ProfileNumber = { kind: StrokeProfileKind; index: number };
  // The line and number hovered or being changed this frame (resolve_picked_profile_number).
  // Hovered: its place on the line is tinted. Being changed: no tint, and no selection color
  // either, so the line shows the width and fade it is getting.
  type PickedProfileNumber = { stroke_id: StrokeId; number: ProfileNumber; is_being_changed: boolean };
  let picked_profile_number: PickedProfileNumber | null = null;
  // The style panel's number under the pointer, and the one whose field has the focus.
  let hovered_profile_number: ProfileNumber | null = null;
  let focused_profile_number: ProfileNumber | null = null;
  // The hovered number was clicked into, typed into or wheeled since the pointer came onto it.
  let hovered_profile_number_is_being_changed = false;

  // What a tap at a screen position selects. One order whatever is selected
  // (plan-sketchpad-selection-revamp.md Q1): a handle of the selected stroke,
  // any vertex, any stroke, a patch fill, nothing.
  // In a document mirrored across the midline the vertex, stroke and patch picks also test
  // the mirrored pictures as drawn (plan-tablet-select-mirrored-side Q1, Q4): within a kind
  // the nearest wins, the stored side on a tie. `is_mirrored_side` says which picture was
  // hit; the target is the stored item either way.
  type TapTarget =
    | { kind: "handle"; key: "p1" | "p2"; is_mirrored_side: boolean }
    | { kind: "move_handle"; is_mirrored_side: boolean } // of the selected line (move_handle_position); a tap on it changes nothing
    | { kind: "vertex"; vertex: VertexId; is_mirrored_side: boolean }
    | { kind: "stroke"; stroke_id: StrokeId; is_mirrored_side: boolean }
    | { kind: "patch"; patch: number; is_mirrored_side: boolean } // index into tablet_document.patches
    | { kind: "nothing" };
  // Each fill grid's points on the screen as the patch pick projects them (pick_patch's
  // ProjectedGrid), kept while the camera and the canvas size stay (step 7g: projecting every
  // grid was ~25 ms of a ~45 ms hover frame on the big model). Keyed by the grid object: an
  // edit that changes a patch builds it a new grid (cached_patch_geometry), so its old
  // projection is never read again. A camera move or a resize projects each grid afresh.
  type KeptProjectedGrid = { camera: ContourCameraKey; width: number; height: number; projected: ProjectedGrid };
  let kept_projected_grids = new WeakMap<SurfaceGrid, KeptProjectedGrid>();
  // Since the page loaded: grids whose kept projection was used, and grids projected anew.
  const kept_projected_grid_stats = { kept: 0, projected: 0 };
  // The pick projects every grid each time, as before step 7g (debug_pick_tap_target_projecting_every_grid).
  let debug_pick_projects_every_grid = false;
  function kept_projected_grid_lookup(): (grid: SurfaceGrid) => ProjectedGrid {
    const camera_key = contour_camera_key_of(camera);
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    // The projector pick_patch makes from the same camera and size: the same points.
    const project = camera_screen_projector(camera, width, height);
    return (grid) => {
      const kept = kept_projected_grids.get(grid);
      if (kept !== undefined && kept.width === width && kept.height === height && contour_camera_keys_equal(kept.camera, camera_key)) {
        kept_projected_grid_stats.kept++;
        return kept.projected;
      }
      const projected = project_grid(grid, project);
      kept_projected_grids.set(grid, { camera: camera_key, width, height, projected });
      kept_projected_grid_stats.projected++;
      return projected;
    };
  }
  function pick_tap_target(screen: V2): TapTarget {
    // In style mode the handles are not drawn, so a tap does not pick them. Elsewhere they
    // are picked on the side they are drawn on (rebuild_edit_overlay).
    let active_line_is_shown_mirrored = false;
    if (edit_state !== null && !style_mode_is_on()) {
      const stroke = stroke_by_id(tablet_document, edit_state.stroke_id);
      active_line_is_shown_mirrored = selected_stroke_is_shown_mirrored(stroke);
      const key = pick_stroke_point(stroke, tablet_document, camera, screen, canvas, active_line_is_shown_mirrored);
      if (key === "p1" || key === "p2") return { kind: "handle", key, is_mirrored_side: active_line_is_shown_mirrored };
      if (key === null && pen_is_on_move_handle(stroke, tablet_document, camera, screen, canvas, active_line_is_shown_mirrored)) {
        return { kind: "move_handle", is_mirrored_side: active_line_is_shown_mirrored };
      }
    }
    // A vertex behind a drawn fill can't be seen, so it isn't picked
    // (plan-tablet-pick-ignores-hidden-vertices Q1); with "surf" off nothing hides (Q4).
    // The same holds for a line, judged at its point nearest the pen.
    // What the cross-section cuts away isn't picked, with "surf" on or off.
    // The fills' grids are built on the first vertex or line in range, once per pick.
    const is_point_visible = point_visibility_test_for_one_pick();
    const visibility_filter = surface_drawn ? is_point_visible : undefined;
    // The p0 and p3 ends of the active line are drawn on top like its handles, so
    // they stay pickable behind a fill and where the view is cut away, on the side the line's markers are drawn on;
    // they still compete on distance.
    const active_line_end_vertices: VertexId[] = [];
    if (edit_state !== null) {
      const active_stroke = stroke_by_id(tablet_document, edit_state.stroke_id);
      active_line_is_shown_mirrored = selected_stroke_is_shown_mirrored(active_stroke);
      active_line_end_vertices.push(active_stroke.p0_vertex, active_stroke.p3_vertex);
    }
    const is_vertex_pickable = (world_position: V3, vertex_id: VertexId, is_mirrored_side: boolean): boolean => {
      if (active_line_end_vertices.includes(vertex_id) && is_mirrored_side === active_line_is_shown_mirrored) return true;
      if (is_cut_away(cross_section, world_position)) return false;
      return !surface_drawn || is_point_visible(world_position);
    };
    const vertex_visibility_filter = surface_drawn || cross_section !== null ? is_vertex_pickable : undefined;
    // A mirrored side that is not drawn is not picked either (mirrored_side_is_drawn_now).
    const mirrored_side_is_drawn = mirrored_side_is_drawn_now();
    const vertex_mirrored_positions = timed("pick.mirrored_positions", drawn_mirrored_vertex_positions);
    const vertex = timed("pick.vertex", () => pick_active_layer_first(
      (layers) => pick_vertex(tablet_document, camera, screen, canvas, layers, vertex_mirrored_positions, vertex_visibility_filter),
    ));
    if (vertex !== null) return { kind: "vertex", vertex: vertex.vertex, is_mirrored_side: vertex.is_mirrored_side };
    const stroke = timed("pick.stroke", () => pick_active_layer_first(
      (layers) => pick_stroke(tablet_document, camera, screen, canvas, layers, /* tests_mirrored_side */ mirrored_side_is_drawn, cross_section, visibility_filter),
    ));
    if (stroke !== null) return { kind: "stroke", stroke_id: stroke.stroke_id, is_mirrored_side: stroke.is_mirrored_side };
    const patch = timed("pick.patch", () => pick_active_layer_first((layers) => pick_drawn_patch(screen, layers))); // fill = last resort (Q10)
    if (patch === null) return { kind: "nothing" };
    return { kind: "patch", patch: patch.patch, is_mirrored_side: patch.is_mirrored_side };
  }

  // The fill of a patch on `layers` under the pen, on the sides that are drawn, or null.
  function pick_drawn_patch(screen: V2, layers: ReadonlySet<Layer>): PatchPick | null {
    const grid_of_patch = (patch: Patch): SurfaceGrid | null => cached_patch_geometry(patch_geometry_cache, patch, tablet_document)?.grid ?? null;
    const mirrored_grid_of_patch = (patch: Patch): SurfaceGrid | null => {
      const geometry = cached_patch_geometry(patch_geometry_cache, patch, tablet_document);
      if (geometry === null) return null;
      return cached_mirrored_grid(geometry);
    };
    let drawn_mirrored_grid_of_patch: ((patch: Patch) => SurfaceGrid | null) | null = null; // null = the mirrored side is not tested
    if (mirrored_side_is_drawn_now()) drawn_mirrored_grid_of_patch = mirrored_grid_of_patch;
    const projected_grid_of = debug_pick_projects_every_grid ? null : kept_projected_grid_lookup();
    return pick_patch(tablet_document, camera, screen, canvas, layers, grid_of_patch, drawn_mirrored_grid_of_patch, projected_grid_of, cross_section);
  }

  // What a tap at `screen` would pin the selected vertex to: the line under the pen, else
  // the surface, on any visible layer; null when there is neither or the vertex can't be
  // pinned to it. A mirrored picture counts too, the pin goes to the stored item.
  function pick_pin_host(screen: V2): PinHost | null {
    const vertex = sole_selected_vertex();
    if (vertex === null) return null;
    const visibility_filter = surface_drawn ? point_visibility_test_for_one_pick() : undefined;
    const mirrored_side_is_drawn = mirrored_side_is_drawn_now();
    const stroke_can_hold_vertex = (stroke: Stroke): boolean => vertex_can_pin_to_stroke(tablet_document, vertex, stroke.id);
    const stroke = pick_stroke(tablet_document, camera, screen, canvas, visible_layers(), mirrored_side_is_drawn, cross_section, visibility_filter, stroke_can_hold_vertex);
    if (stroke !== null) return { kind: "stroke", stroke_id: stroke.stroke_id, is_mirrored_side: stroke.is_mirrored_side };
    const patch = pick_drawn_patch(screen, visible_layers());
    if (patch === null) return null;
    if (!vertex_can_pin_to_selected_surface(tablet_document, vertex, tablet_document.patches[patch.patch])) return null;
    return { kind: "patch", patch: patch.patch, is_mirrored_side: patch.is_mirrored_side };
  }

  // Whether a selected item is drawn on its mirrored picture: the selection is on the
  // mirrored side and the item has a mirrored picture. An item with none is shown where it is.
  function selected_stroke_is_shown_mirrored(stroke: Stroke): boolean {
    return selection_is_on_mirrored_side && stroke_mirrored_picture_is_drawn(stroke);
  }
  function selected_patch_is_shown_mirrored(patch: Patch): boolean {
    return selection_is_on_mirrored_side && patch_mirrored_picture_is_drawn(patch);
  }
  // `mirrored_positions`: drawn_mirrored_vertex_positions of the document as it is now.
  function selected_vertex_is_shown_mirrored(vertex_id: VertexId, mirrored_positions: ReadonlyMap<VertexId, V3>): boolean {
    return selection_is_on_mirrored_side && mirrored_positions.has(vertex_id);
  }

  // Whether a world point is in front of every drawn fill (its part that is not cut away), for the picks of one pen
  // position: the fills' grids are built on the first call and kept for the later ones.
  function point_visibility_test_for_one_pick(): (world_position: V3) => boolean {
    const eye = camera_eye(camera);
    let occluding_grids: SurfaceGrid[] | null = null;
    let occluding_inside_only_grids: SurfaceGrid[] | null = null;
    return (world_position: V3): boolean => {
      if (occluding_grids === null) occluding_grids = timed("pick.occluding_grids", drawn_surface_grids);
      if (occluding_inside_only_grids === null) occluding_inside_only_grids = drawn_socket_bowl_grids();
      const grids = occluding_grids;
      const inside_only_grids = occluding_inside_only_grids;
      return timed("pick.occlusion_tests", () => point_is_visible_past_surfaces(grids, eye, world_position, inside_only_grids, cross_section));
    };
  }

  // The line a style-mode pen-down at `screen` grabs: the nearest pickable line, judged
  // like a tap's line pick (hidden behind a drawn fill = not picked), but ahead of
  // vertices and handles, which style mode never moves. Stored side only: the width drag
  // works on the stored picture (plan-tablet-select-mirrored-side, out of scope for now).
  function pick_style_mode_stroke(screen: V2): StrokeId | null {
    const visibility_filter = surface_drawn ? point_visibility_test_for_one_pick() : undefined;
    const picked = timed("pick.stroke", () => pick_active_layer_first(
      (layers) => pick_stroke(tablet_document, camera, screen, canvas, layers, /* tests_mirrored_side */ false, cross_section, visibility_filter),
    ));
    return picked?.stroke_id ?? null;
  }

  // What a style-mode pen-down at `screen` would drag: the line (pick_style_mode_stroke), the
  // spot on it and the width number strongest there. Null when no line is under the pen, or
  // when that number can't be set (stroke_control_value_is_editable: an end on a vertex pinned
  // to a stroke, a middle of an inhibited line); then nothing lights up and the pen orbits.
  type StyleModeGrab = { stroke_id: StrokeId; spot: StrokeWidthGrabbedSpot; width_index: number };
  function style_mode_grab_at(screen: V2): StyleModeGrab | null {
    const stroke_id = pick_style_mode_stroke(screen);
    if (stroke_id === null) return null;
    const spot = stroke_width_grabbed_spot(stroke_id, screen);
    if (spot === null) return null;
    const width_index = strongest_stroke_width_index_at(spot.length_fraction);
    if (!stroke_control_value_is_editable(tablet_document, stroke_by_id(tablet_document, stroke_id), "width", width_index)) return null;
    return { stroke_id, spot, width_index };
  }

  function resolve_hot_item(): HotItem | null {
    if (hover_screen === null || armed_tool === "line") return null;
    if (armed_tool === "pin_selected_vertex") return pick_pin_host(hover_screen);
    if (armed_tool !== null) {
      // Pin / split armed: the tap feeds the tool, which only reads curves, on the stored side.
      const screen = hover_screen;
      const picked = pick_active_layer_first(
        (layers) => pick_stroke(tablet_document, camera, screen, canvas, layers, /* tests_mirrored_side */ false, cross_section),
      );
      if (picked === null) return null;
      return { kind: "stroke", stroke_id: picked.stroke_id, is_mirrored_side: false };
    }
    if (style_mode_is_on()) {
      // Style mode: the pen grabs lines only, so only a line lights up, and only where its
      // number can be dragged (style_mode_grab_at).
      const grab = style_mode_grab_at(hover_screen);
      if (grab === null) return null;
      return { kind: "stroke", stroke_id: grab.stroke_id, is_mirrored_side: false };
    }
    const target = pick_tap_target(hover_screen);
    if (target.kind === "nothing") return null;
    return target;
  }

  // The snapshot `setup.on_document_edited` last saw (the loaded document counts as one).
  let last_reported_history_snapshot: string | null = null;
  // True unless the page says another of its views has the keyboard.
  function owns_keyboard(): boolean {
    return setup.owns_keyboard === undefined || setup.owns_keyboard();
  }
  // The history entry the document equals; null before the first edit.
  function current_history_snapshot(): string | null {
    return history.position >= 0 ? history.entries[history.position].snapshot : null;
  }

  // Whether two history snapshots hold the same drawing. The one before the first edit is null,
  // and its document is in the first entry; without entries there is nothing to compare.
  function snapshots_differ_only_in_animations(before: string | null, after: string | null): boolean {
    const before_or_loaded = before ?? history.entries[0]?.snapshot;
    if (before_or_loaded === undefined || after === null) return false;
    const drawing_text = (snapshot: string): string => JSON.stringify({ ...JSON.parse(snapshot), animations: [] });
    return drawing_text(before_or_loaded) === drawing_text(after);
  }

  // Whether the document open is the main model at its own file (any page editing
  // `z-anatomy-man` there edits the main model: z-anatomy-man-skull-draw, z-anatomy-man-skin-draw, /draw/?document=...),
  // not a part of it at another address (the one-bone page, document_address). Asked per edit:
  // the document switcher can change the document under the page.
  function editing_main_model_file(): boolean {
    if (persistence.current_document_name !== MAIN_MODEL_DOCUMENT_NAME) return false;
    const address = persistence.document_address;
    return address === null || address.name !== persistence.current_document_name;
  }

  // Ends an edit's history step (end_history_step). On the main model, first names the lines
  // and patches the edit made or brought onto a bone after that bone
  // (name_lines_of_edit_after_bones), against the document as the step began, so the names are
  // in the step's snapshot and undo and redo carry them. Every edit ends through here; only
  // a load that is not an edit ("changed elsewhere") calls end_history_step itself.
  // Then marks every bone the edit touched "edited by hand" + today in the document's record
  // (bone_making_record.ts), also in the step's snapshot: an undo takes the record back with
  // the pieces.
  function end_edit_step(label: string, merge_into_same_label = false): void {
    if (history.pending !== null && editing_main_model_file()) {
      const before_edit = JSON.parse(history.pending) as TabletDocument;
      name_lines_of_edit_after_bones(tablet_document, before_edit);
      const now = new Date();
      for (const bone_name of bones_changed_by_edit(before_edit, tablet_document)) set_bone_making(tablet_document, bone_name, "edited by hand", now);
    }
    end_history_step(history, tablet_document, label, merge_into_same_label);
  }

  // TOUR pen-stroke-to-ribbon/render-request-to-frame
  // Pen down, every move of the line tool and pen up all end here. What must
  // see each change runs now, synchronously: the derived data (midline, pins),
  // the panels, and the history snapshot that autosave compares. Drawing waits
  // for the next animation frame, and all requests before it share that one
  // frame, because `request_frame` schedules only once. `render_now` then
  // builds the meshes from the document as it is at that moment and draws.
  function request_render(): void {
    // Anything that changes what's on screen (strokes, surfaces, camera) goes
    // through here — piggyback the debounced autosave on it; it saves only when
    // the history snapshot changed. Before the early return: a pending
    // frame must not swallow the save (rAF pauses entirely in hidden tabs).
    // Pinned vertices are derived data — re-derive synchronously (NOT in the
    // rAF, which pauses in hidden tabs) so any host reshape carries its riders
    // before history snapshots and autosave see the document. The midline pass
    // goes first: a pin may ride a midline stroke, never the other way round (Q71).
    const request_started_ms = performance.now();
    frame_timings.full_request_count++;
    // First: a document without the eyeball bone puts the eye back at rest, and the passes
    // below read the bones as turned.
    refresh_eye_sliders();
    // Also first: a document that lost its loop puts the head at rest the same way.
    refresh_animation_playback();
    refresh_mirror_button();
    add_frame_timing("request.eye_loop_mirror", request_started_ms);
    timed("request.midline", () => enforce_midline(tablet_document));
    timed("request.pins", () => update_pinned_vertex_positions(tablet_document));
    // Anything may have changed the document since the last full request: each patch's
    // inputs are compared again, once, by the next frame or pick that needs its grid, and
    // only the patches that changed are built again.
    timed("request.patch_check", () => begin_patch_geometry_check_pass(patch_geometry_cache, tablet_document));
    const refresh_started_ms = performance.now();
    // A stroke operation (merge, split here) can garbage-collect a vertex that is
    // selected along with the strokes.
    if (extra_vertex !== null && !tablet_document.vertices.some((vertex) => vertex.id === extra_vertex)) extra_vertex = null;
    if (selected_vertex !== null && !tablet_document.vertices.some((vertex) => vertex.id === selected_vertex)) {
      selected_vertex = extra_vertex;
      extra_vertex = null;
    }
    // An empty selection is on the stored side, so the next selection made by a button
    // (not a tap) is too.
    if (!something_is_selected()) selection_is_on_mirrored_side = false;
    // Each refresh timed on its own too (step 7g): which button's question costs the time.
    // The vertex waiting to be pinned is no longer the selection (deleted, for one).
    if (armed_tool === "pin_selected_vertex" && vertex_waiting_to_be_pinned() === null) set_armed_tool(null);
    timed("buttons.pin_armed", refresh_pin_button_armed);
    timed("buttons.split_here", refresh_split_here_button);
    timed("buttons.lock", refresh_lock_buttons);
    timed("buttons.midline_armed", refresh_midline_button_armed);
    timed("buttons.on_surface_armed", refresh_on_surface_button_armed);
    timed("buttons.one_handle_armed", refresh_one_handle_button_armed);
    timed("buttons.always_drawn_armed", refresh_always_drawn_button_armed);
    timed("buttons.smooth_armed", refresh_smooth_button_armed);
    add_frame_timing("panels.buttons", refresh_started_ms);
    timed("panels.history", refresh_history_panel);
    timed("panels.style", refresh_style_panel);
    add_frame_timing("request.refresh_panels", refresh_started_ms);
    persistence.history_snapshot = timed("request.history_snapshot", current_history_snapshot);
    if (persistence.history_snapshot !== posed_copies_history_snapshot) {
      // The same animations: then the drawing changed. Comparing the snapshots parses the whole
      // document twice, too slow for every pen stroke.
      const animations_text = JSON.stringify(tablet_document.animations);
      const animations_changed = animations_text !== posed_copies_animations_text;
      const drawing_is_the_same = animations_changed && snapshots_differ_only_in_animations(posed_copies_history_snapshot, persistence.history_snapshot);
      posed_copies_history_snapshot = persistence.history_snapshot;
      posed_copies_animations_text = animations_text;
      if (!drawing_is_the_same) forget_posed_copies();
    }
    timed("request.autosave", () => schedule_autosave(persistence, tablet_document, camera));
    if (setup.on_document_edited !== undefined && persistence.history_snapshot !== last_reported_history_snapshot) {
      last_reported_history_snapshot = persistence.history_snapshot;
      setup.on_document_edited(tablet_document);
    }
    add_frame_timing("request.total", request_started_ms);
    // The selection, the view mode, the sliders or the camera may have changed.
    schedule_view_state_write();
    next_frame_is_camera_only = false;
    reference_angle_is_stale = true;
    request_frame();
  }
  // True while every request since the last frame came from request_camera_render: the
  // next frame then only follows the camera (see render_now). A full request wins.
  let next_frame_is_camera_only = false;
  // A render request from a camera move alone (orbit, pan, zoom): the document is
  // unchanged, so the midline and pin passes, the panel refreshes and the history
  // snapshot are left alone. Only the orbit/pan/zoom call sites use it; anything that
  // may have touched the document or the selection goes through request_render.
  function request_camera_render(): void {
    frame_timings.camera_request_count++;
    // The camera is never saved on its own; this only keeps a pending save armed.
    schedule_autosave(persistence, tablet_document, camera);
    schedule_view_state_write();
    if (!frame_requested) next_frame_is_camera_only = true;
    request_frame();
  }
  // A render request from the pen hovering alone: the document and the selection are
  // unchanged, only what is hot may be, so the passes and refreshes of request_render
  // are skipped (and the patch grids kept), but the frame is a full one: it picks the
  // hot item and rebuilds the meshes that show it.
  function request_hover_render(): void {
    frame_timings.hover_request_count++;
    // Nothing to save; this only keeps a pending save armed, as a camera request does.
    schedule_autosave(persistence, tablet_document, camera);
    next_frame_is_camera_only = false;
    request_frame();
  }
  // A render request for patches whose difference colors can be measured now: the frame of a
  // hover request, in which the fills change in every view.
  function request_difference_shading_render(): void {
    reference_angle_is_stale = true;
    request_hover_render();
  }
  // A render request from a frame of the playing loop alone: only the page's pose changed,
  // never the stored document (set_bone_turns and set_blink_weight keep it beside the
  // document), so the passes that read the pose (midline, pins, patch grids) run as in
  // request_render, and the panels, the history snapshot and the autosave are left alone.
  // NOTE: request_render here would rebuild the open history panel 12 times a second, and a
  // tap on one of its rows would land on a row already replaced.
  function request_pose_render(): void {
    // The posed copies are drawn, and nothing moved in the stored document.
    if (shown_body_pose !== null) {
      next_frame_is_camera_only = false;
      next_frame_has_new_pose = true;
      reference_angle_is_stale = true;
      request_frame();
      return;
    }
    timed("request.midline", () => enforce_midline(tablet_document));
    // NOTE: with the pose at rest the pin pass writes the document: vertices pinned on an edited
    // line may settle only now. That is an edit to the caches, and so is the next pass, whose
    // midline pass may still straighten what the pins moved.
    const pins_moved_vertices = timed("request.pins", () => update_pinned_vertex_positions(tablet_document));
    let change: DocumentChange = "only_the_pose";
    if (pins_moved_vertices || pins_moved_vertices_in_last_pose) change = "anything";
    pins_moved_vertices_in_last_pose = pins_moved_vertices;
    begin_patch_geometry_check_pass(patch_geometry_cache, tablet_document, change);
    next_frame_is_camera_only = false;
    next_frame_has_new_pose = true;
    reference_angle_is_stale = true;
    request_frame();
  }
  let pins_moved_vertices_in_last_pose = false;
  // Whether the playing loop moved the pose since the last frame (for the speed readout).
  let next_frame_has_new_pose = false;
  // TOUR pen-stroke-to-ribbon/render-request-to-frame
  function request_frame(): void {
    if (frame_requested) return;
    frame_requested = true;
    requestAnimationFrame(() => {
      frame_requested = false;
      render_now();
    });
  }
  // Null on a page whose toolbar has no save status.
  const page_has_save_status = document.getElementById("save_status") !== null;
  const speed_readout = page_has_save_status ? create_speed_readout(canvas.offsetParent ?? document.body) : null;
  // One frame, synchronously. Also the debug hook `window.debug_render_now` for
  // automated tests in a hidden tab, where requestAnimationFrame never fires.
  // TOUR pen-stroke-to-ribbon/render-request-to-frame
  // The document does not change while a frame is drawn: on-surface samples checked since
  // the last request are trusted (patch.ts set_on_surface_samples_trusted).
  function render_now(): void {
    render_in_view(simple_view_is_due());
  }
  function render_in_view(in_simple_view: boolean): void {
    if (in_simple_view !== is_simple_view) next_frame_is_camera_only = false;
    is_simple_view = in_simple_view;
    judge_frames_shown_since_drawn(); // before this frame takes their place
    const started_ms = performance.now();
    const frame_kind = next_frame_has_new_pose ? "pose" : "following";
    next_frame_has_new_pose = false;
    const body_pose = shown_body_pose;
    if (body_pose !== null) drawn_document = timed("frame.posed_copy", () => posed_copy_of_pose(body_pose));
    refresh_come_off_notice();
    set_on_surface_samples_trusted(drawn_document, true);
    try {
      render_frame_now();
    } finally {
      set_on_surface_samples_trusted(drawn_document, false);
      drawn_document = tablet_document;
    }
    const finished_ms = performance.now();
    if (judged_playback !== null) judged_playback.drawn_frames = { frames_played: judged_playback.frames_played, drawn_in_tick_ms: display_tick_ms() };
    if (speed_readout !== null) add_frame_to_speed_readout(speed_readout, frame_kind, finished_ms - started_ms, judged_playback?.judge ?? null);
  }
  // Which frames of the playing loops were drawn, and when (animation_as_authored.ts), for the
  // speed readout. Null = no loop plays, or it starts at the next display frame.
  // `frames_played` belongs to the pose values that are set now: the next frame drawn shows them.
  // `drawn_frames` are drawn and wait for the time they are on screen; null = none wait.
  type DrawnLoopFrames = { frames_played: number[]; drawn_in_tick_ms: number };
  type JudgedPlayback = { judge: FrameJudge; start_count: number; loop_part: AnimationLoopPart | null; frames_played: number[]; drawn_frames: DrawnLoopFrames | null };
  let judged_playback: JudgedPlayback | null = null;
  // The time the browser gives all callbacks of one display frame, on performance.now()'s clock.
  function display_tick_ms(): number {
    return Number(document.timeline.currentTime);
  }
  // NOTE: a picture reaches the screen only with a refresh, so its time is that of the first display
  // tick after the one it was drawn in, not the moment its drawing ended.
  function judge_frames_shown_since_drawn(): void {
    if (judged_playback === null || judged_playback.drawn_frames === null) return;
    const { frames_played, drawn_in_tick_ms } = judged_playback.drawn_frames;
    const tick_ms = display_tick_ms();
    if (tick_ms <= drawn_in_tick_ms) return;
    add_drawn_frames(judged_playback.judge, frames_played, tick_ms);
    judged_playback.drawn_frames = null;
  }
  // Called on every display frame while the loops play. Judging starts again when the loops did,
  // and when what plays is not what it was: another animation, an edit, an undo, another part.
  function judge_playing_loops(animations: DocumentAnimation[], seconds_playing: number, playing_part: AnimationLoopPart | null): void {
    if (speed_readout === null) return;
    const judged_loops = judged_playback?.judge.loops ?? [];
    const loops_are_the_same = judged_loops.length === animations.length && judged_loops.every((loop, i) => loop.animation === animations[i]);
    const goes_on = judged_playback !== null && loops_are_the_same
      && judged_playback.start_count === animation_playback.start_count && judged_playback.loop_part === playing_part;
    if (!goes_on) {
      stop_judging_loops();
      judged_playback = { judge: create_frame_judge(animations, playing_part), start_count: animation_playback.start_count, loop_part: playing_part, frames_played: [], drawn_frames: null };
    }
    judged_playback!.frames_played = frames_played_by_loops(judged_playback!.judge, seconds_playing);
  }
  function stop_judging_loops(): void {
    if (judged_playback === null) return;
    judged_playback = null;
    if (speed_readout !== null) show_judged_frame_count(speed_readout, null);
  }
  function render_frame_now(): void {
    const frame_started_ms = performance.now();
    frame_timings.frame_count++;
    const frame_is_camera_only = next_frame_is_camera_only;
    next_frame_is_camera_only = false;
    // Not on debug_what_is_drawn_at's frame: the tags are of the main view's meshes.
    const draws_reference_angle = drawn_thing_tags === null;
    // NOTE: cleared before the meshes are built: the difference shading asks for the next
    // frame from inside this one, and that request must outlive it.
    const reference_angle_was_stale = reference_angle_is_stale;
    if (draws_reference_angle) reference_angle_is_stale = false;
    // During a camera gesture nothing is hovered on purpose, and the pick (a ray against
    // every patch) was a third of a hovered frame: no hot item until the pen moves again.
    // A cut handle under the mouse comes first, as it does for the mouse-down.
    hot_cut = null;
    hot_item = null;
    if (cut_handle_drag !== null) {
      hot_cut = cut_handle_drag.handle.cut;
    } else if (!frame_is_camera_only && hover_screen !== null) {
      const handle_under_mouse = cut_handle_at(hover_screen);
      if (handle_under_mouse !== null) hot_cut = handle_under_mouse.cut;
    }
    // Nothing is hot on a posed copy: a pick reads the stored document, at rest.
    const draws_posed_copy = drawn_document !== tablet_document;
    if (!frame_is_camera_only && hot_cut === null && !draws_posed_copy) hot_item = timed("frame.hot_item", resolve_hot_item);
    picked_profile_number = resolve_picked_profile_number();
    refresh_style_panel_picked_number();
    // See surface_mesh_built_without_hot_patch: a camera-only frame usually keeps the fills.
    if (!frame_is_camera_only || !surface_mesh_built_without_hot_patch) timed("frame.surface_mesh", rebuild_surface_mesh);
    timed("frame.reference_mesh", rebuild_reference_mesh);
    timed("frame.imported_mesh", rebuild_imported_mesh);
    set_only_reference_drawn(renderer, reference_only);
    // A move of the main camera changes nothing in the reference angle, and a move of the
    // mouse only what is hot (with a tool armed, also the tool's own preview), so those
    // frames mostly leave it as it is: drawing it costs about as much as the main view.
    const hover_look = JSON.stringify({ hot_item, picked_profile_number });
    const tool_preview_may_move = armed_tool !== null && !frame_is_camera_only;
    const reference_angle_changed = reference_angle_was_stale || hover_look !== reference_angle_hover_look || tool_preview_may_move;
    if (reference_angle.is_shown && reference_angle_changed && draws_reference_angle) {
      timed("frame.reference_angle", render_reference_angle);
      reference_angle_hover_look = hover_look;
    }
    // Ribbons are camera-facing (desktop parity) — retessellate every frame.
    timed("frame.stroke_mesh", () => rebuild_stroke_mesh(edit_state === null ? null : edit_state.stroke_id));
    timed("frame.edit_overlay", rebuild_edit_overlay);
    last_frame_drawn = timed("frame.draw", draw_scene_in_drawn_view);
    timed("frame.stroke_labels", rebuild_stroke_labels);
    timed("frame.selection_readout", refresh_selection_readout);
    timed("frame.bone_name_panel", refresh_bone_name_panel);
    add_frame_timing("frame.total", frame_started_ms);
  }

  // Draws the meshes as they are now through `drawn_view`'s camera, into the GL viewport.
  function draw_scene_in_drawn_view(): DrawnFrame {
    const view_camera = drawn_view.camera;
    const view_camera_basis = camera_basis(view_camera);
    const forward = view_camera_basis.forward;
    set_surface_camera_forward(renderer, forward);
    set_surface_side_light(renderer, view_camera_basis.right, view_camera_basis.up, forward);
    set_surface_shading_levels(renderer, shading_level_count, darkest_shading_level_color());
    // Lit from the camera, so that she darkens toward her edges: without outlines nothing else would
    // set her off from the background, which has the color of her lit skin.
    if (is_simple_view) {
      renderer.surface_side_light = { x: -forward.x, y: -forward.y, z: -forward.z };
      set_surface_shading_levels(renderer, SIMPLE_VIEW_SHADING_LEVEL_COUNT, STROKE_COLOR);
    }
    set_reference_model_shading(renderer, forward, reference_alpha);
    set_imported_model_camera_forward(renderer, forward);
    const view_projection = camera_view_projection(view_camera, drawn_view.canvas.width / drawn_view.canvas.height);
    const eye = camera_eye(view_camera);
    render_frame(renderer, view_projection, cross_section, () => {
      draw_reference_model_translucent(renderer, view_projection, eye, cross_section);
    });
    return { view_projection, cross_section, eye };
  }

  // The reference angle (reference_angle.ts): the scene through its own camera, drawn in the
  // lower left corner of the main canvas and copied from there to its own.
  // NOTE: called before the main view is drawn, which clears the canvas and builds the
  // camera-facing meshes again for its own camera: after a frame everything in the renderer
  // and the sinks is the main view's.
  function render_reference_angle(): void {
    const view_canvas = reference_angle.canvas;
    const pixel_ratio = canvas.width / canvas.clientWidth;
    const width = Math.min(canvas.width, Math.round(view_canvas.clientWidth * pixel_ratio));
    const height = Math.min(canvas.height, Math.round(view_canvas.clientHeight * pixel_ratio));
    if (width === 0 || height === 0) return; // the page is not laid out
    if (view_canvas.width !== width || view_canvas.height !== height) {
      view_canvas.width = width;
      view_canvas.height = height;
    }
    drawn_view = reference_angle_view;
    rebuild_stroke_mesh(edit_state === null ? null : edit_state.stroke_id);
    rebuild_edit_overlay();
    gl!.viewport(0, 0, width, height);
    draw_scene_in_drawn_view();
    gl!.viewport(0, 0, canvas.width, canvas.height);
    drawn_view = main_view;
    // GL counts rows from the bottom, the 2D canvas from the top.
    reference_angle.context.drawImage(canvas, 0, canvas.height - height, width, height, 0, 0, width, height);
  }

  // Names live in an HTML overlay (no text rendering in WebGL): a named vertex
  // (landmark) shows its name beside its dot only while hot or selected. A stroke's
  // name is not drawn on the line (it covered it); the selection readout shows it.
  const stroke_labels = document.getElementById("stroke_labels") as HTMLDivElement;
  function rebuild_stroke_labels(): void {
    const labels: HTMLDivElement[] = [];
    const push_label = (text: string, world: V3, offset_pixels: number) => {
      const screen = camera_world_to_screen(camera, world, canvas.clientWidth, canvas.clientHeight);
      if (screen === null) return;
      const label = document.createElement("div");
      label.textContent = text;
      label.style.left = `${screen.x + offset_pixels}px`;
      label.style.top = `${screen.y}px`;
      labels.push(label);
    };
    // A vertex's name shows only while it is hot (hovered) or selected — the
    // landmarks would otherwise paper the skull with text. The name sits beside the dot
    // on the side it is drawn: the selection's side, or the side under the pen.
    const mirrored_positions = drawn_mirrored_vertex_positions();
    const push_vertex_label =(vertex_id: VertexId, is_mirrored_side: boolean) => {
      const vertex = vertex_by_id(drawn_document, vertex_id);
      if (vertex.name === undefined) return;
      let world = vertex_world_position(drawn_document, vertex);
      const mirrored_world = mirrored_positions.get(vertex_id);
      if (is_mirrored_side && mirrored_world !== undefined) world = mirrored_world;
      push_label(vertex.name, world, ANCHOR_SIZE_PIXELS * 2);
    };
    if (selected_vertex !== null) push_vertex_label(selected_vertex, selected_vertex_is_shown_mirrored(selected_vertex, mirrored_positions));
    if (hot_item !== null && hot_item.kind === "vertex") {
      const hot_is_on_selected_label = hot_item.vertex === selected_vertex && hot_item.is_mirrored_side === selected_vertex_is_shown_mirrored(hot_item.vertex, mirrored_positions);
      if (!hot_is_on_selected_label) push_vertex_label(hot_item.vertex, hot_item.is_mirrored_side);
    }
    stroke_labels.replaceChildren(...(reference_only ? [] : labels));
  }

  // Selection readout (bottom left): the document ids of what is selected and
  // hovered, as text, so a bug report can name the items. A click copies it.
  const selection_readout_style = document.createElement("style");
  selection_readout_style.textContent = `
    #selection_readout {
      position: absolute; left: max(12px, env(safe-area-inset-left)); bottom: max(12px, env(safe-area-inset-bottom));
      z-index: 20; padding: 6px 10px; border-radius: 6px; border: 1px solid #444; background: #222228cc;
      font: 13px monospace; color: #ccc; white-space: pre; cursor: copy;
    }
    #selection_readout.copied { border-color: #6c9f5a; }
    #selection_readout.copy_failed { border-color: #e05a5a; }`;
  document.head.appendChild(selection_readout_style);
  const selection_readout = document.createElement("div");
  selection_readout.id = "selection_readout";
  selection_readout.title = "click to copy";
  // In the canvas's offset parent (the body on a full-page sketchpad, the embedding box on
  // fit-hairline-to-loomis-girl), absolute.
  (canvas.offsetParent ?? document.body).append(selection_readout);

  function selection_readout_text(): string {
    return describe_selection(tablet_document, {
      stroke: edit_state === null ? null : edit_state.stroke_id,
      selected_handle: edit_state === null ? null : edit_state.selected_handle,
      extra_strokes: extra_selection,
      is_on_mirrored_side: selection_is_on_mirrored_side,
      vertex: selected_vertex,
      extra_vertex: extra_vertex,
      patch: selected_patch,
      extra_patch: extra_patch,
      hot: hot_item,
    });
  }
  function refresh_selection_readout(): void {
    const text = selection_readout_text();
    if (selection_readout.textContent !== text) selection_readout.textContent = text;
  }
  selection_readout.addEventListener("click", async () => {
    // navigator.clipboard only exists on https and localhost: absent on the tablet over plain http.
    let copied = false;
    if (navigator.clipboard !== undefined) {
      copied = await navigator.clipboard.writeText(selection_readout_text()).then(() => true, () => false);
    }
    const flash = copied ? "copied" : "copy_failed";
    selection_readout.classList.add(flash);
    window.setTimeout(() => selection_readout.classList.remove(flash), 600);
  });

  // Bone panel (bottom middle; plan-which-bone-each-drawn-piece-belongs-to.md step 2), on the
  // main model file only (editing_main_model_file): the bone names of the selected lines and
  // patch (converted_from_reference_bone), one row per name with how the bone was last made
  // (bone_making_text), and on each a button that selects every line of that bone. A selection
  // with unnamed pieces has a "no bone name" row. Lines only: the sketchpad selects one patch at
  // most. Hidden when nothing is selected, and while closed (bone_button). Refreshed per frame like the selection readout; the
  // rows are built again only when their text changes.
  const bone_name_panel_style = document.createElement("style");
  bone_name_panel_style.textContent = `
    #bone_name_panel {
      position: absolute; left: 50%; transform: translateX(-50%); bottom: max(12px, env(safe-area-inset-bottom));
      z-index: 20; display: flex; flex-direction: column; gap: 6px; padding: 10px;
      color: #ccc; font-size: 14px; background: #222228; border: 1px solid #444; border-radius: 8px;
    }
    #bone_name_panel[hidden] { display: none; }
    #bone_name_panel .bone_row { display: flex; align-items: center; gap: 8px; }
    #bone_name_panel .bone_making { color: #888; }
    #bone_name_panel .empty { color: #666; }
    #bone_name_panel button, #bone_name_panel select { padding: 4px 10px; font-size: 14px; color: #ccc;
      background: #2a2a30; border: 1px solid #444; border-radius: 6px; }
    #bone_name_panel select { align-self: flex-start; }
    #bone_name_panel button:hover { color: #fff; border-color: #888; background: #3a3a42; }`;
  document.head.appendChild(bone_name_panel_style);
  const bone_name_panel = document.createElement("div");
  bone_name_panel.id = "bone_name_panel";
  bone_name_panel.hidden = true;
  const bone_name_panel_rows = document.createElement("div");
  bone_name_panel_rows.style.display = "contents";
  // "set bone" (step 3): picks a name from SET_BONE_NAMES or "no bone" for the selection
  // (set_bone_of_selection); shows "set bone" again after each pick.
  const SET_BONE_PROMPT = "set bone";
  const NO_BONE = "no bone";
  const set_bone_select = document.createElement("select");
  set_bone_select.title = "give the selected lines and patch this bone name, or no bone name (they then stay unnamed when edited)";
  for (const name of [SET_BONE_PROMPT, NO_BONE, ...SET_BONE_NAMES]) set_bone_select.append(new Option(name, name));
  set_bone_select.addEventListener("change", () => {
    const picked = set_bone_select.value;
    set_bone_select.value = SET_BONE_PROMPT;
    // Off the select, so the keys go to the canvas again.
    set_bone_select.blur();
    if (picked === SET_BONE_PROMPT) return;
    set_bone_of_selection(picked === NO_BONE ? null : picked);
  });
  bone_name_panel.append(bone_name_panel_rows, set_bone_select);
  (canvas.offsetParent ?? document.body).append(bone_name_panel);
  // The bone names of the selected lines and patch, in document order, with null for an
  // unnamed piece (once, last); empty when no line or patch is selected.
  function selected_bone_names(): (string | null)[] {
    const names: (string | null)[] = [];
    let has_unnamed = false;
    const add_name = (name: string | undefined): void => {
      if (name === undefined) has_unnamed = true;
      else if (!names.includes(name)) names.push(name);
    };
    if (edit_state !== null) {
      const selected_ids = new Set(selected_strokes());
      for (const stroke of tablet_document.strokes) if (selected_ids.has(stroke.id)) add_name(stroke.converted_from_reference_bone);
    }
    for (const patch of selected_patches()) add_name(patch.converted_from_reference_bone);
    if (has_unnamed) names.push(null);
    return names;
  }
  // The panel's rows as text, one per line; "" = the panel is hidden.
  function bone_name_panel_text(): string {
    if (!editing_main_model_file()) return "";
    return selected_bone_names().map((name) => name === null ? "no bone name" : `bone name: ${name} (${bone_making_text(tablet_document, name)})`).join("\n");
  }
  // The bone button opens and closes the panel (Khoa, 2026-12-14: always showing it on every
  // selection was in the way). Closed at first, not saved; the button shows only while the
  // panel has rows to show. A page without the button (an embed) keeps the panel always open.
  const bone_button = document.getElementById("bone_button") as HTMLButtonElement | null;
  let bone_name_panel_is_open = bone_button === null;
  bone_button?.addEventListener("click", () => {
    bone_name_panel_is_open = !bone_name_panel_is_open;
    bone_button.blur();
    refresh_bone_name_panel();
  });
  let bone_name_panel_shown_text = "";
  function refresh_bone_name_panel(): void {
    const text = bone_name_panel_text();
    if (bone_button !== null) {
      bone_button.hidden = text === "";
      bone_button.classList.toggle("armed", bone_name_panel_is_open);
    }
    bone_name_panel.hidden = text === "" || !bone_name_panel_is_open;
    if (text === bone_name_panel_shown_text) return;
    bone_name_panel_shown_text = text;
    if (text === "") return;
    const rows = selected_bone_names().map((name) => {
      const row = document.createElement("div");
      row.className = "bone_row";
      if (name === null) {
        const empty = document.createElement("span");
        empty.className = "empty";
        empty.textContent = "no bone name";
        row.append(empty);
        return row;
      }
      const label = document.createElement("span");
      label.textContent = `bone name: ${name}`;
      const making = document.createElement("span");
      making.className = "bone_making";
      making.textContent = bone_making_text(tablet_document, name);
      const select_button = document.createElement("button");
      select_button.textContent = "select the whole bone";
      select_button.title = `select every line named ${name}`;
      select_button.addEventListener("click", () => {
        select_whole_bone(name);
        select_button.blur();
      });
      row.append(label, making, select_button);
      return row;
    });
    bone_name_panel_rows.replaceChildren(...rows);
  }
  // Selects every line named `bone_name`, in document order (the first is the primary); no
  // patch, no vertex. The side the selection is shown on stays.
  function select_whole_bone(bone_name: string): void {
    const stroke_ids = tablet_document.strokes.filter((stroke) => stroke.converted_from_reference_bone === bone_name).map((stroke) => stroke.id);
    if (stroke_ids.length === 0) return;
    selected_patch = null;
    extra_patch = null;
    selected_vertex = null;
    extra_vertex = null;
    edit_state = begin_edit_state(stroke_ids[0]);
    extra_selection = stroke_ids.slice(1);
    request_render();
  }
  // Gives the selected lines and patches the bone name `bone_name`, or with null no bone name
  // and is_set_to_no_bone (the automatic naming then leaves them alone). One undo step; its end
  // (end_edit_step) marks the bones that lost or gained a piece "edited by hand".
  // A patch that lists a changed line, not itself selected, follows its lines: it gets the
  // name when all its lines now carry that one name, and "no bone" when all its lines are set
  // to no bone. A patch whose lines are mixed keeps what it had.
  function set_bone_of_selection(bone_name: string | null): void {
    const set_piece = (piece: { converted_from_reference_bone?: string; is_set_to_no_bone?: true }): void => {
      if (bone_name === null) {
        delete piece.converted_from_reference_bone;
        piece.is_set_to_no_bone = true;
      } else {
        piece.converted_from_reference_bone = bone_name;
        delete piece.is_set_to_no_bone;
      }
    };
    const stroke_ids = new Set(selected_strokes());
    const patches = selected_patches();
    begin_history_step(history, tablet_document);
    for (const stroke of tablet_document.strokes) if (stroke_ids.has(stroke.id)) set_piece(stroke);
    for (const patch of patches) set_piece(patch);
    const stroke_by_id_now = new Map(tablet_document.strokes.map((stroke) => [stroke.id, stroke]));
    for (const other_patch of tablet_document.patches) {
      if (patches.includes(other_patch) || !other_patch.strokes.some((stroke_id) => stroke_ids.has(stroke_id))) continue;
      const lines = other_patch.strokes.map((stroke_id) => stroke_by_id_now.get(stroke_id)!);
      const all_carry_the_name = bone_name !== null && lines.every((line) => line.converted_from_reference_bone === bone_name);
      const all_set_to_no_bone = bone_name === null && lines.every((line) => line.is_set_to_no_bone === true);
      if (all_carry_the_name || all_set_to_no_bone) set_piece(other_patch);
    }
    const pieces = [...[...stroke_ids].map((stroke_id) => `stroke ${stroke_id}`), ...patches.map((patch) => `patch ${patch.id}`)];
    end_edit_step(`set bone ${bone_name ?? NO_BONE} on ${pieces.join(" ")}`);
    request_render();
  }

  function resize_canvas_to_display(): void {
    let canvas_pixels_per_css_pixel = window.devicePixelRatio;
    if (low_res_look_is_shown()) canvas_pixels_per_css_pixel = Math.min(canvas_pixels_per_css_pixel, LOW_RES_LOOK_PIXEL_ROWS / canvas.clientHeight);
    canvas.width = Math.round(canvas.clientWidth * canvas_pixels_per_css_pixel);
    canvas.height = Math.round(canvas.clientHeight * canvas_pixels_per_css_pixel);
    gl!.viewport(0, 0, canvas.width, canvas.height);
    request_render();
  }
  window.addEventListener("resize", resize_canvas_to_display);

  // Per-frame meshes reuse one sink each so a frame allocates nothing for them.
  const stroke_sink = create_vertex_sink(1 << 15);
  // The eyeball bone's strokes: their ribbons as drawn and at the line's own depth
  // (render.ts set_eyeball_stroke_meshes).
  const eyeball_stroke_sink = create_vertex_sink(1 << 12);
  const eyeball_unpulled_stroke_sink = create_vertex_sink(1 << 12);
  const surface_sink = create_vertex_sink(1 << 15);
  // The drawn strokes' ribbons the graphics card finishes (card_stroke_ribbons.ts): every
  // stroke side the card can draw, kept across frames; the stroke sink gets the rest.
  const card_stroke_ribbons = create_card_stroke_ribbons();
  let border_pieces_on_card = true;
  // The patch outlines of the frame, widened on the graphics card (card_stroke_ribbons.ts OutlineCardRibbons).
  const outline_card_ribbons = create_outline_card_ribbons();
  // What render_now last drew with, for debug_draw_without_lines.
  let last_frame_drawn: DrawnFrame | null = null; // the main view's
  // The run of vertices each drawn thing puts in the sinks, kept only while
  // debug_what_is_drawn_at builds its frame (what_is_drawn.ts); null on every other frame.
  let drawn_thing_tags: DrawnThingTag[] | null = null;
  // The border piece whose ribbons are going into the stroke sink now: border_piece_look_of
  // is asked for each piece's look right before the piece is appended.
  let open_border_piece_tag: DrawnThingTag | null = null;
  // A line's run in `sink` from `start` to the sink's end now; an eyeball line also has its
  // unpulled ribbon in `unpulled_sink` from `unpulled_start`.
  function drawn_line_tag(
    kind: DrawnThingKind, id: number, is_mirror_copy: boolean, sink: VertexSink, start: number, unpulled_sink: VertexSink | null, unpulled_start: number,
  ): DrawnThingTag {
    return {
      kind,
      id,
      is_mirror_copy,
      side_centers: null,
      is_skin: false,
      sink,
      floats_per_vertex: FLOATS_PER_VERTEX,
      start,
      end: sink.length,
      unpulled_sink,
      unpulled_start,
    };
  }
  // A fill's run in the surface sink from `start` to the sink's end now.
  function drawn_fill_tag(kind: DrawnThingKind, id: number, is_mirror_copy: boolean, is_skin: boolean, start: number): DrawnThingTag {
    return {
      kind,
      id,
      is_mirror_copy,
      side_centers: null,
      is_skin,
      sink: surface_sink,
      floats_per_vertex: FLOATS_PER_SHADED_VERTEX,
      start,
      end: surface_sink.length,
      unpulled_sink: null,
      unpulled_start: 0,
    };
  }
  function close_border_piece_tag(): void {
    if (open_border_piece_tag === null) return;
    open_border_piece_tag.end = stroke_sink.length;
    open_border_piece_tag = null;
  }

  // TOUR pen-stroke-to-ribbon/one-ribbon-per-stroke
  // The stroke mesh is not kept between frames: it is built again every frame
  // from the whole document, because a ribbon faces the camera and so changes
  // whenever the camera moves. So the new line needs no mesh step of its own:
  // the next frame finds it in `tablet_document.strokes`. Each stroke becomes
  // one ribbon per side it is drawn on, and all of them, with the contours, go
  // into one vertex sink that is uploaded at the end.
  function rebuild_stroke_mesh(highlighted_stroke: StrokeId | null): void {
    const setup_started_ms = performance.now();
    const vertices = stroke_sink;
    reset_vertex_sink(vertices);
    reset_vertex_sink(eyeball_stroke_sink);
    reset_vertex_sink(eyeball_unpulled_stroke_sink);
    const selected_vertex_pin = selected_vertex === null ? null : pin_by_vertex(drawn_document, selected_vertex);
    let selected_pin_is_shown_mirrored = false;
    if (selected_vertex_pin !== null) {
      selected_pin_is_shown_mirrored = selected_vertex_is_shown_mirrored(selected_vertex_pin.vertex, drawn_mirrored_vertex_positions());
    }
    const hot_item_is_on_mirrored_side = hot_item !== null && hot_item.is_mirrored_side;
    strokes_drawn_on_stored_side.clear();
    strokes_drawn_on_mirrored_side.clear();
    const eye = camera_eye(drawn_view.camera);
    // The card draws the stroke sides it can, except on debug_what_is_drawn_at's frame,
    // which tags each line's vertices in the stroke sink: there every stroke goes in it.
    const card_draws_strokes = drawn_thing_tags === null;
    if (card_draws_strokes) begin_card_ribbon_frame(card_stroke_ribbons);
    begin_outline_card_frame(outline_card_ribbons);
    // The camera every line of this frame is drawn for: it carries the pixel limit, if any.
    let line_camera = drawn_view.camera;
    if (!is_picture_view && !style_mode_is_on()) line_camera = camera_with_pixel_limit(drawn_view.camera, EDIT_VIEW_PIXEL_LIMIT, drawn_view.canvas.clientHeight);
    set_card_ribbon_camera(renderer, ribbon_camera_basis(line_camera), card_draws_strokes);
    add_frame_timing("strokes.setup", setup_started_ms);
    let pull_borders = NO_PULL_BORDERS;
    if (!is_simple_view) pull_borders = timed("frame.outline_pull_borders", () => current_outline_pull_borders());
    // The lowest width drawn, of every line in the edit view and of a line shown for picking
    // in the picture view: the default width in the edit view outside style mode, else the
    // width that is HAIRLINE_PIXELS across (a drawn line is its width across, in meters).
    let lowest_drawn_width = EDIT_VIEW_LOWEST_DRAWN_WIDTH;
    if (is_picture_view || style_mode_is_on()) {
      const world_units_per_pixel = camera_world_units_per_pixel(drawn_view.camera, drawn_view.canvas.clientHeight);
      const hairline_width = HAIRLINE_PIXELS * world_units_per_pixel;
      // Never above the default width: seen from far away the hairline is wider than it,
      // and a thin line must not be drawn wider than the edit view outside style mode does.
      lowest_drawn_width = Math.min(EDIT_VIEW_LOWEST_DRAWN_WIDTH, hairline_width);
    }
    // Where the loop's time goes (debug_frame_timings `strokes.*`): performance.now() stamps
    // between its phases, summed here and added once after the loop, so ~1900 strokes cost
    // no closures. `strokes.flags` is what is left of `strokes.loop`: the skipped strokes and
    // the side, hot and selection tests before a stroke is known to be drawn.
    let look_ms = 0;
    let bone_ms = 0;
    let pull_borders_of_stroke_ms = 0;
    let ribbon_ms = 0;
    const ribbon_points_ms_before = ribbon_milliseconds.points;
    const ribbon_samples_ms_before = ribbon_milliseconds.samples;
    const ribbon_triangles_ms_before = ribbon_milliseconds.triangles;
    const loop_started_ms = performance.now();
    for (const stroke of drawn_document.strokes) {
      if (!layer_is_drawn(stroke.layer)) continue;
      if (stroke.is_hidden === true) continue;
      // Hot, selected and pin host are each shown on one side: the hot stroke on the side
      // under the pen, a selected stroke and the selected pin's host on the selection's side
      // (plan-tablet-select-mirrored-side Q3). A stroke with no mirrored picture shows them
      // where it is.
      const has_mirrored_picture = stroke_mirrored_picture_is_drawn(stroke);
      const highlighted = stroke.id === highlighted_stroke || extra_selection.includes(stroke.id);
      const highlighted_side_is_mirrored = selected_stroke_is_shown_mirrored(stroke);
      const is_highlighted_on_stored_side = highlighted && !highlighted_side_is_mirrored;
      const is_highlighted_on_mirrored_side = highlighted && highlighted_side_is_mirrored;
      const is_pin_host = selected_vertex_pin !== null && selected_vertex_pin.host_stroke === stroke.id;
      const pin_host_side_is_mirrored = selected_pin_is_shown_mirrored && has_mirrored_picture;
      const is_pin_host_on_stored_side = is_pin_host && !pin_host_side_is_mirrored;
      const is_pin_host_on_mirrored_side = is_pin_host && pin_host_side_is_mirrored;
      const hot = hot_item !== null && hot_item.kind === "stroke" && hot_item.stroke_id === stroke.id;
      const is_hot_on_mirrored_side = hot && hot_item_is_on_mirrored_side;
      const is_hot_on_stored_side = hot && !hot_item_is_on_mirrored_side;
      // The picture view draws the always-drawn strokes, on both sides; every other stroke
      // is still picked, and is drawn on a side only while it is hot or selected there.
      // The contours below are drawn either way
      // (plan-head-picture-from-contours-and-chosen-lines Q1, Q2).
      // A stroke is also drawn whole on a side while the eye is within its limit on that
      // side, each side on its own (stroke_is_drawn_whole_in_picture,
      // plan-stroke-drawn-by-camera-angle); re-tested every frame, so a camera move counts.
      let is_in_picture_on_stored_side = true;
      let is_in_picture_on_mirrored_side = true;
      // An inhibited stroke is never drawn whole in the picture view; the edit view draws
      // it faint, in the highlight colors while hot or selected.
      const is_inhibited = stroke_is_inhibited(stroke);
      if (is_picture_view && is_inhibited) {
        is_in_picture_on_stored_side = false;
        is_in_picture_on_mirrored_side = false;
      } else if (is_picture_view) {
        is_in_picture_on_stored_side = stroke_is_drawn_whole_in_picture(stroke, drawn_document, eye, /* is_mirrored_side */ false);
        is_in_picture_on_mirrored_side = stroke_is_drawn_whole_in_picture(stroke, drawn_document, eye, /* is_mirrored_side */ true);
      }
      // The picked number is style mode's, which works on the stored side.
      const has_picked_number = picked_profile_number !== null && picked_profile_number.stroke_id === stroke.id;
      const is_shown_for_picking_on_stored_side = is_hot_on_stored_side || is_highlighted_on_stored_side || has_picked_number;
      const is_shown_for_picking_on_mirrored_side = is_hot_on_mirrored_side || is_highlighted_on_mirrored_side;
      const is_drawn_on_stored_side = is_in_picture_on_stored_side || is_shown_for_picking_on_stored_side;
      const is_drawn_on_mirrored_side = has_mirrored_picture && (is_in_picture_on_mirrored_side || is_shown_for_picking_on_mirrored_side);
      if (!is_drawn_on_stored_side && !is_drawn_on_mirrored_side) continue;
      const look_started_ms = performance.now();
      // The stroke's own color and fade: what a side shows while it is neither hot,
      // selected, nor the host of the selected pin there.
      let own_color = stroke_own_color(stroke);
      const own_profiles = frame_stroke_profiles(stroke);
      let own_fades = own_profiles.fades;
      if (is_inhibited) {
        own_color = INHIBITED_STROKE_COLOR;
        own_fades = null;
      }
      // Style mode in the edit view tells an untouched line from a touched one: the touched
      // line keeps its own color and fade, as it is rendered. The picture view draws
      // both as they are.
      const is_shown_as_untouched = !is_picture_view && style_mode_is_on() && !is_inhibited && !stroke_is_touched(stroke);
      if (is_shown_as_untouched) {
        own_color = UNTOUCHED_STROKE_COLOR;
        own_fades = null;
      }
      // The picture view draws the real widths, with a hairline at least on a line shown for picking.
      const own_widths = own_profiles.widths;
      let stored_side_widths = own_widths;
      let mirrored_side_widths = own_widths;
      if (!is_picture_view || is_shown_for_picking_on_stored_side) stored_side_widths = widths_with_lowest_drawn_width(own_widths, lowest_drawn_width);
      if (!is_picture_view || is_shown_for_picking_on_mirrored_side) mirrored_side_widths = widths_with_lowest_drawn_width(own_widths, lowest_drawn_width);
      let stored_side_color = own_color;
      let stored_side_fades = own_fades;
      let mirrored_side_color = own_color;
      let mirrored_side_fades = own_fades;
      // The line with the picked number: its own color on both sides, with HOT_COLOR mixed in
      // where the number acts while it is only hovered (a fade number acts along the line as
      // the width number of the same index does).
      let tint: RibbonTint | null = null;
      if (picked_profile_number !== null && has_picked_number) {
        if (!picked_profile_number.is_being_changed) tint = { color: HOT_COLOR, width_index: picked_profile_number.number.index };
      } else {
        if (is_hot_on_stored_side) {
          stored_side_color = HOT_COLOR;
          stored_side_fades = null;
        } else if (is_highlighted_on_stored_side) {
          stored_side_color = HIGHLIGHT_COLOR;
          stored_side_fades = null;
        } else if (is_pin_host_on_stored_side) {
          stored_side_color = mixed_color(own_color, PIN_HOST_STROKE_TINT, PIN_HOST_STROKE_TINT_AMOUNT);
        }
        if (is_hot_on_mirrored_side) {
          mirrored_side_color = HOT_COLOR;
          mirrored_side_fades = null;
        } else if (is_highlighted_on_mirrored_side) {
          mirrored_side_color = HIGHLIGHT_COLOR;
          mirrored_side_fades = null;
        } else if (is_pin_host_on_mirrored_side) {
          mirrored_side_color = mixed_color(own_color, PIN_HOST_STROKE_TINT, PIN_HOST_STROKE_TINT_AMOUNT);
        }
      }
      // A line on the eyeball bone (both ends on it) goes into the eyeball sinks, on both
      // sides, whatever its look: it has no head start against the skin (render.ts
      // draw_eyeball_lines), so it is also built at its own depth.
      const bone_started_ms = performance.now();
      look_ms += bone_started_ms - look_started_ms;
      const is_on_eyeball_bone = bone_is_eyeball(stroke_handle_bone_id(stroke, drawn_document));
      let line_sink = vertices;
      if (is_on_eyeball_bone) line_sink = eyeball_stroke_sink;
      let unpulled_line_sink: VertexSink | null = null;
      if (is_on_eyeball_bone) unpulled_line_sink = eyeball_unpulled_stroke_sink;
      let phase_started_ms = performance.now();
      bone_ms += phase_started_ms - bone_started_ms;
      if (is_drawn_on_stored_side) {
        const line_start = line_sink.length;
        const unpulled_line_start = eyeball_unpulled_stroke_sink.length;
        const stored_side_pull_borders = outline_pull_borders_of_stroke(pull_borders, stroke.id, /* is_mirrored_side */ false);
        const ribbon_started_ms = performance.now();
        pull_borders_of_stroke_ms += ribbon_started_ms - phase_started_ms;
        const is_drawn_by_card = card_draws_strokes && !is_on_eyeball_bone
          && add_card_ribbon(card_stroke_ribbons, stroke, drawn_document, /* is_mirrored_side */ false, stored_side_color, stored_side_widths, stored_side_fades, tint, stored_side_pull_borders);
        if (!is_drawn_by_card) append_stroke_ribbon(stroke, drawn_document, line_camera, stored_side_color, stored_side_widths, stored_side_fades, tint, /* is_mirrored_side */ false, line_sink, stored_side_pull_borders);
        if (is_on_eyeball_bone) {
          append_stroke_ribbon(stroke, drawn_document, line_camera, stored_side_color, stored_side_widths, stored_side_fades, tint, /* is_mirrored_side */ false, eyeball_unpulled_stroke_sink, null, /* has_depth_pull */ false);
        }
        strokes_drawn_on_stored_side.add(stroke.id);
        if (drawn_thing_tags !== null) drawn_thing_tags.push(drawn_line_tag("stroke", stroke.id, /* is_mirror_copy */ false, line_sink, line_start, unpulled_line_sink, unpulled_line_start));
        phase_started_ms = performance.now();
        ribbon_ms += phase_started_ms - ribbon_started_ms;
      }
      if (is_drawn_on_mirrored_side) {
        const line_start = line_sink.length;
        const unpulled_line_start = eyeball_unpulled_stroke_sink.length;
        const mirrored_side_pull_borders = outline_pull_borders_of_stroke(pull_borders, stroke.id, /* is_mirrored_side */ true);
        const ribbon_started_ms = performance.now();
        pull_borders_of_stroke_ms += ribbon_started_ms - phase_started_ms;
        const is_drawn_by_card = card_draws_strokes && !is_on_eyeball_bone
          && add_card_ribbon(card_stroke_ribbons, stroke, drawn_document, /* is_mirrored_side */ true, mirrored_side_color, mirrored_side_widths, mirrored_side_fades, tint, mirrored_side_pull_borders);
        if (!is_drawn_by_card) append_stroke_ribbon(stroke, drawn_document, line_camera, mirrored_side_color, mirrored_side_widths, mirrored_side_fades, tint, /* is_mirrored_side */ true, line_sink, mirrored_side_pull_borders);
        if (is_on_eyeball_bone) {
          append_stroke_ribbon(stroke, drawn_document, line_camera, mirrored_side_color, mirrored_side_widths, mirrored_side_fades, tint, /* is_mirrored_side */ true, eyeball_unpulled_stroke_sink, null, /* has_depth_pull */ false);
        }
        strokes_drawn_on_mirrored_side.add(stroke.id);
        if (drawn_thing_tags !== null) drawn_thing_tags.push(drawn_line_tag("stroke", stroke.id, /* is_mirror_copy */ true, line_sink, line_start, unpulled_line_sink, unpulled_line_start));
        ribbon_ms += performance.now() - ribbon_started_ms;
      }
    }
    const loop_ms = performance.now() - loop_started_ms;
    add_frame_milliseconds("strokes.loop", loop_ms);
    add_frame_milliseconds("strokes.flags", loop_ms - look_ms - bone_ms - pull_borders_of_stroke_ms - ribbon_ms);
    add_frame_milliseconds("strokes.look", look_ms);
    add_frame_milliseconds("strokes.bone", bone_ms);
    add_frame_milliseconds("strokes.pull_borders", pull_borders_of_stroke_ms);
    add_frame_milliseconds("strokes.ribbon", ribbon_ms);
    add_frame_milliseconds("strokes.ribbon.points", ribbon_milliseconds.points - ribbon_points_ms_before);
    add_frame_milliseconds("strokes.ribbon.samples", ribbon_milliseconds.samples - ribbon_samples_ms_before);
    add_frame_milliseconds("strokes.ribbon.triangles", ribbon_milliseconds.triangles - ribbon_triangles_ms_before);
    const spheres_started_ms = performance.now();
    // Every sphere's outline, like the contours (plan-head-eye-holes-and-cornea.md step 1),
    // except in the picture view the opaque eyeball's: there the lids and the transparent
    // cornea's outline draw the eye, and the opaque ball's edge would show in the eye's
    // corners. A sphere not on the eyeball bone keeps its outline in both views.
    const sphere_outline_sinks: SphereOutlineSinks = { line_sink: vertices, eyeball_line_sink: eyeball_stroke_sink, eyeball_unpulled_line_sink: eyeball_unpulled_stroke_sink };
    for (const sphere of drawn_spheres()) {
      const is_opaque_eyeball = sphere.transparent !== true && sphere_is_on_eyeball(sphere, drawn_document);
      if (is_picture_view && is_opaque_eyeball) continue;
      const sphere_outline_color = stroke_color_of_layer(sphere.layer);
      // As append_sphere_outline_ribbons picks its sinks.
      const outline_is_on_eyeball_bone = sphere_is_on_eyeball(sphere, drawn_document);
      let outline_sink = vertices;
      let unpulled_outline_sink: VertexSink | null = null;
      if (outline_is_on_eyeball_bone) outline_sink = eyeball_stroke_sink;
      if (outline_is_on_eyeball_bone) unpulled_outline_sink = eyeball_unpulled_stroke_sink;
      const outline_start = outline_sink.length;
      const unpulled_outline_start = eyeball_unpulled_stroke_sink.length;
      append_sphere_outline_ribbons(sphere, drawn_document, line_camera, sphere_outline_color, mirrored_side_is_drawn_now(), sphere_outline_sinks);
      if (drawn_thing_tags !== null) {
        const tag = drawn_line_tag("sphere_outline", sphere.id, /* is_mirror_copy */ false, outline_sink, outline_start, unpulled_outline_sink, unpulled_outline_start);
        tag.side_centers = sphere_drawn_sides(sphere, drawn_document, mirrored_side_is_drawn_now());
        drawn_thing_tags.push(tag);
      }
    }
    add_frame_timing("strokes.spheres", spheres_started_ms);
    if (!is_simple_view) timed("frame.contours", () => append_contour_ribbons(line_camera, pull_borders, vertices));
    timed("frame.upload", () => {
      if (card_draws_strokes) timed("frame.upload.card", () => finish_card_ribbon_frame(card_stroke_ribbons, renderer));
      timed("frame.upload.outlines", () => set_outline_card_ribbons(
        renderer, outline_card_ribbons.geometry, outline_card_ribbons.colors, outline_card_ribbons.vertex_count,
        outline_card_ribbons.indices, outline_card_ribbons.index_count, card_draws_strokes,
      ));
      timed("frame.upload.strokes", () => set_stroke_mesh(renderer, vertex_sink_view(vertices)));
      timed("frame.upload.eyeball", () => set_eyeball_stroke_meshes(renderer, vertex_sink_view(eyeball_stroke_sink), vertex_sink_view(eyeball_unpulled_stroke_sink)));
    });
  }

  // The outline pull's pieces for this frame's patches (outline_pull_borders), built again
  // when a patch's geometry, its mirroring or its layer's visibility changed.
  function current_outline_pull_borders(): OutlinePullBorders {
    frame_outline_pull_geometries.length = 0;
    frame_outline_pull_mirroring.length = 0;
    for (const patch of drawn_document.patches) {
      let geometry: PatchGeometry | null = null;
      if (layer_is_drawn(patch_layer(patch, drawn_document))) geometry = cached_patch_geometry(document_patch_geometry_cache(drawn_document), patch, drawn_document);
      frame_outline_pull_geometries.push(geometry);
      frame_outline_pull_mirroring.push(patch_mirrored_picture_is_drawn(patch));
    }
    const kept = outline_pull_borders_by_document.get(drawn_document);
    if (kept !== undefined && patch_geometry_lists_match(frame_outline_pull_geometries, frame_outline_pull_mirroring, kept.geometries, kept.mirroring)) {
      return kept.outline_pull_borders;
    }
    const surfaces: BorderSurface[] = [];
    for (let index = 0; index < frame_outline_pull_geometries.length; index++) {
      const geometry = frame_outline_pull_geometries[index];
      if (geometry === null) continue;
      surfaces.push({ fill: geometry.fill, grid: geometry.grid, partials: cached_surface_partials(geometry.grid), is_mirrored_side: false });
      if (!frame_outline_pull_mirroring[index]) continue;
      const mirrored_grid = cached_mirrored_grid(geometry);
      surfaces.push({ fill: geometry.fill, grid: mirrored_grid, partials: cached_surface_partials(mirrored_grid), is_mirrored_side: true });
    }
    const built = outline_pull_borders_of(surfaces);
    outline_pull_borders_by_document.set(drawn_document, {
      outline_pull_borders: built, geometries: frame_outline_pull_geometries.slice(), mirroring: frame_outline_pull_mirroring.slice(),
    });
    return built;
  }

  // Computed contours share the stroke mesh so they get the same depth bias
  // and draw order as drawn strokes; they are derived per frame, never stored in the
  // document (a patch side's ribbons are kept between frames only while nothing they come
  // from changed: kept_contour_ribbons).
  // `line_camera`: the camera with this frame's pixel limit. `pull_borders`: this frame's
  // outline pull pieces.
  function append_contour_ribbons(line_camera: OrbitCamera, pull_borders: OutlinePullBorders, vertices: VertexSink): void {
    const eye = camera_eye(line_camera);
    const camera_key = contour_camera_key_of(line_camera);
    // kept_border_pieces_camera is the camera of the view's last frame (set below).
    const last_frame_camera = drawn_view.kept_border_pieces_camera;
    contour_camera_is_still = last_frame_camera !== null && contour_camera_keys_equal(last_frame_camera, camera_key);
    kept_contour_ribbon_stats.kept = 0;
    kept_contour_ribbon_stats.drawn = 0;
    frame_contour_geometries.length = 0;
    frame_contour_mirroring.length = 0;
    for (const patch of drawn_document.patches) {
      frame_contour_geometries.push(null);
      frame_contour_mirroring.push(false);
      const layer = patch_layer(patch, drawn_document);
      if (!layer_is_drawn(layer)) continue;
      // A flat fill has no shape to turn away from the eye: no contour line.
      if (patch.fill_color !== undefined) continue;
      const geometry = timed("contours.grids", () => cached_patch_geometry(document_patch_geometry_cache(drawn_document), patch, drawn_document));
      if (geometry === null) continue;
      const is_mirrored = patch_mirrored_picture_is_drawn(patch);
      frame_contour_geometries[frame_contour_geometries.length - 1] = geometry;
      frame_contour_mirroring[frame_contour_mirroring.length - 1] = is_mirrored;
      const grid = geometry.grid;
      const color = stroke_color_of_layer(layer);
      // Width and fade from the patch's boundary strokes (plan Q8), the same on both sides.
      const blend = timed("contours.widths", () => cached_contour_width_blend(contour_width_blends, geometry.fill, grid, drawn_document));
      const contour_start = vertices.length;
      append_patch_side_contour_ribbons(grid, blend, color, eye, line_camera, camera_key, vertices);
      if (drawn_thing_tags !== null) drawn_thing_tags.push(drawn_line_tag("patch_contour", patch.id, /* is_mirror_copy */ false, vertices, contour_start, null, 0));
      if (is_mirrored) {
        const mirrored_grid = timed("contours.grids", () => cached_mirrored_grid(geometry));
        const mirrored_contour_start = vertices.length;
        append_patch_side_contour_ribbons(mirrored_grid, blend, color, eye, line_camera, camera_key, vertices);
        if (drawn_thing_tags !== null) drawn_thing_tags.push(drawn_line_tag("patch_contour", patch.id, /* is_mirror_copy */ true, vertices, mirrored_contour_start, null, 0));
      }
    }
    // The contours lying on the strokes between patches (boundary_contour.ts).
    let border_contours_build = border_contours_by_document.get(drawn_document);
    if (border_contours_build === undefined
      || !patch_geometry_lists_match(frame_contour_geometries, frame_contour_mirroring, border_contours_build.geometries, border_contours_build.mirroring)) {
      border_contours_build = {
        border_contours: timed("contours.borders.build", () => build_border_contours()),
        geometries: frame_contour_geometries.slice(), mirroring: frame_contour_mirroring.slice(),
      };
      border_contours_by_document.set(drawn_document, border_contours_build);
    }
    const built_border_contours = border_contours_build.border_contours;
    // Kept border pieces: none on a frame whose camera moved (keeping costs ~5 ms, and while
    // the camera turns no frame could use them), a new set on the first frame after it stood
    // still; none on the frame that keeps the tags (debug_what_is_drawn_at), which draws them anew.
    let kept_border_pieces: KeptBorderPieces | null = null;
    if (drawn_thing_tags === null) {
      const kept_camera = drawn_view.kept_border_pieces_camera;
      if (kept_camera === null || !contour_camera_keys_equal(kept_camera, camera_key)) {
        drawn_view.kept_border_pieces = kept_border_pieces_new();
        drawn_view.kept_border_pieces_camera = camera_key;
      } else {
        kept_border_pieces = drawn_view.kept_border_pieces;
      }
    }
    // Border line sides go whole to the graphics card, which cuts them (CardBorderSide); not on
    // the frame that keeps the tags, which draws them in JS.
    let card_border_side: CardBorderSide | null = null;
    if (drawn_thing_tags === null && border_pieces_on_card) {
      card_border_side = (stroke, is_mirrored_side, look, uses) => {
        const profiles = look.profiles();
        return add_card_ribbon(card_stroke_ribbons, stroke, drawn_document, is_mirrored_side, look.color, profiles.widths, profiles.fades, null, null, uses);
      };
    }
    timed("contours.borders", () => append_border_contour_ribbons(
      built_border_contours, drawn_document, line_camera, border_piece_look_of, vertices, pull_borders, kept_border_pieces, card_border_side,
    ));
    close_border_piece_tag();
  }
  // One patch side's contour chains (from `grid`, seen from `eye`) as card ribbons into
  // outline_card_ribbons, for the graphics card to widen, or its ribbons as
  // kept_contour_ribbons holds them when nothing they come from changed. The frame that keeps
  // the tags (debug_what_is_drawn_at) draws them anew in JS into `vertices`, so what it
  // reports is never a kept copy.
  function append_patch_side_contour_ribbons(
    grid: SurfaceGrid, blend: ContourWidthBlend, color: Rgb, eye: V3, line_camera: OrbitCamera, camera_key: ContourCameraKey, vertices: VertexSink,
  ): void {
    if (drawn_thing_tags !== null) {
      const tagged_chains = timed("contours.extract", () => extract_placed_contour_chains(grid, eye, cached_surface_partials(grid)));
      timed("contours.ribbons", () => append_contour_ribbons_with_blend(tagged_chains, blend, /* has_fade */ true, line_camera, color, vertices, /* has_outline_pull */ true));
      return;
    }
    const kept_contour_ribbons = drawn_view.kept_contour_ribbons;
    const kept = kept_contour_ribbons.get(grid);
    if (kept !== undefined && kept.blend === blend && kept.color === color && contour_camera_keys_equal(kept.camera, camera_key)) {
      timed("contours.kept", () => add_kept_outline_card_ribbons(outline_card_ribbons, kept.ribbons));
      kept_contour_ribbon_stats.kept++;
      return;
    }
    const chains = timed("contours.extract", () => extract_placed_contour_chains(grid, eye, cached_surface_partials(grid)));
    const first_vertex = outline_card_ribbons.vertex_count;
    const sample_counts = timed("contours.ribbons", () => add_contour_chains_to_card(chains, blend, /* has_fade */ true, color, outline_card_ribbons));
    kept_contour_ribbon_stats.drawn++;
    // While the camera moves no later frame could use the copy: made on the first still frame.
    if (!contour_camera_is_still) return;
    const ribbons = kept_outline_card_ribbons_since(outline_card_ribbons, first_vertex, sample_counts);
    kept_contour_ribbons.set(grid, { camera: camera_key, blend, color, ribbons });
  }
  // Whether this frame's patch geometries and mirroring are the ones a cached build was made from.
  function patch_geometry_lists_match(
    frame_geometries: (PatchGeometry | null)[], frame_mirroring: boolean[], built_geometries: (PatchGeometry | null)[], built_mirroring: boolean[],
  ): boolean {
    if (frame_geometries.length !== built_geometries.length) return false;
    for (let index = 0; index < frame_geometries.length; index++) {
      if (frame_geometries[index] !== built_geometries[index]) return false;
      if (frame_mirroring[index] !== built_mirroring[index]) return false;
    }
    return true;
  }
  function build_border_contours(): BorderContours {
    const surfaces: BorderSurface[] = [];
    for (let index = 0; index < frame_contour_geometries.length; index++) {
      const geometry = frame_contour_geometries[index];
      const is_mirrored = frame_contour_mirroring[index];
      if (geometry === null) continue;
      surfaces.push({ fill: geometry.fill, grid: geometry.grid, partials: cached_surface_partials(geometry.grid), is_mirrored_side: false });
      if (!is_mirrored) continue;
      const mirrored_grid = cached_mirrored_grid(geometry);
      surfaces.push({ fill: geometry.fill, grid: mirrored_grid, partials: cached_surface_partials(mirrored_grid), is_mirrored_side: true });
    }
    return border_contours_of(surfaces, drawn_document);
  }
  // A border piece is the stroke drawn in its own color and fade, on a side where
  // rebuild_stroke_mesh did not already draw it whole. A hidden stroke (is_hidden) gets
  // no border piece, in either view.
  function border_piece_look_of(stroke: Stroke, is_mirrored_side: boolean): BorderPieceLook | null {
    if (drawn_thing_tags !== null) {
      close_border_piece_tag();
      open_border_piece_tag = drawn_line_tag("border_piece", stroke.id, is_mirrored_side, stroke_sink, stroke_sink.length, null, 0);
      drawn_thing_tags.push(open_border_piece_tag);
    }
    if (!layer_is_drawn(stroke.layer)) return null;
    if (stroke.is_hidden === true) return null;
    const drawn_strokes = is_mirrored_side ? strokes_drawn_on_mirrored_side : strokes_drawn_on_stored_side;
    if (drawn_strokes.has(stroke.id)) return null;
    return {
      color: stroke_own_color(stroke),
      profiles: () => frame_stroke_profiles(stroke),
    };
  }
  // The stroke's width and fade profiles (stroke_width_profile, stroke_fade_profile_or_null),
  // read once per document version while a frame is drawn: a pinned end reads its host's, and
  // a camera move changes none of them. Callers only read the arrays.
  function frame_stroke_profiles(stroke: Stroke): FrameStrokeProfiles {
    const version = trusted_version_of_strokes(drawn_document, [stroke]);
    const kept = frame_stroke_profiles_by_stroke.get(stroke);
    if (kept !== undefined && version !== null && kept.version === version) return kept;
    const profiles = { version, widths: stroke_width_profile(drawn_document, stroke), fades: stroke_fade_profile_or_null(drawn_document, stroke) };
    frame_stroke_profiles_by_stroke.set(stroke, profiles);
    return profiles;
  }
  function stroke_own_color(stroke: Stroke): Rgb {
    if (stroke.line_color !== undefined) return stroke.line_color;
    return stroke_color_of_layer(stroke.layer);
  }
  // The line color of a layer: other layers draw in their own color while editing, but the
  // picture view draws every layer's lines alike (Khoa, 2026-12-18: no orange in the picture).
  function stroke_color_of_layer(layer: Layer): Rgb {
    if (layer !== active_layer && !is_picture_view) return OTHER_LAYER_STROKE_COLOR;
    return STROKE_COLOR;
  }
  // Those of a turned copy's surface that does not bend, from its surface at rest; null for any other.
  function surface_partials_from_rest(grid: SurfaceGrid): SurfacePartials | null {
    const from_rest = surface_from_rest_of_grid(grid);
    if (from_rest === undefined || from_rest.surface_turn.kind === "bends") return null;
    const at_rest = cached_surface_partials(from_rest.grid_at_rest);
    if (from_rest.surface_turn.kind === "stays") return at_rest;
    return surface_partials_moved(at_rest, grid, from_rest.surface_turn.turn);
  }
  // Keyed on the grid object: invalidating the patch geometry cache makes new grids, so a
  // stale entry is never looked up again (and the WeakMap lets it go).
  function cached_surface_partials(grid: SurfaceGrid): SurfacePartials {
    const cached = surface_partials_by_grid.get(grid);
    if (cached !== undefined) return cached;
    const partials = surface_partials_from_rest(grid) ?? surface_partials(grid);
    surface_partials_by_grid.set(grid, partials);
    return partials;
  }

  // The fills carry base colors and normals and the shader lights them from the camera,
  // so the uploaded mesh depends on the document, the selected and hot patch, the "surf"
  // button, the layer toggles and the picture view, never on the camera. Each of those changes goes through
  // request_render; a camera-only frame changes only the hot patch, to none. So a
  // camera-only frame keeps the uploaded mesh when it was built with no hot patch.
  let surface_mesh_built_without_hot_patch = false;

  // One drawn patch's run of floats in the surface mesh and what it was written from: the
  // same geometry object (a cached geometry is never changed in place), color, flat or
  // shaded, mirrored side and difference colors give the same floats, so a frame keeps the
  // run as it is. A patch gives one slice for its stored side and, when mirrored, one for its
  // mirrored side.
  // `point_colors`: the difference colors per grid point the slice was drawn in
  // (difference_shading.ts, a cached array never changed in place), null = drawn in `color`.
  type SurfaceSlice = { geometry: PatchGeometry; color: Rgb; is_flat: boolean; is_one_level_shaded: boolean; is_drawn_on_mirrored_side: boolean; point_colors: GridPointDifferenceColors | null; start: number; end: number };
  // The slices the surface buffer holds now, in mesh order (the sink holds the same
  // floats: only rebuild_surface_mesh writes it); null while the buffer holds no known
  // slices (nothing uploaded yet), so the next upload is whole.
  let uploaded_surface_slices: SurfaceSlice[] | null = null;
  // The floats of a posed copy's patch as last written, to copy into the sink when the loop comes
  // back to the pose. Used only while color and shading are the same; a new geometry has none.
  // Not for difference colors, and not for the stored document, whose slices above mostly stay.
  type KeptSurfaceFloats = { color: Rgb; is_flat: boolean; is_one_level_shaded: boolean; floats: Float32Array };
  const kept_surface_floats_by_geometry = new WeakMap<PatchGeometry, KeptSurfaceFloats>();

  function rebuild_surface_mesh(): void {
    const vertices = surface_sink;
    reset_vertex_sink(vertices);
    const hot_patch = hot_item !== null && hot_item.kind === "patch" ? hot_item.patch : null;
    surface_mesh_built_without_hot_patch = hot_patch === null;
    const previous_slices = uploaded_surface_slices;
    const slices: SurfaceSlice[] = [];
    const changed_ranges: FloatRange[] = [];
    const mark_changed = (start: number, end: number): void => {
      const last = changed_ranges[changed_ranges.length - 1];
      if (last !== undefined && last.end === start) last.end = end;
      else changed_ranges.push({ start, end });
    };
    // The skin: the vertices of every patch and sphere not on the eyeball bone, while the
    // surfaces are on (render.ts set_skin_surface_ranges). Adjacent runs are joined.
    const skin_ranges: VertexRange[] = [];
    const mark_skin = (start: number, end: number): void => {
      const first = start / FLOATS_PER_SHADED_VERTEX;
      const count = (end - start) / FLOATS_PER_SHADED_VERTEX;
      if (count === 0) return;
      const last = skin_ranges[skin_ranges.length - 1];
      if (last !== undefined && last.first + last.count === first) last.count += count;
      else skin_ranges.push({ first, count });
    };
    // Writes the patch's floats unless the slice at the same place last frame was written
    // from the same inputs: then its floats are still in the sink and in the buffer.
    // A skin slice (`is_skin`) is also marked as skin.
    const write_slice = (patch: Patch, geometry: PatchGeometry, color: Rgb, is_flat: boolean, is_drawn_on_mirrored_side: boolean, is_skin: boolean, point_colors: GridPointDifferenceColors | null, write: () => void): void => {
      // A flat fill is written with one-level shading in the picture view when it is the
      // patch's background-color fill (it has no fill color of its own).
      const is_one_level_shaded = is_flat && is_picture_view && patch.fill_color === undefined;
      const start = vertices.length;
      const previous = previous_slices === null ? undefined : previous_slices[slices.length];
      const is_unchanged = previous !== undefined
        && previous.start === start
        && previous.geometry === geometry
        && previous.color.r === color.r && previous.color.g === color.g && previous.color.b === color.b
        && previous.is_flat === is_flat
        && previous.is_one_level_shaded === is_one_level_shaded
        && previous.is_drawn_on_mirrored_side === is_drawn_on_mirrored_side
        && previous.point_colors === point_colors;
      if (is_unchanged) {
        vertices.length = previous.end;
      } else {
        const can_keep_floats = drawn_document !== tablet_document && !is_drawn_on_mirrored_side && point_colors === null;
        const kept = can_keep_floats ? kept_surface_floats_by_geometry.get(geometry) : undefined;
        const kept_is_same = kept !== undefined
          && kept.color.r === color.r && kept.color.g === color.g && kept.color.b === color.b
          && kept.is_flat === is_flat
          && kept.is_one_level_shaded === is_one_level_shaded;
        if (kept_is_same) {
          push_vertex_floats(vertices, kept.floats);
        } else {
          write();
          if (can_keep_floats) {
            const floats = vertices.data.slice(start, vertices.length);
            kept_surface_floats_by_geometry.set(geometry, { color: { r: color.r, g: color.g, b: color.b }, is_flat, is_one_level_shaded, floats });
          }
        }
        mark_changed(start, vertices.length);
      }
      slices.push({ geometry, color: { r: color.r, g: color.g, b: color.b }, is_flat, is_one_level_shaded, is_drawn_on_mirrored_side, point_colors, start, end: vertices.length });
      if (is_skin) mark_skin(start, vertices.length);
      if (drawn_thing_tags !== null) drawn_thing_tags.push(drawn_fill_tag("patch_fill", patch.id, is_drawn_on_mirrored_side, is_skin, start));
    };
    const selected_vertex_surface_pin = selected_vertex === null ? null : surface_pin_by_vertex(drawn_document, selected_vertex);
    let selected_surface_pin_is_shown_mirrored = false;
    if (selected_vertex_surface_pin !== null) {
      selected_surface_pin_is_shown_mirrored = selected_vertex_is_shown_mirrored(selected_vertex_surface_pin.vertex, drawn_mirrored_vertex_positions());
    }
    const hot_patch_is_on_mirrored_side = hot_item !== null && hot_item.kind === "patch" && hot_item.is_mirrored_side;
    // Difference shading (difference_shading.ts): what each layer's patches are measured
    // against, worked out once a frame.
    const difference_shading_meshes_by_layer = new Map<Layer, DifferenceShadingMeshes>();
    for (const layer of ALL_LAYERS) difference_shading_meshes_by_layer.set(layer, reference_surface_meshes_of_layer(layer));
    // The measuring is spread over frames (difference_shading.ts DifferenceShadingBudget): a
    // patch not measured yet keeps its plain look this frame, and another frame follows.
    const difference_shading_budget = new_difference_shading_budget();
    // The difference colors of one side of a patch, or null when that side keeps today's
    // look: the shade button is off; the side is marked, or flat in its own fill color; the
    // patch is not on the active layer, or is on the eyeball bone; its layer has no reference on the
    // page, or none loaded yet; every point of it is nearest to a reference with an untrusted
    // inside sign; it is not measured yet (search grids still building, or the frame's
    // measuring time spent). A null point keeps the side's own color
    // (plan-difference-shading.md Q7 A).
    const difference_colors_of_side = (grid: SurfaceGrid, meshes: ReferenceMesh[], has_difference_shading: boolean): GridPointDifferenceColors | null => {
      if (!has_difference_shading) return null;
      if (meshes.length === 0) return null;
      return timed("frame.difference_shading", () => cached_surface_grid_difference_colors(grid, meshes, difference_shading_budget)) ?? null;
    };
    drawn_document.patches.forEach((patch, index) => {
      const layer = patch_layer(patch, drawn_document);
      if (!layer_is_drawn(layer)) return;
      // The selected and hot patches, and the one the selected vertex is pinned to, are
      // each marked on one side: hot on the side under the pen, selected and pin host on
      // the selection's side, a patch with no mirrored picture where it is
      // (plan-tablet-select-mirrored-side Q3). A marked side is drawn shaded in the marked
      // color; selected wins the color, then hot.
      const has_mirrored_picture = patch_mirrored_picture_is_drawn(patch);
      const is_selected = index === selected_patch || index === extra_patch;
      const selected_side_is_mirrored = selected_patch_is_shown_mirrored(patch);
      const is_hot = index === hot_patch;
      const is_pin_host = selected_vertex_surface_pin !== null && selected_vertex_surface_pin.patch === patch.id;
      const pin_host_side_is_mirrored = selected_surface_pin_is_shown_mirrored && has_mirrored_picture;
      const stored_side_marked_color = marked_patch_color(
        is_selected && !selected_side_is_mirrored, is_hot && !hot_patch_is_on_mirrored_side, is_pin_host && !pin_host_side_is_mirrored,
      );
      const mirrored_side_marked_color = marked_patch_color(
        is_selected && selected_side_is_mirrored, is_hot && hot_patch_is_on_mirrored_side, is_pin_host && pin_host_side_is_mirrored,
      );
      // A marked side is drawn even with the surfaces off: the selected patch so the
      // selection stays visible, the hot one so the pen shows what a tap would select.
      const is_drawn_on_stored_side = surface_drawn || stored_side_marked_color !== null;
      const is_drawn_on_mirrored_side = has_mirrored_picture && (surface_drawn || mirrored_side_marked_color !== null);
      if (!is_drawn_on_stored_side && !is_drawn_on_mirrored_side) return;
      const geometry = cached_patch_geometry(document_patch_geometry_cache(drawn_document), patch, drawn_document);
      if (geometry === null) return;
      // With the surfaces off nothing is skin: the eyeball lines keep their head start
      // against the selected or hot patch, as every line does.
      const is_skin = surface_drawn && !patch_is_on_eyeball(patch, drawn_document);
      // The patch's own look: flat in its fill color when it has one; else flat in the
      // background color, or shaded while the "shade" button is on (never in the picture view).
      let fill_color = patch.fill_color;
      if (fill_color === undefined && !patches_are_shaded_now()) fill_color = BACKGROUND_COLOR;
      const own_shaded_color = layer === active_layer ? SURFACE_COLOR : OTHER_LAYER_SURFACE_COLOR;
      // The patch's own shaded look is its difference colors where it has them (a shaded
      // patch without a fill color, on the active layer, not on the eyeball bone; a marked
      // side keeps its marked color).
      const has_difference_shading = fill_color === undefined
        && layer === active_layer
        && !patch_is_on_eyeball(patch, drawn_document);
      const difference_shading_meshes = difference_shading_meshes_by_layer.get(layer)!;
      // A side with its own fill color is drawn flat in it, unless it is marked.
      if (is_drawn_on_stored_side) {
        if (fill_color !== undefined && stored_side_marked_color === null) {
          write_slice(patch, geometry, fill_color, /* is_flat */ true, /* is_drawn_on_mirrored_side */ false, is_skin, /* point_colors */ null, () => {
            if (is_picture_view && patch.fill_color === undefined) append_one_level_shaded_grid_mesh(geometry.grid, fill_color, vertices);
            else append_flat_grid_mesh_with_normals(geometry.grid, fill_color, vertices);
          });
        } else {
          const color = stored_side_marked_color ?? own_shaded_color;
          const has_stored_side_difference_shading = has_difference_shading && stored_side_marked_color === null;
          const point_colors = difference_colors_of_side(geometry.grid, difference_shading_meshes.stored_side, has_stored_side_difference_shading);
          write_slice(patch, geometry, color, /* is_flat */ false, /* is_drawn_on_mirrored_side */ false, is_skin, point_colors, () => {
            if (point_colors === null) append_patch_geometry_mesh_with_normals(geometry, color, vertices);
            else append_patch_geometry_mesh_with_normals_and_point_colors(geometry, (i, j) => point_colors[i][j] ?? color, vertices);
          });
        }
      }
      if (!is_drawn_on_mirrored_side) return;
      if (fill_color !== undefined && mirrored_side_marked_color === null) {
        write_slice(patch, geometry, fill_color, /* is_flat */ true, /* is_drawn_on_mirrored_side */ true, is_skin, /* point_colors */ null, () => {
          if (is_picture_view && patch.fill_color === undefined) append_one_level_shaded_grid_mesh(cached_mirrored_grid(geometry), fill_color, vertices);
          else append_flat_grid_mesh_with_normals(cached_mirrored_grid(geometry), fill_color, vertices);
        });
      } else {
        const color = mirrored_side_marked_color ?? own_shaded_color;
        // The mirrored side is measured where it is drawn, against its own side's meshes.
        const mirrored_grid = cached_mirrored_grid(geometry);
        const has_mirrored_side_difference_shading = has_difference_shading && mirrored_side_marked_color === null;
        const point_colors = difference_colors_of_side(mirrored_grid, difference_shading_meshes.mirrored_side, has_mirrored_side_difference_shading);
        write_slice(patch, geometry, color, /* is_flat */ false, /* is_drawn_on_mirrored_side */ true, is_skin, point_colors, () => {
          if (point_colors === null) append_grid_mesh_with_normals(mirrored_grid, color, vertices);
          else append_grid_mesh_with_normals_and_point_colors(mirrored_grid, (i, j) => point_colors[i][j] ?? color, vertices);
        });
      }
    });
    // Patches left for lack of time this frame are measured in the next one.
    if (difference_shading_budget.work_was_left) request_difference_shading_render();
    // The spheres are rebuilt from the document each frame: always written.
    const spheres_start = vertices.length;
    // The socket bowls' runs (render.ts set_inside_only_surface_ranges).
    const inside_only_ranges: VertexRange[] = [];
    if (surface_drawn) {
      for (const sphere of drawn_spheres()) {
        const sphere_start = vertices.length;
        const sphere_is_skin = !sphere_is_on_eyeball(sphere, drawn_document);
        // The stored side's grid first, then the mirrored side's (sphere_drawn_grids).
        let is_mirrored_grid = false;
        for (const grid of sphere_drawn_grids(sphere, drawn_document, mirrored_side_is_drawn_now())) {
          const grid_start = vertices.length;
          if (patches_are_shaded_now()) append_grid_mesh_with_normals(grid, SPHERE_COLOR, vertices);
          else append_flat_grid_mesh_with_normals(grid, BACKGROUND_COLOR, vertices);
          if (drawn_thing_tags !== null) drawn_thing_tags.push(drawn_fill_tag("sphere_fill", sphere.id, is_mirrored_grid, sphere_is_skin, grid_start));
          is_mirrored_grid = true;
        }
        if (sphere_is_skin) mark_skin(sphere_start, vertices.length);
        // The eyeball's socket bowl (sphere.ts socket_bowl_drawn_grids): fixed to the
        // skull, so skin, which the eyeball lines get no head start against; drawn only
        // where seen from inside (render.ts set_inside_only_surface_ranges), so its outside
        // never shows in front of the eyeball.
        const bowl_start = vertices.length;
        let is_mirrored_bowl = false;
        for (const grid of socket_bowl_drawn_grids(sphere, drawn_document, mirrored_side_is_drawn_now())) {
          const grid_start = vertices.length;
          if (patches_are_shaded_now()) append_grid_mesh_with_normals(grid, SPHERE_COLOR, vertices);
          else append_flat_grid_mesh_with_normals(grid, BACKGROUND_COLOR, vertices);
          if (drawn_thing_tags !== null) drawn_thing_tags.push(drawn_fill_tag("socket_bowl_fill", sphere.id, is_mirrored_bowl, /* is_skin */ true, grid_start));
          is_mirrored_bowl = true;
        }
        const bowl_vertex_count = (vertices.length - bowl_start) / FLOATS_PER_SHADED_VERTEX;
        if (bowl_vertex_count > 0) inside_only_ranges.push({ first: bowl_start / FLOATS_PER_SHADED_VERTEX, count: bowl_vertex_count });
      }
    }
    // The page's comparison fills (SketchpadSetup.comparison_overlay's triangles) last, written
    // every frame as the spheres are: not skin, no drawn-thing tag, not in the document.
    const comparison = setup.comparison_overlay?.();
    if (comparison !== undefined) {
      const fill = comparison.triangle_vertices;
      for (let at = 0; at + FLOATS_PER_SHADED_VERTEX <= fill.length; at += FLOATS_PER_SHADED_VERTEX) {
        const position = v3(fill[at], fill[at + 1], fill[at + 2]);
        const color = { r: fill[at + 3], g: fill[at + 4], b: fill[at + 5] };
        const normal = v3(fill[at + 6], fill[at + 7], fill[at + 8]);
        push_shaded_surface_vertex(vertices, position, color, normal);
      }
    }
    mark_changed(spheres_start, vertices.length);
    set_skin_surface_ranges(renderer, skin_ranges);
    set_inside_only_surface_ranges(renderer, inside_only_ranges);
    uploaded_surface_slices = slices;
    if (previous_slices === null) timed("frame.upload", () => set_surface_mesh(renderer, vertex_sink_view(vertices)));
    else timed("frame.upload", () => set_surface_mesh_ranges(renderer, vertex_sink_view(vertices), changed_ranges));
  }

  // The color a side of a patch is marked in: selected wins, then hot, then pin host; null
  // when the side is none of them and shows the patch's own look.
  function marked_patch_color(is_selected: boolean, is_hot: boolean, is_pin_host: boolean): Rgb | null {
    if (is_selected) return PATCH_HIGHLIGHT_COLOR;
    if (is_hot) return PATCH_HOT_COLOR;
    if (is_pin_host) return PIN_HOST_PATCH_COLOR;
    return null;
  }

  // The spheres on visible layers as grids, with their mirror images while the mirrored
  // side is drawn (mirrored_side_is_drawn_now).
  function drawn_sphere_grids(): SurfaceGrid[] {
    const grids: SurfaceGrid[] = [];
    for (const sphere of drawn_spheres()) {
      grids.push(...sphere_drawn_grids(sphere, drawn_document, mirrored_side_is_drawn_now()));
    }
    return grids;
  }

  // The eyeball's socket bowls, which are drawn as fills too, but only where seen from
  // inside (sphere.ts socket_bowl_drawn_grids: their triangles face in).
  function drawn_socket_bowl_grids(): SurfaceGrid[] {
    const grids: SurfaceGrid[] = [];
    for (const sphere of drawn_spheres()) {
      grids.push(...socket_bowl_drawn_grids(sphere, drawn_document, mirrored_side_is_drawn_now()));
    }
    return grids;
  }

  // The spheres on drawn layers (layer_is_drawn).
  function drawn_spheres(): Sphere[] {
    return drawn_document.spheres.filter((sphere) => layer_is_drawn(sphere.layer));
  }

  // The grids of every fill rebuild_surface_mesh draws while "surf" is on: patches
  // on drawn layers (layer_is_drawn) and their mirrored
  // halves (plan-tablet-pick-ignores-hidden-vertices Q5), and the spheres. The fills hide
  // vertices from picking.
  function drawn_surface_grids(): SurfaceGrid[] {
    const grids: SurfaceGrid[] = drawn_sphere_grids();
    for (const patch of drawn_document.patches) {
      if (!layer_is_drawn(patch_layer(patch, drawn_document))) continue;
      const geometry = cached_patch_geometry(document_patch_geometry_cache(drawn_document), patch, drawn_document);
      if (geometry === null) continue;
      grids.push(geometry.grid);
      if (patch_mirrored_picture_is_drawn(patch)) grids.push(cached_mirrored_grid(geometry));
    }
    return grids;
  }

  // Camera-facing round marker.
  // A disc of radius `half_size_pixels` on screen, as a triangle fan. Sized at its own depth, so
  // it is the same size near and far.
  function append_billboard_disc(
    center: V3, half_size_pixels: number, right: V3, up: V3,
    color: { r: number; g: number; b: number }, out: number[],
  ): void {
    const half_size = half_size_pixels * camera_world_units_per_pixel_at_position(drawn_view.camera, center, drawn_view.canvas.clientHeight);
    const segment_count = 16;
    const rim_point = (index: number) => {
      const angle = (index / segment_count) * Math.PI * 2;
      return v3_add(center, v3_add(v3_scale(right, Math.cos(angle) * half_size), v3_scale(up, Math.sin(angle) * half_size)));
    };
    for (let index = 0; index < segment_count; index++) {
      for (const corner of [center, rim_point(index), rim_point(index + 1)]) {
        out.push(corner.x, corner.y, corner.z, color.r, color.g, color.b);
      }
    }
  }

  // The mirrored side's bones go with the mirror picture of the lines (mirrored_side_is_drawn_now),
  // except on a document that is not mirrored: there both sides are drawn lines, so both
  // sides' bones stay, whatever the "mirror" switch says.
  function mirrored_side_bones_are_shown(): boolean {
    return drawn_document.is_mirrored_across_midline !== true || mirrored_side_is_drawn_now();
  }

  // The meshes the reference shows now, in draw order.
  function visible_reference_meshes(): ReferenceMesh[] {
    if (!reference_visible && !reference_only) return [];
    const meshes: ReferenceMesh[] = [];
    // The page's reference and body meshes (and the eyeballs) go with their layer
    // (setup.reference_mesh_layer) when they have one; hiding it leaves the other layers' bones.
    let page_meshes_are_shown = true;
    if (setup.reference_mesh_layer !== null) page_meshes_are_shown = !hidden_layers.has(setup.reference_mesh_layer);
    if (page_meshes_are_shown && reference_mesh !== null) meshes.push(reference_mesh);
    if (page_meshes_are_shown && body_mesh !== null) meshes.push(body_mesh);
    // A layer's part of the body mesh and its reference bones go with its lines: drawn while
    // the layer is not hidden.
    for (const layer of ALL_LAYERS) {
      if (hidden_layers.has(layer)) continue;
      const body_mesh_part = layer_body_mesh_parts.get(layer);
      if (body_mesh_part !== undefined) meshes.push(body_mesh_part);
      const stored_side_mesh = layer_reference_meshes_of_stored_side.get(layer);
      if (stored_side_mesh !== undefined) meshes.push(stored_side_mesh);
      const mirrored_side_mesh = layer_reference_meshes_of_mirrored_side.get(layer);
      if (mirrored_side_bones_are_shown() && mirrored_side_mesh !== undefined) meshes.push(mirrored_side_mesh);
    }
    const eyeballs_are_shown = page_meshes_are_shown && eyeball_visible;
    if (eyeballs_are_shown && eyeball_mesh !== null) meshes.push(eyeball_mesh);
    return meshes;
  }

  // The reference's vertices go to the GPU only when the meshes shown change (a load, the
  // ref or eyeball button, a layer switch or eye switch); the headlight follows the camera in the shader
  // (plan-body-reference-model.md step 2).
  function rebuild_reference_mesh(): void {
    reload_reference_meshes_when_imported_meshes_change();
    const meshes = visible_reference_meshes();
    const meshes_changed = meshes.length !== uploaded_reference_meshes.length
      || meshes.some((mesh, index) => mesh !== uploaded_reference_meshes[index]);
    if (meshes_changed) {
      uploaded_reference_vertices = reference_vertices_from_meshes(meshes);
      set_reference_model_vertices(renderer, uploaded_reference_vertices);
      uploaded_reference_meshes = meshes;
      refresh_open_cross_section_slider_ends();
    }
  }

  // The document's imported meshes shown now, in draw order. They are part of the drawing:
  // they go with their layer's lines, not with the "ref" button.
  // `posed_arm_bones`: in place of the right arm's mesh at rest while that arm is posed, else null.
  function visible_imported_meshes(): { still_meshes: ReferenceMesh[]; posed_arm_bones: ReferenceMesh | null } {
    const still_meshes: ReferenceMesh[] = [];
    let posed_arm_bones: ReferenceMesh | null = null;
    for (const layer of ALL_LAYERS) {
      if (hidden_layers.has(layer)) continue;
      const stored_side_mesh = layer_imported_meshes_of_stored_side.get(layer);
      if (stored_side_mesh !== undefined) still_meshes.push(stored_side_mesh);
      const mirrored_side_mesh = layer_imported_meshes_of_mirrored_side.get(layer);
      if (!mirrored_side_bones_are_shown() || mirrored_side_mesh === undefined) continue;
      if (layer === "arm" && shown_body_pose !== null && !right_arm_is_at_rest(shown_body_pose.right_arm)) {
        posed_arm_bones = posed_right_arm_bones_of_pose(mirrored_side_mesh, shown_body_pose);
      } else {
        still_meshes.push(mirrored_side_mesh);
      }
    }
    return { still_meshes, posed_arm_bones };
  }

  // Like rebuild_reference_mesh, for the document's imported meshes, which are always opaque.
  function rebuild_imported_mesh(): void {
    const { still_meshes, posed_arm_bones } = visible_imported_meshes();
    if (posed_arm_bones !== uploaded_posed_arm_bones) {
      const posed_meshes = posed_arm_bones === null ? [] : [posed_arm_bones];
      set_posed_arm_bones_vertices(renderer, reference_vertices_from_meshes(posed_meshes));
      uploaded_posed_arm_bones = posed_arm_bones;
    }
    const still_meshes_changed = still_meshes.length !== uploaded_imported_meshes.length
      || still_meshes.some((mesh, index) => mesh !== uploaded_imported_meshes[index]);
    if (still_meshes_changed) {
      set_imported_model_vertices(renderer, reference_vertices_from_meshes(still_meshes));
      uploaded_imported_meshes = still_meshes;
      refresh_open_cross_section_slider_ends();
    }
  }

  // The reference angle shows the same markers, but not the two kinds that are there only to
  // be grabbed in the main view: the move handle and the cut handles.
  function rebuild_edit_overlay(): void {
    const grab_handles_are_shown = drawn_view === main_view;
    const basis = camera_basis(drawn_view.camera);
    const anchor_half_pixels = ANCHOR_SIZE_PIXELS / 2;
    const handle_half_pixels = HANDLE_SIZE_PIXELS / 2;
    // The page's comparison lines first, so the editor's own markers draw over them. Its
    // triangles are fills, drawn with the patches' fills (rebuild_surface_mesh), not here.
    const comparison = setup.comparison_overlay?.();
    const line_vertices: number[] = comparison === undefined ? [] : [...comparison.line_vertices];
    const triangle_vertices: number[] = [];
    // The cross-section's box next, under every marker; its handles go last, over them all
    // (append_cut_handles).
    const box = cross_section_box();
    if (box !== null) append_cross_section_box_edges(box, triangle_vertices);

    // Vertices have no marker of their own: only the hot vertex (grown) and the
    // selected vertex (anchor-sized, in the highlight colour) draw. The selected one
    // draws on the selection's side, the hot one on the side under the pen; a vertex
    // with no mirrored picture draws where it is. Where both fall on one spot, selected wins.
    const drawn_layers = visible_layers();
    const mirrored_positions = timed("overlay.mirrored_positions", drawn_mirrored_vertex_positions);
    const hot_vertex_is_on_mirrored_side = hot_item !== null && hot_item.kind === "vertex" && hot_item.is_mirrored_side;
    const vertices_started_ms = performance.now();
    for (const vertex of drawn_document.vertices) {
      const hot = hot_item !== null && hot_item.kind === "vertex" && hot_item.vertex === vertex.id;
      const is_selected = vertex.id === selected_vertex || vertex.id === extra_vertex;
      if (!hot && !is_selected) continue;
      // NOTE: asked only for the hot and selected vertices: it walks every stroke.
      if (!vertex_is_on_layers(drawn_document, vertex.id, drawn_layers)) continue;
      const stored_position = vertex_world_position(drawn_document, vertex);
      const mirrored_position = mirrored_positions.get(vertex.id);
      const selected_side_is_mirrored = selected_vertex_is_shown_mirrored(vertex.id, mirrored_positions);
      if (is_selected) {
        let world_position = stored_position;
        if (selected_side_is_mirrored && mirrored_position !== undefined) world_position = mirrored_position;
        append_billboard_disc(world_position, anchor_half_pixels, basis.right, basis.up, SELECTED_POINT_COLOR, triangle_vertices);
      }
      const hot_side_is_mirrored = hot_vertex_is_on_mirrored_side && mirrored_position !== undefined;
      const hot_is_under_selected_disc = is_selected && hot_side_is_mirrored === selected_side_is_mirrored;
      if (hot && !hot_is_under_selected_disc) {
        let world_position = stored_position;
        if (hot_side_is_mirrored && mirrored_position !== undefined) world_position = mirrored_position;
        append_billboard_disc(world_position, handle_half_pixels * HOT_SIZE_SCALE, basis.right, basis.up, HOT_COLOR, triangle_vertices);
      }
    }
    add_frame_timing("overlay.vertices", vertices_started_ms);
    // Style mode draws no control points of the selected line: no handles, handle lines
    // or end markers (its own width tint on the line stays).
    if (edit_state === null || style_mode_is_on()) {
      // Empty unless the page has a comparison overlay (no editor line is added above).
      if (grab_handles_are_shown) append_cut_handles(triangle_vertices);
      upload_edit_overlay(line_vertices, triangle_vertices);
      return;
    }
    const selected_stroke = stroke_by_id(drawn_document, edit_state.stroke_id);
    // The control points draw on the side the selected line is shown on.
    const selected_stroke_side_is_mirrored = selected_stroke_is_shown_mirrored(selected_stroke);
    const points = stroke_drawn_control_points_of_side(selected_stroke, drawn_document, selected_stroke_side_is_mirrored);
    const push_line = (a: V3, b: V3, color: { r: number; g: number; b: number } = HANDLE_LINE_COLOR) => {
      line_vertices.push(a.x, a.y, a.z, color.r, color.g, color.b);
      line_vertices.push(b.x, b.y, b.z, color.r, color.g, color.b);
    };
    const has_one_handle = selected_stroke.has_one_handle === true;
    const single_handle_point = stroke_drawn_single_handle_point_of_side(selected_stroke, drawn_document, selected_stroke_side_is_mirrored);
    // While the pin tool is armed the handles are hidden (they read as the new vertex) and
    // a dot shows where a tap would drop the pinned vertex instead (Khoa, 2026-12-12).
    const handles_are_shown = armed_tool !== "pin";
    if (!handles_are_shown) {
      // nothing: no handle lines
    } else if (has_one_handle) {
      push_line(points.p0, single_handle_point);
      push_line(points.p3, single_handle_point);
    } else {
      push_line(points.p0, points.p1);
      push_line(points.p3, points.p2);
    }
    // The hot handle / endpoint / pin draws bigger and in HOT_COLOR, when it is hot on
    // the side these markers are drawn on (an end with no mirrored picture is on both).
    const is_hot_handle = (key: "p1" | "p2") => {
      return hot_item !== null && hot_item.kind === "handle" && hot_item.key === key && hot_item.is_mirrored_side === selected_stroke_side_is_mirrored;
    };
    const is_hot_vertex = (vertex: VertexId) => {
      if (hot_item === null || hot_item.kind !== "vertex" || hot_item.vertex !== vertex) return false;
      return hot_item.is_mirrored_side === selected_stroke_side_is_mirrored || !mirrored_positions.has(vertex);
    };
    const push_marker = (center: V3, half_size_pixels: number, color: { r: number; g: number; b: number }, hot: boolean) => {
      append_billboard_disc(
        center, hot ? half_size_pixels * HOT_SIZE_SCALE : half_size_pixels, basis.right, basis.up,
        hot ? HOT_COLOR : color, triangle_vertices,
      );
    };
    // The selected handle (the nudge keys' target) draws anchor-sized and in the selected-point
    // color, as a selected vertex does (Khoa, 2026-12-12: the size alone did not show it).
    // The other handles are white like the end points, only smaller (Khoa, 2026-12-14).
    const handle_marker_half = (is_selected: boolean) => (is_selected ? anchor_half_pixels : handle_half_pixels);
    const handle_marker_color = (is_selected: boolean) => (is_selected ? SELECTED_POINT_COLOR : ANCHOR_COLOR);
    const selected_handle = edit_state.selected_handle;
    if (!handles_are_shown) {
      const preview = pin_drop_preview_position();
      if (preview !== null) push_marker(preview, anchor_half_pixels, HOT_COLOR, false);
    } else if (has_one_handle) {
      // The single handle answers to "p1" when picked; any selected handle is this one.
      push_marker(single_handle_point, handle_marker_half(selected_handle !== null), handle_marker_color(selected_handle !== null), is_hot_handle("p1"));
    } else {
      push_marker(points.p1, handle_marker_half(selected_handle === "p1"), handle_marker_color(selected_handle === "p1"), is_hot_handle("p1"));
      push_marker(points.p2, handle_marker_half(selected_handle === "p2"), handle_marker_color(selected_handle === "p2"), is_hot_handle("p2"));
    }
    // The move handle: a purple dot on a short stem off the middle of the line. Its drag moves
    // the selected lines (Khoa, 2026-12-13: the body no longer does).
    const move_handle = handles_are_shown && grab_handles_are_shown
      ? move_handle_position(selected_stroke, drawn_document, camera, canvas, selected_stroke_side_is_mirrored)
      : null;
    if (move_handle !== null) {
      push_line(move_handle.line_middle, move_handle.handle, MOVE_HANDLE_COLOR);
      const move_handle_is_hot = hot_item !== null && hot_item.kind === "move_handle" && hot_item.is_mirrored_side === selected_stroke_side_is_mirrored;
      const move_handle_is_dragged = edit_state.moving_lines !== null;
      push_marker(move_handle.handle, anchor_half_pixels, move_handle_is_dragged ? HIGHLIGHT_COLOR : MOVE_HANDLE_COLOR, move_handle_is_hot);
    }
    // Endpoints that are smooth knots show in the knot color so it is clear the
    // neighbour handle will follow. Pinned vertices get no color of their own.
    const anchor_color = (vertex: VertexId) => {
      // A selected vertex at an end: this marker sits over its disc, so it takes its color.
      if (vertex === selected_vertex || vertex === extra_vertex) return SELECTED_POINT_COLOR;
      if (smooth_knots_at_vertex(drawn_document, vertex).length > 0) return KNOT_COLOR;
      return ANCHOR_COLOR;
    };
    push_marker(points.p0, anchor_half_pixels, anchor_color(selected_stroke.p0_vertex), is_hot_vertex(selected_stroke.p0_vertex));
    push_marker(points.p3, anchor_half_pixels, anchor_color(selected_stroke.p3_vertex), is_hot_vertex(selected_stroke.p3_vertex));
    if (grab_handles_are_shown) append_cut_handles(triangle_vertices);
    upload_edit_overlay(line_vertices, triangle_vertices);
  }

  // A segment as a band of the same screen width all along (the overlay's lines are one
  // pixel wide): a quad whose long sides are offset across the line of sight by as much as
  // `width_pixels` covers at each end's depth. The part behind the eye is cut off first.
  function append_screen_wide_segment(
    start: V3, end: V3, width_pixels: number, color: { r: number; g: number; b: number }, out: number[],
  ): void {
    // Short of the near plane (camera.ts NEAR), so no end of the band is clipped away.
    const nearest_depth = 0.01;
    const eye = camera_eye(drawn_view.camera);
    const forward = camera_basis(drawn_view.camera).forward;
    let a = start;
    let b = end;
    let depth_a = v3_dot(v3_sub(a, eye), forward);
    let depth_b = v3_dot(v3_sub(b, eye), forward);
    if (depth_a < nearest_depth && depth_b < nearest_depth) return;
    if (depth_a < nearest_depth) {
      a = v3_lerp(a, b, (nearest_depth - depth_a) / (depth_b - depth_a));
      depth_a = nearest_depth;
    }
    if (depth_b < nearest_depth) {
      b = v3_lerp(b, a, (nearest_depth - depth_b) / (depth_a - depth_b));
      depth_b = nearest_depth;
    }
    // Across the plane through the eye and the segment: across the segment on the screen.
    const across = v3_cross(v3_sub(b, a), v3_sub(a, eye));
    const across_length = v3_length(across);
    if (across_length === 0) return; // seen end-on: a point on the screen
    // camera_world_units_per_pixel is at the pivot's depth, the camera's distance.
    const half_width_per_depth = (width_pixels / 2) * camera_world_units_per_pixel(drawn_view.camera, drawn_view.canvas.clientHeight) / drawn_view.camera.distance;
    const offset_a = v3_scale(across, (half_width_per_depth * depth_a) / across_length);
    const offset_b = v3_scale(across, (half_width_per_depth * depth_b) / across_length);
    const corners = [v3_sub(a, offset_a), v3_add(a, offset_a), v3_add(b, offset_b), v3_sub(b, offset_b)];
    for (const index of [0, 1, 2, 0, 2, 3]) {
      const corner = corners[index];
      out.push(corner.x, corner.y, corner.z, color.r, color.g, color.b);
    }
  }

  // The twelve edges of the cross-section's box, over everything (the overlay draws with no
  // depth test).
  function append_cross_section_box_edges(box: CrossSection, out: number[]): void {
    // Corner `index` takes the highest x, y, z where its bit 1, 2, 4 is set.
    const corner = (index: number) => v3(
      (index & 1) !== 0 ? box.highest.x : box.lowest.x,
      (index & 2) !== 0 ? box.highest.y : box.lowest.y,
      (index & 4) !== 0 ? box.highest.z : box.lowest.z,
    );
    for (let index = 0; index < 8; index++) {
      for (const bit of [1, 2, 4]) {
        // Each edge once, from its corner with the bit clear.
        if ((index & bit) !== 0) continue;
        append_screen_wide_segment(corner(index), corner(index | bit), CROSS_SECTION_BOX_EDGE_WIDTH_PIXELS, CROSS_SECTION_BOX_COLOR, out);
      }
    }
  }

  // The cut handles shown now, each a dot ringed in dark; the hot one grows and turns
  // HOT_COLOR, as the other handles do.
  function append_cut_handles(out: number[]): void {
    const basis = camera_basis(camera);
    for (const handle of cut_handles_shown()) {
      const is_hot = handle.cut === hot_cut;
      let half_size_pixels = HANDLE_SIZE_PIXELS / 2;
      if (is_hot) half_size_pixels *= HOT_SIZE_SCALE;
      let color = HANDLE_COLOR;
      if (is_hot) color = HOT_COLOR;
      append_billboard_disc(handle.position, half_size_pixels + CUT_HANDLE_RING_PIXELS, basis.right, basis.up, CUT_HANDLE_RING_COLOR, out);
      append_billboard_disc(handle.position, half_size_pixels, basis.right, basis.up, color, out);
    }
  }

  function upload_edit_overlay(line_vertices: number[], triangle_vertices: number[]): void {
    uploaded_overlay_line_vertices = new Float32Array(line_vertices);
    uploaded_overlay_triangle_vertices = new Float32Array(triangle_vertices);
    set_overlay_lines(renderer, uploaded_overlay_line_vertices);
    set_overlay_triangles(renderer, uploaded_overlay_triangle_vertices);
  }

  // TOUR pen-stroke-to-ribbon/rubber-band-preview
  function update_preview_line(): void {
    if (line_state === null) {
      set_preview_line(renderer, new Float32Array(0));
      return;
    }
    // The straight segment the stroke will be, from the start to the end point.
    const vertices: number[] = [];
    for (const point of [line_state.start_world, line_state.end_world]) {
      vertices.push(point.x, point.y, point.z, PREVIEW_COLOR.r, PREVIEW_COLOR.g, PREVIEW_COLOR.b);
    }
    set_preview_line(renderer, new Float32Array(vertices));
  }

  // How close a pen end of the line tool must come to the centre plane, on screen, to
  // land on it (the native line tool's line_tool_midline_px).
  const LINE_TOOL_MIDLINE_SNAP_RADIUS_PIXELS = 8;

  // A new end vertex of the line tool that the pen put within
  // LINE_TOOL_MIDLINE_SNAP_RADIUS_PIXELS of the centre plane lands on it: x = 0 in its
  // bone's space, held there by the vertex's `midline` flag. Measured as the native
  // line tool does: on screen, from the end to its foot on the plane. Returns whether
  // it landed.
  function land_new_line_end_on_midline(vertex_id: VertexId): boolean {
    const vertex = vertex_by_id(tablet_document, vertex_id);
    const bone_to_world = world_from_bone(tablet_document, vertex.bone_id);
    const foot_on_midline = mat4_transform_point(bone_to_world, v3(0, vertex.position.y, vertex.position.z));
    const end_screen = camera_world_to_screen(camera, vertex_world_position(tablet_document, vertex), canvas.clientWidth, canvas.clientHeight);
    const foot_screen = camera_world_to_screen(camera, foot_on_midline, canvas.clientWidth, canvas.clientHeight);
    if (end_screen === null || foot_screen === null) return false;
    const distance_pixels = Math.hypot(end_screen.x - foot_screen.x, end_screen.y - foot_screen.y);
    if (distance_pixels >= LINE_TOOL_MIDLINE_SNAP_RADIUS_PIXELS) return false;
    move_vertex(tablet_document, vertex_id, foot_on_midline);
    vertex.midline = true;
    return true;
  }

  // A new line in a document mirrored across the midline. Its new ends near the centre
  // plane land on it (Q4); the line is a midline stroke when both ends are on the plane
  // (an existing start vertex counts when it is at x = 0, as in the native tool). Then
  // a line with no end on the stored side and one on the mirrored side is stored
  // reflected onto the stored side (Q3, Q5), but only when both ends are new vertices:
  // an existing start vertex is never moved.
  function settle_new_line_in_mirrored_document(stroke_id: StrokeId, start_is_new_vertex: boolean): void {
    const stroke = stroke_by_id(tablet_document, stroke_id);
    let start_is_on_midline: boolean;
    if (start_is_new_vertex) {
      start_is_on_midline = land_new_line_end_on_midline(stroke.p0_vertex);
    } else {
      start_is_on_midline = vertex_by_id(tablet_document, stroke.p0_vertex).position.x === 0;
    }
    const end_is_on_midline = land_new_line_end_on_midline(stroke.p3_vertex);
    if (start_is_on_midline && end_is_on_midline) stroke.midline = true;
    if (!start_is_new_vertex) return;
    const end_x_values = [stroke.p0_vertex, stroke.p3_vertex].map((vertex_id) => vertex_position(tablet_document, vertex_id).x);
    const has_end_on_stored_side = end_x_values.some((x) => x > 0);
    const has_end_on_mirrored_side = end_x_values.some((x) => x < 0);
    if (has_end_on_stored_side || !has_end_on_mirrored_side) return;
    reflect_new_stroke_onto_stored_side(tablet_document, stroke_id);
  }

  // The width a new line's new vertices get: the last width the user chose for a line in
  // the style panel (remember_new_line_width), kept in localStorage across reloads. A
  // missing or unreadable stored value reads as NEW_LINE_FALLBACK_WIDTH. Only new lines
  // read it: a vertex without a stored width is still DEFAULT_JUNCTION_WIDTH wide.
  const NEW_LINE_FALLBACK_WIDTH = 0.001; // 1 mm, in meters
  const new_line_width_storage_key = `${setup.storage_key_prefix}_new_line_width`;
  function read_remembered_new_line_width(): number {
    try {
      const stored_width = Number(localStorage.getItem(new_line_width_storage_key));
      if (Number.isFinite(stored_width) && stored_width > 0) return stored_width;
    } catch { /* storage unavailable (private mode) — the fallback width */ }
    return NEW_LINE_FALLBACK_WIDTH;
  }
  let new_line_width = read_remembered_new_line_width();
  // `width`: the width the style panel's width readout shows for the edited line after the
  // edit (shown_width_of). A width of 0 (an inhibited line, or one dragged down to nothing)
  // is not remembered: new lines would be invisible.
  function remember_new_line_width(width: number): void {
    if (width <= 0) return;
    new_line_width = width;
    try {
      localStorage.setItem(new_line_width_storage_key, String(width));
    } catch { /* storage unavailable */ }
  }

  // Line-tool pen-up: a drag commits a straight stroke and
  // auto-selects it; a tap exits the tool (Q27). Either way the tool disarms, so
  // the very next drag adjusts the fresh stroke instead of creating another.
  // With a start vertex (the line button pressed with one vertex selected), a tap also
  // commits: the line runs from that vertex to where the tap landed, no drag needed
  // (Khoa, 2026-12-13). A tap on the start vertex itself still only exits.
  // TOUR pen-stroke-to-ribbon/pen-up-commits-line
  function line_mode_pen_up(): void {
    const was_tap = pen_max_displacement_pixels < pen_tap_max_movement_pixels;
    const tap_commits = was_tap && line_state !== null && line_state.start_vertex !== null
      && pen_down_screen !== null && !tap_lands_on_line_start_vertex(line_state, pen_down_screen);
    if ((!was_tap || tap_commits) && line_state !== null) {
      const start_is_new_vertex = line_state.start_vertex === null;
      // Every layer's vertices live on the skull bone until a mandible exists (Q15).
      const stroke_id = line_pen_up(line_state, tablet_document, active_layer, SKULL_BONE_ID);
      // The vertices this line created get the remembered width; an existing vertex
      // keeps its own, which the other lines ending there share.
      const line = stroke_by_id(tablet_document, stroke_id);
      if (start_is_new_vertex) set_vertex_junction_value(tablet_document, line.p0_vertex, "width", new_line_width);
      set_vertex_junction_value(tablet_document, line.p3_vertex, "width", new_line_width);
      if (tablet_document.is_mirrored_across_midline === true) {
        settle_new_line_in_mirrored_document(stroke_id, start_is_new_vertex);
      }
      select_stroke_by_tap(stroke_id, false);
      // The new line is selected on its stored side, wherever it was drawn.
      selection_is_on_mirrored_side = false;
      pen_history_label = `add line ${stroke_id}`;
    }
    set_armed_tool(null); // also clears line_state
    update_preview_line();
  }
  // Whether a line-tool tap at `screen` lands on the line's start vertex as drawn, where
  // a committed line would have no length.
  function tap_lands_on_line_start_vertex(state: LineToolState, screen: V2): boolean {
    const projected = camera_world_to_screen(camera, state.start_world, canvas.clientWidth, canvas.clientHeight);
    if (projected === null) return false;
    return Math.hypot(projected.x - screen.x, projected.y - screen.y) < CONTROL_POINT_PICK_RADIUS_PIXELS;
  }

  // The pin riding `host_stroke` under the pen (within control-point pick
  // range), or null. A pin that is cut away is skipped.
  function pick_pin_on_stroke(host_stroke: StrokeId, screen: V2): VertexPin | null {
    let best: VertexPin | null = null;
    let best_distance = CONTROL_POINT_PICK_RADIUS_PIXELS;
    for (const pin of tablet_document.vertex_pins) {
      if (pin.host_stroke !== host_stroke) continue;
      const position = vertex_position(tablet_document, pin.vertex);
      if (is_cut_away(cross_section, position)) continue;
      const projected = camera_world_to_screen(camera, position, canvas.clientWidth, canvas.clientHeight);
      if (projected === null) continue;
      const distance = Math.hypot(projected.x - screen.x, projected.y - screen.y);
      if (distance < best_distance) {
        best_distance = distance;
        best = pin;
      }
    }
    return best;
  }

  // Plain tap on a stroke: it becomes the sole selection. Ctrl-tap: toggles it
  // in the selection — on the primary, the first extra is promoted (Q4).
  function select_stroke_by_tap(picked: StrokeId, multi: boolean): void {
    if (!multi) {
      selected_patch = null;
      extra_patch = null;
      selected_vertex = null;
      extra_vertex = null;
      extra_selection = [];
      edit_state = begin_edit_state(picked);
      return;
    }
    if (edit_state === null) {
      edit_state = begin_edit_state(picked);
    } else if (picked === edit_state.stroke_id) {
      const promoted = extra_selection.shift();
      edit_state = promoted === undefined ? null : begin_edit_state(promoted);
    } else if (extra_selection.includes(picked)) {
      extra_selection = extra_selection.filter((id) => id !== picked);
    } else {
      extra_selection.push(picked);
    }
  }

  // The one place a tap changes the selection (plan-sketchpad-selection-revamp.md
  // Q8): a plain tap replaces the selection; a ctrl-tap toggles the tapped line
  // or vertex and keeps the rest, the other kinds included
  // (plan-sketchpad-pin-vertex-to-selected-line.md Q1, and the patch since
  // plan-sketchpad-pin-vertex-to-selected-surface.md Q1). Vertices: two at most;
  // patches: two at most.
  // The side of the tap becomes the side of the whole selection, ctrl-taps included,
  // unless the tapped item has no mirrored picture (plan-tablet-select-mirrored-side Q2).
  function select_tap_target(target: TapTarget, multi: boolean): void {
    if (target.kind !== "nothing" && tap_target_has_mirrored_picture(target)) {
      selection_is_on_mirrored_side = target.is_mirrored_side;
    }
    switch (target.kind) {
      case "handle":
        // Sub-selection of the selected line: the line and its extras stay (Q4).
        if (edit_state !== null) edit_state.selected_handle = target.key;
        break;
      case "move_handle":
        // It only drags; a tap on it keeps the selection as it is.
        break;
      case "vertex":
        if (multi) {
          if (selected_vertex === null) {
            selected_vertex = target.vertex;
          } else if (target.vertex === selected_vertex) {
            // Ctrl-tap on the primary drops it; the extra is promoted.
            selected_vertex = extra_vertex;
            extra_vertex = null;
          } else {
            // Ctrl-tap on a second vertex sets / clears the extra (Q79).
            extra_vertex = extra_vertex === target.vertex ? null : target.vertex;
          }
          break;
        }
        edit_state = null;
        extra_selection = [];
        selected_patch = null;
        extra_patch = null;
        selected_vertex = target.vertex;
        extra_vertex = null;
        break;
      case "stroke":
        if (!multi && edit_state !== null && target.stroke_id === edit_state.stroke_id) {
          // Plain tap on the body of the selected line: only the handle
          // sub-selection goes.
          edit_state.selected_handle = null;
          break;
        }
        select_stroke_by_tap(target.stroke_id, multi);
        break;
      case "patch":
        if (multi) {
          // Ctrl-tap on a patch's fill adds / drops the patch, the lines and
          // vertices stay (surface plan Q1). Two at most, as for vertices.
          if (selected_patch === null) {
            selected_patch = target.patch;
          } else if (target.patch === selected_patch) {
            selected_patch = extra_patch;
            extra_patch = null;
          } else {
            extra_patch = extra_patch === target.patch ? null : target.patch;
          }
          break;
        }
        edit_state = null;
        extra_selection = [];
        selected_vertex = null;
        extra_vertex = null;
        selected_patch = target.patch;
        extra_patch = null;
        break;
      case "nothing":
        edit_state = null;
        extra_selection = [];
        selected_vertex = null;
        extra_vertex = null;
        selected_patch = null;
        extra_patch = null;
        selection_is_on_mirrored_side = false;
        break;
    }
  }

  // The selected patches: none, one or two.
  function selected_patches(): Patch[] {
    const patches: Patch[] = [];
    if (selected_patch !== null) patches.push(tablet_document.patches[selected_patch]);
    if (extra_patch !== null) patches.push(tablet_document.patches[extra_patch]);
    return patches;
  }

  // Whether the tapped vertex, line or patch is also drawn on the mirrored side. A handle
  // is picked on the side its line is shown, so its tap never moves the selection.
  function tap_target_has_mirrored_picture(target: TapTarget): boolean {
    switch (target.kind) {
      case "vertex":
        return drawn_mirrored_vertex_positions().has(target.vertex);
      case "stroke":
        return stroke_mirrored_picture_is_drawn(stroke_by_id(tablet_document, target.stroke_id));
      case "patch":
        return patch_mirrored_picture_is_drawn(tablet_document.patches[target.patch]);
      case "handle":
      case "move_handle":
      case "nothing":
        return false;
    }
  }

  // The strokes with an end on the vertex.
  function strokes_ending_on_vertex(vertex: VertexId): StrokeId[] {
    return tablet_document.strokes
      .filter((stroke) => stroke.p0_vertex === vertex || stroke.p3_vertex === vertex)
      .map((stroke) => stroke.id);
  }

  // Selected-stroke pen-up: a drag (control point or orbit)
  // just ends. A tap moved nothing: with a pick tool armed it feeds the tool,
  // otherwise it selects what it hit (select_tap_target).
  // A drag of a handle refits the stroke if it is on the surface; a drag of an end
  // or of a pinned vertex refits every on-surface stroke ending on that vertex
  // (refit_on_surface_stroke_control_points), inside the drag's history step.
  // A drag of the selected lines (MovingLines) refits every on-surface stroke ending on
  // a vertex it moved; it is one history entry of its own.
  function edit_mode_pen_up(position: V2, multi: boolean): void {
    if (edit_state === null) return;
    const was_tap = pen_max_displacement_pixels < pen_tap_max_movement_pixels;
    if (!was_tap) {
      if (edit_state.dragging_pin !== null) pen_history_label = `move pin ${edit_state.dragging_pin}`;
      else if (edit_state.dragging !== null) {
        // Same label for every drag of one control point, so a run of them merges
        // into a single history entry (see end_history_step).
        pen_history_label = `move ${edit_state.dragging} of stroke ${edit_state.stroke_id}`;
        pen_history_merge = true;
      }
      if (edit_state.moving_lines !== null) pen_history_label = `move lines ${selected_strokes().join(", ")}`;
      const stroke = stroke_by_id(tablet_document, edit_state.stroke_id);
      if (edit_state.moving_lines !== null) {
        const strokes_on_moved_vertices = new Set<StrokeId>();
        for (const vertex of edit_state.moving_lines.vertices) {
          for (const stroke_id of strokes_ending_on_vertex(vertex)) strokes_on_moved_vertices.add(stroke_id);
        }
        refit_on_surface_stroke_control_points(tablet_document, [...strokes_on_moved_vertices]);
      } else if (edit_state.dragging_pin !== null) {
        refit_on_surface_stroke_control_points(tablet_document, strokes_ending_on_vertex(edit_state.dragging_pin));
      } else if (edit_state.dragging === "p0" || edit_state.dragging === "p3") {
        const dragged_vertex = edit_state.dragging === "p0" ? stroke.p0_vertex : stroke.p3_vertex;
        // Before the refit: a round after it would undo it.
        if (edit_state.start_lines !== null) settle_lines_after_vertex_drag(tablet_document, dragged_vertex, edit_state.start_lines, stroke.id);
        refit_on_surface_stroke_control_points(tablet_document, strokes_ending_on_vertex(dragged_vertex));
      } else if (edit_state.dragging !== null) {
        refit_on_surface_stroke_control_points(tablet_document, [stroke.id]);
      }
    }
    edit_pen_up(edit_state);
    if (!was_tap) return;
    if (armed_tool === "pin") {
      // Pin creation (Q2): a tap on the selected stroke's curve drops a new
      // vertex at the nearest curve point, constrained there permanently.
      const drop = pin_drop_at(position);
      if (drop !== null) {
        const host_stroke = stroke_by_id(tablet_document, edit_state.stroke_id);
        // The pin rides its host stroke, so it lives on the host's bone.
        const vertex = add_vertex(tablet_document, drop.position, vertex_by_id(tablet_document, host_stroke.p0_vertex).bone_id);
        tablet_document.vertex_pins.push({ vertex, host_stroke: edit_state.stroke_id, t: drop.t });
        pen_history_label = `pin vertex ${vertex}`;
        // The new pinned vertex becomes the selection, ready for unpin, split
        // here, or a line starting from it.
        select_tap_target({ kind: "vertex", vertex, is_mirrored_side: false }, false);
      }
      set_armed_tool(null); // tap off the curve = cancel, selection kept
      return;
    }
    if (armed_tool === "split") {
      // Split (Q4): the selected stroke is cut at the tapped point into two
      // strokes joined at a plain junction; the [0, t] half stays selected. Only
      // the selection is a candidate so a tap at a junction is unambiguous. A
      // tap on a vertex pinned to the selection cuts exactly there, reusing it.
      const selected_id = edit_state.stroke_id;
      pen_history_label = `split stroke ${selected_id}`;
      const pinned = pick_pin_on_stroke(selected_id, position);
      const selected_stroke = stroke_by_id(tablet_document, selected_id);
      if (pinned !== null) {
        const cut_length_fraction = stroke_length_fraction_at(selected_stroke, tablet_document, pinned.t);
        split_stroke(tablet_document, selected_id, pinned.t, pinned.vertex, cut_length_fraction);
      } else {
        const nearest = nearest_t_on_stroke_screen(tablet_document, selected_id, camera, position, canvas, cross_section);
        if (nearest.distance < STROKE_PICK_RADIUS_PIXELS) {
          const cut_length_fraction = stroke_length_fraction_at(selected_stroke, tablet_document, nearest.t);
          split_stroke(tablet_document, selected_id, nearest.t, null, cut_length_fraction);
        }
      }
      drop_unused_patch_strokes(tablet_document); // a patch that used one side of the cut keeps only that half
      set_armed_tool(null); // tap off the curve = cancel, selection kept
      return;
    }
    select_tap_target(pick_tap_target(position), multi);
  }

  // Where a tap at `screen` would drop the pin tool's new vertex: the selected line's
  // nearest curve point, on the stored side, when the tap is close enough to the line.
  function pin_drop_at(screen: V2): { t: number; position: V3 } | null {
    if (edit_state === null) return null;
    const nearest = nearest_t_on_stroke_screen(tablet_document, edit_state.stroke_id, camera, screen, canvas, cross_section);
    if (nearest.distance >= STROKE_PICK_RADIUS_PIXELS) return null;
    const points = stroke_control_points(stroke_by_id(tablet_document, edit_state.stroke_id), tablet_document);
    return { t: nearest.t, position: bezier_point(points, nearest.t) };
  }
  // The pin tool's preview dot under the hovering pen; null when nothing would drop there.
  function pin_drop_preview_position(): V3 | null {
    if (armed_tool !== "pin" || hover_screen === null) return null;
    return pin_drop_at(hover_screen)?.position ?? null;
  }

  const line_button =document.getElementById("line_button") as HTMLButtonElement;
  const patch_button = document.getElementById("patch_button") as HTMLButtonElement;
  const merge_patches_button = document.getElementById("merge_patches_button") as HTMLButtonElement;
  const split_button = document.getElementById("split_button") as HTMLButtonElement;
  const smooth_button = document.getElementById("smooth_button") as HTMLButtonElement;
  const pin_button = document.getElementById("pin_button") as HTMLButtonElement;
  const on_surface_button = document.getElementById("on_surface_button") as HTMLButtonElement;
  // Acts on the selected lines only (Khoa, 2026-11-15; the sticky line-tool mode of
  // plan-hairline-drawn-on-surface Q8 was removed the same day): it flips the
  // on_surface flag of the selected lines (all to the opposite of the primary's) and is
  // lit by the primary's flag. Their ends keep their pins: only the curve between the
  // ends is drawn on the surface.
  // Turning it on refits the lines it switched (refit_on_surface_stroke_control_points):
  // an end with no pin is pinned to the nearest surface point (unless it is on the
  // midline or a stroke bounding a patch ends on it), and the handles are fitted to the drawn line.
  function refresh_on_surface_button_armed(): void {
    const armed = edit_state !== null && stroke_by_id(tablet_document, edit_state.stroke_id).on_surface === true;
    on_surface_button.classList.toggle("armed", armed);
  }
  on_surface_button.addEventListener("click", () => {
    if (edit_state === null) return;
    const strokes = selected_strokes();
    const turn_on = stroke_by_id(tablet_document, edit_state.stroke_id).on_surface !== true;
    reset_pose_before_edit(); // the refit reads the lines' ends
    begin_history_step(history, tablet_document);
    const switched_on: StrokeId[] = [];
    for (const id of strokes) {
      const stroke = stroke_by_id(tablet_document, id);
      if (turn_on && stroke.on_surface !== true) switched_on.push(id);
      if (turn_on) stroke.on_surface = true;
      else delete stroke.on_surface;
    }
    refit_on_surface_stroke_control_points(tablet_document, switched_on);
    end_edit_step(`${turn_on ? "set" : "clear"} on surface strokes ${strokes.join(" ")}`);
    request_render();
  });
  const split_patches_button = document.getElementById("split_patches_button") as HTMLButtonElement;
  // Each selected line with both ends on one patch's border divides that patch, all in one
  // undo step (plan-five-sided-patch-surface.md step 5a, Q23 A; patch_divide.ts
  // apply_split_patch). A refused line divides nothing; the others still divide, and the
  // first refusal is shown.
  // Shown for a selected line whose two ends each sit on another line: pinned on one, or a
  // point another line also ends at. Cheap; whether a patch has both ends on its border is
  // only looked for on the press (Q23: that search over every patch at each refresh of the
  // buttons is too slow on the skull).
  function selected_lines_with_ends_on_lines(): StrokeId[] {
    const end_is_on_a_line = (line_id: StrokeId, vertex_id: VertexId): boolean =>
      pin_by_vertex(tablet_document, vertex_id) !== null ||
      tablet_document.strokes.some((stroke) => stroke.id !== line_id && (stroke.p0_vertex === vertex_id || stroke.p3_vertex === vertex_id));
    return selected_strokes().filter((id) => {
      const line = stroke_by_id(tablet_document, id);
      return end_is_on_a_line(id, line.p0_vertex) && end_is_on_a_line(id, line.p3_vertex);
    });
  }
  function split_patches_of_selected_lines(): void {
    const lines = selected_lines_with_ends_on_lines();
    if (lines.length === 0) return;
    reset_pose_before_edit();
    begin_history_step(history, tablet_document);
    const divided: Patch["id"][] = [];
    let first_refusal: string | null = null;
    for (const line_id of lines) {
      if (!tablet_document.strokes.some((stroke) => stroke.id === line_id)) continue;
      const result = apply_split_patch(tablet_document, line_id);
      if ("reason" in result) first_refusal ??= result.reason;
      else divided.push(result.patch);
    }
    end_edit_step(`split patches ${divided.join(", ")} by lines ${lines.join(" ")}`);
    if (first_refusal !== null) show_change_notice(`no split: ${first_refusal}`);
    request_render();
  }
  split_patches_button.addEventListener("click", split_patches_of_selected_lines);
  const one_handle_button = document.getElementById("one_handle_button") as HTMLButtonElement;
  // Like the on surface button: it switches the selected lines between one handle and
  // two (all to the opposite of the primary's) and is lit by the primary's flag.
  function refresh_one_handle_button_armed(): void {
    const armed = edit_state !== null && stroke_by_id(tablet_document, edit_state.stroke_id).has_one_handle === true;
    one_handle_button.classList.toggle("armed", armed);
  }
  one_handle_button.addEventListener("click", () => {
    if (edit_state === null) return;
    const strokes = selected_strokes();
    const turn_on = stroke_by_id(tablet_document, edit_state.stroke_id).has_one_handle !== true;
    reset_pose_before_edit(); // the smooth knots it re-aims read the lines' ends
    begin_history_step(history, tablet_document);
    set_strokes_have_one_handle(tablet_document, strokes, turn_on);
    end_edit_step(`${turn_on ? "one handle" : "two handles"} on strokes ${strokes.join(" ")}`);
    request_render();
  });
  const duplicate_button = document.getElementById("duplicate_button") as HTMLButtonElement;
  // How far the duplicate button shifts the copies to the right on screen, in CSS pixels at
  // the camera pivot's depth.
  const DUPLICATE_SHIFT_PIXELS = 24;
  // Copies the selected lines (duplicate_strokes) on new end vertices, shifted
  // DUPLICATE_SHIFT_PIXELS to the right on screen, and makes the copies the selection: the
  // copy of the primary is the primary. One undo step.
  // In a document mirrored across the midline the copies are neither landed on the midline
  // nor reflected onto the stored side, as a new line of the line tool is: they stay next to
  // their sources. When the primary is shown on its mirrored picture, the shift is mirrored
  // too (the stored line is drawn mirrored there), so the copy still shows to the right, and
  // the copies are selected on the mirrored side.
  duplicate_button.addEventListener("click", () => {
    if (edit_state === null) return;
    const strokes = selected_strokes();
    const primary_is_shown_mirrored = selected_stroke_is_shown_mirrored(stroke_by_id(tablet_document, edit_state.stroke_id));
    reset_pose_before_edit(); // the copies' ends are read where the lines are stored
    const screen_right = camera_basis(camera).right;
    const world_right = primary_is_shown_mirrored ? mirrored_across_midline(screen_right) : screen_right;
    const world_shift = v3_scale(world_right, DUPLICATE_SHIFT_PIXELS * camera_world_units_per_pixel(camera, canvas.clientHeight));
    begin_history_step(history, tablet_document);
    const copies = duplicate_strokes(tablet_document, strokes, world_shift);
    end_edit_step(`duplicate strokes ${strokes.join(" ")}`);
    selected_patch = null;
    extra_patch = null;
    selected_vertex = null;
    extra_vertex = null;
    edit_state = begin_edit_state(copies.get(edit_state.stroke_id)!);
    extra_selection = strokes.slice(1).map((stroke_id) => copies.get(stroke_id)!);
    selection_is_on_mirrored_side = primary_is_shown_mirrored;
    request_render();
  });
  // Extrude (plan-tablet-extrude-a-loop-of-lines.md Q5): the press makes the new loop on top
  // of the old one (extrude_loop) inside an open history step, selects it, and waits for a
  // pen drag that moves it along the loop normal; the pen up after a move writes the one
  // "extrude" entry. Escape, a pen up without a move, or any other key or button gives it
  // up: the document goes back to the press (cancel_history_step) and so does the
  // selection, and that key or button does nothing else. Fingers still orbit, pan and zoom
  // meanwhile (gestures.ts never hands them to the pen handlers).
  // A loop selected on its mirrored picture is dragged there: the stored loop read through
  // the mirrored camera and pen (camera_of_side), so its picture follows the pen.
  // Optional: the button is on the draw page and the bone-cuts page; the hotkey works on any.
  const extrude_button = document.getElementById("extrude_button") as HTMLButtonElement | null;
  type ExtrudeWait = {
    normal: V3; // unit, stored side
    centre: V3; // a point the normal line runs through: the mean of the old loop's vertices
    new_vertex_start: Map<VertexId, V3>; // world positions at the press
    is_mirrored_side: boolean;
    selection_before: {
      primary: StrokeId | null; extra_selection: StrokeId[]; selected_vertex: VertexId | null;
      extra_vertex: VertexId | null; selected_patch: number | null; extra_patch: number | null; on_mirrored_side: boolean;
    };
    // Set at pen down, null while the pen is up or (with the pen down) while it looks along
    // the normal: then the first ray that sees the normal sets it, so nothing jumps.
    pen_down_distance: number | null;
    pen_down_screen: V2 | null;
    pen_max_displacement_pixels: number;
    has_moved: boolean;
  };
  let extrude_wait: ExtrudeWait | null = null;
  let pen_gesture_is_swallowed = false; // see cancel_extrude
  const EXTRUDE_DRAG_NOTICE = "extrude: drag to pull the new loop out (Escape gives it up)";
  const EXTRUDE_ALONG_NORMAL_NOTICE = "extrude: looking along the loop's normal, turn the view to drag";
  function begin_extrude(): void {
    if (extrude_wait !== null) {
      cancel_extrude();
      return;
    }
    // Not in the middle of another pen gesture: its history step is open. Nor while a cut
    // handle is dragged: that drag has the mouse until it comes up.
    if (pen_down_screen !== null || cut_handle_drag !== null) return;
    let stroke_ids: StrokeId[];
    let is_mirrored_side: boolean;
    if (edit_state !== null) {
      stroke_ids = selected_strokes();
      is_mirrored_side = selected_stroke_is_shown_mirrored(stroke_by_id(tablet_document, edit_state.stroke_id));
    } else if (selected_patch !== null && extra_patch === null && selected_patch < tablet_document.patches.length) {
      const patch = tablet_document.patches[selected_patch];
      stroke_ids = [...patch.strokes];
      is_mirrored_side = selected_patch_is_shown_mirrored(patch);
    } else {
      show_change_notice("extrude: select the lines of a closed loop, or one patch");
      return;
    }
    const found = loop_to_extrude(tablet_document, stroke_ids);
    if ("reason" in found) {
      show_change_notice(found.reason);
      return;
    }
    reset_pose_before_edit(); // the loop is copied and measured where it is stored
    const normal = loop_normal(tablet_document, found.loop);
    if (normal === null) {
      show_change_notice("extrude: the loop has no area, so no normal");
      return;
    }
    const selection_before = {
      primary: edit_state === null ? null : edit_state.stroke_id, extra_selection: [...extra_selection], selected_vertex,
      extra_vertex, selected_patch, extra_patch, on_mirrored_side: selection_is_on_mirrored_side,
    };
    const loop_stroke_ids = found.loop.map((oriented) => oriented.stroke.id);
    begin_history_step(history, tablet_document);
    const made = extrude_loop(tablet_document, loop_stroke_ids);
    let centre = v3(0, 0, 0);
    for (const old_vertex of made.new_vertex_of.keys()) centre = v3_add(centre, vertex_position(tablet_document, old_vertex));
    centre = v3_scale(centre, 1 / made.new_vertex_of.size);
    const new_vertex_start = new Map<VertexId, V3>();
    for (const new_vertex of made.new_vertex_of.values()) new_vertex_start.set(new_vertex, vertex_position(tablet_document, new_vertex));
    // The new loop is the selection, the copy of the primary line its primary.
    const primary_index = edit_state === null ? 0 : Math.max(0, loop_stroke_ids.indexOf(edit_state.stroke_id));
    selected_patch = null;
    extra_patch = null;
    selected_vertex = null;
    extra_vertex = null;
    set_armed_tool(null);
    edit_state = begin_edit_state(made.new_loop[primary_index]);
    extra_selection = made.new_loop.filter((_, i) => i !== primary_index);
    selection_is_on_mirrored_side = is_mirrored_side;
    extrude_wait = {
      normal, centre, new_vertex_start, is_mirrored_side, selection_before,
      pen_down_distance: null, pen_down_screen: null, pen_max_displacement_pixels: 0, has_moved: false,
    };
    extrude_button?.classList.add("armed");
    show_change_notice(EXTRUDE_DRAG_NOTICE);
    request_render();
  }
  // The document back to the press, no entry written, the selection as before the press.
  function cancel_extrude(): void {
    if (extrude_wait === null) return;
    // Given up (by a key) with the pen still down: the rest of that pen gesture does
    // nothing, rather than reaching the usual pen handlers halfway through.
    if (extrude_wait.pen_down_screen !== null) pen_gesture_is_swallowed = true;
    const before = extrude_wait.selection_before;
    extrude_wait = null;
    extrude_button?.classList.remove("armed");
    cancel_history_step(history, tablet_document);
    edit_state = before.primary === null ? null : begin_edit_state(before.primary);
    extra_selection = before.extra_selection;
    selected_vertex = before.selected_vertex;
    extra_vertex = before.extra_vertex;
    selected_patch = before.selected_patch;
    extra_patch = before.extra_patch;
    selection_is_on_mirrored_side = before.on_mirrored_side;
    show_change_notice("extrude given up");
    request_render();
  }
  // The pen's distance along the loop normal, read on the side the loop was selected on;
  // null when the pen looks along the normal.
  function extrude_distance_under_pen(wait: ExtrudeWait, position: V2): number | null {
    const side_camera = camera_of_side(camera, wait.is_mirrored_side);
    const side_position = screen_of_side(position, canvas, wait.is_mirrored_side);
    const ray = camera_pen_ray(side_camera, side_position, canvas.clientWidth, canvas.clientHeight);
    return distance_along_loop_normal(ray, wait.centre, wait.normal);
  }
  function extrude_pen_down(wait: ExtrudeWait, position: V2): void {
    wait.pen_down_screen = position;
    wait.pen_max_displacement_pixels = 0;
    wait.pen_down_distance = extrude_distance_under_pen(wait, position);
    if (wait.pen_down_distance === null) show_change_notice(EXTRUDE_ALONG_NORMAL_NOTICE);
  }
  function extrude_pen_move(wait: ExtrudeWait, position: V2): void {
    if (wait.pen_down_screen === null) return;
    wait.pen_max_displacement_pixels = Math.max(
      wait.pen_max_displacement_pixels, Math.hypot(position.x - wait.pen_down_screen.x, position.y - wait.pen_down_screen.y),
    );
    // A tap's jitter moves nothing (the same threshold as a tap elsewhere).
    if (wait.pen_max_displacement_pixels < TAP_MAX_MOVEMENT_PIXELS) return;
    const distance = extrude_distance_under_pen(wait, position);
    if (distance === null) {
      show_change_notice(EXTRUDE_ALONG_NORMAL_NOTICE);
      return;
    }
    if (wait.pen_down_distance === null) wait.pen_down_distance = distance;
    // The loop may have played on since the press (the eye blink): back to the stored
    // places before the vertices are written, as the other drags do.
    reset_pose_before_edit();
    // Every vertex of the new loop by the same step, so the copies keep their shape and
    // the joining lines stay straight (zero offsets).
    const step = v3_scale(wait.normal, distance - wait.pen_down_distance);
    for (const [vertex, start] of wait.new_vertex_start) set_vertex_world_position(tablet_document, vertex, v3_add(start, step));
    wait.has_moved = true;
  }
  function extrude_pen_up(wait: ExtrudeWait): void {
    const was_tap = wait.pen_max_displacement_pixels < TAP_MAX_MOVEMENT_PIXELS;
    wait.pen_down_screen = null;
    wait.pen_down_distance = null;
    // A pen up without a move gives it up. A drag that never moved the loop (it looked
    // along the normal the whole time) keeps waiting: the user was told to turn the view.
    if (was_tap && !wait.has_moved) {
      cancel_extrude();
      return;
    }
    if (!wait.has_moved) return;
    extrude_wait = null;
    extrude_button?.classList.remove("armed");
    end_edit_step("extrude");
  }
  extrude_button?.addEventListener("click", begin_extrude);
  // While extrude waits, any other button press only gives it up (capture phase: before
  // the button's own handler, which then does not run).
  document.addEventListener("click", (event) => {
    if (extrude_wait === null || !(event.target instanceof Element)) return;
    const button = event.target.closest("button");
    if (button === null || button === extrude_button) return;
    event.stopImmediatePropagation();
    event.preventDefault();
    cancel_extrude();
  }, true);
  // A press on anything else off the canvas (a slider, a number field, the history panel)
  // gives it up before that control can open a history step of its own; the control then
  // works as usual. A button is left to the click above, which swallows it.
  document.addEventListener("pointerdown", (event) => {
    if (extrude_wait === null || !(event.target instanceof Element)) return;
    if (event.target === canvas || event.target.closest("button") !== null) return;
    cancel_extrude();
  }, true);
  // Any key but a lone modifier gives it up too, and does nothing else (Escape included:
  // the selection goes back to the one before the press, not to nothing).
  // A held key's repeats are swallowed without giving up (holding the extrude hotkey would otherwise undo
  // its own press). A browser chord (Ctrl+R) or an F key still does what the browser does.
  window.addEventListener("keydown", (event) => {
    if (extrude_wait === null || !owns_keyboard()) return;
    if (event.key === "Shift" || event.key === "Control" || event.key === "Alt" || event.key === "Meta") return;
    event.stopImmediatePropagation();
    if (!event.ctrlKey && !event.metaKey && !event.altKey && !/^F\d+$/.test(event.key)) event.preventDefault();
    if (event.repeat) return;
    cancel_extrude();
  }, true);
  const always_drawn_button = document.getElementById("always_drawn_button") as HTMLButtonElement;
  // Like the one handle button: marks the selected lines as always drawn, or unmarks them
  // (all to the opposite of the primary's), lit when the primary has the full facing
  // within limit (stroke_is_always_drawn). Its hotkey does the same.
  // In the picture view an unmarked line stops being drawn, but stays selected with its
  // handles until the selection changes (plan-head-picture-from-contours-and-chosen-lines Q3).
  function refresh_always_drawn_button_armed(): void {
    const armed = edit_state !== null && stroke_is_always_drawn(stroke_by_id(tablet_document, edit_state.stroke_id));
    always_drawn_button.classList.toggle("armed", armed);
  }
  function document_toggle_always_drawn(): void {
    if (edit_state === null) return;
    const strokes = selected_strokes();
    const turn_on = !stroke_is_always_drawn(stroke_by_id(tablet_document, edit_state.stroke_id));
    begin_history_step(history, tablet_document);
    set_strokes_always_drawn(tablet_document, strokes, turn_on);
    end_edit_step(`${turn_on ? "always drawn" : "construction"} on strokes ${strokes.join(" ")}`);
    refresh_always_drawn_button_armed();
    refresh_style_panel(); // its facing within row shows the same limit
    request_render();
  }
  always_drawn_button.addEventListener("click", document_toggle_always_drawn);
  // The pin of the selected vertex, or null: the target of unpin and split here.
  // The selected vertex when no stroke is selected with it. With a stroke
  // selected too, the stroke owns the buttons that take either kind
  // (plan-sketchpad-pin-vertex-to-selected-line.md Q2).
  function sole_selected_vertex(): VertexId | null {
    return edit_state === null ? selected_vertex : null;
  }
  function selected_vertex_pin(): VertexPin | null {
    const vertex = sole_selected_vertex();
    return vertex === null ? null : pin_by_vertex(tablet_document, vertex);
  }
  // The selected vertex when it carries a pin of either kind (on a line or on a
  // surface): the target of the unpin button.
  function selected_pinned_vertex(): VertexId | null {
    const vertex = sole_selected_vertex();
    return vertex !== null && vertex_is_pinned(tablet_document, vertex) ? vertex : null;
  }
  // The vertex the pin button can wait for a pin host for: the only thing selected,
  // unpinned, and not held on the midline by a line.
  function vertex_waiting_to_be_pinned(): VertexId | null {
    if (edit_state !== null || selected_patch !== null || extra_vertex !== null || selected_vertex === null) return null;
    if (vertex_is_pinned(tablet_document, selected_vertex)) return null;
    if (vertex_ends_midline_stroke(tablet_document, selected_vertex)) return null;
    return selected_vertex;
  }
  // The pin button also lights up while a pinned vertex is selected — in that
  // state tapping it unpins (Q11). Re-checked every frame since the selection
  // changes on pen gestures, not just button presses.
  // With a vertex and a line (or a patch) selected and the pair allowed, the
  // button pins the vertex there instead, and its label says so.
  const pin_button_text = text_with_hotkey("pin", "patch_or_pin");
  function refresh_pin_button_armed(): void {
    const pins_selected_pair = selected_pin_to_line_pair() !== null || selected_pin_to_surface_pair() !== null;
    pin_button.classList.toggle("armed", armed_tool === "pin" || armed_tool === "pin_selected_vertex" || (!pins_selected_pair && selected_pinned_vertex() !== null));
    const label = selected_pin_to_line_pair() !== null ? "pin to line" : selected_pin_to_surface_pair() !== null ? "pin to surface" : pin_button_text;
    if (pin_button.textContent !== label) pin_button.textContent = label;
  }
  // True = refused, and the notice says why.
  function editing_is_refused_while_active_layer_is_hidden(): boolean {
    if (!active_layer_is_hidden) return false;
    show_change_notice(`the ${active_layer} layer is hidden: switch its eye on to edit`);
    return true;
  }
  function set_armed_tool(tool: ArmedTool | null): void {
    if (tool !== null && editing_is_refused_while_active_layer_is_hidden()) return;
    // Each tool's tap reads a position on screen (Q5): the eye opens when it is armed, so
    // the tap lands on the lines as they are stored.
    if (tool !== null) reset_pose_before_edit();
    armed_tool = tool;
    if (tool !== "line") {
      line_state = null;
      line_start_vertex = null;
    }
    line_button.classList.toggle("armed", tool === "line");
    split_button.classList.toggle("armed", tool === "split");
    refresh_pin_button_armed();
  }
  // The line button depends on the vertex selection (Khoa 2026-09-27, replaces
  // the separate add-line button of plan-sketchpad-vertex-nudge-link.md Q80):
  // two vertices (tap one, ctrl-tap the other) = a straight stroke between them
  // at once; one vertex = arm the tool with the stroke starting at that vertex
  // and ending where the pen taps or a drag lets go; none = arm the tool to drag a line from anywhere. The new stroke becomes
  // the selection with its handles up, ready to bend.
  line_button.addEventListener("click", () => {
    if (armed_tool === "line") {
      set_armed_tool(null);
      return;
    }
    if (selected_vertex !== null && extra_vertex !== null) {
      reset_pose_before_edit();
      begin_history_step(history, tablet_document);
      const stroke_id = add_straight_stroke(tablet_document, selected_vertex, extra_vertex, active_layer);
      end_edit_step(`add line ${stroke_id}`);
      auto_patch_step(stroke_id);
      selected_vertex = null;
      extra_vertex = null;
      edit_state = begin_edit_state(stroke_id);
      request_render();
      return;
    }
    const foot = selected_vertex_and_line_for_foot();
    if (foot !== null) {
      // A vertex and a line: a straight line from the vertex to its foot on the line (the
      // line's nearest point), a new vertex pinned there, as pin to line places it
      // (Khoa, 2026-12-12). A foot at (or next to) an end of the line goes to the line's
      // middle instead, where it reads as a new point and not as the end (Khoa, 2026-12-13).
      reset_pose_before_edit(); // the foot is found on the line as it is stored
      begin_history_step(history, tablet_document);
      const host_stroke = stroke_by_id(tablet_document, foot.stroke_id);
      const foot_t = nearest_point_on_stroke_world(host_stroke, tablet_document, vertex_position(tablet_document, foot.vertex)).t;
      const foot_is_at_an_end = foot_t < FOOT_AT_LINE_END_T || foot_t > 1 - FOOT_AT_LINE_END_T;
      // pin_vertex_to_stroke lands the new vertex on the nearest point of the line to where
      // it is added: the vertex's own position gives the foot, a point of the line gives itself.
      const foot_seed_position = foot_is_at_an_end
        ? bezier_point(stroke_control_points(host_stroke, tablet_document), 0.5)
        : vertex_position(tablet_document, foot.vertex);
      // The pin rides its host stroke, so it lives on the host's bone.
      const foot_vertex = add_vertex(tablet_document, foot_seed_position, vertex_by_id(tablet_document, host_stroke.p0_vertex).bone_id);
      pin_vertex_to_stroke(tablet_document, foot_vertex, foot.stroke_id);
      const stroke_id = add_straight_stroke(tablet_document, foot.vertex, foot_vertex, active_layer);
      end_edit_step(`add line ${stroke_id} from vertex ${foot.vertex} to line ${foot.stroke_id}`);
      auto_patch_step(stroke_id);
      selected_vertex = null;
      edit_state = begin_edit_state(stroke_id);
      request_render();
      return;
    }
    set_armed_tool("line");
    line_start_vertex = selected_vertex;
  });
  // Auto patch (plan-auto-patch.md): a line the line button just drew that closes a free
  // loop gets a patch on each side that has one, at most two, as an undo step of its own
  // after the line's, so one undo takes the patches away and keeps the line. No step when
  // there is no patch to make.
  function auto_patch_step(line_id: StrokeId): void {
    if (!auto_patch_sides(tablet_document, line_id).some((side) => "strokes" in side)) return;
    begin_history_step(history, tablet_document);
    const patch_ids = add_auto_patches(tablet_document, line_id);
    end_edit_step(`auto patch ${patch_ids.join(", ")}`);
  }
  // A foot on the line closer than this (in t, out of 0..1) to one of its ends counts as at
  // that end, and the line button's new line goes to the middle instead.
  const FOOT_AT_LINE_END_T = 0.05;
  // One vertex and one line selected, the vertex not an end of the line nor pinned to it:
  // the line key draws from the vertex to its foot on the line.
  function selected_vertex_and_line_for_foot(): { vertex: VertexId; stroke_id: StrokeId } | null {
    if (edit_state === null || extra_selection.length > 0 || selected_vertex === null || extra_vertex !== null) return null;
    const stroke = stroke_by_id(tablet_document, edit_state.stroke_id);
    if (stroke.p0_vertex === selected_vertex || stroke.p3_vertex === selected_vertex) return null;
    if (pin_by_vertex(tablet_document, selected_vertex)?.host_stroke === stroke.id) return null;
    return { vertex: selected_vertex, stroke_id: stroke.id };
  }

  // A line just drawn divides no patch: dividing is only the "split patches" button
  // (plan-five-sided-patch-surface.md step 5). Until step 9 of that plan a drawn line could
  // also close a patch (plan-shape-over-patches.md Q17, patch_close.ts, in git before it).
  // Since 2026-12-13 a line from the line button (two points, or a point and a line) that
  // closes a free loop adds a patch there again (auto_patch_step above, plan-auto-patch.md);
  // a line dragged with the armed tool does not.
  // Since 2026-12-12 a dragged line's ends no longer snap onto points or lines under the
  // pen (Khoa: it snapped onto lines he could not see), and a drag across patches is no
  // longer cut at the borders it crosses; only a line started from a selected point begins on one.
  // Merge (plan-merge-patches-and-one-word-merge.md): one button for the three merges,
  // whichever the selection is: two points, two lines, or two patches
  // (plan-select-and-merge-patches.md Q1).
  // Two points: with two vertices selected (tap A, ctrl-tap B), A is merged into B:
  // A's stroke ends move onto B, B stays where it is and takes the selection.
  // Hidden when the pair is refused (see vertex_can_merge_into).
  const merge_button = document.getElementById("merge_button") as HTMLButtonElement;
  function selected_point_pair_to_merge(): { vertex: VertexId; target_vertex: VertexId } | null {
    if (selected_vertex === null || extra_vertex === null) return null;
    if (!vertex_can_merge_into(tablet_document, selected_vertex, extra_vertex)) return null;
    return { vertex: selected_vertex, target_vertex: extra_vertex };
  }
  // The merge button and its hotkey share this, so the two never merge points differently;
  // the hotkey merges them exactly when the button is shown (selected_point_pair_to_merge, refresh_lock_buttons).
  function merge_selected_points(): void {
    const pair = selected_point_pair_to_merge();
    if (pair === null) return;
    reset_pose_before_edit();
    // Asked before the merge, which rewires the loose end away (plan-auto-patch.md Q5 A).
    const closing_line = merge_closing_line(tablet_document, pair.vertex, pair.target_vertex);
    begin_history_step(history, tablet_document);
    merge_vertex_into(tablet_document, pair.vertex, pair.target_vertex);
    end_edit_step(`merge point ${pair.vertex} into ${pair.target_vertex}`);
    // A merge that closes a free loop through a loose end's line fills it, as a new line
    // from the line button does: its own undo step after the merge's (Q4 A).
    if (closing_line !== null) auto_patch_step(closing_line);
    selected_vertex = pair.target_vertex;
    extra_vertex = null;
    request_render();
  }
  // The merge button shows for a mergeable pair of points, for two lines or for two patches
  // (refresh_lock_buttons).
  function merge_fits_selection(): boolean {
    return selected_point_pair_to_merge() !== null || single_extra_stroke() !== null || selected_patch_pair_to_merge() !== null;
  }
  // Why the merge button is greyed, or null: the points are never refused while it shows.
  function selected_merge_refusal_reason(): string | null {
    if (selected_point_pair_to_merge() !== null) return null;
    const patch_pair = selected_patch_pair_to_merge();
    if (patch_pair !== null) return selected_patch_pair_merge_refusal_reason(patch_pair);
    return selected_lines_merge_refusal_reason();
  }
  // The merge button and its hotkey: merge the two points, else the two lines or the two
  // patches. A refused merge says why (the greyed button's tooltip, and a notice for the hotkey).
  function merge_selected(): void {
    if (selected_point_pair_to_merge() !== null) {
      merge_selected_points();
      return;
    }
    const refusal = selected_merge_refusal_reason();
    if (refusal !== null) {
      show_change_notice(`no merge: ${refusal}`);
      return;
    }
    const patch_pair = selected_patch_pair_to_merge();
    if (patch_pair !== null) {
      merge_patch_pair(patch_pair);
      return;
    }
    merge_selected_lines();
  }
  merge_button.addEventListener("click", merge_selected);
  // Patch: fill the selected lines (2 or more). Which fill
  // they get is derived per frame from their corners (patch.ts). Lines all on one layer put
  // it on that layer; with lines on more than one, it stores the active layer as its own.
  patch_button.addEventListener("click", () => {
    const lines = selected_strokes();
    if (edit_state === null || lines.length < 2) return;
    // Strokes that give no fill (the loop doesn't close into one loop with corners) make no
    // patch: the selection stays, so the missing stroke can be added to it. A loop of five or
    // more sides fills since 2026-12-12: its slightest corners become bends (patch.ts).
    const fill = resolve_patch_fill({ id: -1, strokes: lines }, tablet_document);
    if (fill === null) {
      show_change_notice("no patch: these strokes don't close into one loop");
      return;
    }
    begin_history_step(history, tablet_document);
    const patch_id = add_patch(tablet_document, lines);
    const layers_of_lines = new Set(lines.map((stroke_id) => stroke_by_id(tablet_document, stroke_id).layer));
    if (layers_of_lines.size > 1) patch_by_id(tablet_document, patch_id)!.layer = active_layer;
    end_edit_step(`make patch [${lines.join(" ")}]`);
    edit_state = null;
    extra_selection = [];
    request_render();
  });

  // The one extra stroke of a two-stroke selection, or null (merge/smooth need
  // exactly a primary and one extra; the primary leads).
  function single_extra_stroke(): StrokeId | null {
    return edit_state !== null && extra_selection.length === 1 ? extra_selection[0] : null;
  }

  // Two lines: the primary and the one extra merge into one cubic (they must share
  // a vertex); the merged stroke keeps the primary's id and stays selected.
  function merge_selected_lines(): void {
    const other = single_extra_stroke();
    if (edit_state === null || other === null || stroke_merge_refusal_reason(tablet_document, edit_state.stroke_id, other) !== null) return;
    reset_pose_before_edit(); // the merged curve is fitted to the two drawn curves
    begin_history_step(history, tablet_document);
    const merged_id = merge_adjacent_strokes(tablet_document, edit_state.stroke_id, other);
    end_edit_step(`merge lines ${edit_state.stroke_id} ${other}`);
    if (merged_id === null) return; // not adjacent (or a closed loop): selection kept
    edit_state = begin_edit_state(merged_id);
    extra_selection = [];
    request_render();
  }

  // Merge patches (plan-merge-patches-and-one-word-merge.md): the selected lines between
  // two patches go, the patches beside each become one, and the outline lines through the
  // removed lines' ends merge where they run on (patch_merge.ts). One undo step. Greyed out
  // with the reason when refused.
  function merge_patches_fits_selection(): boolean {
    if (selected_vertex !== null || selected_patch !== null) return false;
    const lines = selected_strokes();
    return lines.some((line_id) => tablet_document.patches.some((patch) => patch.strokes.includes(line_id)));
  }
  // The refusal costs a copy of the document and a trial merge (~0.2 s on the main model),
  // and the buttons refresh on every render: kept until the selection or the document
  // changes. While a gesture is under way (history.pending) the last answer stands.
  let merge_patches_refusal_cache: { key: string; snapshot: string | undefined; reason: string | null } | null = null;
  function selected_merge_patches_refusal_reason(): string | null {
    return cached_merge_patches_refusal_reason(`lines ${selected_strokes().join(",")}`, () => merge_patches_refusal_reason(tablet_document, selected_strokes()));
  }
  // `selection_key`: what is to be merged, as text.
  function cached_merge_patches_refusal_reason(selection_key: string, find_refusal_reason: () => string | null): string | null {
    const key = [
      selection_key, history.position, history.entries.length,
      tablet_document.next_stroke_id, tablet_document.next_patch_id, tablet_document.strokes.length, tablet_document.patches.length,
    ].join("|");
    const snapshot = history.entries[history.position]?.snapshot;
    const cache = merge_patches_refusal_cache;
    if (cache !== null && cache.key === key && (history.pending !== null || cache.snapshot === snapshot)) return cache.reason;
    const reason = find_refusal_reason();
    merge_patches_refusal_cache = { key, snapshot, reason };
    return reason;
  }

  // Two patches and nothing else selected: the merge button merges them across the lines
  // between them, as "merge patches" does with those lines selected.
  type PatchPair = { patch_a: Patch; patch_b: Patch };
  function selected_patch_pair_to_merge(): PatchPair | null {
    if (edit_state !== null || selected_vertex !== null) return null;
    const patches = selected_patches();
    if (patches.length !== 2) return null;
    return { patch_a: patches[0], patch_b: patches[1] };
  }
  function selected_patch_pair_merge_refusal_reason(pair: PatchPair): string | null {
    return cached_merge_patches_refusal_reason(`patches ${pair.patch_a.id},${pair.patch_b.id}`, () => merge_two_patches_refusal_reason(tablet_document, pair.patch_a, pair.patch_b));
  }
  function merge_patch_pair(pair: PatchPair): void {
    reset_pose_before_edit();
    begin_history_step(history, tablet_document);
    const merged = merge_patches_across_lines(tablet_document, lines_between_patches(tablet_document, pair.patch_a, pair.patch_b));
    end_edit_step(`merge patches ${pair.patch_a.id} ${pair.patch_b.id}`);
    if (merged === null) return;
    // The new patch is selected.
    const merged_patch_index = tablet_document.patches.findIndex((patch) => patch.id === merged.merged_patch_ids[0]);
    selected_patch = merged_patch_index < 0 ? null : merged_patch_index;
    extra_patch = null;
    request_render();
  }
  merge_patches_button.addEventListener("click", () => {
    if (!merge_patches_fits_selection()) return;
    const lines = selected_strokes();
    const refusal = selected_merge_patches_refusal_reason();
    if (refusal !== null) {
      show_change_notice(`no merge: ${refusal}`);
      return;
    }
    reset_pose_before_edit();
    begin_history_step(history, tablet_document);
    const merged = merge_patches_across_lines(tablet_document, lines);
    // end_edit_step marks the bones of the removed lines and patches "edited by hand" on the
    // main model (bones_changed_by_edit), as for any other edit.
    end_edit_step(`merge patches across lines ${lines.join(" ")}`);
    if (merged === null) return;
    // The selected lines are gone, and lines merged in step 2 were renamed.
    edit_state = null;
    extra_selection = [];
    selected_patch = null;
    extra_patch = null;
    request_render();
  });

  // Split: the next tap on the selected curve cuts it there into two strokes
  // joined at a plain junction.
  split_button.addEventListener("click", () => {
    if (edit_state === null) return;
    set_armed_tool(armed_tool === "split" ? null : "split");
  });

  // Smooth: the one extra becomes smooth with the primary at their shared
  // endpoint (the primary keeps its tangent, the extra is re-aimed). A toggle:
  // if the two are already smooth, the knot is dropped instead (handles stay).
  // Lit while the selected pair is smooth, re-checked every frame.
  function refresh_smooth_button_armed(): void {
    const other = single_extra_stroke();
    smooth_button.classList.toggle(
      "armed", edit_state !== null && other !== null && smooth_knot_between_strokes(tablet_document, edit_state.stroke_id, other) !== null,
    );
  }
  smooth_button.addEventListener("click", () => {
    const other = single_extra_stroke();
    if (edit_state === null || other === null) return;
    reset_pose_before_edit();
    begin_history_step(history, tablet_document);
    let label = `unsmooth strokes ${edit_state.stroke_id} ${other}`;
    if (!unsmooth_strokes(tablet_document, edit_state.stroke_id, other)) {
      smooth_strokes(tablet_document, edit_state.stroke_id, other); // no shared vertex: nothing
      label = `smooth strokes ${edit_state.stroke_id} ${other}`;
    }
    end_edit_step(label);
    request_render();
  });

  // Straighten: every selected line becomes the straight segment between its
  // endpoints (the vertices stay where they are).
  const straighten_button = document.getElementById("straighten_button") as HTMLButtonElement;
  straighten_button.addEventListener("click", () => {
    if (edit_state === null) return;
    reset_pose_before_edit();
    begin_history_step(history, tablet_document);
    straighten_strokes(tablet_document, selected_strokes());
    end_edit_step(`straighten strokes ${selected_strokes().join(" ")}`);
    request_render();
  });

  // Split here (plan-sketchpad-split-at-vertex.md): with a pinned vertex selected,
  // this button cuts its host stroke exactly there, the vertex becoming the plain
  // junction (and staying selected). Shown only while such a vertex is selected -- the
  // same state the pin button reads for "unpin".
  const split_here_button = document.getElementById("split_here_button") as HTMLButtonElement;
  function refresh_split_here_button(): void {
    split_here_button.hidden = selected_vertex_pin() === null;
  }
  split_here_button.addEventListener("click", () => {
    const pin = selected_vertex_pin();
    if (pin === null) return;
    const stroke_id = pin.host_stroke;
    const vertex = pin.vertex;
    reset_pose_before_edit();
    begin_history_step(history, tablet_document);
    const cut_length_fraction = stroke_length_fraction_at(stroke_by_id(tablet_document, stroke_id), tablet_document, pin.t);
    const new_stroke = split_stroke(tablet_document, stroke_id, pin.t, vertex, cut_length_fraction);
    if (new_stroke === null) return; // pin within the end guard: nothing to record
    drop_unused_patch_strokes(tablet_document); // a patch that used one side of the cut keeps only that half
    end_edit_step(`split stroke ${stroke_id} at vertex ${vertex}`);
    request_render();
  });

  // Pin: with a pinned vertex selected, unpin it (frozen in place as a free
  // vertex, still selected); otherwise, with a stroke selected, arm pin creation
  // — the next tap on the selected stroke's curve drops a vertex constrained there.
  // First of all, with a vertex and a line (or a patch) selected and the pair
  // allowed, pins the vertex there (Khoa 2026-11-10: the separate "pin to line" /
  // "pin to surface" buttons folded into this one). A line wins over a patch.
  pin_button.addEventListener("click", () => {
    if (selected_pin_to_line_pair() !== null) { pin_selected_vertex_to_line(); return; }
    if (selected_pin_to_surface_pair() !== null) { pin_selected_vertex_to_surface(); return; }
    const unpinned_vertex = selected_pinned_vertex();
    if (unpinned_vertex !== null) {
      if (unpin_is_locked()) return; // a patch's sub-curve ends here (Q3)
      reset_pose_before_edit(); // the vertex stays where it is stored, so it is shown there first
      begin_history_step(history, tablet_document);
      unpin_vertices(tablet_document, [unpinned_vertex]);
      end_edit_step(`unpin vertex ${unpinned_vertex}`);
      request_render();
      return;
    }
    if (vertex_waiting_to_be_pinned() !== null) {
      // The next tap says where to pin it (pin_selected_vertex_to_host); a second press cancels.
      if (armed_tool === "pin_selected_vertex") set_armed_tool(null);
      else set_armed_tool("pin_selected_vertex");
      request_render();
      return;
    }
    if (edit_state === null) return; // arming needs a selected host stroke
    set_armed_tool(armed_tool === "pin" ? null : "pin");
    request_render(); // the handles hide while it is armed (rebuild_edit_overlay)
  });

  // Detach end: with exactly one stroke and one vertex selected, the vertex being
  // an end of the stroke that other strokes end on too, gives the stroke its
  // own new vertex at the same place. The stroke and the new vertex stay
  // selected; drag the stroke's end away to separate them (merging it into
  // the old vertex puts it back). Disabled while the stroke bounds a patch.
  const detach_end_button = document.getElementById("detach_end_button") as HTMLButtonElement;
  function selected_detach_end_pair(): { stroke_id: StrokeId; vertex: VertexId } | null {
    if (edit_state === null || extra_selection.length > 0 || selected_vertex === null || extra_vertex !== null) return null;
    if (!stroke_end_can_detach_from_shared_vertex(tablet_document, edit_state.stroke_id, selected_vertex)) return null;
    return { stroke_id: edit_state.stroke_id, vertex: selected_vertex };
  }
  detach_end_button.addEventListener("click", () => {
    const pair = selected_detach_end_pair();
    if (pair === null || stroke_bounds_a_patch(tablet_document, pair.stroke_id)) return;
    reset_pose_before_edit(); // the new vertex is placed where the old one is drawn
    begin_history_step(history, tablet_document);
    selected_vertex = detach_stroke_end_from_shared_vertex(tablet_document, pair.stroke_id, pair.vertex);
    end_edit_step(`detach line ${pair.stroke_id} from vertex ${pair.vertex}`);
    request_render();
  });

  // Pin to line (plan-sketchpad-pin-vertex-to-selected-line.md): with exactly one
  // vertex and one stroke selected, pins the vertex to the nearest point of the
  // stroke; a vertex pinned elsewhere moves its pin (Q7). Done by the pin button,
  // which falls back to its other jobs when the pair is refused. Both stay
  // selected (Q6).
  function selected_pin_to_line_pair(): { vertex: VertexId; stroke_id: StrokeId } | null {
    if (edit_state === null || extra_selection.length > 0 || selected_vertex === null || extra_vertex !== null) return null;
    if (!vertex_can_pin_to_stroke(tablet_document, selected_vertex, edit_state.stroke_id)) return null;
    // A patch's sub-curve ends at its current pin (Q7).
    if (pin_by_vertex(tablet_document, selected_vertex) !== null && pin_is_locked(tablet_document, selected_vertex)) return null;
    return { vertex: selected_vertex, stroke_id: edit_state.stroke_id };
  }
  function pin_selected_vertex_to_line(): void {
    const pair = selected_pin_to_line_pair();
    if (pair === null) return;
    reset_pose_before_edit(); // the pin goes to the nearest point of the drawn line
    begin_history_step(history, tablet_document);
    pin_vertex_to_stroke(tablet_document, pair.vertex, pair.stroke_id);
    end_edit_step(`pin vertex ${pair.vertex} to line ${pair.stroke_id}`);
    request_render();
  }

  // Pin to surface (plan-sketchpad-pin-vertex-to-selected-surface.md): with
  // exactly one vertex and one patch selected (lines or not), pins the vertex to
  // the nearest point of the patch's surface (Q4); a vertex pinned elsewhere
  // moves its pin. Done by the pin button, not when the pair is refused (Q5).
  // Both stay selected (Q6).
  function selected_pin_to_surface_pair(): { vertex: VertexId; patch_index: number } | null {
    if (selected_patch === null || extra_patch !== null || selected_vertex === null || extra_vertex !== null) return null;
    const patch = tablet_document.patches[selected_patch];
    if (patch === undefined || !vertex_can_pin_to_selected_surface(tablet_document, selected_vertex, patch)) return null;
    // A patch's sub-curve ends at its current line pin.
    if (pin_by_vertex(tablet_document, selected_vertex) !== null && pin_is_locked(tablet_document, selected_vertex)) return null;
    return { vertex: selected_vertex, patch_index: selected_patch };
  }
  function pin_selected_vertex_to_surface(): void {
    const pair = selected_pin_to_surface_pair();
    if (pair === null) return;
    const patch = tablet_document.patches[pair.patch_index];
    reset_pose_before_edit(); // before the nearest surface point is read
    const nearest = nearest_point_on_patch(tablet_document, patch, vertex_position(tablet_document, pair.vertex));
    if (nearest === null) return;
    begin_history_step(history, tablet_document);
    pin_vertex_to_surface(tablet_document, pair.vertex, patch, nearest.u, nearest.v);
    end_edit_step(`pin vertex ${pair.vertex} to surface ${patch.id}`);
    request_render();
  }

  // The tap the armed pin_selected_vertex tool waits for, inside the pen gesture's history
  // step: pins the selected vertex to the nearest point of the line or surface under the
  // pen. Off both it cancels. The vertex stays selected either way.
  function pin_selected_vertex_to_host(screen: V2): void {
    const vertex = vertex_waiting_to_be_pinned();
    const host = pick_pin_host(screen);
    set_armed_tool(null);
    if (vertex === null || host === null) return;
    if (host.kind === "stroke") {
      pin_vertex_to_stroke(tablet_document, vertex, host.stroke_id);
      pen_history_label = `pin vertex ${vertex} to line ${host.stroke_id}`;
      return;
    }
    const patch = tablet_document.patches[host.patch];
    const nearest = nearest_point_on_patch(tablet_document, patch, vertex_position(tablet_document, vertex));
    if (nearest === null) return;
    pin_vertex_to_surface(tablet_document, vertex, patch, nearest.u, nearest.v);
    pen_history_label = `pin vertex ${vertex} to surface ${patch.id}`;
  }

  // Midline (plan-sketchpad-midline.md Q72): toggles the midline flag on the
  // selected vertex or stroke; enforce_midline in request_render snaps it to
  // x = 0 at once. Setting the flag drops any pin competing for the same
  // position (Q71): the vertex's own, or the endpoints' of a stroke.
  const midline_button = document.getElementById("midline_button") as HTMLButtonElement;
  function refresh_midline_button_armed(): void {
    const vertex = sole_selected_vertex();
    const flagged = vertex !== null
      ? vertex_by_id(tablet_document, vertex).midline === true
      : edit_state !== null && stroke_by_id(tablet_document, edit_state.stroke_id).midline === true;
    midline_button.classList.toggle("armed", flagged);
  }
  midline_button.addEventListener("click", () => {
    let flagged: { midline?: boolean };
    let claimed_vertices: VertexId[];
    const vertex = sole_selected_vertex();
    if (vertex !== null) {
      flagged = vertex_by_id(tablet_document, vertex);
      claimed_vertices = [vertex];
    } else if (edit_state !== null) {
      const stroke = stroke_by_id(tablet_document, edit_state.stroke_id);
      flagged = stroke;
      claimed_vertices = [stroke.p0_vertex, stroke.p3_vertex];
    } else {
      return;
    }
    reset_pose_before_edit();
    begin_history_step(history, tablet_document);
    const midline_target = vertex !== null ? `vertex ${vertex}` : `stroke ${edit_state!.stroke_id}`;
    let label = `set midline ${midline_target}`;
    if (flagged.midline === true) {
      delete flagged.midline;
      label = `clear midline ${midline_target}`;
    } else {
      flagged.midline = true;
      unpin_vertices(tablet_document, claimed_vertices);
    }
    end_edit_step(label);
    request_render();
  });

  // Style panel: the C++ Selection panel's radii controls (game_main.cpp, search
  // "raw radii") for the selected stroke. `width` scales the stroke's own profile
  // (keeps its taper), `taper` picks a preset end shape at that width, `raw`
  // shows the four multipliers (read only; a width drag on the line changes one of
  // them, and the one it would change is highlighted; hovering a number tints its
  // place on the line, until it starts to change), `fade` the four fade numbers the same way
  // (no drag sets them),
  // "make untouched again" drops the line's own middle offsets (make_stroke_untouched),
  // `facing within` the stroke's drawn_whole_facing_within_turns. The wheel
  // steps the control under the pointer. One history entry per
  // slider drag or per picked value; consecutive edits of one stroke merge into one entry.
  // While the panel is open the sketchpad is in style mode (see stroke_width_drag_begin).
  const style_button = document.getElementById("style_button") as HTMLButtonElement;
  const style_panel = document.getElementById("style_panel") as HTMLDivElement;
  // Full widths in meters, 0.2 mm to 8 mm; log scale, as the C++ slider.
  const WIDTH_SLIDER_MIN = 0.0002, WIDTH_SLIDER_MAX = 0.008;
  const TAPER_PRESETS: { name: string; widths: StrokeWidths }[] = [
    { name: "flat", widths: [1, 1, 1, 1] },
    { name: "default (.25 1 1 .25)", widths: [0.25, 1, 1, 0.25] },
    { name: "tip in (.25 1 1 1)", widths: [0.25, 1, 1, 1] },
    { name: "tip out (1 1 1 .25)", widths: [1, 1, 1, 0.25] },
  ];
  const style_panel_empty = document.createElement("div");
  style_panel_empty.className = "empty";
  style_panel_empty.textContent = "(no line selected)";
  const style_panel_controls = document.createElement("div");
  style_panel_controls.className = "controls";
  const width_slider = document.createElement("input");
  width_slider.type = "range";
  width_slider.min = "0";
  width_slider.max = "1";
  width_slider.step = "0.001";
  const width_readout = document.createElement("span");
  const taper_select = document.createElement("select");
  for (const preset of TAPER_PRESETS) taper_select.appendChild(new Option(preset.name));
  taper_select.appendChild(new Option("custom"));
  // The four width numbers, typed into (Enter or leaving the field sets one; Escape or a
  // value that is not a number puts the shown value back), or changed by a width drag. The
  // two ends are the junctions' widths (Vertex.width: every line ending there changes), the
  // two middles the profile at 1/3 and 2/3 (this line's middle offsets). A number that can't
  // be set is read only (stroke_control_value_is_editable): an end on a vertex pinned to a
  // stroke shows the width it reads from its host, an inhibited line's middles show 0.
  function profile_number_fields(): HTMLInputElement[] {
    return [0, 1, 2, 3].map(() => {
      const number = document.createElement("input");
      number.type = "text";
      number.inputMode = "decimal";
      number.className = "raw_number";
      return number;
    });
  }
  const raw_numbers = profile_number_fields();
  // The four fade numbers, the same way (the junctions' Vertex.fade, this line's fade middle
  // offsets), each 0 (the line's color) to 1 (the paper); no canvas drag sets them.
  const fade_numbers = profile_number_fields();
  function profile_numbers_of(kind: StrokeProfileKind): HTMLInputElement[] {
    if (kind === "width") return raw_numbers;
    return fade_numbers;
  }
  function labelled_row(label: string, ...controls: HTMLElement[]): HTMLLabelElement {
    const row = document.createElement("label");
    row.append(label, ...controls);
    return row;
  }
  const fade_row = labelled_row("fade", ...fade_numbers);
  fade_row.title = "mixes the line toward the paper: 0 = the line's color, 1 = the paper";
  // The angle within which the picture view draws the line whole, not only its contour
  // pieces (drawn_whole_facing_within_turns): 0 to a quarter turn, 0 = never whole, the full
  // quarter = always drawn, the same as the "always" button. Hidden for a
  // straight line, which has no plane to measure the angle from (the button still works on it).
  const FACING_WITHIN_MAX_TURNS = ALWAYS_DRAWN_FACING_WITHIN_TURNS;
  const facing_within_slider = document.createElement("input");
  facing_within_slider.type = "range";
  facing_within_slider.min = "0";
  facing_within_slider.max = String(FACING_WITHIN_MAX_TURNS);
  facing_within_slider.step = "0.0005";
  facing_within_slider.title = "the line is drawn whole when the eye is within this angle of the line's plane normal (1 turn = 360°)";
  const facing_within_readout = document.createElement("span");
  const facing_within_row = labelled_row("facing within", facing_within_slider, facing_within_readout);
  // What a pinned end of the line reads, and from which line (pinned_ends_text).
  const pinned_ends_line = document.createElement("div");
  style_panel_controls.append(
    labelled_row("width", width_slider, width_readout),
    pinned_ends_line,
    labelled_row("taper", taper_select),
    labelled_row("raw", ...raw_numbers),
    fade_row,
    facing_within_row,
  );
  // "Make untouched again": the selected line loses both its middle offset pairs
  // (make_stroke_untouched), so its middles follow its junctions again. Disabled while it
  // has none.
  const make_untouched_button = document.createElement("button");
  make_untouched_button.textContent = "make untouched again";
  make_untouched_button.title = "drop this line's own middle widths and fades: its middles follow its ends again";
  style_panel_controls.append(make_untouched_button);
  make_untouched_button.addEventListener("click", () => {
    if (edit_state === null) return;
    const stroke = stroke_by_id(tablet_document, edit_state.stroke_id);
    if (!stroke_is_touched(stroke)) return;
    begin_history_step(history, tablet_document);
    make_stroke_untouched(stroke);
    end_edit_step(`make untouched stroke ${stroke.id}`);
    request_render();
  });
  // Transfer style: the first selected line (the one this panel shows) gives its width
  // and fade to the other selected lines.
  const transfer_style_button = document.createElement("button");
  transfer_style_button.textContent = "transfer style";
  style_panel_controls.append(transfer_style_button);
  transfer_style_button.addEventListener("click", () => {
    if (edit_state === null || extra_selection.length === 0) return;
    begin_history_step(history, tablet_document);
    transfer_stroke_style(tablet_document, edit_state.stroke_id, extra_selection);
    end_edit_step(`transfer style of stroke ${edit_state.stroke_id} to ${extra_selection.join(" ")}`);
    request_render();
  });
  style_panel.append(style_panel_empty, style_panel_controls);

  function largest_width(widths: StrokeWidths): number {
    return Math.max(widths[0], widths[1], widths[2], widths[3]);
  }
  function widths_equal(a: StrokeWidths, b: StrokeWidths): boolean {
    return a.every((value, index) => Math.abs(value - b[index]) < 1e-9);
  }
  // The panel shows a width in millimeters and stores it in meters; other numbers show as
  // stored.
  const MILLIMETERS_PER_METER = 1000;
  function shown_profile_number(kind: StrokeProfileKind, stored_value: number): number {
    if (kind === "width") return stored_value * MILLIMETERS_PER_METER;
    return stored_value;
  }
  // Back from a shown number to the stored one. A width is rounded to a nanometer, so a
  // typed 0.6 (mm) is stored as 0.0006 and not with float dust.
  function stored_profile_number(kind: StrokeProfileKind, shown_value: number): number {
    if (kind === "width") return Math.round(shown_value * 1e6) / 1e9;
    return shown_value;
  }
  function shown_profile_number_text(kind: StrokeProfileKind, stored_value: number): string {
    return shown_profile_number(kind, stored_value).toFixed(2);
  }
  // One wheel notch on a number, in the shown number.
  function profile_number_wheel_step(kind: StrokeProfileKind): number {
    if (kind === "width") return 0.1;
    return 0.02;
  }
  // The width the slider shows: the largest of the four numbers, 0 for an inhibited line
  // (its far left end), whatever its ends are.
  function shown_width_of(stroke: Stroke): number {
    if (stroke_is_inhibited(stroke)) return 0;
    return largest_width(stroke_width_profile(tablet_document, stroke));
  }
  function selected_stroke_widths(): StrokeWidths {
    return stroke_width_profile(tablet_document, stroke_by_id(tablet_document, edit_state!.stroke_id));
  }
  function selected_stroke_profile(kind: StrokeProfileKind): StrokeWidths {
    if (kind === "width") return selected_stroke_widths();
    return stroke_fade_profile(tablet_document, stroke_by_id(tablet_document, edit_state!.stroke_id));
  }
  function selected_stroke_number_is_editable(kind: StrokeProfileKind, index: number): boolean {
    return stroke_control_value_is_editable(tablet_document, stroke_by_id(tablet_document, edit_state!.stroke_id), kind, index);
  }
  function refresh_style_panel(): void {
    const has_stroke = edit_state !== null;
    style_panel_empty.style.display = has_stroke ? "none" : "";
    style_panel_controls.style.display = has_stroke ? "" : "none";
    if (!has_stroke) {
      // NOTE: a hidden number gets no pointerleave, so its hover would tint the next selected line.
      hovered_profile_number = null;
      return;
    }
    transfer_style_button.disabled = extra_selection.length === 0;
    transfer_style_button.title = extra_selection.length === 0
      ? "select the line with the style first, then the lines that get it"
      : `width and fade of line ${edit_state!.stroke_id} go to line ${extra_selection.join(", ")}`;
    const stroke = stroke_by_id(tablet_document, edit_state!.stroke_id);
    const widths = stroke_width_profile(tablet_document, stroke);
    const width = shown_width_of(stroke);
    // Don't fight the control being dragged/typed into.
    const active = document.activeElement;
    const is_straight_stroke = stroke_view_angle_turns(stroke, tablet_document, camera_eye(camera), false) === null;
    facing_within_row.style.display = is_straight_stroke ? "none" : "";
    const facing_within_turns = stroke.drawn_whole_facing_within_turns ?? 0;
    if (active !== facing_within_slider) facing_within_slider.value = String(facing_within_turns);
    if (stroke_is_always_drawn(stroke)) {
      facing_within_readout.textContent = "always";
    } else if (facing_within_turns > 0) {
      facing_within_readout.textContent = `${facing_within_turns.toFixed(4)} turn (${(facing_within_turns * 360).toFixed(1)}°)`;
    } else {
      facing_within_readout.textContent = "off";
    }
    const slider_width = slider_width_of(stroke);
    width_slider.disabled = pinned_ends_of(stroke).length === 2;
    if (active !== width_slider) width_slider.value = String(width_slider_position_of(slider_width));
    width_readout.textContent = `${shown_profile_number_text("width", slider_width)} mm`;
    pinned_ends_line.textContent = pinned_ends_text(stroke);
    pinned_ends_line.style.display = pinned_ends_line.textContent === "" ? "none" : "";
    const preset_index = TAPER_PRESETS.findIndex((preset) => width > 0 && widths_equal(widths, preset.widths.map((r) => r * width) as StrokeWidths));
    taper_select.selectedIndex = preset_index >= 0 ? preset_index : TAPER_PRESETS.length;
    const fades = stroke_fade_profile(tablet_document, stroke);
    const shown_profiles: [StrokeProfileKind, StrokeWidths][] = [["width", widths], ["fade", fades]];
    for (const [kind, profile] of shown_profiles) {
      profile_numbers_of(kind).forEach((number, index) => {
        number.readOnly = !stroke_control_value_is_editable(tablet_document, stroke, kind, index);
        if (number === active) return;
        number.value = shown_profile_number_text(kind, profile[index]);
      });
    }
    make_untouched_button.disabled = !stroke_is_touched(stroke);
  }
  // Highlights the number hovered, or the one a hovering pen would grab, when that
  // line is the one the panel shows (another line's number is not in the row). Every
  // frame, since a hover frame does not refresh the rest of the panel.
  function refresh_style_panel_picked_number(): void {
    let highlighted_field: HTMLInputElement | null = null;
    if (picked_profile_number !== null && !picked_profile_number.is_being_changed
      && edit_state !== null && picked_profile_number.stroke_id === edit_state.stroke_id) {
      const { kind, index } = picked_profile_number.number;
      highlighted_field = profile_numbers_of(kind)[index];
    }
    for (const field of [...raw_numbers, ...fade_numbers]) field.classList.toggle("picked", field === highlighted_field);
  }
  // A slider drag is many `input` events and one `change`; the step opens on
  // the first input and closes on the change.
  let width_edit_pending = false;
  function begin_width_edit(): void {
    if (width_edit_pending) return;
    begin_history_step(history, tablet_document);
    width_edit_pending = true;
  }
  // All four numbers (store_stroke_profile): the two ends are junctions, so every line
  // ending there gets the new end too, inside the same undo step as the edit.
  function apply_widths_to_selected_stroke(widths: StrokeWidths): void {
    if (edit_state === null) return;
    begin_width_edit();
    store_stroke_profile(tablet_document, stroke_by_id(tablet_document, edit_state.stroke_id), "width", widths);
    request_render();
  }
  // One number (set_stroke_control_value): an end sets its junction, so every line ending
  // there changes and keeps its middle offsets; a middle sets this line's offset. The line's
  // other numbers stay.
  function apply_profile_number_to_selected_stroke(kind: StrokeProfileKind, index: number, value: number): void {
    if (edit_state === null) return;
    begin_width_edit();
    set_stroke_control_value(tablet_document, stroke_by_id(tablet_document, edit_state.stroke_id), kind, index, value);
    request_render();
  }
  // `label`: the history entry's name; consecutive edits under one label merge.
  function commit_widths_edit(label: string): void {
    if (!width_edit_pending || edit_state === null) return;
    width_edit_pending = false;
    end_edit_step(label, true);
    request_render();
  }
  // After a width edit of the selected line: new lines get the width the panel's width
  // readout now shows (remember_new_line_width).
  function remember_selected_stroke_width_for_new_lines(): void {
    if (edit_state === null) return;
    remember_new_line_width(shown_width_of(stroke_by_id(tablet_document, edit_state.stroke_id)));
  }
  // The label of a width slider or taper edit of the selected line.
  function selected_stroke_width_label(): string {
    return `set width stroke ${edit_state!.stroke_id}`;
  }
  // The label of a number edit: an end names the junction it sets, a middle the line.
  function profile_number_label(kind: StrokeProfileKind, index: number): string {
    const stroke = stroke_by_id(tablet_document, edit_state!.stroke_id);
    if (index === 0 || index === 3) return `set junction ${kind} vertex ${stroke_end_vertex(stroke, index)}`;
    return `set ${kind} stroke ${stroke.id}`;
  }
  // The slider's position (0 to 1, log scale) for a width.
  function width_slider_position_of(width: number): number {
    const clamped = Math.min(Math.max(width, WIDTH_SLIDER_MIN), WIDTH_SLIDER_MAX);
    return Math.log(clamped / WIDTH_SLIDER_MIN) / Math.log(WIDTH_SLIDER_MAX / WIDTH_SLIDER_MIN);
  }
  // The line's ends pinned to another line (pin_by_vertex), with the width each reads from
  // its host there (vertex_junction_value). A vertex pinned to a surface keeps its own
  // width, so it is not one of them.
  type PinnedEnd = { name: "start" | "end"; index: 0 | 3; host: StrokeId; width: number };
  function pinned_ends_of(stroke: Stroke): PinnedEnd[] {
    const ends = [{ name: "start", index: 0, vertex: stroke.p0_vertex }, { name: "end", index: 3, vertex: stroke.p3_vertex }] as const;
    return ends.flatMap((end) => {
      const pin = pin_by_vertex(tablet_document, end.vertex);
      if (pin === null) return [];
      return [{ name: end.name, index: end.index, host: pin.host_stroke, width: vertex_junction_value(tablet_document, end.vertex, "width") }];
    });
  }
  // The width the slider shows and scales. A pinned end has its host's width, which this
  // line cannot set, so on a line with one pinned end the slider is the free end's width:
  // it scales the free end and the middles, and the free end may go thinner or wider than
  // the pinned one. Otherwise it is the largest of the four (shown_width_of). With both ends
  // pinned the slider is disabled (refresh_style_panel), as no end width is this line's.
  function slider_width_of(stroke: Stroke): number {
    const pinned_ends = pinned_ends_of(stroke);
    if (pinned_ends.length !== 1 || stroke_is_inhibited(stroke)) return shown_width_of(stroke);
    const free_index = pinned_ends[0].index === 0 ? 3 : 0;
    return stroke_width_profile(tablet_document, stroke)[free_index];
  }
  // The panel line under the width row: what a pinned end reads and from which line. Empty
  // on a line with no end pinned to a line.
  function pinned_ends_text(stroke: Stroke): string {
    const pinned_ends = pinned_ends_of(stroke);
    if (pinned_ends.length === 2) return `both ends pinned: width comes from line ${pinned_ends[0].host} and line ${pinned_ends[1].host}`;
    return pinned_ends.map((end) => `${end.name}: ${shown_profile_number_text("width", end.width)} mm, pinned to line ${end.host}`).join("");
  }
  // The width at the slider's position (0 to 1, log scale), keeping the stroke's taper.
  function apply_width_slider_position(position: number): void {
    if (edit_state === null) return;
    const stroke = stroke_by_id(tablet_document, edit_state.stroke_id);
    // NOTE: a disabled slider can still get a wheel event.
    if (pinned_ends_of(stroke).length === 2) return;
    // The far left end, below the log scale, inhibits the line (stroke_is_inhibited); its
    // ends are junctions and stay.
    if (position <= 0) {
      begin_width_edit();
      set_stroke_inhibited(stroke, true);
      request_render();
      return;
    }
    const new_width = WIDTH_SLIDER_MIN * Math.pow(WIDTH_SLIDER_MAX / WIDTH_SLIDER_MIN, position);
    // An inhibited line (shown width 0) comes back flat at the new width (a pinned end
    // keeps its host's). So does a line whose free end is at 0, which has no factor.
    const width = slider_width_of(stroke);
    const widths = stroke_width_profile(tablet_document, stroke);
    const scaled = width > 0 ? widths.map((r) => r * new_width / width) : [1, 1, 1, 1].map((r) => r * new_width);
    // An untouched line (no width middle offsets; an inhibited one has none) stays
    // untouched: only its two junctions are set, and its middles, the straight run between
    // them, scale with them. Storing the scaled middles would leave float dust offsets and
    // mark it touched. A pinned end keeps its host's width.
    if (stroke.width_middle_offsets === undefined) {
      begin_width_edit();
      set_stroke_inhibited(stroke, false);
      set_vertex_junction_value(tablet_document, stroke.p0_vertex, "width", scaled[0]);
      set_vertex_junction_value(tablet_document, stroke.p3_vertex, "width", scaled[3]);
      request_render();
      return;
    }
    apply_widths_to_selected_stroke(scaled as StrokeWidths);
  }
  width_slider.addEventListener("input", () => apply_width_slider_position(Number(width_slider.value)));
  width_slider.addEventListener("change", () => {
    commit_widths_edit(selected_stroke_width_label());
    remember_selected_stroke_width_for_new_lines();
  });
  // The facing within slider, the same way: one history step per drag, and consecutive
  // edits of one stroke merge into one entry.
  let facing_within_edit_pending = false;
  function apply_facing_within_to_selected_stroke(turns: number): void {
    if (edit_state === null) return;
    if (!facing_within_edit_pending) {
      begin_history_step(history, tablet_document);
      facing_within_edit_pending = true;
    }
    set_stroke_drawn_whole_facing_within_turns(tablet_document, edit_state.stroke_id, turns);
    refresh_always_drawn_button_armed(); // the full limit lights the "always" button
    request_render();
  }
  function commit_facing_within_edit(): void {
    if (!facing_within_edit_pending || edit_state === null) return;
    facing_within_edit_pending = false;
    end_edit_step(`set facing within stroke ${edit_state.stroke_id}`, true);
    request_render();
  }
  facing_within_slider.addEventListener("input", () => apply_facing_within_to_selected_stroke(Number(facing_within_slider.value)));
  facing_within_slider.addEventListener("change", commit_facing_within_edit);

  // The scroll wheel on a panel control (the four `raw` numbers, `width`, `facing within`):
  // one notch one step, Shift a fifth of it, only on the control under the pointer. Each
  // notch is a history step of its own under the control's merge label, so a run of notches
  // is one entry.
  const WHEEL_SHIFT_FRACTION = 0.2;
  // A mouse notch is 100 pixels of wheel delta in Chrome; a trackpad sends many small
  // deltas, which add up here to whole notches, the rest kept for the next event.
  const WHEEL_PIXELS_PER_NOTCH = 100;
  let wheel_pending_pixels = 0;
  let wheel_pending_control: EventTarget | null = null;
  // Whole notches in this event: positive for up (away from the user). Shift turns the wheel
  // horizontal in Chrome, so deltaX counts too.
  function wheel_notches(event: WheelEvent): number {
    if (event.currentTarget !== wheel_pending_control) {
      wheel_pending_pixels = 0;
      wheel_pending_control = event.currentTarget;
    }
    const delta = event.deltaY !== 0 ? event.deltaY : event.deltaX;
    let pixels_per_delta_unit = 1;
    if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) pixels_per_delta_unit = WHEEL_PIXELS_PER_NOTCH / 3;
    if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) pixels_per_delta_unit = WHEEL_PIXELS_PER_NOTCH;
    wheel_pending_pixels -= delta * pixels_per_delta_unit;
    const notches = Math.trunc(wheel_pending_pixels / WHEEL_PIXELS_PER_NOTCH);
    wheel_pending_pixels -= notches * WHEEL_PIXELS_PER_NOTCH;
    return notches;
  }
  // The change this wheel event asks for, `step` per notch; 0 until a whole notch is in.
  function wheel_step(event: WheelEvent, step: number): number {
    const fraction = event.shiftKey ? WHEEL_SHIFT_FRACTION : 1;
    return wheel_notches(event) * step * fraction;
  }
  // Wheel steps would otherwise leave float dust (0.30000000000000004) in the file.
  function round_wheel_value(value: number): number {
    return Math.round(value * 1e5) / 1e5;
  }
  width_slider.addEventListener("wheel", (event) => {
    event.preventDefault();
    if (edit_state === null) return;
    const position = Math.min(Math.max(Number(width_slider.value) + wheel_step(event, 1 / 20), 0), 1);
    width_slider.value = String(position);
    apply_width_slider_position(position);
    commit_widths_edit(selected_stroke_width_label());
    remember_selected_stroke_width_for_new_lines();
  }, { passive: false });
  facing_within_slider.addEventListener("wheel", (event) => {
    event.preventDefault();
    if (edit_state === null) return;
    const stored_turns = stroke_by_id(tablet_document, edit_state.stroke_id).drawn_whole_facing_within_turns ?? 0;
    const turns = round_wheel_value(Math.min(Math.max(stored_turns + wheel_step(event, 0.0025), 0), FACING_WITHIN_MAX_TURNS));
    facing_within_slider.value = String(turns);
    apply_facing_within_to_selected_stroke(turns);
    commit_facing_within_edit();
  }, { passive: false });
  taper_select.addEventListener("change", () => {
    if (edit_state === null || taper_select.selectedIndex >= TAPER_PRESETS.length) return;
    // An inhibited line (shown width 0) has no width to shape: it stays as it is.
    const width = shown_width_of(stroke_by_id(tablet_document, edit_state.stroke_id));
    if (width === 0) return;
    apply_widths_to_selected_stroke(TAPER_PRESETS[taper_select.selectedIndex].widths.map((r) => r * width) as StrokeWidths);
    commit_widths_edit(selected_stroke_width_label());
  });
  // A typed width or fade number: the line it was typed for (the panel's line when the
  // field took the focus), so a selection changed meanwhile does not get it.
  let raw_number_typed_for: StrokeId | null = null;
  // The lowest value a width or fade number can be set to, as a width drag: not below zero
  // (or below where it is, for a number that is already negative).
  function lowest_profile_number(stored_value: number): number {
    return Math.min(stored_value, 0);
  }
  // The highest: a width has no bound; a fade not above 1, the paper (or above where it is,
  // for a number that is already above 1, which draws as 1).
  function highest_profile_number(kind: StrokeProfileKind, stored_value: number): number {
    if (kind === "width") return Infinity;
    return Math.max(stored_value, 1);
  }
  // `value` kept between the bounds of a number whose stored value is `stored_value`.
  function bounded_profile_number(kind: StrokeProfileKind, value: number, stored_value: number): number {
    const not_too_low = Math.max(value, lowest_profile_number(stored_value));
    return Math.min(not_too_low, highest_profile_number(kind, stored_value));
  }
  function set_typed_profile_number(kind: StrokeProfileKind, index: number): void {
    const number = profile_numbers_of(kind)[index];
    if (edit_state === null || edit_state.stroke_id !== raw_number_typed_for) return;
    const typed = Number(number.value.trim());
    const stored = selected_stroke_profile(kind);
    if (number.value.trim() === "" || !Number.isFinite(typed) || !selected_stroke_number_is_editable(kind, index)) {
      number.value = shown_profile_number_text(kind, stored[index]);
      return;
    }
    const value = bounded_profile_number(kind, stored_profile_number(kind, typed), stored[index]);
    apply_profile_number_to_selected_stroke(kind, index, value);
    commit_widths_edit(profile_number_label(kind, index));
    if (kind === "width") remember_selected_stroke_width_for_new_lines();
    number.value = shown_profile_number_text(kind, value);
  }
  function attach_profile_number_listeners(kind: StrokeProfileKind): void {
    profile_numbers_of(kind).forEach((number, index) => {
      number.addEventListener("focus", () => {
        raw_number_typed_for = edit_state === null ? null : edit_state.stroke_id;
        focused_profile_number = { kind, index };
        hovered_profile_number_is_being_changed = true;
        request_frame(); // the line's look only, nothing changed
      });
      number.addEventListener("blur", () => {
        focused_profile_number = null;
        request_frame();
      });
      number.addEventListener("pointerenter", () => {
        hovered_profile_number = { kind, index };
        hovered_profile_number_is_being_changed = false;
        request_frame();
      });
      number.addEventListener("pointerleave", () => {
        hovered_profile_number = null;
        request_frame();
      });
      number.addEventListener("input", () => {
        hovered_profile_number_is_being_changed = true;
        request_frame();
      });
      number.addEventListener("wheel", (event) => {
        event.preventDefault();
        if (edit_state === null || !selected_stroke_number_is_editable(kind, index)) return;
        hovered_profile_number_is_being_changed = true;
        const stored = selected_stroke_profile(kind);
        // Stepped in the shown number (0.1 mm for a width), with the same bounds as a
        // typed number.
        const shown_value = round_wheel_value(shown_profile_number(kind, stored[index]) + wheel_step(event, profile_number_wheel_step(kind)));
        const value = bounded_profile_number(kind, stored_profile_number(kind, shown_value), stored[index]);
        apply_profile_number_to_selected_stroke(kind, index, value);
        commit_widths_edit(profile_number_label(kind, index));
        if (kind === "width") remember_selected_stroke_width_for_new_lines();
        // refresh_style_panel leaves a focused field alone.
        number.value = shown_profile_number_text(kind, value);
      }, { passive: false });
      // Escape and Enter leave the field by the page-wide rule (leave_field_on_escape_or_enter).
      number.addEventListener("change", () => set_typed_profile_number(kind, index));
      number.addEventListener("blur", refresh_style_panel);
    });
  }
  attach_profile_number_listeners("width");
  attach_profile_number_listeners("fade");
  // gestures.ts cancels the canvas's pointerdown, which may keep the focus in the field (and
  // the page's keys off): a pen or finger on the canvas leaves any field, as a click would.
  canvas.addEventListener("pointerdown", () => {
    if (keyboard_is_typing_into_a_field()) (document.activeElement as HTMLElement).blur();
  }, true);
  style_button.addEventListener("click", () => {
    style_panel.classList.toggle("open");
    style_button.classList.toggle("armed", style_panel.classList.contains("open"));
    // The hot item and the tint follow style mode, so the whole frame is redrawn.
    request_render();
  });

  // Style mode: on while the style panel is open. Pen down on any line (its stored side)
  // selects it and starts a width drag; control points, pins and handles don't move;
  // pen down on empty space orbits. Fingers are the camera as always.
  function style_mode_is_on(): boolean {
    return style_panel.classList.contains("open");
  }

  // The spot of a line nearest a screen position, on the line as its ribbon draws it
  // (drawn_stroke_points), where it is not cut away, in CSS pixels.
  type StrokeWidthGrabbedSpot = {
    length_fraction: number; // along the drawn line, 0 at p0, 1 at p3
    center_world: V3;
    center_screen: V2;
    line_direction_screen: V2; // unit, along the screen segment the spot is on
  };
  function stroke_width_grabbed_spot(stroke_id: StrokeId, screen: V2): StrokeWidthGrabbedSpot | null {
    const points = drawn_stroke_points(stroke_by_id(tablet_document, stroke_id), tablet_document);
    const point_count = points.length / 3;
    const fractions = new Float64Array(point_count);
    polyline_length_fractions(points, point_count, fractions);
    const project = camera_screen_projector(camera, canvas.clientWidth, canvas.clientHeight);
    const world_point = (index: number): V3 => v3(points[3 * index], points[3 * index + 1], points[3 * index + 2]);
    let nearest: StrokeWidthGrabbedSpot | null = null;
    let nearest_distance = Infinity;
    let previous_screen = project(world_point(0));
    for (let index = 1; index < point_count; index++) {
      const segment_start = previous_screen;
      const segment_end = project(world_point(index));
      previous_screen = segment_end;
      if (segment_start === null || segment_end === null) continue;
      let on_segment = nearest_point_on_segment(screen, segment_start, segment_end);
      if (on_segment.distance >= nearest_distance) continue;
      if (cross_section !== null) {
        const drawn_part = drawn_part_of_segment(cross_section, world_point(index - 1), world_point(index));
        if (drawn_part === null) continue;
        // `t` stays along the whole segment, held to its drawn part.
        const t = Math.max(drawn_part.from, Math.min(drawn_part.to, on_segment.t));
        const spot_x = segment_start.x + (segment_end.x - segment_start.x) * t;
        const spot_y = segment_start.y + (segment_end.y - segment_start.y) * t;
        on_segment = { t, distance: Math.hypot(screen.x - spot_x, screen.y - spot_y) };
        if (on_segment.distance >= nearest_distance) continue;
      }
      nearest_distance = on_segment.distance;
      const t = on_segment.t;
      const segment_x = segment_end.x - segment_start.x;
      const segment_y = segment_end.y - segment_start.y;
      const segment_length = Math.hypot(segment_x, segment_y);
      // A segment seen end-on has no direction on screen; screen-right stands in.
      let line_direction_screen: V2 = { x: 1, y: 0 };
      if (segment_length > 1e-9) line_direction_screen = { x: segment_x / segment_length, y: segment_y / segment_length };
      nearest = {
        length_fraction: fractions[index - 1] + (fractions[index] - fractions[index - 1]) * t,
        center_world: v3_add(world_point(index - 1), v3_scale(v3_sub(world_point(index), world_point(index - 1)), t)),
        center_screen: { x: segment_start.x + segment_x * t, y: segment_start.y + segment_y * t },
        line_direction_screen,
      };
    }
    return nearest;
  }

  // One pen drag that changes one width number of one line. Relative: nothing changes on
  // pen down, then the line's edge at the grabbed spot moves on screen as far as the pen
  // moves along `outward_direction_screen`. An end number is the junction's width
  // (Vertex.width), so every line ending there changes; a middle number is this line's own.
  type StrokeWidthDrag = {
    stroke_id: StrokeId;
    width_index: number; // the strongest number at the grabbed spot, the only one changed
    junction_vertex: VertexId | null; // the vertex whose width an end drag sets; null for a middle
    length_fraction: number; // of the grabbed spot
    widths_at_begin: StrokeWidths;
    pen_down_screen: V2;
    outward_direction_screen: V2; // unit, from the line's centre at the spot toward the pen
    pixels_per_width_unit: number; // screen pixels of edge move per 1 (meter) of stroke_width_at, at the spot
  };

  // Below this distance between the pen and the line's centre, the outward direction is the
  // line's screen normal instead (the pen sits on the centre of a thin line).
  const STROKE_WIDTH_DRAG_CENTER_PIXELS = 2;

  // Starts the width drag of `grab` (style_mode_grab_at), the pen down at `screen`; false
  // when the spot's scale can't be found on screen (then the pen-down is not a width drag).
  function stroke_width_drag_begin(grab: StyleModeGrab, screen: V2): boolean {
    const stroke_id = grab.stroke_id;
    const spot = grab.spot;
    const project = camera_screen_projector(camera, canvas.clientWidth, canvas.clientHeight);
    // The camera scale at the spot's own depth: a step of half the default width to
    // screen-right, which is how far the edge moves when the width grows by the default width.
    const stepped_screen = project(v3_add(spot.center_world, v3_scale(camera_basis(camera).right, DEFAULT_JUNCTION_WIDTH / 2)));
    if (stepped_screen === null) return false;
    const pixels_per_default_width = Math.hypot(stepped_screen.x - spot.center_screen.x, stepped_screen.y - spot.center_screen.y);
    const pixels_per_width_unit = pixels_per_default_width / DEFAULT_JUNCTION_WIDTH;
    const to_pen_x = screen.x - spot.center_screen.x;
    const to_pen_y = screen.y - spot.center_screen.y;
    const to_pen_length = Math.hypot(to_pen_x, to_pen_y);
    let outward_direction_screen: V2 = { x: to_pen_x / to_pen_length, y: to_pen_y / to_pen_length };
    if (to_pen_length < STROKE_WIDTH_DRAG_CENTER_PIXELS) {
      outward_direction_screen = { x: -spot.line_direction_screen.y, y: spot.line_direction_screen.x };
    }
    const stroke = stroke_by_id(tablet_document, stroke_id);
    let junction_vertex: VertexId | null = null;
    if (grab.width_index === 0 || grab.width_index === 3) junction_vertex = stroke_end_vertex(stroke, grab.width_index);
    stroke_width_drag = {
      stroke_id,
      width_index: grab.width_index,
      junction_vertex,
      length_fraction: spot.length_fraction,
      widths_at_begin: stroke_width_profile(tablet_document, stroke),
      pen_down_screen: screen,
      outward_direction_screen,
      pixels_per_width_unit,
    };
    return true;
  }

  // The pen's move since pen down, along the outward direction, is the edge's move: the
  // grabbed number changes so the width at the spot changes by exactly that much.
  function stroke_width_drag_move(screen: V2): void {
    const drag = stroke_width_drag!;
    const edge_move_pixels = (screen.x - drag.pen_down_screen.x) * drag.outward_direction_screen.x
      + (screen.y - drag.pen_down_screen.y) * drag.outward_direction_screen.y;
    // The edge stops at the line's centre: the width at the spot does not go below zero
    // (or below where it began, for a line that is already negative there).
    const width_at_begin = stroke_width_at(drag.widths_at_begin, drag.length_fraction);
    const lowest_width_change = Math.min(width_at_begin, 0) - width_at_begin;
    const width_change = Math.max(edge_move_pixels / drag.pixels_per_width_unit, lowest_width_change);
    // The number moves by the width change over its influence at the spot
    // (stroke_width_control_value_influence_at): an end moves the line's whole straight run,
    // so its influence is 1 - t or t, not its Bernstein weight.
    const stroke = stroke_by_id(tablet_document, drag.stroke_id);
    const influence = stroke_width_control_value_influence_at(stroke, drag.width_index, drag.length_fraction);
    const number_at_begin = drag.widths_at_begin[drag.width_index];
    // The grabbed number itself does not go below zero either (the other three numbers
    // can leave some width at the spot when it is zero).
    const lowest_number = Math.min(number_at_begin, 0);
    const value = Math.max(number_at_begin + width_change / influence, lowest_number);
    // Only the grabbed number changes (set_stroke_control_value): an end is the junction's
    // width, so the lines ending there get it too, each keeping its middle offsets; a middle
    // is this line's offset.
    set_stroke_control_value(tablet_document, stroke, "width", drag.width_index, value);
    request_render();
  }

  // The undo label of the drag (a tap changed nothing, so the pen gesture's step adds no
  // entry), and the drag is over. A drag that changed the line's width sets the width new
  // lines get (remember_new_line_width); a tap only selects, and sets nothing.
  function stroke_width_drag_end(): string {
    const drag = stroke_width_drag!;
    const stroke = stroke_by_id(tablet_document, drag.stroke_id);
    if (!widths_equal(drag.widths_at_begin, stroke_width_profile(tablet_document, stroke))) {
      remember_new_line_width(shown_width_of(stroke));
    }
    let label = `set width stroke ${drag.stroke_id}`;
    if (drag.junction_vertex !== null) label = `set junction width vertex ${drag.junction_vertex}`;
    stroke_width_drag = null;
    return label;
  }

  // The number picked this frame: the one a running width drag changes, or the one hovered
  // or focused in the style panel, or in style mode the one a pen-down at the hovering pen
  // would grab; null otherwise.
  function resolve_picked_profile_number(): PickedProfileNumber | null {
    if (stroke_width_drag !== null) {
      return { stroke_id: stroke_width_drag.stroke_id, number: { kind: "width", index: stroke_width_drag.width_index }, is_being_changed: true };
    }
    if (edit_state !== null && style_mode_is_on()) {
      const stroke_id = edit_state.stroke_id;
      if (hovered_profile_number !== null) return { stroke_id, number: hovered_profile_number, is_being_changed: hovered_profile_number_is_being_changed };
      if (focused_profile_number !== null) return { stroke_id, number: focused_profile_number, is_being_changed: true };
    }
    if (!style_mode_is_on() || armed_tool !== null || hover_screen === null) return null;
    if (hot_item === null || hot_item.kind !== "stroke") return null;
    const spot = stroke_width_grabbed_spot(hot_item.stroke_id, hover_screen);
    if (spot === null) return null;
    const index = strongest_stroke_width_index_at(spot.length_fraction);
    return { stroke_id: hot_item.stroke_id, number: { kind: "width", index }, is_being_changed: false };
  }

  // Keyboard nudge of the selected vertex (plan-sketchpad-vertex-nudge-link.md
  // Q76-Q78): along the camera's right, its up, or its forward (away from the viewer). Step is screen pixels at the pivot depth,
  // Shift multiplies by 5; a run of nudges on one vertex is one history entry
  // (Khoa 2026-09-27, supersedes plan Q78's one-per-key). A midline vertex is
  // snapped back by the pass in request_render, so it just doesn't leave x = 0;
  // a pinned vertex is left alone (it only slides on its host, by a drag). The
  // move goes through move_vertex, so the attached curves turn with the vertex.
  const NUDGE_STEP_PIXELS = 4;
  const NUDGE_SHIFT_MULTIPLIER = 5;

  // Whether a pen-down at `screen` lands on the selected vertex where it is shown: on its
  // mirrored picture while the selection is shown there, else on its stored side. Not where
  // it is cut away.
  function pen_lands_on_draggable_selected_vertex(screen: V2): boolean {
    if (selected_vertex === null) return false;
    const is_drawn = (world_position: V3): boolean => !is_cut_away(cross_section, world_position);
    const mirrored_positions = drawn_mirrored_vertex_positions();
    if (selected_vertex_is_shown_mirrored(selected_vertex, mirrored_positions)) {
      const picked = pick_active_layer_first((layers) => pick_vertex(tablet_document, camera, screen, canvas, layers, mirrored_positions, is_drawn));
      return picked !== null && picked.vertex === selected_vertex && picked.is_mirrored_side;
    }
    const picked = pick_active_layer_first((layers) => pick_vertex(tablet_document, camera, screen, canvas, layers, /* mirrored_positions */ null, is_drawn));
    return picked !== null && picked.vertex === selected_vertex;
  }
  function nudge_selected_vertex(right_steps: number, up_steps: number, forward_steps: number, shift: boolean): void {
    if (selected_vertex === null || pen_down_screen !== null) return;
    if (edit_state !== null) return; // a stroke selected too owns the keys
    if (vertex_is_pinned(tablet_document, selected_vertex)) return;
    const basis = camera_basis(camera);
    const step = NUDGE_STEP_PIXELS * (shift ? NUDGE_SHIFT_MULTIPLIER : 1) * camera_world_units_per_pixel(camera, canvas.clientHeight);
    const seen_delta = v3_add(
      v3_add(v3_scale(basis.right, right_steps * step), v3_scale(basis.up, up_steps * step)),
      v3_scale(basis.forward, forward_steps * step),
    );
    // A vertex shown on its mirrored side moves the mirrored way, so its picture takes the step.
    let delta = seen_delta;
    if (selected_vertex_is_shown_mirrored(selected_vertex, drawn_mirrored_vertex_positions())) delta = mirrored_across_midline(seen_delta);
    reset_pose_before_edit(); // the step is added to the vertex's drawn position
    begin_history_step(history, tablet_document);
    move_vertex(tablet_document, selected_vertex, v3_add(vertex_position(tablet_document, selected_vertex), delta));
    end_edit_step(`nudge vertex ${selected_vertex}`, true); // a run of nudges = one entry
    request_render();
  }
  // Keyboard nudge of the selected handle (plan-sketchpad-selection-revamp.md
  // Q5/Q13): same keys, step and Shift as the vertex nudge, through the pen-drag
  // path of that handle (edit_nudge_handle), so the smooth neighbour follows.
  // A nudge swings (tilts the line's plane): a key step is an exact, known move,
  // so it needs no plane to hold it. `in_plane` (Ctrl held) keeps the handle in
  // the line's plane instead. A
  // run of nudges on one handle is one history entry. A nudge that moved the handle
  // of an on-surface line refits that line (refit_on_surface_stroke_control_points).
  function nudge_selected_handle(right_steps: number, up_steps: number, forward_steps: number, shift: boolean, in_plane: boolean): void {
    if (edit_state === null || edit_state.selected_handle === null || pen_down_screen !== null) return;
    if (style_mode_is_on()) return; // the handle is not drawn in style mode
    // A handle shown on the line's mirrored side moves the mirrored way, so its picture takes the step.
    const is_mirrored_side = selected_stroke_is_shown_mirrored(stroke_by_id(tablet_document, edit_state.stroke_id));
    const handle = edit_state.selected_handle;
    const step_pixels = NUDGE_STEP_PIXELS * (shift ? NUDGE_SHIFT_MULTIPLIER : 1);
    reset_pose_before_edit(); // the handle is moved from where it is drawn
    begin_history_step(history, tablet_document);
    const nudged_stroke = stroke_by_id(tablet_document, edit_state.stroke_id);
    const offsets_before = JSON.stringify([nudged_stroke.d0, nudged_stroke.d3]);
    edit_nudge_handle(
      edit_state, tablet_document, camera, canvas, handle,
      { x: right_steps * step_pixels, y: -up_steps * step_pixels },
      forward_steps * step_pixels * camera_world_units_per_pixel(camera, canvas.clientHeight),
      in_plane ? "plane" : "swing",
      is_mirrored_side,
    );
    // edit_nudge_handle can move nothing (handle behind the eye, a forward nudge in a
    // plane facing the camera); the refit is not idempotent, so it runs only after a move.
    if (JSON.stringify([nudged_stroke.d0, nudged_stroke.d3]) !== offsets_before) {
      refit_on_surface_stroke_control_points(tablet_document, [nudged_stroke.id]);
    }
    end_edit_step(`nudge handle ${handle} of stroke ${edit_state.stroke_id}`, true);
    request_render();
  }
  // One step of a nudge hotkey, on the selected handle if there is one, else on the selected vertex.
  function nudge_selection(event: KeyboardEvent, right_steps: number, up_steps: number, forward_steps: number): void {
    if (edit_state !== null && edit_state.selected_handle !== null) {
      const in_plane = event.ctrlKey || event.metaKey;
      nudge_selected_handle(right_steps, up_steps, forward_steps, event.shiftKey, in_plane);
    } else {
      nudge_selected_vertex(right_steps, up_steps, forward_steps, event.shiftKey);
    }
  }

  function pen_orbit(position: V2): void {
    if (pen_orbit_last_screen === null) return;
    camera_orbit(
      camera,
      -(position.x - pen_orbit_last_screen.x) * ORBIT_RADIANS_PER_PIXEL,
      (position.y - pen_orbit_last_screen.y) * ORBIT_RADIANS_PER_PIXEL,
    );
    pen_orbit_last_screen = position;
  }

  // Undo/redo (plan-tablet-undo-redo.md): restore drops the selection — the
  // selected stroke may not survive the snapshot.
  function clear_selection_after_history_jump(): void {
    edit_state = null;
    extra_selection = [];
    selected_vertex = null;
    extra_vertex = null;
    selected_patch = null;
    extra_patch = null;
    set_armed_tool(null);
    request_render();
  }
  // While extrude waits for its drag, an undo (its hotkey or button), a redo or a
  // jump in the history panel only gives the extrude up.
  function perform_undo(): void {
    if (editing_is_refused_while_active_layer_is_hidden()) return;
    if (extrude_wait !== null) return cancel_extrude();
    if (undo(history, tablet_document)) clear_selection_after_history_jump();
  }
  function perform_redo(): void {
    if (editing_is_refused_while_active_layer_is_hidden()) return;
    if (extrude_wait !== null) return cancel_extrude();
    if (redo(history, tablet_document)) clear_selection_after_history_jump();
  }
  function perform_history_jump(position: number): void {
    if (editing_is_refused_while_active_layer_is_hidden()) return;
    if (extrude_wait !== null) return cancel_extrude();
    if (jump_history(history, tablet_document, position)) clear_selection_after_history_jump();
  }

  // What the current pen gesture did, for the history panel; branches of pen-up
  // overwrite it, the fallback covers anything unlabelled.
  let pen_history_label = "edit";
  let pen_history_merge = false; // true = a repeat of the previous gesture extends its entry

  attach_gestures(canvas, camera, {
    // TOUR pen-stroke-to-ribbon/pen-down-picks-mode
    // Pen down opens the history step before anything can change the document,
    // so its snapshot is the state before the gesture. Then it decides what the
    // drag is: a line, a width drag, an edit of the selection, a vertex drag or
    // an orbit. Pen move and pen up read the state set here (`line_state`,
    // `pen_orbit_last_screen` and the others) to carry that on. With the line
    // tool armed nothing is added to the document yet.
    on_pen_down: (position) => {
      // First, so an edit this gesture starts (reset_pose_before_edit, here or in pen move)
      // waits for the pen-up before the loop's resume wait begins. An orbit pauses nothing.
      animation_playback_pen_or_slider_down(animation_playback);
      pen_gesture_is_swallowed = false; // a new gesture, whatever became of the last
      // Extrude waits for its drag: the pen drags the new loop wherever it lands, inside
      // the history step the press opened (no new one here, it would drop that snapshot).
      if (extrude_wait !== null) {
        extrude_pen_down(extrude_wait, position);
        hover_screen = null;
        request_render();
        return;
      }
      // A cut handle under the mouse is grabbed before anything else, whatever tool is armed.
      // Its drag moves a cut, not the document: no history step.
      const cut_handle = cut_handle_at(position);
      if (cut_handle !== null) {
        cut_handle_drag_begin(cut_handle, position);
        hover_screen = null;
        request_render();
        return;
      }
      // An armed tool's tap reads the lines on screen (Q5); arming opened the eye, but the
      // blink slider can have moved since.
      if (armed_tool !== null) reset_pose_before_edit();
      begin_history_step(history, tablet_document);
      pen_history_label = "edit";
      pen_history_merge = false;
      pen_down_screen = position;
      pen_max_displacement_pixels = 0;
      pen_orbit_last_screen = null;
      hover_screen = null; // nothing is hot while the pen is down
      if (armed_tool === "line") {
        line_state = line_pen_down(tablet_document, camera, position, canvas, line_start_vertex);
        update_preview_line();
      } else if (style_mode_is_on() && armed_tool === null) {
        // Style mode: a line under the pen becomes the selected line (unless it already
        // is) and its width drag starts; anywhere else the pen orbits, also on a spot whose
        // number can't be dragged (style_mode_grab_at), where a tap still selects at pen-up.
        const grab = style_mode_grab_at(position);
        if (grab !== null && stroke_width_drag_begin(grab, position)) {
          if (edit_state === null || edit_state.stroke_id !== grab.stroke_id) select_stroke_by_tap(grab.stroke_id, false);
          // The width drag grabs the stored side, so the selection is there.
          selection_is_on_mirrored_side = false;
        } else {
          pen_orbit_last_screen = position;
        }
      } else if (edit_state !== null && armed_tool === null) {
        // Consumed only when the pen lands on a control point or pin of the selection, or on
        // the move handle (that drag moves the selected lines); otherwise orbit, also on the
        // body of a selected line (Khoa, 2026-12-13: moving it from there was too easy by mistake).
        // A line shown on its mirrored side is grabbed and dragged on that picture.
        const selected_stroke = stroke_by_id(tablet_document, edit_state.stroke_id);
        const is_mirrored_side = selected_stroke_is_shown_mirrored(selected_stroke);
        if (!edit_pen_down(
          edit_state, tablet_document, camera, position, canvas, is_mirrored_side,
          selected_strokes(), pick_active_layer_first, cross_section,
        )) {
          pen_orbit_last_screen = position;
        }
      } else if (selected_vertex !== null && armed_tool === null && pen_lands_on_draggable_selected_vertex(position)) {
        // Landing on the selected vertex drags it on the camera plane.
        selected_vertex_drag_last_screen = position;
        // TOUR keep-line-shape/pen-down
        // The same snapshot for a point selected alone. Taken for a pinned point too (on a line
        // or on a surface), which never uses it: its pen moves slide it on its host instead.
        selected_vertex_drag_start_lines = start_lines_at_vertex(tablet_document, selected_vertex);
      } else {
        // No selection, or a pick tool armed (pure tap tool): bare drags orbit.
        pen_orbit_last_screen = position;
      }
      // A point is small, so landing on one already says "this point": a few
      // pixels of jitter is still a tap, anything more is a drag of it. The same for a
      // width drag, whose edge would otherwise jump by the whole tap distance.
      const pen_landed_on_point = selected_vertex_drag_last_screen !== null || stroke_width_drag !== null
        || (edit_state !== null && (edit_state.dragging !== null || edit_state.dragging_pin !== null));
      pen_tap_max_movement_pixels = pen_landed_on_point ? 4 : TAP_MAX_MOVEMENT_PIXELS;
      request_render();
    },
    // TOUR pen-stroke-to-ribbon/rubber-band-preview
    on_pen_move: (position, event) => {
      if (pen_gesture_is_swallowed) return;
      if (extrude_wait !== null) {
        extrude_pen_move(extrude_wait, position);
        request_render();
        return;
      }
      if (cut_handle_drag !== null) {
        // move_cut_to_slider asks for the frame.
        cut_handle_drag_move(cut_handle_drag, position);
        return;
      }
      if (pen_down_screen !== null) {
        pen_max_displacement_pixels = Math.max(
          pen_max_displacement_pixels,
          Math.hypot(position.x - pen_down_screen.x, position.y - pen_down_screen.y),
        );
      }
      if (armed_tool === "line") {
        if (line_state !== null) {
          line_pen_move(line_state, camera, position, canvas);
          update_preview_line();
        }
      } else if (pen_orbit_last_screen !== null) {
        pen_orbit(position);
        // Only the camera moved.
        request_camera_render();
        return;
      } else if (pen_max_displacement_pixels < pen_tap_max_movement_pixels) {
        // Still a tap: nothing moves (a tap only selects). The drag's last
        // screen position stays at the pen-down point, so the first real move
        // catches up with the pen.
      } else if (stroke_width_drag !== null) {
        stroke_width_drag_move(position);
      } else if (selected_vertex_drag_last_screen !== null && selected_vertex !== null) {
        const vertex_drag_started_ms = performance.now();
        // The vertex was picked where it is drawn; the drag moves it from where it is
        // stored (Q5). A tap that only selects does not get here, so it keeps the blink.
        reset_pose_before_edit();
        // A vertex shown on its mirrored side is dragged on that picture: the stored vertex
        // read through the mirrored camera and pen (camera_of_side) moves the mirrored way.
        const is_mirrored_side = selected_vertex_is_shown_mirrored(selected_vertex, drawn_mirrored_vertex_positions());
        const side_camera = camera_of_side(camera, is_mirrored_side);
        const side_position = screen_of_side(position, canvas, is_mirrored_side);
        const side_cross_section = cross_section_of_side(cross_section, is_mirrored_side);
        const pin = pin_by_vertex(tablet_document, selected_vertex);
        if (surface_pin_by_vertex(tablet_document, selected_vertex) !== null) {
          // A surface-pinned vertex slides over its layer's surface (step 5).
          drag_surface_pin(tablet_document, selected_vertex, side_camera, side_position, canvas, side_cross_section);
        } else if (pin !== null) {
          // A pinned vertex only slides along its host curve, same as a pin drag
          // in edit mode; a free move would be snapped back by the pin anyway.
          const nearest = nearest_t_on_stroke_screen(tablet_document, pin.host_stroke, side_camera, side_position, canvas, side_cross_section);
          // Infinity: nothing of the curve is drawn, so the vertex stays.
          if (nearest.distance !== Infinity) {
            pin.t = nearest.t;
            const host_points = stroke_control_points(stroke_by_id(tablet_document, pin.host_stroke), tablet_document);
            move_vertex(tablet_document, selected_vertex, bezier_point(host_points, pin.t));
          }
        } else {
          const side_last_screen = screen_of_side(selected_vertex_drag_last_screen, canvas, is_mirrored_side);
          const drag_delta = camera_plane_drag(side_camera, side_last_screen, side_position, canvas);
          const new_position = v3_add(vertex_position(tablet_document, selected_vertex), drag_delta);
          // Each line on the vertex keeps its shape, continued from its start line; no line
          // is the dragged one, so stroke_a leads every smooth knot.
          // TOUR keep-line-shape/each-pen-move
          // The point selected alone: the same move, with no leading line.
          if (selected_vertex_drag_start_lines === null) move_vertex(tablet_document, selected_vertex, new_position);
          else move_vertex_continuing_lines(tablet_document, selected_vertex, new_position, selected_vertex_drag_start_lines, null);
        }
        selected_vertex_drag_last_screen = position;
        add_frame_timing("pen_move.vertex_drag", vertex_drag_started_ms);
      } else if (edit_state !== null) {
        // Ctrl/cmd held during a handle drag = swing for that drag; otherwise the
        // handle stays in the line's plane. (The sticky swing button was removed
        // 2026-12-14, Khoa no longer used it.)
        const drag_handle_mode: HandleMode = event.ctrlKey || event.metaKey ? "swing" : "plane";
        // A point or pin of the selection, or the selected lines, are being dragged: the same
        // as the vertex drag above.
        if (edit_state.last_screen !== null) reset_pose_before_edit();
        const is_mirrored_side = selected_stroke_is_shown_mirrored(stroke_by_id(tablet_document, edit_state.stroke_id));
        const edit_drag_started_ms = performance.now();
        edit_pen_move(edit_state, tablet_document, camera, position, canvas, drag_handle_mode, is_mirrored_side, cross_section);
        add_frame_timing("pen_move.edit_drag", edit_drag_started_ms);
      }
      request_render();
    },
    // TOUR pen-stroke-to-ribbon/pen-up-commits-line
    // Pen up is where the gesture becomes an edit. pointercancel lands here too,
    // so a cancelled drag commits like a lifted pen. The line tool tells a tap
    // from a drag by the farthest the pen got from where it landed (tracked in
    // pen move): a drag adds the stroke and names the history entry, a tap adds
    // nothing. Either way the tool disarms. The edit must be done before
    // `end_history_step` takes its snapshot, and `request_render` comes last so
    // the frame and the autosave see the new entry.
    // The line tool never sets `pen_history_merge`, so each line is one entry;
    // a control-point drag (`edit_mode_pen_up`) does, so drags of a point merge.
    on_pen_up: (position, event) => {
      if (pen_gesture_is_swallowed) {
        pen_gesture_is_swallowed = false;
        hover_screen = position;
        animation_playback_pen_or_slider_up(animation_playback, performance.now());
        request_render();
        return;
      }
      if (extrude_wait !== null) {
        // The pen up after a move writes the "extrude" entry; without one it gives up.
        extrude_pen_up(extrude_wait);
        hover_screen = position;
        animation_playback_pen_or_slider_up(animation_playback, performance.now());
        request_render();
        return;
      }
      if (cut_handle_drag !== null) {
        // A click on a handle selects nothing under it.
        cut_handle_drag = null;
        hover_screen = position;
        animation_playback_pen_or_slider_up(animation_playback, performance.now());
        request_render();
        return;
      }
      const multi = event.ctrlKey || event.metaKey; // ctrl/cmd-tap extends the selection (Q1)
      if (armed_tool === "line") {
        line_mode_pen_up();
      } else if (stroke_width_drag !== null) {
        // A tap moved nothing, so the gesture's history step adds no entry.
        pen_history_label = stroke_width_drag_end();
      } else if (edit_state !== null) {
        edit_mode_pen_up(position, multi);
      } else if (armed_tool === "pin_selected_vertex") {
        // A drag only orbits, and the tool keeps waiting.
        if (pen_max_displacement_pixels < pen_tap_max_movement_pixels) pin_selected_vertex_to_host(position);
      } else if (pen_max_displacement_pixels < pen_tap_max_movement_pixels) {
        select_tap_target(pick_tap_target(position), multi);
      } else if (selected_vertex_drag_last_screen !== null) {
        pen_history_label = `move vertex ${selected_vertex}`;
        if (selected_vertex !== null) {
          if (selected_vertex_drag_start_lines !== null) settle_lines_after_vertex_drag(tablet_document, selected_vertex, selected_vertex_drag_start_lines, null);
          // The on-surface lines ending on the dragged vertex are refitted to the surface (after
          // the settling, which would undo it).
          refit_on_surface_stroke_control_points(tablet_document, strokes_ending_on_vertex(selected_vertex));
        }
      }
      pen_down_screen = null;
      pen_orbit_last_screen = null;
      selected_vertex_drag_last_screen = null;
      // TOUR keep-line-shape/pen-up
      // The same for a point selected alone.
      selected_vertex_drag_start_lines = null;
      hover_screen = position;
      end_edit_step(pen_history_label, pen_history_merge);
      // A loop paused by an edit plays again ANIMATION_RESUME_DELAY_MS after this.
      animation_playback_pen_or_slider_up(animation_playback, performance.now());
      request_render();
    },
    on_pen_hover: (position) => {
      hover_screen = position;
      request_hover_render();
    },
  }, () => {
    request_camera_render();
  });

  // Name (or rename; empty clears) the selected vertex or stroke. A named vertex
  // is a landmark and survives garbage collection.
  const name_button = document.getElementById("name_button") as HTMLButtonElement;
  name_button.addEventListener("click", () => {
    const vertex = sole_selected_vertex();
    const named = vertex !== null
      ? vertex_by_id(tablet_document, vertex)
      : edit_state !== null ? stroke_by_id(tablet_document, edit_state.stroke_id) : null;
    if (named === null) return;
    const what = vertex !== null ? "Vertex" : "Line";
    const name = window.prompt(`${what} name (empty to clear):`, named.name ?? "");
    if (name === null) return;
    begin_history_step(history, tablet_document);
    if (name.trim() === "") delete named.name;
    else named.name = name.trim();
    end_edit_step(`name ${what.toLowerCase()} ${named.id} "${name.trim()}"`);
    request_render();
  });

  // Delete the whole selection (patches built on any of it go with it). For a
  // vertex: clear its name, then garbage-collect — a vertex some stroke still
  // uses stays (unnamed), a landmark goes.
  const delete_button = document.getElementById("delete_button") as HTMLButtonElement;
  // Locks (plan-patch-subcurve-boundary.md Q3/Q7/Q8): a patch owns its
  // boundary, so while one exists its strokes can't be deleted and
  // its junction pins can't be unpinned -- the buttons go disabled with the
  // reason in their tooltip, and the handlers refuse the same way (the Delete
  // key goes through the handler). Delete the patch first. Re-checked every
  // frame from request_render, like the other button states.
  const DELETE_PATCH_FIRST = "delete the patch first";
  function selected_strokes(): StrokeId[] {
    return edit_state === null ? [] : [edit_state.stroke_id, ...extra_selection];
  }
  function delete_is_locked(): boolean {
    return selected_strokes().some((id) => stroke_bounds_a_patch(tablet_document, id));
  }
  // The patches a locked del takes along once the user says yes: every patch that
  // lists a selected line (delete_stroke removes exactly those), or that has the
  // selected vertex as a corner.
  function patch_ids_deleted_with_selected_strokes(): number[] {
    const stroke_ids = selected_strokes();
    return tablet_document.patches.filter((patch) => patch.strokes.some((stroke_id) => stroke_ids.includes(stroke_id))).map((patch) => patch.id);
  }
  function patch_ids_with_corner_at_vertex(vertex: VertexId): number[] {
    return tablet_document.patches.filter((patch) => patch_junction_vertices(patch, tablet_document).includes(vertex)).map((patch) => patch.id);
  }
  // The same patches for the lock buttons, which refresh on every render request (each drag
  // move): resolves only the fills of patches that list a stroke ending at the vertex or
  // carrying it as a pin (~15 ms per move, ~60 ms at pen up on the big model before, step 7g).
  function patch_ids_with_corner_at_vertex_prefiltered(vertex: VertexId): number[] {
    return patches_with_junction_at_vertex(tablet_document, vertex).map((patch) => patch.id);
  }
  let debug_lock_buttons_use_resolved_fills = false;
  function patches_label(patch_ids: number[]): string {
    return patch_ids.length === 1 ? `patch ${patch_ids[0]}` : `patches ${patch_ids.join(", ")}`;
  }
  // A line merge is not locked by a patch: it carries the patches along, and is
  // refused only when one of them would lose its fill (stroke_merge.ts).
  function selected_lines_merge_refusal_reason(): string | null {
    const other = single_extra_stroke();
    if (edit_state === null || other === null) return null;
    return stroke_merge_refusal_reason(tablet_document, edit_state.stroke_id, other);
  }
  function unpin_is_locked(): boolean {
    const pin = selected_vertex_pin();
    return pin !== null && pin_is_locked(tablet_document, pin.vertex);
  }
  // A button with nothing to act on in the current selection is hidden. A button
  // whose action a patch blocks stays, greyed out, with the reason as its tooltip;
  // the button's own tooltip from the page comes back once it is usable.
  // With lock_asks_first the greyed button still takes a click: its handler asks
  // "are you sure" and then removes what blocks it too (del does this).
  // The reason is not the browser's `title` tooltip: that one comes after a delay, and
  // not at all on a disabled button in some browsers. It is a box drawn by CSS under the
  // button the moment the pointer is over it (the style is added here so every page
  // that embeds the sketchpad has it).
  const own_button_titles = new Map<HTMLButtonElement, string>();
  const lock_reason_style = document.createElement("style");
  lock_reason_style.textContent = `
    button[data-lock-reason] { position: relative; }
    button[data-lock-reason]:hover::after {
      content: attr(data-lock-reason); position: absolute; top: calc(100% + 6px); right: 0; z-index: 100;
      width: max-content; max-width: 280px; white-space: normal; text-align: left; padding: 6px 10px;
      font-size: 13px; line-height: 1.3; color: #eee; background: #1b1b20; border: 1px solid #888; border-radius: 6px;
      pointer-events: none;
    }
    #toolbar button[data-lock-asks-first] { color: #666; border-color: #333; }`;
  document.head.append(lock_reason_style);
  function set_button_availability(button: HTMLButtonElement, selection_fits: boolean, lock_reason: string | null, lock_asks_first = false): void {
    if (!own_button_titles.has(button)) own_button_titles.set(button, button.title);
    button.hidden = !selection_fits;
    button.disabled = lock_reason !== null && !lock_asks_first;
    if (lock_reason !== null && lock_asks_first) button.dataset.lockAsksFirst = "";
    else delete button.dataset.lockAsksFirst;
    if (lock_reason !== null) {
      button.dataset.lockReason = lock_reason;
      button.title = "";
    } else {
      delete button.dataset.lockReason;
      button.title = own_button_titles.get(button)!;
    }
  }
  function refresh_lock_buttons(): void {
    const line_selected = edit_state !== null;
    const line_or_vertex_selected = edit_state !== null || selected_vertex !== null;
    const two_lines_selected = single_extra_stroke() !== null;

    let delete_lock_reason: string | null = null;
    // Lines whose delete joins their patches (Q16) are not locked: nothing is lost.
    if (selected_patch === null && selected_vertex === null && timed("buttons.lock.delete_is_locked", delete_is_locked)
      && edit_state !== null && selected_merge_patches_refusal_reason() !== null) {
      delete_lock_reason = `the selected line bounds ${patches_label(patch_ids_deleted_with_selected_strokes())}: del asks, then deletes that too`;
    }
    if (selected_patch === null && selected_vertex !== null) {
      // The vertex is locked (pin_is_locked) when it is a corner of any patch: one walk over
      // the patches answers both (each resolves the patch's fill, ~9 ms on ~950 patches).
      const vertex = selected_vertex;
      const corner_patch_ids = timed("buttons.lock.corner_patches", () => (
        debug_lock_buttons_use_resolved_fills ? patch_ids_with_corner_at_vertex(vertex) : patch_ids_with_corner_at_vertex_prefiltered(vertex)
      ));
      if (corner_patch_ids.length > 0) delete_lock_reason = `this vertex is a corner of ${patches_label(corner_patch_ids)}: del asks, then deletes that too`;
    }
    // del does nothing while two kinds are selected together: a vertex and a
    // line (line plan Q2), or a patch with either (surface plan Q2).
    const vertex_and_line_selected = edit_state !== null && selected_vertex !== null;
    const patch_and_other_selected = selected_patch !== null && line_or_vertex_selected;
    set_button_availability(
      delete_button, !patch_and_other_selected && (selected_patch !== null || (line_or_vertex_selected && !vertex_and_line_selected)), delete_lock_reason, true,
    );
    // Merge: two points (never refused while shown), two lines or two patches (greyed when refused).
    const merge_started_ms = performance.now();
    set_button_availability(merge_button, merge_fits_selection(), selected_merge_refusal_reason());
    const merge_patches_fits = merge_patches_fits_selection();
    set_button_availability(merge_patches_button, merge_patches_fits, merge_patches_fits ? selected_merge_patches_refusal_reason() : null);
    add_frame_timing("buttons.lock.merge", merge_started_ms);
    const detach_end_pair = selected_detach_end_pair();
    set_button_availability(
      detach_end_button, detach_end_pair !== null,
      detach_end_pair !== null && stroke_bounds_a_patch(tablet_document, detach_end_pair.stroke_id)
        ? `the selected line bounds a patch, ${DELETE_PATCH_FIRST}` : null,
    );
    // The pin button pins the selected vertex + line / patch pair when there is one;
    // the unpin lock only matters when it would unpin.
    const pin_started_ms = performance.now();
    const pins_selected_pair = selected_pin_to_line_pair() !== null || selected_pin_to_surface_pair() !== null;
    set_button_availability(
      pin_button, pins_selected_pair || line_selected || selected_pinned_vertex() !== null || vertex_waiting_to_be_pinned() !== null,
      !pins_selected_pair && unpin_is_locked() ? `this vertex bounds a patch, ${DELETE_PATCH_FIRST}` : null,
    );
    add_frame_timing("buttons.lock.pin", pin_started_ms);
    set_button_availability(split_button, line_selected, null);
    set_button_availability(smooth_button, two_lines_selected, null);
    set_button_availability(straighten_button, line_selected, null);
    set_button_availability(patch_button, selected_strokes().length >= 2, null);
    set_button_availability(midline_button, line_or_vertex_selected, null);
    set_button_availability(on_surface_button, edit_state !== null, null);
    set_button_availability(split_patches_button, selected_lines_with_ends_on_lines().length > 0, null);
    set_button_availability(one_handle_button, edit_state !== null, null);
    set_button_availability(duplicate_button, edit_state !== null, null);
    set_button_availability(always_drawn_button, edit_state !== null, null);
    set_button_availability(name_button, line_or_vertex_selected, null);
  }
  delete_button.addEventListener("click", () => {
    if (selected_patch !== null && (edit_state !== null || selected_vertex !== null)) return; // which is meant is unclear (surface plan Q2)
    if (selected_patch !== null) {
      begin_history_step(history, tablet_document);
      const deleted = selected_patches();
      for (const patch of deleted) tablet_document.patches.splice(tablet_document.patches.indexOf(patch), 1);
      drop_surface_pins_of_missing_patches(tablet_document); // its points on surface become free vertices
      end_edit_step(`delete ${deleted.map((patch) => `patch [${patch.strokes.join(" ")}]`).join(" ")}`);
      selected_patch = null;
      extra_patch = null;
      request_render();
      return;
    }
    if (edit_state !== null && selected_vertex !== null) return; // which of the two is meant is unclear (Q2)
    if (selected_vertex !== null) {
      // A patch's sub-curve ends here: the patch goes first, after a yes.
      const corner_patch_ids = patch_ids_with_corner_at_vertex(selected_vertex);
      if (corner_patch_ids.length > 0 && !window.confirm(`Vertex ${selected_vertex} is a corner of ${patches_label(corner_patch_ids)}. Delete that too? (undo brings it back)`)) return;
      begin_history_step(history, tablet_document);
      if (corner_patch_ids.length > 0) {
        tablet_document.patches = tablet_document.patches.filter((patch) => !corner_patch_ids.includes(patch.id));
        drop_surface_pins_of_missing_patches(tablet_document);
      }
      // Deleting a pinned vertex takes its pin along; without that the pin
      // keeps the vertex alive and delete does nothing.
      const deleted_vertex = selected_vertex;
      unpin_vertices(tablet_document, [deleted_vertex]);
      delete vertex_by_id(tablet_document, selected_vertex).name;
      garbage_collect_vertices(tablet_document);
      end_edit_step(`delete vertex ${selected_vertex}`);
      selected_vertex = null;
      extra_vertex = null;
      request_render();
      return;
    }
    if (edit_state === null) return;
    const deleted_strokes = selected_strokes();
    // Lines between two patches (plan-shape-over-patches.md Q16): the two patches beside
    // each become one again, as "merge patches" does, when the joined border gives a
    // surface. Otherwise (a line with a patch on one side only, a refused merge) as before.
    if (selected_merge_patches_refusal_reason() === null) {
      reset_pose_before_edit();
      begin_history_step(history, tablet_document);
      const merged = merge_patches_across_lines(tablet_document, deleted_strokes);
      end_edit_step(`delete strokes [${deleted_strokes.join(" ")}], joining patches`);
      if (merged !== null) {
        edit_state = null;
        extra_selection = [];
        selected_vertex = null;
        extra_vertex = null;
        selected_patch = null;
        extra_patch = null;
        set_armed_tool(null);
        request_render();
        return;
      }
    }
    if (delete_is_locked()) {
      const line_label = deleted_strokes.length === 1 ? `Line ${deleted_strokes[0]} bounds` : `Lines ${deleted_strokes.join(", ")} bound`;
      if (!window.confirm(`${line_label} ${patches_label(patch_ids_deleted_with_selected_strokes())}. Delete that too? (undo brings it back)`)) return;
    }
    begin_history_step(history, tablet_document);
    for (const stroke_id of deleted_strokes) delete_stroke(tablet_document, stroke_id);
    end_edit_step(`delete strokes [${deleted_strokes.join(" ")}]`);
    edit_state = null;
    extra_selection = [];
    selected_vertex = null;
    extra_vertex = null;
    set_armed_tool(null);
    request_render();
  });

  // NOTE(kv): the toolbar "clear" button was removed on 2026-09-28 (Khoa: one tap next to
  // ref/surf must not be able to erase a document); delete strokes one by one, or undo.

  // Snap the camera to the nearest frontal/profile/back view, level, top-down or
  // bottom-up; snapping again goes back to a recent view at most a quarter turn away.
  const camera_snap_state = starting_camera_snap_state();

  const view_button = document.getElementById("view_button") as HTMLButtonElement;
  function snap_camera(): void {
    camera_snap_to_axis_view(camera, camera_snap_state);
    request_render();
  }
  view_button.addEventListener("click", snap_camera);
  // Undo/redo buttons + desktop shortcuts (the two/three-finger taps went with
  // touch editing: a tablet is a viewer).
  const undo_button = document.getElementById("undo_button") as HTMLButtonElement;
  const redo_button = document.getElementById("redo_button") as HTMLButtonElement;
  undo_button.addEventListener("click", perform_undo);
  redo_button.addEventListener("click", perform_redo);

  // History panel, a port of the C++ app's "History" ImGui panel: one row per
  // entry, `>` marks the entry the document equals, rows past it (undone) are
  // dimmed, tapping a row jumps there. Rebuilt on every request_render while open.
  const history_button = document.getElementById("history_button") as HTMLButtonElement;
  const history_panel = document.getElementById("history_panel") as HTMLDivElement;
  history_button.addEventListener("click", () => {
    history_panel.classList.toggle("open");
    history_button.classList.toggle("armed", history_panel.classList.contains("open"));
    refresh_history_panel();
  });
  function refresh_history_panel(): void {
    undo_button.disabled = history.position <= 0;
    redo_button.disabled = history.position >= history.entries.length - 1;
    if (!history_panel.classList.contains("open")) return;
    history_panel.replaceChildren();
    if (history.entries.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty";
      empty.textContent = "(no edits yet)";
      history_panel.appendChild(empty);
      return;
    }
    let current_row: HTMLButtonElement | null = null;
    history.entries.forEach((entry, position) => {
      const row = document.createElement("button");
      row.textContent = `${position === history.position ? ">" : " "} ${entry.label}`;
      if (position === history.position) { row.classList.add("current"); current_row = row; }
      if (position > history.position) row.classList.add("undone");
      row.addEventListener("click", () => perform_history_jump(position));
      history_panel.appendChild(row);
    });
    current_row!.scrollIntoView({ block: "nearest" });
  }
  // Reference mesh on/off: the "ref" button, or its hotkey (the desktop app's works too).
  const reference_button = document.getElementById("reference_button") as HTMLButtonElement;
  function toggle_reference_visible(): void {
    reference_visible = !reference_visible;
    reference_button.classList.toggle("armed", reference_visible);
    schedule_page_view_settings_save();
    request_render();
  }
  reference_button.addEventListener("click", toggle_reference_visible);
  reference_button.classList.toggle("armed", reference_visible);
  // The mirrored side on/off in the edit view (mirrored_side_is_drawn_now): the "mirror"
  // button. A view switch: the document stays mirrored. The button is shown
  // only while the document is mirrored (refresh_mirror_button, from request_render, so a
  // document switch shows or hides it); the page of the hairline fit has no button.
  function toggle_mirrored_side_shown(): void {
    if (tablet_document.is_mirrored_across_midline !== true) return;
    mirrored_side_is_shown = !mirrored_side_is_shown;
    if (mirror_button !== null) mirror_button.classList.toggle("armed", mirrored_side_is_shown);
    schedule_page_view_settings_save();
    // A selection on the mirror picture can no longer be seen nor edited: dropped.
    if (!mirrored_side_is_drawn_now() && selection_is_on_mirrored_side) {
      selection_is_on_mirrored_side = false;
      clear_selection_after_history_jump();
      return;
    }
    request_render();
  }
  function refresh_mirror_button(): void {
    if (mirror_button === null) return;
    mirror_button.hidden = tablet_document.is_mirrored_across_midline !== true;
  }
  if (mirror_button !== null) {
    mirror_button.addEventListener("click", toggle_mirrored_side_shown);
    mirror_button.classList.toggle("armed", mirrored_side_is_shown);
  }
  // A slider gives up the focus when it is released: left there, the arrow keys would move
  // the slider as well as nudge the selection.
  window.addEventListener("change", (event) => {
    const changed = event.target;
    if (changed instanceof HTMLInputElement && changed.type === "range") changed.blur();
  });
  // Eyeballs with the reference (Q9): the mesh is fetched on the first arm only. On the draw
  // page a command palette entry only (Khoa, 2026-12-15); other pages have the button.
  const eyeball_button = document.getElementById("eyeball_button") as HTMLButtonElement | null;
  let toggle_eyeballs: (() => void) | null = null; // null: the page has no eyeballs
  if (setup.load_eyeball_mesh !== undefined) {
    const load_eyeball_mesh = setup.load_eyeball_mesh;
    let eyeball_mesh_load_started = false;
    function load_eyeball_mesh_once(): void {
      if (eyeball_mesh_load_started) return;
      eyeball_mesh_load_started = true;
      void load_eyeball_mesh().then((mesh) => {
        eyeball_mesh = mesh;
        if (mesh === null) eyeball_mesh_load_started = false; // failed: the next arm tries again
        request_render();
      });
    }
    toggle_eyeballs = () => {
      eyeball_visible = !eyeball_visible;
      eyeball_button?.classList.toggle("armed", eyeball_visible);
      if (eyeball_visible) load_eyeball_mesh_once();
      schedule_page_view_settings_save();
      request_render();
    };
    eyeball_button?.addEventListener("click", toggle_eyeballs);
    // Saved as shown (the view settings): armed, and the mesh fetched now.
    eyeball_visible = opening_page_view_settings.eyeball_visible;
    eyeball_button?.classList.toggle("armed", eyeball_visible);
    if (eyeball_visible) load_eyeball_mesh_once();
  }
  // Reference opacity slider (Q6), optional per page.
  const reference_alpha_slider = document.getElementById("reference_alpha") as HTMLInputElement | null;
  // A value saved outside the slider's range is brought into it.
  function clamped_to_slider_range(value: number, slider: HTMLInputElement): number {
    return Math.min(Number(slider.max), Math.max(Number(slider.min), value));
  }
  if (reference_alpha_slider !== null) {
    reference_alpha = clamped_to_slider_range(reference_alpha, reference_alpha_slider);
    reference_alpha_slider.value = String(reference_alpha);
    reference_alpha_slider.addEventListener("input", () => {
      reference_alpha = Number(reference_alpha_slider.value);
      schedule_page_view_settings_save();
      request_render();
    });
  }
  // The lowest and highest point of everything the page can show: the meshes loaded so far
  // and the drawing, hidden layers too.
  function everything_shown_extent(): CrossSection {
    const lowest = v3(Infinity, Infinity, Infinity);
    const highest = v3(-Infinity, -Infinity, -Infinity);
    function take_in(point: V3, radius = 0): void {
      for (const axis of ["x", "y", "z"] as const) {
        if (point[axis] - radius < lowest[axis]) lowest[axis] = point[axis] - radius;
        if (point[axis] + radius > highest[axis]) highest[axis] = point[axis] + radius;
      }
    }
    const meshes = [
      reference_mesh, body_mesh, eyeball_mesh, ...layer_body_mesh_parts.values(),
      ...layer_reference_meshes_of_stored_side.values(), ...layer_reference_meshes_of_mirrored_side.values(),
      ...layer_imported_meshes_of_stored_side.values(), ...layer_imported_meshes_of_mirrored_side.values(),
    ];
    for (const mesh of meshes) {
      if (mesh === null) continue;
      for (const position of mesh.triangle_positions) take_in(position);
    }
    for (const vertex of tablet_document.vertices) take_in(vertex_world_position(tablet_document, vertex));
    for (const stroke of tablet_document.strokes) {
      const { p1, p2 } = stroke_control_points(stroke, tablet_document);
      take_in(p1);
      take_in(p2);
    }
    for (const sphere of tablet_document.spheres) {
      take_in(vertex_world_position(tablet_document, vertex_by_id(tablet_document, sphere.center_vertex)), sphere.radius);
    }
    if (tablet_document.is_mirrored_across_midline === true) {
      highest.x = Math.max(highest.x, -lowest.x);
      lowest.x = -highest.x;
    }
    return { lowest, highest };
  }
  // A cut's handle, in the middle of the box's side the cut makes. `axis_direction`: the unit
  // vector of the direction's axis, along which the handle drags.
  type CutHandle = { cut: CutName; direction: CrossSectionDirection; is_low_cut: boolean; position: V3; axis_direction: V3 };
  // `cut_at_mouse_down`: where the cut was, its end of the range if it was off.
  // `distance_at_mouse_down`: cut_handle_distance_under_mouse then; null until the mouse no
  // longer looks along the handle's line.
  type CutHandleDrag = { handle: CutHandle; cut_at_mouse_down: number; distance_at_mouse_down: number | null };
  // Where a cut that is off sits, at each end of each direction: a little outside everything
  // the page can show, rounded as the sliders show it. The sliders' ends and the box drawn
  // while the panel is open (cross_section_box) both come from it. Null on an empty
  // page. Kept until a mesh comes or goes or the panel opens: the measure walks every
  // triangle, too slow for every frame. A drawing that grows meanwhile is not taken in.
  function measured_cross_section_range(): CrossSection | null {
    if (cross_section_range_is_measured) return cross_section_range;
    cross_section_range_is_measured = true;
    const { lowest, highest } = everything_shown_extent();
    if (lowest.x > highest.x) {
      // An empty page: nothing took in a point, on any axis.
      cross_section_range = null;
      return null;
    }
    const range: CrossSection = { lowest: v3(0, 0, 0), highest: v3(0, 0, 0) };
    for (const { axis } of CROSS_SECTION_DIRECTIONS) {
      const margin = (highest[axis] - lowest[axis]) * CROSS_SECTION_SLIDER_MARGIN;
      range.lowest[axis] = Number((lowest[axis] - margin).toFixed(4));
      range.highest[axis] = Number((highest[axis] + margin).toFixed(4));
    }
    cross_section_range = range;
    return range;
  }
  // Each slider's two ends: the range, measured afresh. Run when the panel opens, and when a
  // mesh comes in while it is open.
  function refresh_cross_section_slider_ends(): void {
    cross_section_range_is_measured = false;
    const range = measured_cross_section_range();
    if (range !== null) {
      for (const { axis, low_cut, high_cut } of CROSS_SECTION_DIRECTIONS) {
        for (const cut_name of [low_cut, high_cut]) {
          const slider = cross_section_sliders.get(cut_name)!;
          slider.min = String(range.lowest[axis]);
          slider.max = String(range.highest[axis]);
        }
      }
    }
    refresh_cross_section_panel();
  }
  // A mesh came or went, or the panel opened or closed: the range is measured again when next
  // asked for, at once while the panel is open.
  function refresh_open_cross_section_slider_ends(): void {
    cross_section_range_is_measured = false;
    if (cross_section_panel_is_open()) refresh_cross_section_slider_ends();
  }
  function cross_section_panel_is_open(): boolean {
    return cross_section_panel !== null && cross_section_panel.classList.contains("open");
  }
  // The box the cross-section keeps, shown while the panel is open and the cross-section is
  // on: each cut where it is, a cut that is off at its end of the range, so with no cut moved
  // the box wraps everything the page shows. Null otherwise and on an empty page; with the
  // panel closed the cuts still cut, only the box is not drawn. One box: it is not mirrored.
  function cross_section_box(): CrossSection | null {
    if (!cross_section_is_on || !cross_section_panel_is_open()) return null;
    const range = measured_cross_section_range();
    if (range === null) return null;
    const box: CrossSection = { lowest: v3(0, 0, 0), highest: v3(0, 0, 0) };
    for (const { axis, low_cut, high_cut } of CROSS_SECTION_DIRECTIONS) {
      box.lowest[axis] = cross_section_cuts[low_cut] ?? range.lowest[axis];
      box.highest[axis] = cross_section_cuts[high_cut] ?? range.highest[axis];
    }
    return box;
  }
  // The handles of the box's sides, each in the middle of its side, shown with the box
  // (cross_section_box). A handle the eye looks at along its direction is left out: its drag
  // would run off to infinity (distance_along_loop_normal), so it is neither drawn nor
  // grabbed. So is one behind the eye.
  function cut_handles_shown(): CutHandle[] {
    const box = cross_section_box();
    if (box === null) return [];
    const eye = camera_eye(camera);
    const forward = camera_basis(camera).forward;
    const middle = v3_scale(v3_add(box.lowest, box.highest), 0.5);
    const handles: CutHandle[] = [];
    for (const direction of CROSS_SECTION_DIRECTIONS) {
      const axis_direction = v3(0, 0, 0);
      axis_direction[direction.axis] = 1;
      for (const is_low_cut of [true, false]) {
        const position = { ...middle };
        position[direction.axis] = is_low_cut ? box.lowest[direction.axis] : box.highest[direction.axis];
        if (v3_dot(v3_sub(position, eye), forward) <= 0) continue;
        const ray_to_handle = { origin: eye, direction: v3_sub(position, eye) };
        if (distance_along_loop_normal(ray_to_handle, position, axis_direction) === null) continue;
        const cut = is_low_cut ? direction.low_cut : direction.high_cut;
        handles.push({ cut, direction, is_low_cut, position, axis_direction });
      }
    }
    return handles;
  }
  // The handle within the pick radius of `screen`, the nearest if more than one. None while
  // extrude waits for its drag: that drag has the mouse.
  function cut_handle_at(screen: V2): CutHandle | null {
    if (extrude_wait !== null) return null;
    const project = camera_screen_projector(camera, canvas.clientWidth, canvas.clientHeight);
    let nearest: CutHandle | null = null;
    let nearest_distance = CONTROL_POINT_PICK_RADIUS_PIXELS;
    for (const handle of cut_handles_shown()) {
      const handle_screen = project(handle.position);
      if (handle_screen === null) continue;
      const distance = Math.hypot(handle_screen.x - screen.x, handle_screen.y - screen.y);
      if (distance > nearest_distance) continue;
      nearest = handle;
      nearest_distance = distance;
    }
    return nearest;
  }
  // Where along the handle's direction the mouse is: the point of the handle's line nearest
  // the mouse's ray, as extrude drags its loop. Null while the mouse looks along the line.
  function cut_handle_distance_under_mouse(handle: CutHandle, screen: V2): number | null {
    const ray = camera_pen_ray(camera, screen, canvas.clientWidth, canvas.clientHeight);
    return distance_along_loop_normal(ray, handle.position, handle.axis_direction);
  }
  // A mouse-down on a cut handle starts its drag. The cut moves only along its own direction,
  // by as much as the mouse moved along it since the mouse-down, so it does not jump.
  function cut_handle_drag_begin(handle: CutHandle, screen: V2): void {
    cut_handle_drag = {
      handle,
      cut_at_mouse_down: handle.position[handle.direction.axis],
      distance_at_mouse_down: cut_handle_distance_under_mouse(handle, screen),
    };
  }
  // The drag moves the cut as its slider would (move_cut_to_slider): the slider keeps it in
  // the range and follows, the opposite cut is pushed along, and the move is saved with the
  // page's view settings. No history step: the document is not changed.
  function cut_handle_drag_move(drag: CutHandleDrag, screen: V2): void {
    const distance = cut_handle_distance_under_mouse(drag.handle, screen);
    if (distance === null) return; // the mouse looks along the line: the cut stays
    if (drag.distance_at_mouse_down === null) {
      // The mouse-down looked along the line: the drag starts from here.
      drag.distance_at_mouse_down = distance;
      return;
    }
    const slider = cross_section_sliders.get(drag.handle.cut)!;
    slider.value = String(drag.cut_at_mouse_down + distance - drag.distance_at_mouse_down);
    move_cut_to_slider(drag.handle.direction, drag.handle.is_low_cut);
  }
  // Shows the switch and the six cuts as they are now.
  function refresh_cross_section_panel(): void {
    if (cross_section_button !== null) cross_section_button.classList.toggle("armed", cross_section !== null);
    cross_section_switch.checked = cross_section_is_on;
    for (const { low_cut, high_cut } of CROSS_SECTION_DIRECTIONS) {
      const low_slider = cross_section_sliders.get(low_cut);
      const high_slider = cross_section_sliders.get(high_cut);
      if (low_slider !== undefined) low_slider.value = String(cross_section_cuts[low_cut] ?? low_slider.min);
      if (high_slider !== undefined) high_slider.value = String(cross_section_cuts[high_cut] ?? high_slider.max);
    }
  }
  function apply_cross_section_change(): void {
    cross_section = cross_section_is_on ? cross_section_of_cuts(cross_section_cuts) : null;
    refresh_cross_section_panel();
    schedule_page_view_settings_save();
    request_render();
  }
  // Where a cut is after its slider was moved; null = at its end of the range, off.
  function cut_at_slider_value(value: number, slider: HTMLInputElement, is_low_cut: boolean): number | null {
    if (is_low_cut) return value > Number(slider.min) ? value : null;
    return value < Number(slider.max) ? value : null;
  }
  // A moved slider moves its cut, pushes the opposite cut along, and turns the cross-section on.
  function move_cut_to_slider(direction: CrossSectionDirection, is_low_cut: boolean): void {
    const moved_cut = is_low_cut ? direction.low_cut : direction.high_cut;
    const opposite_cut = is_low_cut ? direction.high_cut : direction.low_cut;
    const slider = cross_section_sliders.get(moved_cut)!;
    const value = Number(slider.value);
    cross_section_cuts[moved_cut] = cut_at_slider_value(value, slider, is_low_cut);
    const opposite_value = cross_section_cuts[opposite_cut];
    const is_pushed = opposite_value !== null && (is_low_cut ? value > opposite_value : value < opposite_value);
    if (is_pushed) cross_section_cuts[opposite_cut] = cut_at_slider_value(value, cross_section_sliders.get(opposite_cut)!, !is_low_cut);
    cross_section_is_on = true;
    apply_cross_section_change();
  }
  function add_cut_slider(row: HTMLElement, direction: CrossSectionDirection, is_low_cut: boolean): void {
    const cut_name = is_low_cut ? direction.low_cut : direction.high_cut;
    const slider = document.createElement("input");
    slider.type = "range";
    slider.step = "0.0001";
    slider.title = `hides the body's ${cut_name}, from the outside in; all the way ${is_low_cut ? "left" : "right"} = off`;
    slider.addEventListener("input", () => move_cut_to_slider(direction, is_low_cut));
    cross_section_sliders.set(cut_name, slider);
    row.append(`hide ${cut_name}`, slider);
  }
  // The cross-section's panel, optional per page: the switch, then a row per direction with
  // a slider for each of its two cuts. A slider's value is where its cut is, in world meters;
  // at the end it starts from, the cut is off. While the panel is open the cross-section's box
  // is drawn and its handles drag the same cuts with the mouse (cut_handles_shown); a pen or a
  // finger only turns the view.
  if (cross_section_button !== null && cross_section_panel !== null) {
    cross_section_switch.type = "checkbox";
    cross_section_switch.addEventListener("change", () => {
      cross_section_is_on = cross_section_switch.checked;
      cross_section_switch.blur();
      apply_cross_section_change();
    });
    const switch_label = document.createElement("label");
    switch_label.title = "cross-section on or off; off = the whole body, the sliders keep their places";
    switch_label.append(cross_section_switch, " cross-section");
    cross_section_panel.appendChild(switch_label);
    for (const direction of CROSS_SECTION_DIRECTIONS) {
      const row = document.createElement("div");
      row.className = "direction";
      const direction_label = document.createElement("span");
      direction_label.textContent = direction.label;
      row.appendChild(direction_label);
      add_cut_slider(row, direction, /* is_low_cut */ true);
      add_cut_slider(row, direction, /* is_low_cut */ false);
      cross_section_panel.appendChild(row);
    }
    cross_section_button.addEventListener("click", () => {
      cross_section_panel.classList.toggle("open");
      refresh_open_cross_section_slider_ends();
      request_render(); // the box and its handles show with the panel
    });
    refresh_cross_section_panel();
  }

  // Eye direction sliders (Q4), optional per page: the slider value is the pose number in
  // turns. A browser may bring back a slider's old value on reload, so both start at 0.
  function apply_eye_turns(): void {
    set_bone_turns(tablet_document, [{ bone_id: EYEBALL_BONE_ID, yaw_turns: eye_yaw_turns, pitch_turns: eye_pitch_turns }]);
  }
  // The sliders show only while the document has the eyeball bone (after a load, a switch,
  // an undo or a pull too: every one of them ends in request_render, which calls this).
  // Without the bone the eye goes back to rest, so a document that gets it later starts at rest.
  // The eye button shows while the document has the bone; the sliders while it has the bone
  // and the button has them shown (eye_sliders_shown). A page without the button shows them
  // with the bone, as before the button.
  function refresh_eye_sliders(): void {
    const document_has_eyeball_bone = tablet_document.bones.some((bone) => bone.id === EYEBALL_BONE_ID);
    if (eye_button !== null) {
      eye_button.hidden = !document_has_eyeball_bone || pose_panel_is_open;
      eye_button.classList.toggle("armed", eye_sliders_shown);
    }
    // The pose panel has its own.
    const sliders_are_shown = document_has_eyeball_bone && !pose_panel_is_open && (eye_button === null || eye_sliders_shown);
    // A slider inside a <label> (its name on the page) is shown and hidden with that label.
    for (const slider of [eye_yaw_slider, eye_pitch_slider, blink_slider]) {
      if (slider === null) continue;
      const shown_element: HTMLElement = slider.closest("label") ?? slider;
      shown_element.hidden = !sliders_are_shown;
    }
    refresh_moved_shape_slider(document_has_eyeball_bone);
    if (document_has_eyeball_bone) return;
    set_blink_back_to_open();
    if (eye_yaw_turns === 0 && eye_pitch_turns === 0) return;
    eye_yaw_turns = 0;
    eye_pitch_turns = 0;
    if (eye_yaw_slider !== null) eye_yaw_slider.value = "0";
    if (eye_pitch_slider !== null) eye_pitch_slider.value = "0";
    apply_eye_turns();
  }
  if (eye_button !== null) {
    eye_button.addEventListener("click", () => {
      eye_sliders_shown = !eye_sliders_shown;
      request_render();
    });
  }
  // The moved shape's slider is shown while the document has a moved shape, together with the
  // eye sliders when there is an eye button to show them. A document without a moved shape
  // puts the mix back to 0.
  function refresh_moved_shape_slider(document_has_eyeball_bone: boolean): void {
    const has_moved_shape = document_has_moved_shape(tablet_document);
    if (!has_moved_shape) set_moved_shape_back_to_rest();
    if (moved_shape_slider === null) return;
    const waits_for_eye_button = eye_button !== null && document_has_eyeball_bone && !eye_sliders_shown;
    const shown_element: HTMLElement = moved_shape_slider.closest("label") ?? moved_shape_slider;
    shown_element.hidden = !has_moved_shape || waits_for_eye_button || pose_panel_is_open;
  }
  function set_moved_shape_back_to_rest(): void {
    if (moved_shape_mix === 0) return;
    moved_shape_mix = 0;
    if (moved_shape_slider !== null) moved_shape_slider.value = "0";
    set_moved_shape_mix(tablet_document, moved_shape_mix);
  }
  // The blink back to 0 = open, slider included; does nothing when it is open already.
  function set_blink_back_to_open(): void {
    if (blink_weight === 0) return;
    blink_weight = 0;
    if (blink_slider !== null) blink_slider.value = "0";
    set_blink_weight(tablet_document, blink_weight);
  }
  // Q5: an edit that reads a position on screen and writes it into the document starts by
  // opening the eye, so the lid it reads is the lid in the document, and by putting the moved
  // shape back to rest, for the same reason. Called at the start of
  // each such edit, before the position is read. While the loop plays it also pauses the
  // loop and turns the eyes back to rest (pause_animation_for_edit).
  function reset_pose_before_edit(): void {
    pause_animation_for_edit();
    if (blink_weight === 0 && moved_shape_mix === 0) return;
    set_blink_back_to_open();
    set_moved_shape_back_to_rest();
    // Its passes run now, not in the next frame: the pinned vertices and the patch grids are
    // back at their stored places before the edit reads them.
    request_render();
  }
  // The pose values at once, their sliders moved along, applied to the document. The
  // caller requests the render.
  // `body_pose`: null draws the stored document (shown_body_pose), without a ball, so it takes the other values.
  // Else a posed copy takes them (set_shown_pose_values_on_posed_copy) and the stored one is at rest.
  function set_pose_values(pose_values: AnimationPoseValues, body_pose: BodyPose | null): void {
    shown_body_pose = body_pose;
    shown_ball_pose = body_pose === null ? null : ball_pose_of_values(pose_values);
    shown_pose_values = { ...pose_values };
    blink_weight = pose_values.blink_weight;
    eye_yaw_turns = pose_values.eye_yaw_turns;
    eye_pitch_turns = pose_values.eye_pitch_turns;
    moved_shape_mix = pose_values.moved_shape_mix;
    if (blink_slider !== null) blink_slider.value = String(blink_weight);
    if (eye_yaw_slider !== null) eye_yaw_slider.value = String(eye_yaw_turns);
    if (eye_pitch_slider !== null) eye_pitch_slider.value = String(eye_pitch_turns);
    if (moved_shape_slider !== null) moved_shape_slider.value = String(moved_shape_mix);
    if (body_pose !== null) {
      set_blink_weight(tablet_document, 0);
      set_moved_shape_mix(tablet_document, 0);
      set_bone_turns(tablet_document, [{ bone_id: EYEBALL_BONE_ID, yaw_turns: 0, pitch_turns: 0 }]);
      return;
    }
    set_blink_weight(tablet_document, blink_weight);
    set_moved_shape_mix(tablet_document, moved_shape_mix);
    apply_eye_turns();
  }
  // All pose values back to 0; returns whether any of them changed.
  function set_pose_to_rest(): boolean {
    if (blink_weight === 0 && eye_yaw_turns === 0 && eye_pitch_turns === 0 && moved_shape_mix === 0 && shown_body_pose === null) return false;
    set_pose_values(POSE_VALUES_AT_REST, null);
    return true;
  }
  // Step 5: an edit while the loop plays (or waits to play again) pauses it and puts the head
  // at rest, all pose values, so the edit reads the stored shape. With no loop in the
  // document, or the loop stopped, it does nothing: the edit opens the blink alone
  // (reset_pose_before_edit) and the eye turns stay where their sliders put them.
  // With the pose panel open and the loop stopped, the held pose goes to rest the same way.
  function pause_animation_for_edit(): void {
    if (tablet_document.animations.length === 0) return;
    if (pose_panel_is_open) marked_pose_index = null;
    if (pose_panel_is_open && !animation_playback.animation_play_is_on) {
      const held_pose_changed = set_pose_to_rest();
      refresh_pose_panel();
      if (held_pose_changed) request_render();
      return;
    }
    if (!animation_playback.animation_play_is_on) return;
    animation_playback_edit_started(animation_playback, performance.now());
    const pose_changed = set_pose_to_rest();
    if (!pose_changed) return;
    // Its passes run now, as in reset_pose_before_edit.
    request_render();
  }
  // Shows the pose of the playing loops for `now_ms` (performance.now() milliseconds), when it
  // is not the one on screen. The display-frame loop below calls it, and
  // the debug hook `window.debug_apply_animation_frame_at_time` for a check in a hidden tab.
  function apply_animation_frame_at_time(now_ms: number): void {
    const animations = animations_that_are_on(tablet_document.animations);
    const seconds_playing = animations.length === 0 ? null : animation_seconds_playing(animation_playback, now_ms);
    if (seconds_playing === null) {
      stop_judging_loops();
      return;
    }
    const playing_part = pose_panel_is_open ? loop_part : null;
    judge_playing_loops(animations, seconds_playing, playing_part);
    const pose_values = pose_values_of_animations(animations, seconds_playing, playing_part);
    if (!animations_set_moved_shape_mix(animations)) pose_values.moved_shape_mix = moved_shape_mix;
    // At rest inside such a loop the figure is drawn from a posed copy too, so nothing jumps.
    let body_pose: BodyPose | null = null;
    if (animations_need_posed_copy(animations) || pose_panel_is_open) body_pose = body_pose_of_values(pose_values);
    const ball_pose = body_pose === null ? null : ball_pose_of_values(pose_values);
    // Before the return below: the next box may hold the same pose.
    if (pose_panel_is_open) mark_playing_pose(seconds_playing);
    // The loop holds its keys (animation.ts track_value_at_frame), so most frames show the
    // pose already on screen: those ask for no frame.
    const pose_is_shown = pose_values.blink_weight === blink_weight
      && pose_values.eye_yaw_turns === eye_yaw_turns
      && pose_values.eye_pitch_turns === eye_pitch_turns
      && pose_values.moved_shape_mix === moved_shape_mix
      && body_poses_equal(body_pose, shown_body_pose)
      && ball_poses_equal(ball_pose, shown_ball_pose);
    if (pose_is_shown) {
      // On screen already, unless a requested frame is about to draw it or a drawn one waits.
      if (judged_playback !== null && !frame_requested && judged_playback.drawn_frames === null) add_drawn_frames(judged_playback.judge, judged_playback.frames_played, now_ms);
      return;
    }
    set_pose_values(pose_values, body_pose);
    request_pose_render();
    refresh_pose_panel();
  }
  // NOTE: requestAnimationFrame never fires in a hidden tab, so a hidden page holds its pose
  // until it is shown again (a check there calls the debug hook instead).
  function play_animation_on_every_display_frame(): void {
    const now_ms = performance.now();
    hold_loops_back_while_poses_are_built(now_ms - last_display_frame_at_ms, now_ms);
    last_display_frame_at_ms = now_ms;
    judge_frames_shown_since_drawn();
    apply_animation_frame_at_time(now_ms);
    // The loops began or paused, or a slider was let go, and the pose is the one on screen: no other request draws it in its view.
    if (simple_view_is_due() !== is_simple_view) request_pose_render();
    requestAnimationFrame(play_animation_on_every_display_frame);
  }
  let last_display_frame_at_ms = performance.now();
  // A pose shown for the first time takes longer than its frame of the loop. While such poses come,
  // the loops go on by one of their frames at most per picture, so the first round is slow but skips
  // no pose, and after it every pose is kept.
  function hold_loops_back_while_poses_are_built(passed_ms: number, now_ms: number): void {
    // Counted from the last display frame: the picture drawn since then may itself have taken that long.
    if (now_ms - passed_ms - last_posed_copy_built_at_ms > POSES_ARE_BUILT_WITHIN_MS) return;
    const animations = animations_that_are_on(tablet_document.animations).filter(animation_has_poses);
    if (animations.length === 0) return;
    const loop_frame_ms = 1000 / Math.max(...animations.map((animation) => animation.frames_per_second));
    if (passed_ms > loop_frame_ms) animation_playback_wait(animation_playback, passed_ms - loop_frame_ms);
  }
  requestAnimationFrame(play_animation_on_every_display_frame);
  // Called first thing by request_render, after refresh_eye_sliders: the button follows the
  // document the page has now. A document that gains a loop (the first load, a reload, an undo
  // or redo that brings it back) starts playing it; one that loses it puts the head at rest.
  // Inside request_render, so it requests no render itself.
  function refresh_animation_playback(): void {
    const document_has_animation = animations_that_are_on(tablet_document.animations).length > 0;
    if (document_has_animation !== document_had_animation) {
      document_had_animation = document_has_animation;
      if (document_has_animation) {
        animation_playback_play(animation_playback, performance.now());
      } else {
        set_pose_to_rest();
      }
    }
    refresh_pose_panel();
    if (animation_video_button !== null) animation_video_button.hidden = !document_has_animation;
    if (full_picture_button !== null) {
      full_picture_button.hidden = !document_has_animation;
      full_picture_button.classList.toggle("armed", loops_play_in_full_picture);
    }
    // After the lines above: a loop that came back plays, and the button says so.
    if (animation_play_button === null) return;
    animation_play_button.hidden = !document_has_animation;
    animation_play_button.classList.toggle("armed", animation_playback.animation_play_is_on);
    // NOTE: export_video.mjs compares this text, so its hotkey stands in the tooltip instead.
    if (animation_playback.animation_play_is_on) {
      animation_play_button.textContent = "stop";
    } else {
      animation_play_button.textContent = "play";
    }
  }
  // Step 6: stop puts the head at rest and keeps the loop off (no resume after an edit); play
  // starts it again from frame 0. With the pose panel open stop holds the pose she is at, and play
  // goes on from there.
  if (animation_play_button !== null) {
    animation_play_button.addEventListener("click", () => {
      if (animation_playback.animation_play_is_on) {
        animation_playback_stop(animation_playback);
        if (pose_panel_is_open && marked_pose_index !== null) hold_frame(shown_frame);
        else set_pose_to_rest();
      } else {
        animation_playback_play(animation_playback, performance.now() - milliseconds_played_at_held_frame());
      }
      request_render();
    });
  }
  if (full_picture_button !== null) {
    full_picture_button.addEventListener("click", () => {
      loops_play_in_full_picture = !loops_play_in_full_picture;
      request_render();
    });
  }
  // How long the loop, or the part of it that plays, takes to come to the held frame. 0 when no
  // frame is held or it lies outside the part: then it plays from the start.
  function milliseconds_played_at_held_frame(): number {
    if (!pose_panel_is_open || marked_pose_index === null) return 0;
    const animation = edited_animation();
    const first_frame = loop_part?.first_frame ?? 0;
    const last_frame = loop_part?.last_frame ?? animation.frame_count - 1;
    if (shown_frame < first_frame || shown_frame > last_frame) return 0;
    // Rounded up: a hair too early would be the frame before.
    return Math.ceil(((shown_frame - first_frame) * 1000) / animation.frames_per_second);
  }
  // The pose panel (pose_panel.ts): the animation editor.
  let show_pose_panel_state: ReturnType<typeof create_pose_panel>["show_state"] | null = null;
  if (pose_button !== null && pose_panel !== null) {
    show_pose_panel_state = create_pose_panel(pose_panel, {
      choose_animation: (index) => {
        const chosen = indexes_of_animations_with_poses()[index];
        edit_animations(`choose animation ${tablet_document.animations[chosen].name}`, animations_with_one_chosen(tablet_document.animations, chosen), 0);
      },
      add_animation: () => {
        const name = unused_animation_name(tablet_document.animations, "animation");
        stop_loop_and_keep_pose(); // the one pose is there to be changed
        add_and_choose_animation(`new animation ${name}`, new_animation(name), 0);
      },
      copy_animation: () => {
        const animation = edited_animation();
        const name = unused_animation_name(tablet_document.animations, `${animation.name}_copy`);
        add_and_choose_animation(`copy animation ${animation.name}`, { ...structuredClone(animation), name }, marked_pose_index);
      },
      rename_animation: rename_edited_animation,
      delete_animation: () => {
        // The one before it in the list is chosen next, or the first.
        const deleted = edited_animation();
        const listed = tablet_document.animations.filter(animation_has_poses);
        const next_listed = listed.filter((animation) => animation !== deleted)[Math.max(0, listed.indexOf(deleted) - 1)];
        const remaining = tablet_document.animations.filter((animation) => animation !== deleted);
        edit_animations(`delete animation ${deleted.name}`, animations_with_one_chosen(remaining, remaining.indexOf(next_listed)), 0);
      },
      set_frames_per_second: (frames_per_second) => {
        const animation = edited_animation();
        edit_edited_animation(`speed of ${animation.name}: ${frames_per_second} fps`, { ...animation, frames_per_second }, marked_pose_index);
      },
      hold_pose: (pose_index) => hold_frame(pose_boxes[pose_index].first_frame),
      play_loop_part: (part) => {
        const animation = edited_animation();
        loop_part = null;
        if (part !== null) loop_part = { animation_name: animation.name, first_frame: part.first_frame, last_frame: part.last_frame };
        loop_part_animation = animation;
        animation_playback_play(animation_playback, performance.now());
        request_render(); // the strip and the play button
      },
      add_pose: () => {
        stop_loop_and_keep_pose();
        const marked_box = marked_pose_index === null ? null : pose_boxes[marked_pose_index];
        const held_frame_count = marked_box === null ? NEW_POSE_FRAME_COUNT : marked_box.last_frame - marked_box.first_frame + 1;
        const new_index = marked_pose_index === null ? pose_boxes.length : marked_pose_index + 1;
        const pose = { held_frame_count, pose_values: { ...shown_pose_values, moved_shape_mix: 0 } };
        edit_edited_animation(`add pose ${new_index + 1}`, animation_with_pose_inserted(edited_animation(), new_index, pose), new_index);
      },
      add_in_between: () => {
        stop_loop_and_keep_pose();
        if (marked_pose_index === null) return;
        const label = `add in-between after pose ${marked_pose_index + 1}`;
        edit_edited_animation(label, animation_with_in_between_inserted(edited_animation(), marked_pose_index), marked_pose_index + 1);
      },
      cut_pose: () => {
        stop_loop_and_keep_pose();
        if (marked_pose_index === null) return;
        const first_frame_count = shown_frame - pose_boxes[marked_pose_index].first_frame;
        if (first_frame_count === 0) return; // the loop went on to the next pose under the button
        edit_edited_animation(`cut pose ${marked_pose_index + 1}`, animation_with_pose_cut(edited_animation(), marked_pose_index, first_frame_count), marked_pose_index + 1);
      },
      delete_pose: () => {
        stop_loop_and_keep_pose();
        if (marked_pose_index === null) return;
        const next_marked = Math.min(marked_pose_index, pose_boxes.length - 2);
        edit_edited_animation(`delete pose ${marked_pose_index + 1}`, animation_without_pose(edited_animation(), marked_pose_index), next_marked);
      },
      change_pose_length: (added_frames) => {
        stop_loop_and_keep_pose();
        if (marked_pose_index === null) return;
        const box = pose_boxes[marked_pose_index];
        const held_frame_count = box.last_frame - box.first_frame + 1 + added_frames;
        if (held_frame_count < 1) return; // the loop went on to a shorter pose under the button
        const label = `pose ${marked_pose_index + 1} ${added_frames === 1 ? "longer" : "shorter"}`;
        edit_edited_animation(label, animation_with_pose_length(edited_animation(), marked_pose_index, held_frame_count), marked_pose_index);
      },
      copy_value_from_neighbor_pose: (neighbor, name, label) => {
        stop_loop_and_keep_pose();
        const neighbor_pose_values = pose_values_beside_marked_pose(neighbor);
        if (marked_pose_index === null || neighbor_pose_values === null) return;
        const animation = animation_with_pose_value(edited_animation(), marked_pose_index, name, neighbor_pose_values[name]);
        edit_edited_animation(`pose ${marked_pose_index + 1}: ${label} of the ${neighbor} pose`, animation, marked_pose_index);
      },
      pose_slider_pressed: () => {
        panel_slider_hold = "pressed";
        stop_loop_and_keep_pose();
      },
      pose_slider_moved: (name, value) => {
        if (panel_slider_hold === "pressed" && value !== shown_pose_values[name]) panel_slider_hold = "moved";
        change_shown_pose_value(name, value);
      },
      pose_slider_released: (label) => {
        panel_slider_hold = "none"; // the next display frame draws her in full (play_animation_on_every_display_frame)
        if (marked_pose_index === null || history.pending === null) return;
        end_edit_step(`pose ${marked_pose_index + 1}: ${label}`);
        request_render();
      },
    }).show_state;
    pose_button.addEventListener("click", () => {
      if (pose_panel_is_open) {
        pose_panel_is_open = false;
        animation_playback_play(animation_playback, performance.now());
        request_render();
      } else {
        open_pose_panel();
      }
    });
  }
  // The animation the panel shows, by its place in the document. Asked only while there is one.
  function edited_animation_index(): number {
    const animation = animation_with_poses(animations_that_are_on(tablet_document.animations));
    return tablet_document.animations.findIndex((candidate) => candidate === animation);
  }
  function edited_animation(): DocumentAnimation {
    return tablet_document.animations[edited_animation_index()];
  }
  function indexes_of_animations_with_poses(): number[] {
    return Array.from(tablet_document.animations.keys()).filter((i) => animation_has_poses(tablet_document.animations[i]));
  }
  // Opens on the pose the loop is at, or the first one when it does not play.
  function open_pose_panel(): void {
    const seconds_playing = animation_seconds_playing(animation_playback, performance.now()) ?? 0;
    open_pose_panel_on_pose(null);
    hold_frame(loop_frame_at_time(edited_animation(), seconds_playing, null)); // closed, all of it played
  }
  // Opens with the loop stopped and no box marked, on `pose_values` or at rest.
  function open_pose_panel_on_pose(pose_values: AnimationPoseValues | null): void {
    animation_playback_stop(animation_playback);
    pose_panel_is_open = true;
    marked_pose_index = null;
    set_pose_to_rest();
    request_render(); // makes the boxes (refresh_pose_panel), or closes the panel again
    if (pose_values !== null && pose_panel_is_open) show_pose_from_posed_copy(pose_values);
  }
  function show_pose_from_posed_copy(pose_values: AnimationPoseValues): void {
    set_pose_values(pose_values, body_pose_of_values(pose_values));
    request_pose_render();
    refresh_pose_panel();
  }
  // Shows the pose of one frame of the animation and keeps it, the loop stopped and the moved shape
  // at rest.
  function hold_frame(frame: number): void {
    marked_pose_index = pose_box_index_at_frame(pose_boxes, frame);
    shown_frame = frame;
    show_pose_from_posed_copy(held_pose_values_at_frame(edited_animation(), frame));
    if (!animation_playback.animation_play_is_on) return;
    animation_playback_stop(animation_playback);
    request_render(); // the play button
  }
  // A playing loop stops at the pose on screen; at rest for an edit, it stays at rest.
  function stop_loop_and_keep_pose(): void {
    if (!animation_playback.animation_play_is_on) return;
    if (marked_pose_index !== null) {
      hold_frame(shown_frame);
      return;
    }
    animation_playback_stop(animation_playback);
    request_render(); // the play button
  }
  // The next frame after the last is the first. With no box marked: the first, or the last going back.
  function step_held_frame(step: 1 | -1): void {
    const frame_count = edited_animation().frame_count;
    if (marked_pose_index === null) {
      hold_frame(step === 1 ? 0 : frame_count - 1);
      return;
    }
    hold_frame((shown_frame + step + frame_count) % frame_count);
  }
  // A nudge left or right steps a frame while the pose panel is open and there is nothing to nudge.
  function nudge_steps_pose_panel_frame(): boolean {
    const handle_is_selected = edit_state !== null && edit_state.selected_handle !== null;
    return pose_panel_is_open && selected_vertex === null && !handle_is_selected;
  }
  // The pose before or after the marked one. The one before the first is the last, and the other way
  // round. Null: no box is marked.
  function pose_values_beside_marked_pose(neighbor: NeighborPose): AnimationPoseValues | null {
    if (marked_pose_index === null) return null;
    const step = neighbor === "next" ? 1 : -1;
    const neighbor_index = (marked_pose_index + step + pose_boxes.length) % pose_boxes.length;
    return held_pose_values_at_frame(edited_animation(), pose_boxes[neighbor_index].first_frame);
  }
  function mark_playing_pose(seconds_playing: number): void {
    const playing_frame = loop_frame_at_time(edited_animation(), seconds_playing, loop_part);
    if (marked_pose_index !== null && playing_frame === shown_frame) return;
    shown_frame = playing_frame;
    marked_pose_index = pose_box_index_at_frame(pose_boxes, playing_frame);
    refresh_pose_panel();
  }
  // A moved slider: the pose on screen gets the value, and so does the marked pose of the animation.
  // The history step stays open until the slider is let go: one drag is one undo.
  function change_shown_pose_value(name: PoseValueName, value: number): void {
    stop_loop_and_keep_pose(); // a slider moved with the keys was not pressed
    const pose_values = { ...shown_pose_values, [name]: value };
    if (marked_pose_index !== null) {
      if (history.pending === null) begin_history_step(history, tablet_document);
      const animation = animation_with_pose_value(edited_animation(), marked_pose_index, name, value);
      put_animations_in_document(animations_with_one_replaced(tablet_document.animations, edited_animation_index(), animation));
    }
    show_pose_from_posed_copy(pose_values);
  }
  function put_animations_in_document(animations: readonly DocumentAnimation[]): void {
    tablet_document.animations.splice(0, tablet_document.animations.length, ...animations);
  }
  // Every edit of the animations but a slider's drag. The stored document is at rest while the
  // panel is open, so the step holds the animations alone. `next_marked_pose`: the box to mark
  // after it (refresh_pose_panel shows its pose). Loops that play start again, all together.
  function edit_animations(label: string, animations: readonly DocumentAnimation[], next_marked_pose: number | null): void {
    begin_history_step(history, tablet_document);
    put_animations_in_document(animations);
    end_edit_step(label);
    marked_pose_index = next_marked_pose;
    pose_boxes_animation_text = ""; // show the marked pose, also when the animation is the same
    if (animation_playback.animation_play_is_on) animation_playback_play(animation_playback, performance.now());
    request_render();
  }
  function edit_edited_animation(label: string, animation: DocumentAnimation, next_marked_pose: number | null): void {
    edit_animations(label, animations_with_one_replaced(tablet_document.animations, edited_animation_index(), animation), next_marked_pose);
  }
  function add_and_choose_animation(label: string, animation: DocumentAnimation, next_marked_pose: number | null): void {
    const animations = [...tablet_document.animations, animation];
    edit_animations(label, animations_with_one_chosen(animations, animations.length - 1), next_marked_pose);
  }
  function rename_edited_animation(): void {
    const animation = edited_animation();
    const name = prompt_document_name("Animation name:", animation.name);
    if (name === null || name === animation.name) return;
    if (tablet_document.animations.some((other) => other.name === name)) {
      window.alert(`There is an animation ${name} already.`);
      return;
    }
    edit_edited_animation(`rename animation ${animation.name} to ${name}`, { ...animation, name }, marked_pose_index);
  }
  // The button and the panel follow the document (refresh_animation_playback). When the animation
  // is another one than the boxes show (an edit, an undo, a reload, another document), the same box
  // stays marked, as far as there is one, and shows the pose it has now. Without an animation the
  // panel closes.
  function refresh_pose_panel(): void {
    if (pose_button === null || show_pose_panel_state === null) return;
    const animation = animation_with_poses(animations_that_are_on(tablet_document.animations));
    pose_button.hidden = animation === null;
    if (animation === null && pose_panel_is_open) {
      pose_panel_is_open = false;
      set_pose_to_rest();
      refresh_eye_sliders(); // the toolbar's come back
    }
    pose_button.classList.toggle("armed", pose_panel_is_open);
    pose_panel!.classList.toggle("open", pose_panel_is_open);
    if (animation === null || !pose_panel_is_open) return;
    const animation_text = JSON.stringify(animation);
    if (animation_text !== pose_boxes_animation_text) {
      pose_boxes_animation_text = animation_text;
      pose_boxes = pose_boxes_of_animation(animation);
      if (loop_part !== null && loop_part_animation !== null) loop_part = loop_part_after_edit(loop_part, loop_part_animation, animation);
      loop_part_animation = animation;
      if (marked_pose_index !== null) {
        marked_pose_index = Math.min(marked_pose_index, pose_boxes.length - 1);
      }
      // A playing loop shows its pose itself, at the next display frame.
      if (marked_pose_index !== null && !animation_playback.animation_play_is_on) {
        const pose_values = held_pose_values_at_frame(animation, pose_boxes[marked_pose_index].first_frame);
        set_pose_values(pose_values, body_pose_of_values(pose_values));
      }
    }
    // An edit marked another box, or moved the marked one: its first frame is shown.
    if (marked_pose_index !== null && pose_box_index_at_frame(pose_boxes, shown_frame) !== marked_pose_index) {
      shown_frame = pose_boxes[marked_pose_index].first_frame;
    }
    const animations_with_poses = indexes_of_animations_with_poses();
    show_pose_panel_state({
      animation_names: animations_with_poses.map((i) => tablet_document.animations[i].name),
      chosen_animation: animations_with_poses.indexOf(edited_animation_index()),
      frames_per_second: animation.frames_per_second,
      boxes: pose_boxes,
      marked_pose: marked_pose_index,
      shown_frame,
      loop_part,
      pose_values: shown_pose_values,
      previous_pose_values: pose_values_beside_marked_pose("previous"),
      next_pose_values: pose_values_beside_marked_pose("next"),
    });
  }
  // "video": saves the drawing, has the server export its loops from this camera, and plays the
  // video over the page. The page's own loop stops meanwhile: drawing it would hold up the video.
  const animation_video_button = document.getElementById("animation_video_button") as HTMLButtonElement | null;
  animation_video_button?.addEventListener("click", () => void make_and_show_animation_video(animation_video_button));
  async function make_and_show_animation_video(button: HTMLButtonElement): Promise<void> {
    button.disabled = true;
    button.textContent = "making the video…";
    const length = animation_video_length(animations_that_are_on(tablet_document.animations));
    // Without the head pose of the panel: the video plays the loops.
    const view_link = encode_view_link(window.location.href, current_view_pose());
    await flush_autosave(persistence, tablet_document, camera);
    let result: AnimationVideoResult;
    if (has_unsaved_edits(persistence)) {
      result = { kind: "failed", message: "the drawing is not saved yet, try again" };
    } else {
      result = await request_animation_video(persistence.current_document_name, view_link, length.seconds);
    }
    button.disabled = false;
    button.textContent = "video";
    if (result.kind === "failed") {
      show_change_notice(`no video: ${result.message}`);
      return;
    }
    const loop_was_playing = animation_playback.animation_play_is_on;
    if (loop_was_playing) animation_play_button?.click();
    show_animation_video(result.video, length.loop_frames_per_second, () => {
      if (loop_was_playing && !animation_playback.animation_play_is_on) animation_play_button?.click();
    });
  }
  // A grabbed pose slider pauses the loop like the pen (its own value applies, nothing goes to
  // rest), and the wait starts when it is let go. The release is listened for on the window:
  // the pointer may leave the slider before it is lifted. A slider moved without the pointer
  // (keys) pauses in its input handler, with the wait starting at once.
  // The moved shape's slider does so only when a loop sets the mix.
  for (const slider of [blink_slider, eye_yaw_slider, eye_pitch_slider, moved_shape_slider]) {
    if (slider === null) continue;
    slider.addEventListener("pointerdown", () => {
      if (slider === moved_shape_slider && !animations_set_moved_shape_mix(animations_that_are_on(tablet_document.animations))) return;
      pose_slider_is_held = true;
      animation_playback_pen_or_slider_down(animation_playback);
      animation_playback_edit_started(animation_playback, performance.now());
    });
  }
  function release_pose_slider(): void {
    if (!pose_slider_is_held) return;
    pose_slider_is_held = false;
    animation_playback_pen_or_slider_up(animation_playback, performance.now());
  }
  window.addEventListener("pointerup", release_pose_slider);
  window.addEventListener("pointercancel", release_pose_slider);
  if (blink_slider !== null) {
    blink_slider.value = "0";
    blink_slider.addEventListener("input", () => {
      animation_playback_edit_started(animation_playback, performance.now());
      blink_weight = Number(blink_slider.value);
      set_blink_weight(tablet_document, blink_weight);
      request_render();
    });
  }
  if (moved_shape_slider !== null) {
    moved_shape_slider.value = "0";
    moved_shape_slider.addEventListener("input", () => {
      if (animations_set_moved_shape_mix(animations_that_are_on(tablet_document.animations))) animation_playback_edit_started(animation_playback, performance.now());
      moved_shape_mix = Number(moved_shape_slider.value);
      set_moved_shape_mix(tablet_document, moved_shape_mix);
      request_render();
    });
  }
  if (eye_yaw_slider !== null) {
    eye_yaw_slider.value = "0";
    eye_yaw_slider.addEventListener("input", () => {
      animation_playback_edit_started(animation_playback, performance.now());
      eye_yaw_turns = Number(eye_yaw_slider.value);
      apply_eye_turns();
      request_render();
    });
  }
  if (eye_pitch_slider !== null) {
    eye_pitch_slider.value = "0";
    eye_pitch_slider.addEventListener("input", () => {
      animation_playback_edit_started(animation_playback, performance.now());
      eye_pitch_turns = Number(eye_pitch_slider.value);
      apply_eye_turns();
      request_render();
    });
  }

  // Surfaces on/off: the "surf" button, or its hotkey.
  const surface_button = document.getElementById("surface_button") as HTMLButtonElement;
  function refresh_surface_button(): void {
    surface_button.classList.toggle("armed", surface_drawn);
    surface_button.textContent = text_with_hotkey(surface_drawn ? "surf" : "no surf", "toggle_surfaces");
  }
  function toggle_surface_drawn(): void {
    surface_drawn = !surface_drawn;
    refresh_surface_button();
    schedule_page_view_settings_save();
    request_render();
  }
  surface_button.addEventListener("click", toggle_surface_drawn);
  refresh_surface_button();

  // Patch shading on/off: the "shade" button, optional per page.
  const shade_button = document.getElementById("shade_button") as HTMLButtonElement | null;
  if (shade_button !== null) {
    shade_button.classList.toggle("armed", patches_shaded);
    shade_button.addEventListener("click", () => {
      patches_shaded = !patches_shaded;
      shade_button.classList.toggle("armed", patches_shaded);
      schedule_page_view_settings_save();
      request_render();
    });
  }

  // "Copy camera angle": the view link (current_view_link) onto the clipboard. Optional per
  // page: only a page that reads the link when it opens (draw/main.ts) has the button.
  const copy_camera_angle_button = document.getElementById("copy_camera_angle_button") as HTMLButtonElement | null;
  copy_camera_angle_button?.addEventListener("click", () => void copy_camera_angle());
  async function copy_camera_angle(): Promise<void> {
    document.getElementById("view_link_bar")?.remove(); // one left open from an earlier view
    const view_link = current_view_link();
    // navigator.clipboard only exists on https and localhost: absent on the tablet over plain http.
    if (navigator.clipboard === undefined) {
      show_view_link_to_copy_by_hand(view_link);
      return;
    }
    try {
      await navigator.clipboard.writeText(view_link);
    } catch (error) {
      console.error("copy camera angle: the clipboard refused the link", error);
      show_view_link_to_copy_by_hand(view_link);
      return;
    }
    show_change_notice("Camera angle copied");
  }
  // The link in a selected field, for a page that cannot write to the clipboard. The bar goes
  // when the field loses the focus.
  function show_view_link_to_copy_by_hand(view_link: string): void {
    const view_link_bar = document.createElement("div");
    view_link_bar.id = "view_link_bar";
    const view_link_field = document.createElement("input");
    view_link_field.readOnly = true;
    view_link_field.value = view_link;
    view_link_field.addEventListener("blur", () => view_link_bar.remove());
    view_link_bar.append("Not copied: no clipboard access here. Copy this link:", view_link_field);
    document.body.append(view_link_bar);
    view_link_field.focus();
    view_link_field.select();
  }

  // Picture view on/off: the "picture" button, or its hotkey. It drops the selection, like
  // a layer toggle: the selected line or vertex may just have stopped being drawn and picked.
  const picture_button = document.getElementById("picture_button") as HTMLButtonElement;
  // The "Paint over" button (below), optional per page, works in the picture view only.
  const paint_over_button = document.getElementById("paint_over_button") as HTMLButtonElement | null;
  function refresh_picture_view_buttons(): void {
    picture_button.classList.toggle("armed", is_picture_view);
    if (paint_over_button !== null) paint_over_button.disabled = !is_picture_view;
    refresh_low_res_look();
  }
  function toggle_picture_view(): void {
    is_picture_view = !is_picture_view;
    schedule_page_view_settings_save();
    refresh_picture_view_buttons();
    clear_selection_after_history_jump();
  }
  picture_button.addEventListener("click", toggle_picture_view);

  // "Paint over": the picture as a PNG, and the view it was drawn at, into a new paint-over
  // folder on the server (POST /api/paintovers, vite.config.ts), for painting over it in
  // Procreate on the iPad. Optional per page; only in the picture view.
  if (paint_over_button !== null) {
    paint_over_button.disabled = !is_picture_view;
    paint_over_button.addEventListener("click", () => void save_paint_over(paint_over_button));
  }
  async function save_paint_over(button: HTMLButtonElement): Promise<void> {
    // NOTE: the WebGL context keeps no drawing buffer after a frame is shown, so the frame is
    // drawn and read in the same task.
    // Drawn in full while she plays too; the next display frame goes back to the simple view.
    render_in_view(/* in_simple_view */ false);
    const render_png_data_url = canvas.toDataURL("image/png");
    const page_name = setup.view_state?.page_name ?? null;
    const document_name = persistence.current_document_name;
    const view = {
      page_name,
      document_name,
      canvas_css_size: { width: canvas.clientWidth, height: canvas.clientHeight },
      canvas_device_pixel_size: { width: canvas.width, height: canvas.height },
      view_pose: current_view_pose(),
      page_view_settings: current_page_view_settings(),
    };
    const name = page_name ?? document_name;
    const button_text = button.textContent;
    let response: Response;
    try {
      response = await fetch("/api/paintovers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, render_png_data_url, view }),
      });
    } catch (error) {
      console.error("paint over: the render could not be sent", error);
      window.alert(`Paint over failed: the render could not be sent (${error}).`);
      return;
    }
    if (!response.ok) {
      const response_text = await response.text();
      console.error(`paint over: the server answered ${response.status}: ${response_text}`);
      window.alert(`Paint over failed: the server answered ${response.status}: ${response_text}`);
      return;
    }
    const { folder_name } = await response.json() as { folder_name: string };
    console.log(`paint over: saved as tmp/paintovers/${folder_name}`);
    button.textContent = "saved";
    window.setTimeout(() => { button.textContent = button_text; }, 1500);
  }

  // The picture view's number of shading levels: the "levels" box, optional per page. Only
  // the shader's input changes, so a change redraws without a mesh rebuild. A typed number
  // out of range is pulled back into it.
  const shading_levels_input = document.getElementById("shading_levels_input") as HTMLInputElement | null;
  if (shading_levels_input !== null) {
    shading_levels_input.min = String(SHADING_LEVEL_COUNT_LOWEST);
    shading_levels_input.max = String(SHADING_LEVEL_COUNT_HIGHEST);
    shading_levels_input.value = String(shading_level_count);
    shading_levels_input.addEventListener("input", () => {
      if (shading_levels_input.value.trim() === "") return; // mid-typing
      const typed = Math.round(Number(shading_levels_input.value));
      if (!Number.isFinite(typed)) return;
      shading_level_count = Math.min(SHADING_LEVEL_COUNT_HIGHEST, Math.max(SHADING_LEVEL_COUNT_LOWEST, typed));
      schedule_page_view_settings_save();
      request_render();
    });
    shading_levels_input.addEventListener("change", () => {
      shading_levels_input.value = String(shading_level_count);
    });
  }
  // The picture view's darkest shading level: the "shadow" slider, optional per page, from the
  // brush color (0) to the background color (1). Redraws without a mesh rebuild, as "levels".
  const shadow_lightness_slider = document.getElementById("shadow_lightness_slider") as HTMLInputElement | null;
  if (shadow_lightness_slider !== null) {
    shadow_lightness_slider.value = String(shadow_lightness);
    shadow_lightness_slider.addEventListener("input", () => {
      shadow_lightness = Number(shadow_lightness_slider.value);
      schedule_page_view_settings_save();
      request_render();
    });
  }

  // The low-res look on/off: the "low-res" button, optional per page; only in the picture view.
  function refresh_low_res_look(): void {
    if (low_res_button !== null) {
      low_res_button.disabled = !is_picture_view;
      low_res_button.classList.toggle("armed", low_res_look_is_shown());
    }
    resize_canvas_to_display();
  }
  if (low_res_button !== null) {
    low_res_button.addEventListener("click", () => {
      low_res_look_is_on = !low_res_look_is_on;
      schedule_page_view_settings_save();
      refresh_low_res_look();
    });
  }

  // Reference angle on/off (reference_angle.ts): the "angle" button, optional per page, or
  // its hotkey.
  const reference_angle_button = document.getElementById("reference_angle_button") as HTMLButtonElement | null;
  if (reference_angle_button !== null) {
    reference_angle_button.classList.toggle("armed", reference_angle.is_shown);
    reference_angle_button.addEventListener("click", toggle_reference_angle);
  }
  function toggle_reference_angle(): void {
    set_reference_angle_shown(reference_angle, !reference_angle.is_shown, camera);
    reference_angle_is_stale = true;
    if (reference_angle_button !== null) reference_angle_button.classList.toggle("armed", reference_angle.is_shown);
    schedule_page_view_settings_save();
    request_render();
  }

  // Hotkeys: a key press runs the action keymap.ts binds it to. Not here: the keys a text
  // field reads itself, and modifiers held during a drag.
  function unselect_all(): void {
    if (armed_tool === "pin_selected_vertex") {
      // Only gives the pin up: the vertex stays selected.
      set_armed_tool(null);
      request_render();
      return;
    }
    clear_selection_after_history_jump();
  }
  function patch_or_pin(): void {
    // With exactly one line and no vertex selected, where the patch button does nothing,
    // the pin button instead: the next tap on the line drops a pinned vertex.
    // With one vertex and one line, or one vertex and one patch, selected and the pin
    // allowed, the pin button too: it pins the vertex to that line / surface. With one
    // vertex alone, the pin button: the next tap says what to pin it to.
    const only_one_line_selected = selected_strokes().length === 1 && selected_vertex === null && extra_vertex === null;
    const pins_selected_pair = selected_pin_to_line_pair() !== null || selected_pin_to_surface_pair() !== null;
    if (only_one_line_selected || pins_selected_pair || vertex_waiting_to_be_pinned() !== null) {
      pin_button.click();
    } else {
      patch_button.click();
    }
  }
  function merge_if_it_fits_selection(): void {
    // Only while the merge button is shown (a mergeable pair of vertices, two lines or two
    // patches are selected, in style mode too; a refused merge says why).
    if (merge_fits_selection()) merge_selected();
  }
  // A selection key's press (plan-selection-keys.md Q2 A): the split that fits the selection,
  // else nothing. "split here" with a pinned vertex selected; "split patches" with a
  // line selected whose ends sit on other lines (plan-selection-keys.md step 7,
  // plan-five-sided-patch-surface.md Q23 A).
  function split_if_it_fits_selection(): void {
    if (!split_here_button.hidden) split_here_button.click();
    else if (!split_patches_button.hidden) split_patches_button.click();
  }
  // The fit (auto_fit.ts, plan-auto-fit.md): F, or "fit" in the command palette. The search
  // grids of the layer's reference surface, or null with a notice why there are none (Q11):
  // the page has no reference surface for the layer, or its meshes are still loading or their
  // grids being built (asking starts the builds, so the next F finds them).
  const FIT_NOTICE_NO_REFERENCE_SURFACE = "no fit: no reference surface here";
  const FIT_NOTICE_REFERENCE_NOT_READY = "fit: reference not ready, press F again";
  function reference_surface_grids_for_fit(layer: Layer): MeshSearchGrid[] | null {
    if (!page_has_reference_surface_for_layer(layer)) {
      show_change_notice(FIT_NOTICE_NO_REFERENCE_SURFACE);
      return null;
    }
    if (!layers_with_difference_shading_meshes_settled.has(layer)) {
      show_change_notice(FIT_NOTICE_REFERENCE_NOT_READY);
      return null;
    }
    // Both sides have the same meshes (difference_shading_meshes_of_layer).
    const meshes = reference_surface_meshes_of_layer(layer).stored_side;
    if (meshes.length === 0) {
      show_change_notice(FIT_NOTICE_NO_REFERENCE_SURFACE);
      return null;
    }
    const grids = search_grids_of_reference_meshes(meshes);
    if (grids === null) show_change_notice(FIT_NOTICE_REFERENCE_NOT_READY);
    return grids;
  }
  // Whether the page has a reference surface for the layer at all, loaded or not: the page's
  // meshes are its reference, or it has reference bones or a measuring-only mesh of its own.
  // Imported meshes alone do not make one (difference_shading_meshes_of_layer).
  function page_has_reference_surface_for_layer(layer: Layer): boolean {
    if (layers_measured_against_page_meshes.includes(layer)) return true;
    if (setup.load_layer_reference_meshes?.[layer] !== undefined) return true;
    return setup.load_layer_measuring_only_meshes?.[layer] !== undefined;
  }
  // Each press is one undo step; a refused press changes nothing and says why.
  function fit_selection(): void {
    if (pen_down_screen !== null) return;
    if (editing_is_refused_while_active_layer_is_hidden()) return;
    // A selected handle fits its line, as the line alone would (Q6).
    const stroke_ids = selected_strokes();
    if (stroke_ids.length > 0) {
      fit_selected_strokes(stroke_ids);
      return;
    }
    const vertex_id = sole_selected_vertex();
    if (vertex_id === null) {
      show_change_notice("no fit: select a vertex or a line");
      return;
    }
    fit_selected_vertex(vertex_id);
  }
  // Each line on its own layer's surface (Q10). A line that rides a patch (on_surface) is left
  // alone, its shape belongs to the patch (Q4); the notice says how many were.
  function fit_selected_strokes(stroke_ids: StrokeId[]): void {
    const strokes = stroke_ids.map((stroke_id) => stroke_by_id(tablet_document, stroke_id));
    const strokes_off_patches = strokes.filter((stroke) => stroke.on_surface !== true);
    const riding_count = strokes.length - strokes_off_patches.length;
    if (strokes_off_patches.length === 0) {
      show_change_notice("no fit: the line rides a patch (on surface)");
      return;
    }
    const grids_of_layer = new Map<Layer, MeshSearchGrid[]>();
    for (const stroke of strokes_off_patches) {
      if (grids_of_layer.has(stroke.layer)) continue;
      const grids = reference_surface_grids_for_fit(stroke.layer);
      if (grids === null) return;
      grids_of_layer.set(stroke.layer, grids);
    }
    const strokes_to_fit = strokes_off_patches.map((stroke) => ({
      stroke_id: stroke.id,
      grids: grids_of_layer.get(stroke.layer)!,
      is_shown_mirrored: selected_stroke_is_shown_mirrored(stroke), // Q9: the surface under its picture
    }));
    reset_pose_before_edit(); // the lines are fitted from where they are stored
    begin_history_step(history, tablet_document);
    fit_strokes(tablet_document, strokes_to_fit);
    end_edit_step(`fit lines ${strokes_off_patches.map((stroke) => stroke.id).join(", ")}`);
    request_render();
    if (riding_count > 0) {
      const fitted_lines_text = strokes_off_patches.length === 1 ? "1 line" : `${strokes_off_patches.length} lines`;
      show_change_notice(`fit ${fitted_lines_text}; ${riding_count} riding a patch (on surface) left alone`);
    }
  }
  // Q10: a vertex alone is fitted to the active layer's surface. Q7: a pinned one stays.
  function fit_selected_vertex(vertex_id: VertexId): void {
    if (vertex_is_pinned(tablet_document, vertex_id)) {
      show_change_notice("no fit: the vertex is pinned");
      return;
    }
    const grids = reference_surface_grids_for_fit(active_layer);
    if (grids === null) return;
    reset_pose_before_edit(); // the vertex is fitted from where it is stored
    // Q9: a vertex shown on its mirrored side goes onto the surface under that picture.
    const is_shown_mirrored = selected_vertex_is_shown_mirrored(vertex_id, drawn_mirrored_vertex_positions());
    begin_history_step(history, tablet_document);
    fit_vertex(tablet_document, vertex_id, grids, is_shown_mirrored);
    end_edit_step(`fit vertex ${vertex_id}`);
    request_render();
  }
  const hotkey_actions: Record<HotkeyAction, (event: KeyboardEvent) => void> = {
    split: split_if_it_fits_selection,
    draw_line: () => line_button.click(),
    merge: merge_if_it_fits_selection,
    patch_or_pin: patch_or_pin,
    // (plan-tablet-extrude-a-loop-of-lines.md Q5) While extrude waits for its drag the key
    // never gets here: it gives the extrude up first.
    extrude: begin_extrude,
    toggle_always_drawn: document_toggle_always_drawn,
    // The "1 handle" button (does nothing while it is disabled: no line selected).
    toggle_one_handle: () => one_handle_button.click(),
    // Tab: p1 <-> p2 of the selected line, while one of them is selected; with only the line
    // selected, its p1 (Khoa, 2026-12-14). A one-handle line has only its one, so after that
    // nothing changes.
    other_handle: () => {
      if (edit_state === null) return;
      if (edit_state.selected_handle === null) {
        edit_state.selected_handle = "p1";
        request_render();
        return;
      }
      if (stroke_by_id(tablet_document, edit_state.stroke_id).has_one_handle === true) return;
      edit_state.selected_handle = edit_state.selected_handle === "p1" ? "p2" : "p1";
      request_render();
    },
    fit: fit_selection,
    toggle_style: () => style_button.click(),
    // The del button, lock included (plan-patch-subcurve-boundary.md Q12).
    delete: () => delete_button.click(),
    // Lines, handle, vertices, patch; disarms any armed tool too.
    unselect_all,
    undo: perform_undo,
    redo: perform_redo,
    snap_camera: snap_camera,
    toggle_reference: toggle_reference_visible,
    toggle_reference_only: () => {
      reference_only = !reference_only;
      request_render();
    },
    toggle_surfaces: toggle_surface_drawn,
    toggle_picture_view: toggle_picture_view,
    toggle_reference_angle: toggle_reference_angle,
    copy_camera_angle: () => copy_camera_angle_button?.click(), // a page without the button: nothing
    toggle_history: () => history_button.click(),
    play_or_stop: () => {
      if (animation_play_button === null || animation_play_button.hidden) return; // no loop to play
      animation_play_button.click();
    },
    // The toolbar's buttons and the commands without one, searched by name (a page without
    // the toolbar: nothing).
    command_palette: () => {
      const toolbar = document.getElementById("toolbar");
      if (toolbar === null) return;
      const commands = toolbar_button_commands(toolbar);
      // Not when the page has its own eyes button (then it is in the list already).
      if (toggle_eyeballs !== null && eyeball_button === null) {
        const now = eyeball_visible ? "on" : "off";
        commands.push({ name: "eyes", detail: `show the eyeballs with the reference (now ${now})`, run: toggle_eyeballs });
      }
      if (docs_button === null) {
        commands.push({ name: "docs", detail: "switch to another document, make a new one, or rename this one", run: toggle_docs_panel });
      }
      commands.push({ name: text_with_hotkey("fit", "fit"), detail: "move the selected vertex or lines onto the reference surface", run: fit_selection });
      open_command_palette(commands);
    },
    nudge_left: (event) => {
      if (nudge_steps_pose_panel_frame()) step_held_frame(-1);
      else nudge_selection(event, -1, 0, 0);
    },
    nudge_right: (event) => {
      if (nudge_steps_pose_panel_frame()) step_held_frame(1);
      else nudge_selection(event, 1, 0, 0);
    },
    nudge_down: (event) => nudge_selection(event, 0, -1, 0),
    nudge_up: (event) => nudge_selection(event, 0, 1, 0),
    nudge_away: (event) => nudge_selection(event, 0, 0, 1),
    nudge_closer: (event) => nudge_selection(event, 0, 0, -1),
  };
  const actions_repeated_while_held: HotkeyAction[] = ["undo", "redo", "delete"]; // and the nudges
  leave_field_on_escape_or_enter();
  window.addEventListener("keydown", (event) => {
    if (!owns_keyboard()) return;
    if (keyboard_is_typing_into_a_field()) return;
    const action = hotkey_action_of_key_press(event, something_is_selected());
    if (action === null) return;
    if (is_nudge_action(action)) {
      // Ctrl/cmd + a nudge key is a nudge only while a handle is selected; else it is the browser's.
      const handle_selected = edit_state !== null && edit_state.selected_handle !== null;
      if ((event.ctrlKey || event.metaKey) && !handle_selected) return;
    } else if (event.repeat && !actions_repeated_while_held.includes(action)) {
      return;
    }
    event.preventDefault(); // the arrows scroll the page, and some chords are browser shortcuts
    hotkey_actions[action](event);
  });

  // The pin and surface buttons are not here: their text changes, so it is set where it changes.
  function show_hotkey_on_button(button: HTMLButtonElement | null, action: HotkeyAction): void {
    if (button === null) return; // a page without this button
    button.textContent = text_with_hotkey(button.textContent!, action);
  }
  show_hotkey_on_button(line_button, "draw_line");
  show_hotkey_on_button(merge_button, "merge");
  show_hotkey_on_button(patch_button, "patch_or_pin");
  show_hotkey_on_button(extrude_button, "extrude");
  show_hotkey_on_button(always_drawn_button, "toggle_always_drawn");
  show_hotkey_on_button(one_handle_button, "toggle_one_handle");
  show_hotkey_on_button(style_button, "toggle_style");
  show_hotkey_on_button(reference_button, "toggle_reference");
  show_hotkey_on_button(picture_button, "toggle_picture_view");
  if (reference_angle_button !== null) show_hotkey_on_button(reference_angle_button, "toggle_reference_angle");
  show_hotkey_on_button(copy_camera_angle_button, "copy_camera_angle");
  show_hotkey_on_button(history_button, "toggle_history");
  show_hotkey_on_button(split_here_button, "split");
  show_hotkey_on_button(split_patches_button, "split");

  // The view the page shows (src/view_link.ts): camera, eye sliders, picture or edit view,
  // the one selected stroke. "Copy camera angle" and window.debug_view_link() write it as a
  // link to this page, and the saved view (setup.view_state) writes it into this user's
  // entry; apply_view_pose below applies either one.
  function current_view_pose(): ViewPose {
    const view_pose = empty_view_pose();
    view_pose.camera_pivot = { x: camera.pivot.x, y: camera.pivot.y, z: camera.pivot.z };
    view_pose.camera_yaw = camera.yaw;
    view_pose.camera_pitch = camera.pitch;
    view_pose.camera_distance = camera.distance;
    // The sliders count only while the document has the eyeball bone: without it they are
    // hidden and held at 0 (refresh_eye_sliders).
    const document_has_eyeball_bone = tablet_document.bones.some((bone) => bone.id === EYEBALL_BONE_ID);
    if (document_has_eyeball_bone && eye_yaw_slider !== null) view_pose.eye_yaw_turns = eye_yaw_turns;
    if (document_has_eyeball_bone && eye_pitch_slider !== null) view_pose.eye_pitch_turns = eye_pitch_turns;
    if (document_has_eyeball_bone && blink_slider !== null) view_pose.blink_weight = blink_weight;
    view_pose.view_mode = is_picture_view ? "picture" : "edit";
    const primary_edit_state = edit_state;
    const exactly_one_stroke_is_selected = primary_edit_state !== null && extra_selection.length === 0;
    if (exactly_one_stroke_is_selected) {
      view_pose.selected_stroke_id = primary_edit_state.stroke_id;
      const selected_stroke = stroke_by_id(tablet_document, primary_edit_state.stroke_id);
      view_pose.selected_stroke_is_on_mirrored_side = selected_stroke_is_shown_mirrored(selected_stroke);
    }
    return view_pose;
  }
  // With a pose held in the pose panel, the link carries the head too.
  function current_view_link(): string {
    const view_pose = current_view_pose();
    const holds_pose = pose_panel_is_open && !animation_playback.animation_play_is_on;
    if (holds_pose && shown_body_pose !== null) view_pose.linked_head_pose = shown_body_pose.head;
    return encode_view_link(window.location.href, view_pose);
  }

  // The saved view's entry fields as the page shows them now, without saved_at and device.
  // While the blink loop plays, the three eye values are the loop's, not the user's: they
  // are left out (null), and opening on the entry leaves the loop playing. The same while the pose
  // panel is open: a held pose is not saved.
  function current_view_state_entry_fields(): Omit<ViewStateEntry, "saved_at" | "device"> {
    const view_pose = current_view_pose();
    const blink_loop_playing = animations_that_are_on(tablet_document.animations).length > 0 && (animation_playback.animation_play_is_on || pose_panel_is_open);
    if (blink_loop_playing) {
      view_pose.eye_yaw_turns = null;
      view_pose.eye_pitch_turns = null;
      view_pose.blink_weight = null;
    }
    return { ...view_pose, document: persistence.current_document_name, blink_loop_playing };
  }
  // Writes this user's entry when the view differs from the one last written.
  function write_view_state_if_changed(keepalive: boolean): void {
    view_state_write_timer = null;
    if (setup.view_state === undefined) return;
    const entry_fields = current_view_state_entry_fields();
    const entry_fields_text = JSON.stringify(entry_fields);
    if (entry_fields_text === view_state_last_written_fields_text) return;
    view_state_last_written_fields_text = entry_fields_text;
    view_state_last_write_ms = performance.now();
    const entry: ViewStateEntry = { ...entry_fields, saved_at: new Date().toISOString(), device: view_state_device_name() };
    void post_view_state_entry(setup.view_state.page_name, setup.view_state.user_name, entry, keepalive);
  }
  // Called by request_render and request_camera_render: at most one write per
  // VIEW_STATE_WRITE_INTERVAL_MS, the pending one reading the view when it goes. The loop's
  // frames go through request_pose_render and write nothing.
  function schedule_view_state_write(): void {
    if (!view_state_writes_are_on) return;
    if (view_state_write_timer !== null) return;
    const delay_ms = Math.max(0, view_state_last_write_ms + VIEW_STATE_WRITE_INTERVAL_MS - performance.now());
    view_state_write_timer = window.setTimeout(() => write_view_state_if_changed(false), delay_ms);
  }
  // The tab is hidden or left: a pending write goes now, as a keepalive request (timers stop
  // in a hidden tab).
  function flush_view_state_write(): void {
    if (view_state_write_timer === null) return;
    window.clearTimeout(view_state_write_timer);
    write_view_state_if_changed(true);
  }

  // The view the page opens on, once, after the document has loaded and its camera was
  // restored from localStorage: the link's view when the URL carries one, else this user's
  // saved entry (setup.view_state), else nothing more (the localStorage camera stays).
  // Writes of the saved view start after it, from the view it opened on.
  function apply_opening_view(saved_view_state_entry: ViewStateEntry | null): void {
    const link_view_pose = setup.view_pose_from_link;
    const link_has_view = link_view_pose !== undefined && view_pose_has_any_field(link_view_pose);
    if (link_has_view) {
      apply_view_pose(link_view_pose, "view link");
    } else if (saved_view_state_entry !== null) {
      apply_view_pose(view_pose_of_saved_view_state_entry(saved_view_state_entry), "saved view");
    }
    if (setup.view_state === undefined) return;
    // A tab whose document did not load keeps the saved view as it is.
    if (!persistence.ready) return;
    view_state_last_written_fields_text = JSON.stringify(current_view_state_entry_fields());
    view_state_writes_are_on = true;
  }
  // The entry as a pose to apply. Its stroke id is of its own document: kept only when that
  // is the document open now. With the loop playing its eye values are null already.
  function view_pose_of_saved_view_state_entry(entry: ViewStateEntry): ViewPose {
    const view_pose: ViewPose = {
      camera_pivot: entry.camera_pivot,
      camera_yaw: entry.camera_yaw,
      camera_pitch: entry.camera_pitch,
      camera_distance: entry.camera_distance,
      eye_yaw_turns: entry.eye_yaw_turns,
      eye_pitch_turns: entry.eye_pitch_turns,
      blink_weight: entry.blink_weight,
      view_mode: entry.view_mode,
      selected_stroke_id: entry.selected_stroke_id,
      selected_stroke_is_on_mirrored_side: entry.selected_stroke_is_on_mirrored_side,
    };
    if (entry.blink_loop_playing) {
      view_pose.eye_yaw_turns = null;
      view_pose.eye_pitch_turns = null;
      view_pose.blink_weight = null;
    }
    const entry_is_of_open_document = entry.document === persistence.current_document_name;
    if (!entry_is_of_open_document) {
      view_pose.selected_stroke_id = null;
      view_pose.selected_stroke_is_on_mirrored_side = false;
    }
    return view_pose;
  }

  // A view link's or a saved view's pose (apply_opening_view), after the request_render that
  // starts the document's loop. Order matters: the camera goes over the file's and the
  // remembered one; the picture view toggle drops the selection, so the selection comes
  // last. `pose_source` names the pose in the console.
  function apply_view_pose(view_pose: ViewPose, pose_source: "view link" | "saved view"): void {
    if (view_pose.camera_pivot !== null) camera.pivot = v3(view_pose.camera_pivot.x, view_pose.camera_pivot.y, view_pose.camera_pivot.z);
    if (view_pose.camera_yaw !== null) camera.yaw = view_pose.camera_yaw;
    if (view_pose.camera_pitch !== null) camera.pitch = view_pose.camera_pitch;
    if (view_pose.camera_distance !== null) camera.distance = view_pose.camera_distance;

    const view_pose_has_eye_values = view_pose.eye_yaw_turns !== null || view_pose.eye_pitch_turns !== null || view_pose.blink_weight !== null;
    const document_has_eyeball_bone = tablet_document.bones.some((bone) => bone.id === EYEBALL_BONE_ID);
    if (view_pose_has_eye_values && document_has_eyeball_bone) {
      // A playing loop would set the three values again on the next display frame, so the
      // pose's eye values stop it, as the stop button does (the play button starts it again).
      // A saved view written while the loop played has no eye values, and leaves it playing.
      animation_playback_stop(animation_playback);
      set_pose_values({
        ...POSE_VALUES_AT_REST,
        blink_weight: view_pose.blink_weight ?? blink_weight,
        eye_yaw_turns: view_pose.eye_yaw_turns ?? eye_yaw_turns,
        eye_pitch_turns: view_pose.eye_pitch_turns ?? eye_pitch_turns,
        moved_shape_mix: 0, // neither carries the mix: the moved shape is at rest
      }, null);
      // Shown, so the pose the link set is in sight and can be moved on from. A saved view
      // shows them only when its pose is off rest: a page without a loop saves the eye values
      // on every write, mostly 0, and would otherwise open with the sliders out every time.
      const pose_is_at_rest = blink_weight === 0 && eye_yaw_turns === 0 && eye_pitch_turns === 0;
      const pose_opens_eye_sliders = pose_source === "view link" || !pose_is_at_rest;
      if (pose_opens_eye_sliders) eye_sliders_shown = true;
    }

    const linked_head_pose = view_pose.linked_head_pose;
    if (linked_head_pose !== undefined && pose_button !== null) {
      open_pose_panel_on_pose({
        ...POSE_VALUES_AT_REST,
        blink_weight: view_pose.blink_weight ?? 0,
        eye_yaw_turns: view_pose.eye_yaw_turns ?? 0,
        eye_pitch_turns: view_pose.eye_pitch_turns ?? 0,
        head_yaw_turns: linked_head_pose.yaw_turns,
        head_nod_turns: linked_head_pose.nod_turns,
        head_roll_turns: linked_head_pose.roll_turns,
      });
    }

    const pose_wants_picture_view = view_pose.view_mode === "picture";
    const pose_wants_edit_view = view_pose.view_mode === "edit";
    if (pose_wants_picture_view && !is_picture_view) toggle_picture_view();
    if (pose_wants_edit_view && is_picture_view) toggle_picture_view();

    // A stroke id that is no longer in the document (deleted since the link was copied or
    // the view saved), or that is on a layer other than the active one, is left unselected.
    const selected_stroke_id = view_pose.selected_stroke_id;
    if (selected_stroke_id !== null) {
      const selected_stroke = tablet_document.strokes.find((stroke) => stroke.id === selected_stroke_id);
      if (selected_stroke === undefined) {
        console.warn(`${pose_source}: no stroke ${selected_stroke_id} in the document`);
      } else if (selected_stroke.layer !== active_layer) {
        console.warn(`${pose_source}: stroke ${selected_stroke_id} is on the ${selected_stroke.layer} layer, not the active ${active_layer} layer`);
      } else {
        select_stroke_by_tap(selected_stroke_id, /* multi */ false);
        // With the mirrored side switched off, the stroke is selected on its stored side.
        selection_is_on_mirrored_side = view_pose.selected_stroke_is_on_mirrored_side && mirrored_side_is_drawn_now();
      }
    }
    if (view_pose.linked_selection !== undefined) apply_linked_selection(view_pose.linked_selection, pose_source);
    request_render();
  }
  // The pieces a link selects (view_link.ts LinkedSelection; the bone list page's problem
  // links): their layer becomes the active one (which drops the selection), then they become
  // the selection, the first line the primary. A piece no longer in the document, or not on
  // that layer, is left out with a warning.
  function apply_linked_selection(linked_selection: LinkedSelection, pose_source: string): void {
    if (linked_selection.layer !== active_layer) switch_active_layer(linked_selection.layer);
    const stroke_ids = linked_selection.stroke_ids.filter((stroke_id) => {
      const stroke = tablet_document.strokes.find((candidate) => candidate.id === stroke_id);
      if (stroke !== undefined && stroke.layer === active_layer) return true;
      console.warn(`${pose_source}: stroke ${stroke_id} is not in the document or not on the ${active_layer} layer`);
      return false;
    });
    edit_state = stroke_ids.length === 0 ? null : begin_edit_state(stroke_ids[0]);
    extra_selection = stroke_ids.slice(1);
    selected_patch = null;
    extra_patch = null;
    if (linked_selection.patch_id !== null) {
      const patch_index = tablet_document.patches.findIndex((patch) => patch.id === linked_selection.patch_id);
      if (patch_index >= 0 && patch_layer(tablet_document.patches[patch_index], tablet_document) === active_layer) selected_patch = patch_index;
      else console.warn(`${pose_source}: patch ${linked_selection.patch_id} is not in the document or not on the ${active_layer} layer`);
    }
    const vertex_ids = linked_selection.vertex_ids.filter((vertex_id) => {
      if (tablet_document.vertices.some((vertex) => vertex.id === vertex_id)) return true;
      console.warn(`${pose_source}: no vertex ${vertex_id} in the document`);
      return false;
    });
    selected_vertex = vertex_ids[0] ?? null;
    extra_vertex = vertex_ids[1] ?? null;
  }

  // Layer panel (plan-skin-over-skull-study.md): the page's optional `#layer_panel`, a
  // list floating over the canvas under the toolbar. Its header "layers" folds the list
  // away and opens it again. One row per layer, in ALL_LAYERS order: the eye switch on the
  // left (on = the layer is shown and can be edited; off = hidden; the active layer's eye off =
  // hidden and nothing can be edited), the layer name on the right (a tap makes the layer
  // the active one, which new lines go on; the active row is highlighted). A tap that changes what is
  // shown drops the selection and the armed tool, since the selected item may just have become
  // unpickable or invisible, and goes through request_render, which rebuilds the meshes in
  // the colours of the new active layer.
  // The panel is a sibling of the canvas, not inside it, and the canvas listens on itself
  // (gestures.ts), so a press on the panel never reaches it: no stroke, no camera move.
  const layer_panel = document.getElementById("layer_panel");
  const layer_panel_name_buttons = new Map<Layer, HTMLButtonElement>();
  const layer_panel_eye_buttons = new Map<Layer, HTMLButtonElement>();
  function refresh_layer_panel(): void {
    for (const [layer, button] of layer_panel_name_buttons) button.classList.toggle("active", layer === active_layer);
    for (const [layer, button] of layer_panel_eye_buttons) {
      const eye_is_drawn_on = layer === active_layer ? !active_layer_is_hidden : layers_with_eye_on.has(layer);
      button.classList.toggle("armed", eye_is_drawn_on);
    }
  }
  function drop_selection_after_layer_change(): void {
    edit_state = null;
    extra_selection = [];
    selected_vertex = null;
    extra_vertex = null;
    selected_patch = null;
    extra_patch = null;
    set_armed_tool(null);
    refresh_layer_panel();
    request_render();
  }
  function switch_active_layer(new_active_layer: Layer): void {
    active_layer = new_active_layer;
    active_layer_is_hidden = false;
    active_layer_waits_for_document = false; // chosen before the document loaded: kept
    set_layers_from_active_layer_and_eyes();
    schedule_page_view_settings_save();
    drop_selection_after_layer_change();
  }
  function toggle_layer_eye(layer: Layer): void {
    const is_shown = !hidden_layers.has(layer);
    // Kept in the eye set too, so the layer stays hidden when another one is made active.
    if (layer === active_layer) active_layer_is_hidden = is_shown;
    if (is_shown) {
      layers_with_eye_on.delete(layer);
    } else {
      layers_with_eye_on.add(layer);
    }
    set_layers_from_active_layer_and_eyes();
    schedule_page_view_settings_save();
    drop_selection_after_layer_change();
  }
  if (layer_panel !== null) {
    const layer_panel_header = document.createElement("button");
    layer_panel_header.className = "layer_panel_header";
    layer_panel_header.textContent = "layers";
    layer_panel_header.title = "fold or open the layer list";
    layer_panel_header.addEventListener("click", () => {
      layer_panel_is_folded = !layer_panel_is_folded;
      layer_panel.classList.toggle("folded", layer_panel_is_folded);
      schedule_page_view_settings_save();
    });
    layer_panel.classList.toggle("folded", layer_panel_is_folded);
    layer_panel.appendChild(layer_panel_header);
    for (const layer of ALL_LAYERS) {
      const row = document.createElement("div");
      row.className = "layer_panel_row";
      const eye_button = document.createElement("button");
      eye_button.className = "layer_panel_eye";
      eye_button.textContent = "\u{1F441}";
      eye_button.title = `show or hide the ${layer} layer (a shown layer can be edited; with the active layer hidden, nothing can)`;
      eye_button.addEventListener("click", () => toggle_layer_eye(layer));
      const name_button = document.createElement("button");
      name_button.className = "layer_panel_name";
      name_button.textContent = layer;
      name_button.title = `draw new lines on the ${layer} layer`;
      // A tap on the active layer's own name shows it again if it is hidden; else it changes
      // nothing and keeps the selection.
      name_button.addEventListener("click", () => {
        if (layer === active_layer && !active_layer_is_hidden) return;
        switch_active_layer(layer);
      });
      row.append(eye_button, name_button);
      layer_panel.appendChild(row);
      layer_panel_eye_buttons.set(layer, eye_button);
      layer_panel_name_buttons.set(layer, name_button);
    }
    refresh_layer_panel();
    // Under the toolbar, whose height changes as its rows wrap and its buttons show and hide.
    const toolbar = document.getElementById("toolbar");
    if (toolbar !== null) {
      const place_layer_panel_under_toolbar = () => {
        const toolbar_bottom = toolbar.getBoundingClientRect().bottom;
        layer_panel.style.top = `${toolbar_bottom + 8}px`;
      };
      new ResizeObserver(place_layer_panel_under_toolbar).observe(toolbar);
      window.addEventListener("resize", place_layer_panel_under_toolbar);
    }
  }

  // Docs panel: lists server documents to switch between, plus "new…" (prompt
  // for a name; unknown names start empty) and "rename…" for the current one.
  // Autosave keeps targeting whichever document is current. A page tied to one
  // document (setup.can_switch_documents = false) only sees that document's name.
  const DOCUMENT_NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/; // mirrors is_safe_document_name in vite.config.ts

  function prompt_document_name(message: string, initial: string): string | null {
    const name = window.prompt(message, initial);
    if (name === null) return null;
    if (!DOCUMENT_NAME_PATTERN.test(name)) {
      window.alert("Bad name — letters, digits, - and _ only.");
      return null;
    }
    return name;
  }
  // On the draw page a command palette entry only (Khoa, 2026-12-15: he never switches the
  // document on a page); other pages have the button.
  const docs_button = document.getElementById("docs_button") as HTMLButtonElement | null;
  const docs_panel = document.getElementById("docs_panel") as HTMLDivElement;

  async function switch_to_document_and_rerender(name: string): Promise<void> {
    docs_panel.classList.remove("open");
    if (persistence.is_in_conflict) { // leaving would drop this tab's unsaved edits
      window.alert("This document changed elsewhere. Choose 'load newer' or 'fork' first.");
      return;
    }
    edit_state = null;
    extra_selection = [];
    selected_vertex = null;
    extra_vertex = null;
    selected_patch = null;
    extra_patch = null;
    set_armed_tool(null);
    clear_history(history); // history is per-document (Q5)
    // Same as at startup: no input while the new file is on its way. An edit made then went
    // into the cleared drawing with an undo entry holding that empty drawing, so an undo
    // after the fetch brought it back and the autosave wrote it over the new file
    // (reproduced 2026-12-09, tmp/edit_during_document_switch_check.mjs). The gate also
    // keeps a second switch from starting while this one runs.
    document_is_loading = true;
    try {
      await switch_document(persistence, tablet_document, camera, name);
      forget_posed_copies(); // no history entry of either drawing need say that it changed
      // The switched-to document is where undo stops.
      clear_history(history);
    } finally {
      // A switch that fails (the file could not be fetched or applied) still gives the page
      // back: it shows the cleared drawing with autosave OFF (switch_document says so), so
      // edits from then on are never written; the docs panel can switch again.
      document_is_loading = false;
    }
    request_render();
  }

  async function open_docs_panel(): Promise<void> {
    docs_panel.replaceChildren();
    if (!setup.can_switch_documents) {
      const current_button = document.createElement("button");
      current_button.textContent = persistence.current_document_name;
      current_button.classList.add("current");
      current_button.disabled = true;
      docs_panel.appendChild(current_button);
      docs_panel.classList.add("open");
      return;
    }
    const entries = await list_documents_from_server();
    if (entries === null) {
      const note = document.createElement("button");
      note.textContent = "server unreachable";
      note.disabled = true;
      docs_panel.appendChild(note);
    } else {
      const names = entries.map((entry) => entry.name);
      if (!names.includes(persistence.current_document_name)) names.push(persistence.current_document_name);
      for (const name of names.sort()) {
        const entry_button = document.createElement("button");
        entry_button.textContent = name;
        entry_button.classList.toggle("current", name === persistence.current_document_name);
        entry_button.addEventListener("click", () => void switch_to_document_and_rerender(name));
        docs_panel.appendChild(entry_button);
      }
      const new_button = document.createElement("button");
      new_button.textContent = "new…";
      new_button.addEventListener("click", () => {
        const name = prompt_document_name("Document name (letters, digits, - and _):", "");
        if (name !== null) void switch_to_document_and_rerender(name);
      });
      docs_panel.appendChild(new_button);
      const rename_button = document.createElement("button");
      rename_button.textContent = "rename…";
      rename_button.addEventListener("click", () => {
        const name = prompt_document_name("New document name:", persistence.current_document_name);
        if (name === null) return;
        void rename_document(persistence, tablet_document, camera, name).then((renamed) => {
          if (renamed) docs_panel.classList.remove("open");
        });
      });
      docs_panel.appendChild(rename_button);
    }
    docs_panel.classList.add("open");
  }

  // Back to the menu: flush the pending autosave first, or a stroke drawn in the last
  // ~2 s is lost with the tab.
  document.getElementById("pages_button")!.addEventListener("click", () => {
    void flush_autosave(persistence, tablet_document, camera).then(() => {
      window.location.href = "/";
    });
  });
  // Tab closed / reloaded / navigated by other means: same flush, keepalive so the
  // request outlives the page.
  window.addEventListener("pagehide", () => {
    remember_camera(persistence, camera);
    flush_view_state_write();
    if (page_view_settings_writer !== null) flush_page_view_settings_write(page_view_settings_writer, /* keepalive */ true);
    void flush_autosave(persistence, tablet_document, camera, true);
  });
  // The exit flush is not guaranteed to arrive (a keepalive body is limited to 64 KB),
  // so leaving with unsaved edits asks first.
  window.addEventListener("beforeunload", (event) => {
    if (has_unsaved_edits(persistence)) event.preventDefault();
  });

  // Changes made elsewhere (another tab or page, a script, the agent): the file on the
  // server is no longer the revision this tab is based on. A tab without unsaved edits
  // takes the file over; a tab with unsaved edits stops saving and shows the conflict
  // bar, whose two buttons are the only ways out.
  const change_style = document.createElement("style");
  // The save status is as wide as "unsaved…", its longest everyday text, so that the toolbar's
  // buttons stay where they are while it changes. The alarms ("SAVE FAILED") may be wider.
  change_style.textContent = `
    #save_status { min-width: 60px; }
    #save_status.conflict { color: #e05a5a; font-weight: bold; }
    #conflict_bar, #change_notice, #view_link_bar {
      position: fixed; top: 64px; left: 50%; transform: translateX(-50%); z-index: 30;
      display: none; gap: 10px; align-items: center; padding: 8px 12px; border-radius: 8px;
      font: 14px sans-serif; color: #fff;
    }
    #conflict_bar { background: #7a2a2a; }
    #change_notice { background: #33485e; }
    #view_link_bar { display: flex; background: #7a2a2a; }
    #view_link_bar input { font: inherit; width: min(420px, 50vw); }
    #conflict_bar button { font: inherit; padding: 6px 12px; }
    #come_off_notice { flex-basis: 100%; text-align: center; pointer-events: none; }
    #come_off_notice span { display: inline-block; padding: 8px 12px; border-radius: 8px; font: 14px sans-serif; color: #fff; background: #33485e; }`;
  document.head.appendChild(change_style);
  const conflict_bar = document.createElement("div");
  conflict_bar.id = "conflict_bar";
  const conflict_text = document.createElement("span");
  conflict_text.textContent = "This document changed elsewhere. Your edits are not saved.";
  const load_newer_button = document.createElement("button");
  load_newer_button.textContent = "load newer";
  const fork_button = document.createElement("button");
  fork_button.textContent = "fork";
  conflict_bar.append(conflict_text, load_newer_button, fork_button);
  const change_notice = document.createElement("div");
  change_notice.id = "change_notice";
  document.body.append(conflict_bar, change_notice);
  persistence.conflict_bar_element = conflict_bar;

  // Which parts come off in the poses (parts_that_come_off), for as long as a loop moves her or a pose is
  // shown. In the toolbar, as its last row, so that it covers no button and the layer panel goes under it.
  const COME_OFF_NOTICE_PART_COUNT = 3; // the others are only counted
  const come_off_notice = document.createElement("div");
  come_off_notice.id = "come_off_notice";
  come_off_notice.hidden = true;
  const come_off_text = document.createElement("span");
  come_off_notice.append(come_off_text);
  document.getElementById("toolbar")?.append(come_off_notice);
  function refresh_come_off_notice(): void {
    const she_is_posed = shown_body_pose !== null || animations_need_posed_copy(animations_that_are_on(tablet_document.animations));
    if (she_is_posed && parts_that_come_off === null) parts_that_come_off = parts_that_come_off_in_poses(tablet_document);
    if (!she_is_posed || parts_that_come_off === null || parts_that_come_off.length === 0) {
      come_off_notice.hidden = true;
      return;
    }
    come_off_notice.hidden = false;
    let text = `Comes off when she moves: ${parts_that_come_off.slice(0, COME_OFF_NOTICE_PART_COUNT).join(", ")}`;
    const further_count = parts_that_come_off.length - COME_OFF_NOTICE_PART_COUNT;
    if (further_count > 0) text += `, and ${further_count} more`;
    if (come_off_text.textContent !== text) come_off_text.textContent = text;
  }

  let change_notice_timer: number | null = null;
  function show_change_notice(text: string): void {
    change_notice.textContent = text;
    change_notice.style.display = "flex";
    if (change_notice_timer !== null) window.clearTimeout(change_notice_timer);
    change_notice_timer = window.setTimeout(() => {
      change_notice.style.display = "none";
    }, 4000);
  }

  // The document becomes the fetched file, as one history step, so undo returns to
  // what this tab had. Returns false when the file is unreadable.
  function replace_document_with_fetched(fetched: FetchedDocument): boolean {
    begin_history_step(history, tablet_document);
    if (!apply_fetched_document(persistence, tablet_document, camera, fetched)) {
      history.pending = null;
      return false;
    }
    // Not an edit of this page: what was saved elsewhere is taken as it is, never named here.
    end_history_step(history, tablet_document, "changed elsewhere");
    // Before the render request: the new entry is what the server has, not an edit to save.
    persistence.history_snapshot = current_history_snapshot();
    persistence.last_saved_history_snapshot = persistence.history_snapshot;
    clear_selection_after_history_jump();
    return true;
  }

  // Not while a pen or finger is down: the document must not change under a gesture.
  let pointer_is_down = false;
  window.addEventListener("pointerdown", () => { pointer_is_down = true; }, true);
  for (const type of ["pointerup", "pointercancel"] as const) {
    window.addEventListener(type, () => { pointer_is_down = false; }, true);
  }

  let pull_is_running = false;
  async function pull_document_changes_if_any(): Promise<void> {
    if (pull_is_running) return;
    pull_is_running = true;
    const fetched = await fetch_document_if_changed_elsewhere(persistence);
    pull_is_running = false;
    if (fetched === null || pointer_is_down) return; // pointer down: the next poll takes it
    if (extrude_wait !== null) return; // its history step is open: the next poll after it takes it
    if (replace_document_with_fetched(fetched)) show_change_notice("changed elsewhere, reloaded");
  }
  // Hidden tabs do not poll; they catch up the moment they are shown again.
  window.setInterval(() => {
    if (document.visibilityState === "visible") void pull_document_changes_if_any();
  }, 2000);
  document.addEventListener("visibilitychange", () => {
    stop_judging_loops(); // no display frame comes while hidden: nothing was dropped in that time
    if (document.visibilityState === "visible") {
      void pull_document_changes_if_any();
    } else {
      remember_camera(persistence, camera);
      flush_view_state_write();
      if (page_view_settings_writer !== null) flush_page_view_settings_write(page_view_settings_writer, /* keepalive */ true);
    }
  });

  async function load_newer_document(): Promise<boolean> {
    const fetched = await fetch_current_document(persistence);
    if (fetched === null || !replace_document_with_fetched(fetched)) {
      window.alert(`The newer '${persistence.current_document_name}' could not be loaded. Nothing changed in this tab.`);
      return false;
    }
    return true;
  }
  load_newer_button.addEventListener("click", () => void load_newer_document());
  // Fork: this tab's version goes to its own file first, then the tab takes the newer one.
  fork_button.addEventListener("click", () => {
    void fork_document_to_conflict_copy(persistence, tablet_document, camera).then(async (conflict_copy_name) => {
      if (conflict_copy_name === null) {
        window.alert("The fork could not be saved. Nothing changed in this tab.");
        return;
      }
      if (await load_newer_document()) show_change_notice(`your version is saved as ${conflict_copy_name}`);
    });
  });

  function toggle_docs_panel(): void {
    if (docs_panel.classList.contains("open")) {
      docs_panel.classList.remove("open");
    } else {
      void open_docs_panel();
    }
  }
  docs_button?.addEventListener("click", toggle_docs_panel);

  refresh_picture_view_buttons(); // sizes the canvas too
  // Asked for beside the document; null when the page has no saved view.
  let saved_view_state_entry_request: Promise<ViewStateEntry | null> = Promise.resolve(null);
  if (setup.view_state !== undefined) saved_view_state_entry_request = fetch_view_state_entry(setup.view_state.page_name, setup.view_state.user_name);
  const missing_document_is_expected = setup.missing_document_is_expected === true;
  void load_current_document_on_startup(persistence, tablet_document, camera, missing_document_is_expected).then(async () => {
    // The loaded document is where undo stops: nothing from before the load can be undone
    // back into the tab (the input gate at the top of start_sketchpad keeps edits out anyway).
    clear_history(history);
    document_is_loading = false;
    if (active_layer_waits_for_document) {
      active_layer = first_layer_with_strokes(tablet_document);
      active_layer_waits_for_document = false;
      set_layers_from_active_layer_and_eyes();
      refresh_layer_panel();
    }
    request_render();
    // The loaded document has no history step yet, so request_render reported nothing.
    setup.on_document_edited?.(tablet_document);
    const saved_view_state_entry = await saved_view_state_entry_request;
    apply_opening_view(saved_view_state_entry);
  }).finally(() => {
    // A load that threw (not one that failed: that resolves with autosave OFF) still gives
    // the page back; `ready` stays false, so nothing typed from then on is saved.
    document_is_loading = false;
  });
  start_difference_shading_load_of_page_mesh();
  void setup.load_reference_mesh().then((mesh) => {
    settle_difference_shading_load_of_page_mesh();
    reference_mesh = mesh;
    request_render();
  });
  load_body_mesh_with_imported_meshes_of_document();
  for (const layer of ALL_LAYERS) {
    const load_body_mesh_part = setup.load_layer_body_mesh_parts?.[layer];
    if (load_body_mesh_part === undefined) continue;
    void load_body_mesh_part().then((mesh) => {
      if (mesh !== null) layer_body_mesh_parts.set(layer, mesh);
      request_render();
    });
  }
  // First draft of the skin drawing (plan-skin-from-skull-wrap.md): copy the skull layer
  // onto the skin layer, then move each copied vertex outward onto the reference mesh,
  // which on the z-anatomy-man-skin-draw page is the skin. Endpoints only: move_vertex rotates the
  // handles with the chord, so every copy keeps its d0/d3/chord plane. Pinned copies are
  // left to update_pinned_vertex_positions. One history step. Returns one row per moved
  // vertex, for checking the result.
  function wrap_skull_onto_skin(): WrapRow[] {
    if (reference_mesh === null) throw new Error("wrap: the skin mesh is not loaded yet");
    if (tablet_document.strokes.some((stroke) => stroke.layer === "skin")) throw new Error("wrap: the skin layer is not empty");
    const WRAP_MAX_PUSH_MM = 25;
    const mesh = reference_mesh;
    let head_center = v3(0, 0, 0);
    for (const position of mesh.triangle_positions) head_center = v3_add(head_center, position);
    head_center = v3_scale(head_center, 1 / mesh.triangle_positions.length);
    begin_history_step(history, tablet_document);
    const copied_vertex = copy_layer_strokes(tablet_document, "skull", "skin");
    const rows: WrapRow[] = [];
    for (const vertex_id of copied_vertex.values()) {
      if (vertex_is_pinned(tablet_document, vertex_id)) continue;
      const position = vertex_position(tablet_document, vertex_id);
      let outward = v3_sub(position, head_center);
      // Midline copies stay in the sagittal plane: the ray has no sideways part.
      if (vertex_is_on_midline(tablet_document, vertex_id)) outward = v3(0, outward.y, outward.z);
      const projection = project_vertex_onto_mesh(mesh, position, v3_normalize(outward), WRAP_MAX_PUSH_MM * WORLD_PER_MM);
      move_vertex(tablet_document, vertex_id, projection.position);
      rows.push({ vertex: vertex_id, method: projection.method, push_mm: v3_length(v3_sub(projection.position, position)) / WORLD_PER_MM });
    }
    end_edit_step("wrap");
    request_render();
    return rows;
  }
  // Only where the reference mesh is the skin (the z-anatomy-man-skin-draw page).
  if (setup.active_layer === "skin") {
    (window as unknown as { debug_wrap_skull_onto_skin: unknown }).debug_wrap_skull_onto_skin = wrap_skull_onto_skin;
  }
  // Debug hook: inspect the document from the browser console / automated tests.
  (window as unknown as { tablet_document: unknown }).tablet_document = tablet_document;
  (window as unknown as { debug_camera: unknown }).debug_camera = camera;
  (window as unknown as { debug_persistence: unknown }).debug_persistence = persistence;
  // A test may have changed `window.tablet_document` without a render request, so the
  // hook checks the patch grids again when no request came since the last frame. After a
  // request it leaves them to the request: a full one has already dealt with them, a
  // camera or hover one keeps them (a profiling script timing those frames).
  (window as unknown as { debug_render_now: unknown }).debug_render_now = () => {
    if (!frame_requested) begin_patch_geometry_check_pass(patch_geometry_cache, tablet_document);
    // As the animation frame callback does: a script calling request + this hook in a loop
    // never yields to the animation frame, and a stuck flag would make every later camera
    // request look like a full one. The pending animation frame still renders, harmlessly.
    frame_requested = false;
    render_now();
  };
  // What the frame draws within `radius_pixels` of `screen` (CSS pixels on the canvas, as
  // debug_set_hover_screen), nearest the camera first (what_is_drawn.ts). It draws one full
  // frame with the tags kept, so the answer is this frame's own: the layer toggles, hidden
  // strokes, the picture view's rules, the hot and selected looks.
  function debug_what_is_drawn_at(screen: V2, radius_pixels: number = 4): DrawnThing[] {
    const tags: DrawnThingTag[] = [];
    drawn_thing_tags = tags;
    open_border_piece_tag = null;
    next_frame_is_camera_only = false;
    try {
      render_now();
    } finally {
      drawn_thing_tags = null;
      open_border_piece_tag = null;
    }
    const view = {
      view_projection: camera_view_projection(camera, canvas.width / canvas.height),
      camera_forward: camera_basis(camera).forward,
      viewport_width: canvas.clientWidth,
      viewport_height: canvas.clientHeight,
    };
    // As render.ts has_eyeball_line_pass: a stencil buffer and some skin.
    const has_eyeball_line_pass = renderer.has_stencil && tags.some((tag) => tag.is_skin);
    // The tags' ids are of the document that was drawn.
    if (shown_body_pose !== null) drawn_document = posed_copy_of_pose(shown_body_pose);
    try {
      return drawn_things_at(tags, screen, radius_pixels, view, has_eyeball_line_pass, drawn_thing_names_of);
    } finally {
      drawn_document = tablet_document;
    }
  }
  // The bone and layer of a drawn thing's document item. A stroke between two bones, or a
  // patch whose strokes are on more than one bone, names them all, joined by "/".
  function drawn_thing_names_of(tag: DrawnThingTag): DrawnThingNames {
    if (tag.kind === "stroke" || tag.kind === "border_piece") {
      const stroke = stroke_by_id(drawn_document, tag.id);
      const bone = stroke_bone_names(stroke);
      return { bone, layer: stroke.layer };
    }
    if (tag.kind === "patch_contour" || tag.kind === "patch_fill") {
      const patch = drawn_document.patches.find((candidate) => candidate.id === tag.id);
      if (patch === undefined) return { bone: "", layer: "" };
      const bones = new Set<string>();
      for (const stroke_id of patch.strokes) bones.add(stroke_bone_names(stroke_by_id(drawn_document, stroke_id)));
      const bone = [...bones].join("/");
      return { bone, layer: patch_layer(patch, drawn_document) };
    }
    const sphere = drawn_document.spheres.find((candidate) => candidate.id === tag.id);
    if (sphere === undefined) return { bone: "", layer: "" };
    let bone = vertex_by_id(drawn_document, sphere.center_vertex).bone_id;
    // A socket bowl is fixed to the eyeball bone's parent (sphere.ts socket_bowl_drawn_grids).
    if (tag.kind === "socket_bowl_fill") bone = bone_by_id(drawn_document, bone).parent_id;
    return { bone, layer: sphere.layer };
  }
  function stroke_bone_names(stroke: Stroke): string {
    const bone = stroke_handle_bone_id(stroke, drawn_document);
    if (bone !== null) return bone;
    const p0_bone = vertex_by_id(drawn_document, stroke.p0_vertex).bone_id;
    const p3_bone = vertex_by_id(drawn_document, stroke.p3_vertex).bone_id;
    return `${p0_bone}/${p3_bone}`;
  }
  // Profiling (2026-11-22): the frame timings above, and a hash of what the last frame
  // put in the stroke, surface and reference vertex sinks (the filled prefix, bit for
  // bit), so a script can check that a speed-up leaves the picture unchanged.
  // The reference's hash is of its static GPU vertices (unshaded since the shading moved to
  // the shader), so it no longer changes with the camera.
  const float_array_hash = (data: Float32Array): string => {
    const words = new Uint32Array(data.buffer, data.byteOffset, data.length);
    let hash = 0x811c9dc5;
    for (let i = 0; i < words.length; i++) hash = Math.imul(hash ^ words[i], 0x01000193) >>> 0;
    return `${data.length}:${hash.toString(16)}`;
  };
  const vertex_sink_hash = (sink: VertexSink): string => float_array_hash(sink.data.subarray(0, sink.length));
  Object.assign(window, {
    debug_frame_timings: () => frame_timings,
    debug_reset_frame_timings: () => {
      frame_timings = { frame_count: 0, full_request_count: 0, camera_request_count: 0, hover_request_count: 0, milliseconds_by_part: {} };
    },
    debug_set_hover_screen: (screen: V2 | null) => {
      hover_screen = screen;
    },
    debug_frame_vertex_hash: () => ({
      strokes: vertex_sink_hash(stroke_sink),
      surfaces: vertex_sink_hash(surface_sink),
      reference: float_array_hash(uploaded_reference_vertices),
      overlay_lines: float_array_hash(uploaded_overlay_line_vertices),
      overlay_triangles: float_array_hash(uploaded_overlay_triangle_vertices),
    }),
    // The triangle count of each reference mesh on the GPU now, in draw order (visible_reference_meshes).
    debug_uploaded_reference_mesh_triangle_counts: () => uploaded_reference_meshes.map((mesh) => mesh.triangle_colors.length),
    // The same for the document's imported meshes (visible_imported_meshes).
    debug_uploaded_imported_mesh_triangle_counts: () => {
      const meshes = [...uploaded_imported_meshes];
      if (uploaded_posed_arm_bones !== null) meshes.push(uploaded_posed_arm_bones);
      return meshes.map((mesh) => mesh.triangle_colors.length);
    },
    // The item under the pen as the last frame resolved it (null on a camera-only frame).
    debug_hot_item: () => hot_item,
    // The cut handle lit in the last frame, and the handles shown now with where each is on screen.
    debug_hot_cut: () => hot_cut,
    debug_cut_handles: () => {
      const project = camera_screen_projector(camera, canvas.clientWidth, canvas.clientHeight);
      return cut_handles_shown().map((handle) => ({ cut: handle.cut, position: handle.position, screen: project(handle.position) }));
    },
    debug_cross_section_cuts: () => ({ ...cross_section_cuts }),
    // The next surface mesh goes up whole (so a check can compare a frame drawn from the
    // buffer kept slice by slice with one drawn from a whole upload).
    debug_forget_uploaded_surface_slices: () => {
      uploaded_surface_slices = null;
    },
    debug_what_is_drawn_at,
    // The last frame's card ribbon work (card_stroke_ribbons.ts CardRibbonFrameStats).
    debug_card_ribbon_stats: () => ({ ...card_stroke_ribbons.frame_stats }),
    // Whether border line sides go to the card (render.ts CARD_RIBBON_FRAGMENT_SHADER cuts
    // them) or are drawn in JS: for timing both in one build, and comparing their pictures.
    debug_set_border_pieces_on_card: (is_on: boolean) => {
      border_pieces_on_card = is_on;
    },
    // The last frame's patch contour sides taken as kept and drawn anew, and a way to drop
    // what is kept (so a check can compare a frame drawn from it with one drawn fresh).
    debug_kept_contour_ribbon_stats: () => ({ ...kept_contour_ribbon_stats }),
    debug_forget_kept_contour_ribbons: () => {
      main_view.kept_contour_ribbons = new WeakMap();
      reference_angle_view.kept_contour_ribbons = new WeakMap();
      main_view.kept_border_pieces_camera = null;
      reference_angle_view.kept_border_pieces_camera = null;
    },
    // The lock buttons find a vertex's patches by resolving every patch's fill, as before
    // step 7g (to compare by hand; tmp/check_corner_patches_7g.ts compares the two walks).
    debug_set_lock_buttons_use_resolved_fills: (use_resolved_fills: boolean) => {
      debug_lock_buttons_use_resolved_fills = use_resolved_fills;
    },
    // What a tap at `screen` (canvas pixels) would pick now, as the hovering pen asks it: with
    // the kept grid projections, or projecting every grid as before step 7g (that path
    // neither reads nor fills what is kept). A check compares the two.
    debug_pick_tap_target: (screen: V2) => pick_tap_target(screen),
    debug_pick_tap_target_projecting_every_grid: (screen: V2) => {
      debug_pick_projects_every_grid = true;
      try {
        return pick_tap_target(screen);
      } finally {
        debug_pick_projects_every_grid = false;
      }
    },
    debug_kept_projected_grid_stats: () => ({ ...kept_projected_grid_stats }),
    debug_forget_kept_projected_grids: () => {
      kept_projected_grids = new WeakMap();
    },
    // Draws the last frame again without its lines (render.ts set_lines_hidden), left on the
    // canvas until the next frame: where a picture differs from it, a line is drawn.
    debug_draw_without_lines: () => {
      if (last_frame_drawn === null) return;
      const { view_projection, cross_section, eye } = last_frame_drawn;
      set_lines_hidden(renderer, true);
      render_frame(renderer, view_projection, cross_section, () => {
        draw_reference_model_translucent(renderer, view_projection, eye, cross_section);
      });
      set_lines_hidden(renderer, false);
    },
  });
  (window as unknown as { debug_selection_text: unknown }).debug_selection_text = selection_readout_text;
  // Selects the lines with these ids (the first is the primary), as taps would; no patch, no
  // vertex. For browser checks that press a button on a selection (plan-five-sided-patch-surface.md).
  (window as unknown as { debug_select_strokes: unknown }).debug_select_strokes = (stroke_ids: StrokeId[]) => {
    selected_patch = null;
    extra_patch = null;
    selected_vertex = null;
    extra_vertex = null;
    edit_state = stroke_ids.length === 0 ? null : begin_edit_state(stroke_ids[0]);
    extra_selection = stroke_ids.slice(1);
    request_render();
  };
  // The bone panel's rows as text ("" = hidden), as refresh_bone_name_panel shows them.
  (window as unknown as { debug_bone_name_panel_text: unknown }).debug_bone_name_panel_text = bone_name_panel_text;
  // A link to this page that opens on the view it shows now (src/view_link.ts).
  (window as unknown as { debug_view_link: unknown }).debug_view_link = current_view_link;
  // The user whose saved view this tab reads and writes (setup.view_state); null when the
  // page has no saved view.
  let view_state_user_name_in_use: string | null = null;
  if (setup.view_state !== undefined) view_state_user_name_in_use = setup.view_state.user_name;
  (window as unknown as { debug_view_state_user: unknown }).debug_view_state_user = view_state_user_name_in_use;
  (window as unknown as { debug_pull_document_changes_if_any: unknown }).debug_pull_document_changes_if_any = pull_document_changes_if_any;
  // Drive the editor from the browser console or a scripted tab without clicking
  // (2026-11-07): select a stroke and a handle, read the selection, nudge it the
  // way the keyboard does. `edit_state` is reassigned, so it is read through a
  // function, not stored.
  Object.assign(window, {
    debug_edit_state: () => edit_state,
    // The document itself (live, not a copy): read vertex positions and pins in a browser check.
    debug_document: () => tablet_document,
    // The selected lines, the primary first.
    debug_selected_stroke_ids: selected_strokes,
    debug_select_stroke: (stroke_id: StrokeId, handle: "p1" | "p2" | null = null) => {
      edit_state = begin_edit_state(stroke_id);
      edit_state.selected_handle = handle;
      extra_selection = [];
      selected_vertex = null;
      extra_vertex = null;
      // Selected on its stored side, so debug_nudge_selected_handle moves it the stored way.
      selection_is_on_mirrored_side = false;
      request_render();
    },
    // Selects one or two vertices (tap, ctrl-tap), keeping the selected lines, for the buttons
    // that take a vertex (detach end, merge).
    debug_select_vertices: (vertex: VertexId | null, other_vertex: VertexId | null = null) => {
      selected_vertex = vertex;
      extra_vertex = other_vertex;
      request_render();
    },
    debug_nudge_selected_handle: nudge_selected_handle,
    debug_request_render: request_render,
    debug_request_camera_render: request_camera_render,
    // The loop in a hidden tab (no display frames there): apply the frame for a time in
    // performance.now() milliseconds, and read the playback state.
    debug_apply_animation_frame_at_time: apply_animation_frame_at_time,
    debug_animation_playback: () => animation_playback,
    debug_posed_copy_keys: () => [...posed_copies.keys()],
    // turned_copy.ts instead of posed_copy.ts, from the next pose on. `keep_rest`: only the poses are made again.
    debug_set_poses_turn_finished_surfaces: (is_on: boolean, keep_rest: boolean = false) => {
      poses_turn_finished_surfaces = is_on;
      if (keep_rest) posed_copies.clear();
      else forget_posed_copies();
    },
    // Null: as the page decides (simple_view_is_due).
    debug_set_simple_view: (is_on: boolean | null) => {
      simple_view_asked_for = is_on;
      request_render();
    },
    debug_last_turned_point_count: () => last_turned_point_count,
    debug_posed_copies: () => posed_copies,
    debug_show_pose: (pose_values: AnimationPoseValues) => {
      set_pose_values(pose_values, body_pose_of_values(pose_values));
      request_pose_render();
    },
  });
  // Read by the page-reload script of the build (vite.config.ts reload_on_rebuild_plugin).
  (window as unknown as { tablet_has_unsaved_edits: unknown }).tablet_has_unsaved_edits = () => has_unsaved_edits(persistence);
  console.log("autodraw tablet: Sketchpad rework — line tool + vertex-connected single-cubic strokes");
  // A full frame, not a camera-only one: a camera-only frame keeps the fills, and the
  // comparison's fills are among them.
  return () => {
    next_frame_is_camera_only = false;
    reference_angle_is_stale = true;
    request_frame();
  };
}
