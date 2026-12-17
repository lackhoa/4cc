// The reference angle: a small second view of the same scene in the lower left corner of the
// sketchpad, with a camera of its own, so depth in the main view can be read from another
// side. Only the user moves its camera, with the main view's mouse gestures inside it; a
// double click puts it back at a quarter turn from the main camera. Nothing is picked or
// edited inside it. Its upper right corner drags its size.
//
// This file is its box on the page, its camera and its size. The sketchpad draws the scene
// into it (sketchpad.ts render_reference_angle).
import { OrbitCamera, camera_orbit } from "./camera";
import { MOUSE_BUTTON_LEFT, ORBIT_RADIANS_PER_PIXEL, attach_gestures } from "./gestures";
import { V2 } from "./math";

// What is saved of it (page_view_settings.ts). Sizes in CSS pixels. `camera` is null until
// the view is first shown.
export type ReferenceAngleSettings = { is_shown: boolean; width: number; height: number; camera: OrbitCamera | null };

export type ReferenceAngle = {
  is_shown: boolean;
  width: number;
  height: number;
  // The same object for the page's life: the gestures hold on to it.
  camera: OrbitCamera;
  camera_is_placed: boolean;
  box: HTMLDivElement;
  canvas: HTMLCanvasElement; // a 2D canvas, the size of the box
  context: CanvasRenderingContext2D;
};

const SMALLEST_SIZE_PIXELS = 120;
const MARGIN_PIXELS = 12; // between the box and the main canvas's edges, at the largest size
const BOTTOM_PIXELS = 52; // leaves the selection readout under the box free

export function default_reference_angle_settings(): ReferenceAngleSettings {
  return { is_shown: false, width: 320, height: 320, camera: null };
}

export function current_reference_angle_settings(reference_angle: ReferenceAngle): ReferenceAngleSettings {
  let camera: OrbitCamera | null = null;
  if (reference_angle.camera_is_placed) camera = { ...reference_angle.camera, pivot: { ...reference_angle.camera.pivot } };
  return { is_shown: reference_angle.is_shown, width: reference_angle.width, height: reference_angle.height, camera };
}

// The main camera turned a quarter turn to its right around the pivot, level, same zoom.
export function place_reference_angle_camera(reference_angle: ReferenceAngle, main_camera: OrbitCamera): void {
  const camera = reference_angle.camera;
  camera.pivot = { ...main_camera.pivot };
  camera.yaw = main_camera.yaw + Math.PI / 2;
  camera.pitch = 0;
  camera.distance = main_camera.distance;
  reference_angle.camera_is_placed = true;
}

export function set_reference_angle_shown(reference_angle: ReferenceAngle, is_shown: boolean, main_camera: OrbitCamera): void {
  reference_angle.is_shown = is_shown;
  reference_angle.box.style.display = is_shown ? "block" : "none";
  if (is_shown && !reference_angle.camera_is_placed) place_reference_angle_camera(reference_angle, main_camera);
}

// Builds the box right after the main canvas, in the same positioned container, under the
// page's panels. `on_change`: the camera or the size changed, by the user's hand.
export function create_reference_angle(
  main_canvas: HTMLCanvasElement, main_camera: OrbitCamera, settings: ReferenceAngleSettings, on_change: () => void,
): ReferenceAngle {
  const box = document.createElement("div");
  box.id = "reference_angle";
  // The size the user chose is kept; a window too small for it only shows less of it.
  box.style.cssText = `position: absolute; box-sizing: border-box; border: 1px solid #aaa; overflow: hidden;
    left: max(${MARGIN_PIXELS}px, env(safe-area-inset-left)); bottom: ${BOTTOM_PIXELS}px;
    max-width: calc(100% - ${2 * MARGIN_PIXELS}px); max-height: calc(100% - ${BOTTOM_PIXELS + MARGIN_PIXELS}px);`;
  const canvas = document.createElement("canvas");
  canvas.title = "reference angle: drag turns it, right-drag moves it, the wheel zooms, double click puts it a quarter turn from the main view";
  // Every property a page's own `canvas` rule may set.
  canvas.style.cssText = "display: block; width: 100%; height: 100%; margin: 0; border: none; border-radius: 0; cursor: default; touch-action: none;";
  const size_handle = document.createElement("div");
  size_handle.id = "reference_angle_size_handle";
  size_handle.title = "drag to resize";
  size_handle.style.cssText = `position: absolute; top: 0; right: 0; width: 18px; height: 18px; cursor: nesw-resize; touch-action: none;
    background: linear-gradient(45deg, transparent 50%, #aaa 50%);`;
  box.append(canvas, size_handle);
  main_canvas.after(box);

  const context = canvas.getContext("2d");
  if (context === null) throw new Error("no 2D canvas for the reference angle");
  const saved_camera = settings.camera;
  const reference_angle: ReferenceAngle = {
    is_shown: false,
    width: settings.width,
    height: settings.height,
    camera: { pivot: { x: 0, y: 0, z: 0 }, yaw: 0, pitch: 0, distance: 1 },
    camera_is_placed: false,
    box,
    canvas,
    context,
  };
  if (saved_camera !== null) {
    Object.assign(reference_angle.camera, saved_camera, { pivot: { ...saved_camera.pivot } });
    reference_angle.camera_is_placed = true;
  }
  apply_size(reference_angle);
  set_reference_angle_shown(reference_angle, settings.is_shown, main_camera);

  let orbit_last_position: V2 | null = null; // of the left drag; null when idle
  attach_gestures(canvas, reference_angle.camera, {
    on_pen_down: (position) => {
      orbit_last_position = position;
    },
    on_pen_move: (position) => {
      if (orbit_last_position === null) return;
      camera_orbit(
        reference_angle.camera,
        -(position.x - orbit_last_position.x) * ORBIT_RADIANS_PER_PIXEL,
        (position.y - orbit_last_position.y) * ORBIT_RADIANS_PER_PIXEL,
      );
      orbit_last_position = position;
      on_change();
    },
    on_pen_up: () => {
      orbit_last_position = null;
    },
    on_pen_hover: () => {},
  }, on_change);
  canvas.addEventListener("dblclick", () => {
    place_reference_angle_camera(reference_angle, main_camera);
    on_change();
  });
  attach_size_handle(reference_angle, size_handle, main_canvas, on_change);
  return reference_angle;
}

function apply_size(reference_angle: ReferenceAngle): void {
  reference_angle.box.style.width = `${reference_angle.width}px`;
  reference_angle.box.style.height = `${reference_angle.height}px`;
}

function attach_size_handle(reference_angle: ReferenceAngle, size_handle: HTMLElement, main_canvas: HTMLCanvasElement, on_change: () => void): void {
  // Where the drag began, and the box's size on screen then; null when idle.
  let drag_start: { pointer: V2; width: number; height: number } | null = null;
  size_handle.addEventListener("pointerdown", (e) => {
    if (e.button !== MOUSE_BUTTON_LEFT) return;
    e.preventDefault();
    try { size_handle.setPointerCapture(e.pointerId); } catch {} // throws for synthetic events
    drag_start = {
      pointer: { x: e.clientX, y: e.clientY },
      width: reference_angle.box.offsetWidth,
      height: reference_angle.box.offsetHeight,
    };
  });
  size_handle.addEventListener("pointermove", (e) => {
    if (drag_start === null) return;
    // The lower left corner stays: right and up make it bigger.
    const width = drag_start.width + (e.clientX - drag_start.pointer.x);
    const height = drag_start.height - (e.clientY - drag_start.pointer.y);
    const largest_width = main_canvas.clientWidth - 2 * MARGIN_PIXELS;
    const largest_height = main_canvas.clientHeight - BOTTOM_PIXELS - MARGIN_PIXELS;
    reference_angle.width = Math.round(Math.max(SMALLEST_SIZE_PIXELS, Math.min(width, largest_width)));
    reference_angle.height = Math.round(Math.max(SMALLEST_SIZE_PIXELS, Math.min(height, largest_height)));
    apply_size(reference_angle);
    on_change();
  });
  for (const type of ["pointerup", "pointercancel"] as const) {
    size_handle.addEventListener(type, () => { drag_start = null; });
  }
}
