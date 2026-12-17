// The model pane of fit-body-to-figure-drawing (plan-body-landmarks.md Q8 = A, Q11, Q13 = A):
// the man's side of each body landmark, the 18 named points of the template document, drawn
// on the man's unwarped bones in the model's own frame (not on the drawing), so a point can
// be moved on the model as the marks are moved on the drawing. One turnable view, as the
// head pages' model pane (turnable_model_pane.ts): the bones solid, a point a bone is in front
// of drawn as a faint ring only, the names on top.
// A tap on a point selects it. A drag that starts on the selected point moves it in the
// screen plane, through its own depth (model_point_drag.ts); every other drag turns the model,
// a right drag pans, the wheel zooms. "Front" and "Side" put the camera back to the two
// straight views: front, a drag moves the point's x and y; side (from the figure's left, the
// face to the left of the picture, as the drawing's side view), its z and y. A midline point
// keeps x = 0; a paired point stays at x >= 0 (its mirror at -x is drawn darker, not
// pickable).
// The man's skin is drawn over the bones, see-through (the page's "skin" slider). While the page
// has skin spots to show (the man's half of the skin marks), they are numbered blue dots on it.
// A tap on a dot selects its mark; the fit picks the place, so a dot cannot be dragged.
// The marks the page's owner added are purple dots (paler = the mirrored side), shown with or
// without the skin. A tap selects one, a drag moves it as it moves a green point; its place is
// in the page's marks file, not in the template document. While the page is adding a mark, a tap
// gives the page the place it meets on the man (man_tap.ts), and no point is grabbed.
// A drag of a green point saves it when it ends, through POST /api/document-named-vertex
// (vite.config.ts), which changes only that one vertex's position in documents/<template>.json.
import { BODY_LANDMARK_NAMES, BodyLandmarkName } from "../../src/body_landmarks";
import { mesh_vertices_of, screen_pixel_of_world } from "../../src/bone_mesh_vertices";
import { OrbitCamera, angle_between_views, camera_distance_for_world_units_per_pixel, camera_drawn_view_projection, camera_eye, camera_orthographic_pen_ray, camera_snap_to_axis_view, default_camera, starting_camera_snap_state } from "../../src/camera";
import { TabletDocument, Vertex, empty_document, mirrored_across_midline, vertex_world_position } from "../../src/document";
import { load_body_skeleton_obj_world, load_skull_mandible_teeth_mesh } from "../../src/drawing_page_meshes";
import { attach_orbit_controls } from "../../src/explainer/orbit_controls";
import { FigureSkinMarkName, body_landmark_is_on_midline } from "../../src/figure_drawing_frame";
import { Marker, marker_triangles_of, translucent_vertices_of } from "../../src/head_meshes";
import { Mat4, V2, V3, v3 } from "../../src/math";
import { apply_document_state } from "../../src/persistence";
import { REFERENCE_AMBIENT, append_reference_mesh } from "../../src/reference";
import { TranslucentMesh, create_translucent_mesh, draw_mesh_solid, draw_mesh_translucent, set_translucent_mesh } from "../../src/render";
import { triangles_hide_points } from "../../src/triangles_hide_points";
import { TapReach, attach_tap_listener, candidate_under_tap, draw_point_name, size_canvas_to_pane } from "../../src/turnable_model_pane";
import { Rgb, create_vertex_sink, reset_vertex_sink } from "../../src/vertex_sink";
import { ManPart, ManSurface, TappedManPoint, man_part_of_bone, tapped_man_point } from "./man_tap";
import { ModelPointDrag, dragged_model_point_position } from "./model_point_drag";

// `label` is the number the same mark has on the drawing.
export type LabelledSkinSpot = { mark_name: FigureSkinMarkName; label: string; world_position: V3; is_selected: boolean };

// The man's half of a mark the owner added.
export type AddedPoint = { mark_name: string; world_position: V3; is_on_midline: boolean; is_selected: boolean };

export type ModelPointsPaneOptions = {
  page_name: string;
  template_document_name: string;
  selected_point_name: () => BodyLandmarkName | null;
  man_skin: () => ManSurface | null; // null = not loaded; the same object as long as the skin is the same
  skin_spots: () => LabelledSkinSpot[];
  skin_opacity: () => number; // 0 = the skin is not drawn, its spots still are
  added_points: () => AddedPoint[];
  is_adding_mark: () => boolean;
  // A tap while adding; null = it met nothing. is_nearer_to_front_view: the model is turned
  // nearer to its front (or back) than to a side.
  on_man_tapped_while_adding: (tapped: TappedManPoint | null, is_nearer_to_front_view: boolean) => void;
  on_added_point_selected: (mark_name: string) => void;
  // The page moves the point: it is in the page's marks file.
  on_added_point_drag_started: () => void;
  on_added_point_dragged: (mark_name: string, position: V3) => void;
  on_added_point_drag_ended: (mark_name: string) => void;
  on_point_selected: (vertex_name: BodyLandmarkName) => void;
  on_skin_spot_selected: (mark_name: FigureSkinMarkName) => void;
  // After the server saved a move made by a drag (not one made by move_point_to).
  on_point_moved: (vertex_name: BodyLandmarkName, position_before: V3) => void;
  on_status: (message: string) => void;
};

export type ModelPointsPane = {
  draw: () => void;
  // Moves the point and saves it (the page's undo); resolves true when the server saved it.
  move_point_to: (vertex_name: BodyLandmarkName, position: V3) => Promise<boolean>;
  is_loaded: () => boolean;
  // The template as the pane has it now (model point moves included); null until it is
  // loaded with all 18 body points.
  template_document: () => TabletDocument | null;
  man_bones: () => ManSurface | null; // null = not loaded
  show_front_view: () => void;
  show_side_view: () => void;
  // The drawing editor's `snap_camera`; pan and zoom stay as they are.
  snap_camera: () => void;
};

// What a drag moves: a point of the template document, or the man's half of an added mark.
type DraggedPoint = { kind: "model point"; vertex_name: BodyLandmarkName } | { kind: "added mark"; mark_name: string };
type SelectedPoint = { point: DraggedPoint; position: V3; is_on_midline: boolean };

// One picture of a point: the point itself or its mirror image, and whether a bone hides it.
type ShownPoint = { vertex_name: BodyLandmarkName; world_position: V3; is_mirror_image: boolean; is_hidden: boolean };

// The whole man, heel (y -1.56) to head top (y +0.13), with a margin; the side view centred
// between the back (z -0.15) and the toe tip (z +0.37).
const FITTED_CENTRE = v3(0, -0.72, 0.11);
const FITTED_HEIGHT_WORLD = 1.9;
const BONE_COLOR = v3(0.62, 0.68, 0.8);
const BACKGROUND_RGB = [0.07, 0.08, 0.1];
export const BODY_MARK_STYLE = "#0a9a3a"; // on the drawing and on the man
// How bright append_reference_mesh shades a dot's faces in the front and side views, where all
// of them are turned equally far from the viewer (a dot is an octahedron). The green is divided
// by it, so that a dot shows as BODY_MARK_STYLE, not darker.
const DOT_BRIGHTNESS_IN_STRAIGHT_VIEWS = REFERENCE_AMBIENT + (1 - REFERENCE_AMBIENT) / Math.sqrt(3);
const POINT_COLOR = color_scaled({ r: 10 / 255, g: 154 / 255, b: 58 / 255 }, 1 / DOT_BRIGHTNESS_IN_STRAIGHT_VIEWS);
const SELECTED_POINT_COLOR: Rgb = { r: 1, g: 0.24, b: 0.94 };
const MIRROR_IMAGE_COLOR = color_scaled(POINT_COLOR, 0.55);
const NAME_COLORS = { name_color: BODY_MARK_STYLE, selected_name_color: "#ff3df0" };
const SKIN_COLOR = v3(0.9, 0.66, 0.58);
const SKIN_SPOT_STYLE = "#2563eb"; // as the skin marks on the drawing
const SKIN_SPOT_RADIUS_PIXELS = 9;
export const ADDED_MARK_STYLE = "#9333ea"; // on the drawing and on the man
const ADDED_MIRROR_IMAGE_STYLE = "rgba(147, 51, 234, 0.45)";
const ADDED_POINT_RADIUS_PIXELS = 6;
const POINT_RADIUS = 0.012; // meters
const SELECTED_POINT_RADIUS = 0.016;
// A point this close behind the bone surface in front of it still counts as on it (the
// points are put on the bones by eye).
const ON_SURFACE_TOLERANCE = 0.01;
const SAME_VIEW_TOLERANCE = 1e-6; // radians
// Only the points themselves are hit, not their mirror images (those are not moved).
const TAP_REACH: TapReach = { radius_pixels: 14, mirror_images_are_hit: false };
// Little more than the dot itself, so a green point beside it can still be tapped.
const SKIN_SPOT_REACH: TapReach = { radius_pixels: SKIN_SPOT_RADIUS_PIXELS + 2, mirror_images_are_hit: false };

function color_scaled(color: Rgb, factor: number): Rgb {
  return { r: color.r * factor, g: color.g * factor, b: color.b * factor };
}

export function start_model_points_pane(container: HTMLElement, options: ModelPointsPaneOptions): ModelPointsPane {
  let template_document: TabletDocument | null = null;
  // For the test of which points the bones hide, and for a tap that adds a mark.
  let bones: ManSurface = { corner_positions: [], triangle_parts: [] };
  // Saves run one after another, so an older one never lands after a newer one.
  let save_queue: Promise<void> = Promise.resolve();
  let drag: (ModelPointDrag & { point: DraggedPoint; has_moved: boolean }) | null = null;

  const bone_canvas = container.appendChild(document.createElement("canvas"));
  const point_canvas = container.appendChild(document.createElement("canvas"));
  point_canvas.style.touchAction = "none";
  const gl = bone_canvas.getContext("webgl");
  if (gl === null) console.error(`${options.page_name}: no WebGL, the model pane shows no bones`);
  const bone_mesh: TranslucentMesh | null = gl === null ? null : create_translucent_mesh(gl);
  const marker_mesh: TranslucentMesh | null = gl === null ? null : create_translucent_mesh(gl);
  const skin_mesh: TranslucentMesh | null = gl === null ? null : create_translucent_mesh(gl);
  // What skin_mesh holds; the opacity is in its vertices.
  let skin_mesh_corner_positions: V3[] | null = null;
  let skin_mesh_opacity = 0;
  const marker_shading = create_vertex_sink(1024);

  // The distance at which the orthographic camera shows FITTED_HEIGHT_WORLD over the pane's height.
  const fitted_distance = camera_distance_for_world_units_per_pixel(FITTED_HEIGHT_WORLD, 1);
  const camera: OrbitCamera = { pivot: FITTED_CENTRE, yaw: 0, pitch: 0, distance: fitted_distance, is_orthographic: true };

  const camera_snap_state = starting_camera_snap_state();

  function show_straight_view(yaw: number): void {
    camera.pivot = FITTED_CENTRE;
    camera.yaw = yaw;
    camera.pitch = 0;
    camera.distance = fitted_distance;
    // Recorded as the current snap view, else the next `snap_camera` would only snap to the
    // view already shown. Not when it is the current one: the snap would step away from it.
    const is_current_snap_view = angle_between_views(camera, camera_snap_state.current_snap_view) < SAME_VIEW_TOLERANCE;
    if (!is_current_snap_view) camera_snap_to_axis_view(camera, camera_snap_state);
    draw();
  }

  function snap_camera(): void {
    camera_snap_to_axis_view(camera, camera_snap_state);
    draw();
  }

  // ---- the template's points

  function named_vertex(vertex_name: BodyLandmarkName): Vertex {
    if (template_document === null) throw new Error("the template is not loaded");
    const named = template_document.vertices.filter((vertex) => vertex.name === vertex_name);
    if (named.length !== 1) throw new Error(`${named.length} vertices of ${options.template_document_name} are named "${vertex_name}", want exactly 1`);
    return named[0];
  }

  function point_position(vertex_name: BodyLandmarkName): V3 {
    return vertex_world_position(template_document!, named_vertex(vertex_name));
  }

  function point_is_on_midline(vertex_name: BodyLandmarkName): boolean {
    return named_vertex(vertex_name).midline === true || body_landmark_is_on_midline(vertex_name);
  }

  // NOTE: the route takes only points on a root bone whose frame is the world frame (all 18
  // are, on bone "skull"), so the page stores the world position as the vertex's position.
  function set_point_position(vertex_name: BodyLandmarkName, position: V3): void {
    named_vertex(vertex_name).position = position;
  }

  // ---- the camera

  function view_projection(): Mat4 {
    return camera_drawn_view_projection(camera, point_canvas.clientWidth / Math.max(1, point_canvas.clientHeight));
  }

  function project_to_pane(matrix: Mat4): (world: V3) => V2 {
    return (world) => screen_pixel_of_world(matrix, point_canvas.clientWidth, point_canvas.clientHeight, world);
  }

  // Every point and every paired point's mirror image, each with whether a bone hides it.
  function shown_points(matrix: Mat4): ShownPoint[] {
    if (template_document === null) return [];
    const shown: Omit<ShownPoint, "is_hidden">[] = [];
    for (const vertex_name of BODY_LANDMARK_NAMES) {
      const world_position = point_position(vertex_name);
      shown.push({ vertex_name, world_position, is_mirror_image: false });
      if (!point_is_on_midline(vertex_name)) shown.push({ vertex_name, world_position: mirrored_across_midline(world_position), is_mirror_image: true });
    }
    const hidden_flags = triangles_hide_points(bones.corner_positions, shown.map((point) => point.world_position), camera, matrix, ON_SURFACE_TOLERANCE);
    return shown.map((point, index) => ({ ...point, is_hidden: hidden_flags[index] }));
  }

  // ---- drawing

  function draw_bones_and_markers(matrix: Mat4, points: ShownPoint[]): void {
    size_canvas_to_pane(bone_canvas);
    if (gl === null || bone_mesh === null || marker_mesh === null || skin_mesh === null) return;
    gl.viewport(0, 0, bone_canvas.width, bone_canvas.height);
    gl.clearColor(BACKGROUND_RGB[0], BACKGROUND_RGB[1], BACKGROUND_RGB[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (bone_canvas.height === 0) return;
    draw_mesh_solid(bone_mesh, matrix);
    const selected_name = options.selected_point_name();
    const markers: Marker[] = points.map((point) => {
      const is_selected = point.vertex_name === selected_name && !point.is_mirror_image;
      let color = point.is_mirror_image ? MIRROR_IMAGE_COLOR : POINT_COLOR;
      if (is_selected) color = SELECTED_POINT_COLOR;
      return { position: point.world_position, color, radius: is_selected ? SELECTED_POINT_RADIUS : POINT_RADIUS };
    });
    reset_vertex_sink(marker_shading);
    const marker_triangles = marker_triangles_of(markers, /* is_mirrored */ false);
    if (marker_triangles !== null) append_reference_mesh(marker_triangles, camera, marker_shading);
    set_translucent_mesh(marker_mesh, translucent_vertices_of(marker_shading, 1));
    draw_mesh_solid(marker_mesh, matrix);
    const man_skin = options.man_skin();
    const skin_opacity = options.skin_opacity();
    if (man_skin === null || skin_opacity === 0) return;
    if (skin_mesh_corner_positions !== man_skin.corner_positions || skin_mesh_opacity !== skin_opacity) {
      skin_mesh_corner_positions = man_skin.corner_positions;
      skin_mesh_opacity = skin_opacity;
      set_translucent_mesh(skin_mesh, mesh_vertices_of([skin_mesh_corner_positions], SKIN_COLOR, skin_opacity));
    }
    draw_mesh_translucent(skin_mesh, matrix, camera_eye(camera));
  }

  // The number is drawn inside the dot, so it cannot be read as another dot's.
  function draw_skin_spots(context: CanvasRenderingContext2D, project: (world: V3) => V2): void {
    context.font = "bold 11px system-ui, sans-serif";
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.lineWidth = 1.5;
    context.strokeStyle = "#ffffff";
    for (const spot of options.skin_spots()) {
      const screen = project(spot.world_position);
      context.beginPath();
      context.arc(screen.x, screen.y, SKIN_SPOT_RADIUS_PIXELS, 0, 2 * Math.PI);
      context.fillStyle = spot.is_selected ? NAME_COLORS.selected_name_color : SKIN_SPOT_STYLE;
      context.fill();
      context.stroke();
      context.fillStyle = "#ffffff";
      context.fillText(spot.label, screen.x, screen.y);
    }
    context.textAlign = "start";
    context.textBaseline = "alphabetic";
  }

  function draw_added_points(context: CanvasRenderingContext2D, project: (world: V3) => V2): void {
    const fill_dot = (screen: V2, style: string): void => {
      context.beginPath();
      context.arc(screen.x, screen.y, ADDED_POINT_RADIUS_PIXELS, 0, 2 * Math.PI);
      context.fillStyle = style;
      context.fill();
    };
    for (const point of options.added_points()) {
      if (!point.is_on_midline) fill_dot(project(mirrored_across_midline(point.world_position)), ADDED_MIRROR_IMAGE_STYLE);
      const screen = project(point.world_position);
      fill_dot(screen, point.is_selected ? NAME_COLORS.selected_name_color : ADDED_MARK_STYLE);
      context.strokeStyle = "#ffffff";
      context.lineWidth = 1.5;
      context.stroke(); // round the point itself only, not its mirror image
      if (point.is_selected) draw_point_name(context, point.mark_name, screen, point.is_selected, NAME_COLORS);
    }
  }

  // A ring where a bone hides a point, so a point inside a bone can still be found; the names
  // beside the points not hidden, and the selected point's always.
  function draw_overlay(matrix: Mat4, points: ShownPoint[]): void {
    size_canvas_to_pane(point_canvas);
    const device_pixel_ratio = window.devicePixelRatio || 1;
    const context = point_canvas.getContext("2d")!;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, point_canvas.width, point_canvas.height);
    if (point_canvas.clientHeight === 0) return;
    // From here on, coordinates are CSS pixels.
    context.setTransform(device_pixel_ratio, 0, 0, device_pixel_ratio, 0, 0);
    const project = project_to_pane(matrix);
    draw_skin_spots(context, project);
    draw_added_points(context, project);
    const selected_name = options.selected_point_name();
    for (const point of points) {
      if (point.is_mirror_image) continue;
      const screen = project(point.world_position);
      const is_selected = point.vertex_name === selected_name;
      if (point.is_hidden) {
        context.beginPath();
        context.arc(screen.x, screen.y, 5, 0, 2 * Math.PI);
        context.strokeStyle = is_selected ? NAME_COLORS.selected_name_color : BODY_MARK_STYLE;
        context.lineWidth = 1.5;
        context.stroke();
      }
      // Only the selected point's name is drawn.
      if (is_selected) draw_point_name(context, point.vertex_name, screen, is_selected, NAME_COLORS);
    }
  }

  function draw(): void {
    const matrix = view_projection();
    const points = shown_points(matrix);
    draw_bones_and_markers(matrix, points);
    draw_overlay(matrix, points);
  }

  // ---- editing

  function give_page_the_man_point_under_tap(tap_point: V2): void {
    let drawn_skin: ManSurface | null = null;
    if (options.skin_opacity() > 0) drawn_skin = options.man_skin();
    const ray = camera_orthographic_pen_ray(camera, tap_point, point_canvas.clientWidth, point_canvas.clientHeight);
    const is_nearer_to_front_view = Math.abs(Math.cos(camera.yaw)) >= Math.abs(Math.sin(camera.yaw));
    options.on_man_tapped_while_adding(tapped_man_point(ray, drawn_skin, bones), is_nearer_to_front_view);
  }

  // The added point or skin spot under a tap (they are drawn on top of everything), else the
  // point: among the points a bone does not hide, else (a point inside a bone, drawn as a ring)
  // among all of them.
  function tap(tap_point: V2): void {
    if (options.is_adding_mark()) {
      give_page_the_man_point_under_tap(tap_point);
      return;
    }
    const matrix = view_projection();
    const project = project_to_pane(matrix);
    const is_not_hidden = (): boolean => false;
    const added_dots = options.added_points().map((point) => ({
      world_position: point.world_position,
      select: () => options.on_added_point_selected(point.mark_name),
    }));
    const skin_dots = options.skin_spots().map((spot) => ({
      world_position: spot.world_position,
      select: () => options.on_skin_spot_selected(spot.mark_name),
    }));
    const tapped_dot = candidate_under_tap([...added_dots, ...skin_dots], tap_point, project, is_not_hidden, SKIN_SPOT_REACH);
    if (tapped_dot !== null) {
      tapped_dot.select();
      return;
    }
    const points = shown_points(matrix).filter((point) => !point.is_mirror_image);
    const visible_points = points.filter((point) => !point.is_hidden);
    const tapped = candidate_under_tap(visible_points, tap_point, project, is_not_hidden, TAP_REACH) ?? candidate_under_tap(points, tap_point, project, is_not_hidden, TAP_REACH);
    // NOTE: a tap on nothing keeps the selection: it is the drawing's selected mark too.
    if (tapped === null) return;
    options.on_point_selected(tapped.vertex_name);
  }

  async function post_point(vertex_name: BodyLandmarkName, position: V3): Promise<V3 | null> {
    const response = await fetch(`/api/document-named-vertex?document=${encodeURIComponent(options.template_document_name)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ vertex_name, position }),
    });
    const answer = await response.json().catch(() => ({}));
    if (!response.ok) {
      console.error(`${options.page_name}: saving model point ${vertex_name} failed: status ${response.status}`, answer);
      options.on_status(`saving the model point ${vertex_name} failed: ${answer.error ?? response.status}`);
      return null;
    }
    console.log(`${options.page_name}: saved model point ${vertex_name} into ${options.template_document_name}`, answer.position);
    options.on_status(`model point ${vertex_name} saved into ${options.template_document_name} ${new Date().toLocaleTimeString()}`);
    return v3(answer.position.x, answer.position.y, answer.position.z);
  }

  // Queued; on failure the point goes back to `position_if_refused`.
  function save_point(vertex_name: BodyLandmarkName, position: V3, position_if_refused: V3): Promise<boolean> {
    const saved = save_queue.then(async () => {
      let saved_position: V3 | null = null;
      try {
        saved_position = await post_point(vertex_name, position);
      } catch (error) {
        console.error(`${options.page_name}: saving model point ${vertex_name} failed`, error);
        options.on_status(`saving the model point ${vertex_name} failed (is the server running?)`);
      }
      set_point_position(vertex_name, saved_position ?? position_if_refused);
      draw();
      return saved_position !== null;
    });
    save_queue = saved.then(() => undefined);
    return saved;
  }

  function move_point_to(vertex_name: BodyLandmarkName, position: V3): Promise<boolean> {
    if (template_document === null) return Promise.resolve(false);
    const position_before = point_position(vertex_name);
    set_point_position(vertex_name, position);
    draw();
    return save_point(vertex_name, position, position_before);
  }

  function pane_point_of_event(event: PointerEvent): V2 {
    const rectangle = point_canvas.getBoundingClientRect();
    return { x: event.clientX - rectangle.left, y: event.clientY - rectangle.top };
  }

  function selected_point(): SelectedPoint | null {
    const added_point = options.added_points().find((point) => point.is_selected);
    if (added_point !== undefined) {
      return { point: { kind: "added mark", mark_name: added_point.mark_name }, position: added_point.world_position, is_on_midline: added_point.is_on_midline };
    }
    const vertex_name = options.selected_point_name();
    if (template_document === null || vertex_name === null) return null;
    return { point: { kind: "model point", vertex_name }, position: point_position(vertex_name), is_on_midline: point_is_on_midline(vertex_name) };
  }

  // A left press on the selected point starts its drag; every other press turns the model.
  function claim_press_on_selected_point(event: PointerEvent): boolean {
    if (event.button !== 0 || options.is_adding_mark()) return false;
    const selected = selected_point();
    if (selected === null) return false;
    const pointer = pane_point_of_event(event);
    const screen = project_to_pane(view_projection())(selected.position);
    if (Math.hypot(screen.x - pointer.x, screen.y - pointer.y) >= TAP_REACH.radius_pixels) return false;
    drag = { point: selected.point, position_at_press: selected.position, pointer_at_press: pointer, is_on_midline: selected.is_on_midline, has_moved: false };
    try { point_canvas.setPointerCapture(event.pointerId); } catch { /* throws for synthetic events (scripted tests), as in loomis_girl_plate_views.ts */ }
    return true;
  }

  point_canvas.addEventListener("pointermove", (event) => {
    if (drag === null) return;
    const position = dragged_model_point_position(drag, pane_point_of_event(event), camera, point_canvas.clientHeight);
    if (drag.point.kind === "added mark") {
      if (!drag.has_moved) options.on_added_point_drag_started();
      options.on_added_point_dragged(drag.point.mark_name, position);
    } else {
      set_point_position(drag.point.vertex_name, position);
    }
    drag.has_moved = true;
    draw();
  });
  const end_drag = (): void => {
    if (drag === null) return;
    const ended = drag;
    drag = null;
    if (!ended.has_moved) return;
    if (ended.point.kind === "added mark") {
      options.on_added_point_drag_ended(ended.point.mark_name);
      return;
    }
    const vertex_name = ended.point.vertex_name;
    const position = point_position(vertex_name);
    void save_point(vertex_name, position, ended.position_at_press).then((is_saved) => {
      if (is_saved) options.on_point_moved(vertex_name, ended.position_at_press);
    });
  };
  point_canvas.addEventListener("pointerup", end_drag);
  point_canvas.addEventListener("pointercancel", end_drag);

  // A press that ends within a few pixels of where it began is a tap; anything longer was a turn or a point's drag.
  attach_tap_listener(point_canvas, tap);
  attach_orbit_controls([point_canvas], camera, draw, claim_press_on_selected_point);
  new ResizeObserver(draw).observe(point_canvas);

  // ---- loading

  async function load(): Promise<void> {
    const response = await fetch(`/api/documents/${encodeURIComponent(options.template_document_name)}`, { cache: "no-store" });
    if (!response.ok) {
      options.on_status(`could not load the template ${options.template_document_name} (status ${response.status}): the model points cannot be moved`);
      return;
    }
    const loaded = empty_document();
    if (!apply_document_state(await response.text(), loaded, default_camera())) {
      options.on_status(`the template ${options.template_document_name} is unreadable`);
      return;
    }
    template_document = loaded;
    try {
      for (const vertex_name of BODY_LANDMARK_NAMES) named_vertex(vertex_name);
    } catch (error) {
      // NOTE: a template without the 18 points (the main model before step 3) shows no points.
      template_document = null;
      options.on_status(String(error));
      console.error(`${options.page_name}: `, error);
    }
    draw();
    const [skull, skeleton] = await Promise.all([load_skull_mandible_teeth_mesh(options.page_name), load_body_skeleton_obj_world(options.page_name)]);
    if (skull === null || skeleton === null) {
      options.on_status("could not load the man's bones (data/reference-models)");
      return;
    }
    const skeleton_corner_positions = skeleton.triangle_indices.map((index) => skeleton.positions[index]);
    const skull_parts = new Array<ManPart>(skull.triangle_positions.length / 3).fill("head");
    bones = {
      corner_positions: [...skull.triangle_positions, ...skeleton_corner_positions],
      triangle_parts: [...skull_parts, ...skeleton.triangle_object_names.map(man_part_of_bone)],
    };
    if (bone_mesh !== null) set_translucent_mesh(bone_mesh, mesh_vertices_of([bones.corner_positions], BONE_COLOR, 1));
    console.log(`${options.page_name}: model pane: template ${options.template_document_name}, bones loaded (${bones.triangle_parts.length} triangles)`);
    const draw_start = performance.now();
    draw();
    console.log(`${options.page_name}: model pane: one draw with the bones took ${(performance.now() - draw_start).toFixed(1)} ms`);
  }

  draw();
  void load();

  return {
    draw,
    move_point_to,
    is_loaded: () => template_document !== null,
    template_document: () => template_document,
    man_bones: () => (bones.triangle_parts.length === 0 ? null : bones),
    show_front_view: () => show_straight_view(0),
    show_side_view: () => show_straight_view(Math.PI / 2),
    snap_camera,
  };
}
