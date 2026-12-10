// The model pane of fit-body-to-figure-drawing (plan-body-landmarks.md Q8 = A): the man's
// side of each body landmark, the 18 named points of the template document, drawn on the
// man's unwarped bones in a front view and a side view of the model's own frame (not on the
// drawing), so a point can be moved on the model as the marks are moved on the drawing.
// A drag of a point saves it when it ends, through POST /api/document-named-vertex
// (vite.config.ts), which changes only that one vertex's position in documents/<template>.json.
// Front view: a drag moves the point's x and y; side view (from the figure's left, the face
// to the left of the picture, as the drawing's side view): its z and y. A midline point keeps
// x = 0; a paired point stays at x >= 0 (its mirror at -x is drawn hollow, not draggable).
// The wheel zooms at the pointer, a drag on empty space moves the view, a double click fits it
// again.
import { BODY_LANDMARK_NAMES, BodyLandmarkName } from "../../src/body_landmarks";
import { mesh_vertices_of, screen_pixel_of_world } from "../../src/bone_mesh_vertices";
import { OrbitCamera, camera_distance_for_world_units_per_pixel, camera_eye, camera_orthographic_view_projection, default_camera } from "../../src/camera";
import { TabletDocument, Vertex, empty_document, vertex_world_position } from "../../src/document";
import { load_body_skeleton_obj_world, load_skull_mandible_teeth_mesh } from "../../src/drawing_page_meshes";
import { body_landmark_is_on_midline } from "../../src/figure_drawing_frame";
import { Mat4, V2, V3, v3 } from "../../src/math";
import { apply_document_state } from "../../src/persistence";
import { TranslucentMesh, create_translucent_mesh, draw_mesh_translucent, set_translucent_mesh } from "../../src/render";

export type ModelPointsPaneOptions = {
  page_name: string;
  template_document_name: string;
  names_visible: () => boolean;
  selected_point_name: () => BodyLandmarkName | null;
  on_point_selected: (vertex_name: BodyLandmarkName) => void;
  // After the server saved a move made by a drag (not one made by move_point_to).
  on_point_moved: (vertex_name: BodyLandmarkName, position_before: V3) => void;
  on_status: (message: string) => void;
};

export type ModelPointsPane = {
  draw: () => void;
  // Moves the point and saves it (the page's undo); resolves true when the server saved it.
  move_point_to: (vertex_name: BodyLandmarkName, position: V3) => Promise<boolean>;
  is_loaded: () => boolean;
};

// One of the two views. `centre` is the world point at the canvas centre (only the two
// coordinates the view shows count), `world_units_per_pixel` the zoom.
type ModelView = {
  is_front_view: boolean;
  container: HTMLElement;
  bone_canvas: HTMLCanvasElement;
  point_canvas: HTMLCanvasElement;
  gl: WebGLRenderingContext | null;
  bone_mesh: TranslucentMesh | null;
  centre: V3;
  world_units_per_pixel: number;
};

// The whole man, heel (y -1.56) to head top (y +0.13), with a margin; the side view centred
// between the back (z -0.15) and the toe tip (z +0.37).
const FITTED_CENTRE = v3(0, -0.72, 0.11);
const FITTED_HEIGHT_WORLD = 1.9;
const BONE_COLOR = v3(0.62, 0.68, 0.8);
const BONE_ALPHA = 0.35;
const BACKGROUND_RGB = [0.07, 0.08, 0.1];
const POINT_STYLE = "#ff8c1a";
const SELECTED_POINT_STYLE = "#ff3df0";
const POINT_HALF_SIZE_PIXELS = 4.5;
const POINT_HIT_DISTANCE_PIXELS = 12;

export function start_model_points_pane(front_container: HTMLElement, side_container: HTMLElement, options: ModelPointsPaneOptions): ModelPointsPane {
  let template_document: TabletDocument | null = null;
  let bone_corner_positions: V3[][] = [];
  // Saves run one after another, so an older one never lands after a newer one.
  let save_queue: Promise<void> = Promise.resolve();
  let drag: { view: ModelView; vertex_name: BodyLandmarkName; position_before: V3; pointer_to_point: V2; has_moved: boolean } | null = null;
  let pan: { view: ModelView; last: V2 } | null = null;

  function make_view(container: HTMLElement, is_front_view: boolean): ModelView {
    const bone_canvas = container.appendChild(document.createElement("canvas"));
    const point_canvas = container.appendChild(document.createElement("canvas"));
    const gl = bone_canvas.getContext("webgl", { premultipliedAlpha: false });
    if (gl === null) console.error(`${options.page_name}: no WebGL, the model pane shows no bones`);
    const view: ModelView = {
      is_front_view,
      container,
      bone_canvas,
      point_canvas,
      gl,
      bone_mesh: gl === null ? null : create_translucent_mesh(gl),
      centre: FITTED_CENTRE,
      world_units_per_pixel: 1,
    };
    fit_view(view);
    return view;
  }

  function fit_view(view: ModelView): void {
    view.centre = FITTED_CENTRE;
    const height = view.container.clientHeight;
    view.world_units_per_pixel = height > 0 ? FITTED_HEIGHT_WORLD / height : 1;
  }

  const views = [make_view(front_container, true), make_view(side_container, false)];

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

  // ---- the camera of a view

  function view_camera(view: ModelView): OrbitCamera {
    return {
      pivot: view.centre,
      yaw: view.is_front_view ? 0 : Math.PI / 2,
      pitch: 0,
      distance: camera_distance_for_world_units_per_pixel(view.world_units_per_pixel, view.container.clientHeight),
      is_orthographic: true,
    };
  }

  function view_projection(view: ModelView): Mat4 {
    return camera_orthographic_view_projection(view_camera(view), view.container.clientWidth / Math.max(1, view.container.clientHeight));
  }

  function canvas_point_of_world(view: ModelView, p: V3): V2 {
    return screen_pixel_of_world(view_projection(view), view.container.clientWidth, view.container.clientHeight, p);
  }

  // The world point under a canvas point, with the coordinate the view does not show (z in
  // the front view, x in the side view) taken from `kept`. The projection is affine
  // (orthographic), so the two shown coordinates follow from two canvas points' differences.
  function world_at_canvas_point(view: ModelView, canvas_point: V2, kept: V3): V3 {
    const origin = canvas_point_of_world(view, kept);
    const step_world = 0.01;
    const first_axis = view.is_front_view ? v3(step_world, 0, 0) : v3(0, 0, step_world);
    const along_first = canvas_point_of_world(view, v3(kept.x + first_axis.x, kept.y, kept.z + first_axis.z));
    const along_y = canvas_point_of_world(view, v3(kept.x, kept.y + step_world, kept.z));
    // [a b; c d] * (first, y) = canvas offset
    const a = (along_first.x - origin.x) / step_world;
    const c = (along_first.y - origin.y) / step_world;
    const b = (along_y.x - origin.x) / step_world;
    const d = (along_y.y - origin.y) / step_world;
    const determinant = a * d - b * c;
    if (Math.abs(determinant) < 1e-12) throw new Error("model pane: the view's projection cannot be inverted");
    const offset_x = canvas_point.x - origin.x;
    const offset_y = canvas_point.y - origin.y;
    const first = (d * offset_x - b * offset_y) / determinant;
    const y = (a * offset_y - c * offset_x) / determinant;
    if (view.is_front_view) return v3(kept.x + first, kept.y + y, kept.z);
    return v3(kept.x, kept.y + y, kept.z + first);
  }

  // ---- drawing

  function size_canvas(view: ModelView, canvas: HTMLCanvasElement): number {
    const device_pixel_ratio = window.devicePixelRatio || 1;
    const width = Math.round(view.container.clientWidth * device_pixel_ratio);
    const height = Math.round(view.container.clientHeight * device_pixel_ratio);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    return device_pixel_ratio;
  }

  function draw_bones(view: ModelView): void {
    const gl = view.gl;
    size_canvas(view, view.bone_canvas);
    if (gl === null || view.bone_mesh === null) return;
    gl.viewport(0, 0, view.bone_canvas.width, view.bone_canvas.height);
    gl.clearColor(BACKGROUND_RGB[0], BACKGROUND_RGB[1], BACKGROUND_RGB[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (view.container.clientHeight === 0) return;
    draw_mesh_translucent(view.bone_mesh, view_projection(view), camera_eye(view_camera(view)));
  }

  function draw_square(context: CanvasRenderingContext2D, at: V2, half_size: number, style: string, is_filled: boolean): void {
    context.beginPath();
    context.rect(at.x - half_size, at.y - half_size, 2 * half_size, 2 * half_size);
    if (is_filled) {
      context.fillStyle = style;
      context.fill();
      context.strokeStyle = "#000";
      context.lineWidth = 1;
      context.stroke();
      return;
    }
    context.strokeStyle = style;
    context.lineWidth = 1.5;
    context.stroke();
  }

  function draw_points(view: ModelView): void {
    const device_pixel_ratio = size_canvas(view, view.point_canvas);
    const context = view.point_canvas.getContext("2d")!;
    context.setTransform(device_pixel_ratio, 0, 0, device_pixel_ratio, 0, 0);
    context.clearRect(0, 0, view.container.clientWidth, view.container.clientHeight);
    context.font = "12px system-ui, sans-serif";
    context.fillStyle = "#c9d1e0";
    context.fillText(view.is_front_view ? "model, front" : "model, side", 8, 16);
    if (template_document === null) return;
    const selected_name = options.selected_point_name();
    for (const vertex_name of BODY_LANDMARK_NAMES) {
      const position = point_position(vertex_name);
      const is_selected = vertex_name === selected_name;
      const style = is_selected ? SELECTED_POINT_STYLE : POINT_STYLE;
      const half_size = is_selected ? POINT_HALF_SIZE_PIXELS + 1.5 : POINT_HALF_SIZE_PIXELS;
      if (view.is_front_view && !point_is_on_midline(vertex_name)) {
        draw_square(context, canvas_point_of_world(view, v3(-position.x, position.y, position.z)), half_size - 1, style, false);
      }
      const at = canvas_point_of_world(view, position);
      draw_square(context, at, half_size, style, true);
      if (!options.names_visible() && !is_selected) continue;
      // The name goes right of the point, or left of it when it would run past the view's right edge.
      const label_width = context.measureText(vertex_name).width;
      const label_x = at.x + 8 + label_width > view.container.clientWidth ? at.x - 8 - label_width : at.x + 8;
      context.lineWidth = 3;
      context.strokeStyle = "rgba(0, 0, 0, 0.8)";
      context.strokeText(vertex_name, label_x, at.y - 6);
      context.fillStyle = style;
      context.fillText(vertex_name, label_x, at.y - 6);
    }
  }

  function draw(): void {
    for (const view of views) {
      draw_bones(view);
      draw_points(view);
    }
  }

  // ---- editing

  function point_under(view: ModelView, canvas_point: V2): BodyLandmarkName | null {
    if (template_document === null) return null;
    let best: { vertex_name: BodyLandmarkName; distance: number } | null = null;
    for (const vertex_name of BODY_LANDMARK_NAMES) {
      const at = canvas_point_of_world(view, point_position(vertex_name));
      const distance = Math.hypot(at.x - canvas_point.x, at.y - canvas_point.y);
      if (distance > POINT_HIT_DISTANCE_PIXELS) continue;
      if (best === null || distance < best.distance) best = { vertex_name, distance };
    }
    return best === null ? null : best.vertex_name;
  }

  // The point's new position under the pointer: the view's two coordinates move, a midline
  // point keeps x = 0, a paired point stays at x >= 0.
  function dragged_position(view: ModelView, vertex_name: BodyLandmarkName, canvas_point: V2): V3 {
    const moved = world_at_canvas_point(view, canvas_point, point_position(vertex_name));
    let x = moved.x;
    if (point_is_on_midline(vertex_name)) x = 0;
    else x = Math.max(0, x);
    return v3(x, moved.y, moved.z);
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

  function canvas_point_of_event(view: ModelView, event: PointerEvent | WheelEvent | MouseEvent): V2 {
    const rectangle = view.point_canvas.getBoundingClientRect();
    return { x: event.clientX - rectangle.left, y: event.clientY - rectangle.top };
  }

  for (const view of views) {
    const canvas = view.point_canvas;
    canvas.style.touchAction = "none";
    canvas.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      const canvas_point = canvas_point_of_event(view, event);
      const vertex_name = point_under(view, canvas_point);
      try { canvas.setPointerCapture(event.pointerId); } catch { /* throws for synthetic events (scripted tests), as in loomis_girl_plate_views.ts */ }
      if (vertex_name === null) {
        pan = { view, last: canvas_point };
        return;
      }
      const point_at = canvas_point_of_world(view, point_position(vertex_name));
      const pointer_to_point = { x: point_at.x - canvas_point.x, y: point_at.y - canvas_point.y };
      drag = { view, vertex_name, position_before: point_position(vertex_name), pointer_to_point, has_moved: false };
      options.on_point_selected(vertex_name);
    });
    canvas.addEventListener("pointermove", (event) => {
      const canvas_point = canvas_point_of_event(view, event);
      if (pan !== null && pan.view === view) {
        const centre_at_last = world_at_canvas_point(view, pan.last, view.centre);
        const centre_now = world_at_canvas_point(view, canvas_point, view.centre);
        view.centre = v3(view.centre.x - (centre_now.x - centre_at_last.x), view.centre.y - (centre_now.y - centre_at_last.y), view.centre.z - (centre_now.z - centre_at_last.z));
        pan.last = canvas_point;
        draw();
        return;
      }
      if (drag === null || drag.view !== view) return;
      // The point keeps its offset from the pointer, so grabbing it off its centre does not move it.
      const point_canvas_point = { x: canvas_point.x + drag.pointer_to_point.x, y: canvas_point.y + drag.pointer_to_point.y };
      set_point_position(drag.vertex_name, dragged_position(view, drag.vertex_name, point_canvas_point));
      drag.has_moved = true;
      draw();
    });
    const end_drag = (): void => {
      pan = null;
      if (drag === null || drag.view !== view) return;
      const ended = drag;
      drag = null;
      if (!ended.has_moved) return;
      const position = point_position(ended.vertex_name);
      void save_point(ended.vertex_name, position, ended.position_before).then((is_saved) => {
        if (is_saved) options.on_point_moved(ended.vertex_name, ended.position_before);
      });
    };
    canvas.addEventListener("pointerup", end_drag);
    canvas.addEventListener("pointercancel", end_drag);
    canvas.addEventListener("wheel", (event) => {
      event.preventDefault();
      const canvas_point = canvas_point_of_event(view, event);
      const under_before = world_at_canvas_point(view, canvas_point, view.centre);
      view.world_units_per_pixel *= Math.exp(event.deltaY * 0.0015);
      const under_after = world_at_canvas_point(view, canvas_point, view.centre);
      view.centre = v3(view.centre.x + under_before.x - under_after.x, view.centre.y + under_before.y - under_after.y, view.centre.z + under_before.z - under_after.z);
      draw();
    }, { passive: false });
    canvas.addEventListener("dblclick", () => {
      fit_view(view);
      draw();
    });
  }
  window.addEventListener("resize", () => {
    for (const view of views) fit_view(view);
    draw();
  });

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
    bone_corner_positions = [skull.triangle_positions, skeleton.triangle_indices.map((index) => skeleton.positions[index])];
    const bone_vertices = mesh_vertices_of(bone_corner_positions, BONE_COLOR, BONE_ALPHA);
    for (const view of views) {
      if (view.bone_mesh !== null) set_translucent_mesh(view.bone_mesh, bone_vertices);
    }
    console.log(`${options.page_name}: model pane: template ${options.template_document_name}, bones loaded`);
    draw();
  }

  // The containers may get their size after this runs (layout): fit once the page has laid out.
  requestAnimationFrame(() => {
    for (const view of views) fit_view(view);
    draw();
  });
  void load();

  return { draw, move_point_to, is_loaded: () => template_document !== null };
}
