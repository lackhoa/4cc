// Page `tweaks` (plan-stroke-drawn-by-camera-angle Q11, step 4): the app-wide tweaks
// (src/tweaks.ts, the file tablet/tweaks.json), set by eye on `head-corrected` drawn in
// the picture view, built like pages/compare-two-heads/. The document is only read, once,
// when the page loads; only the tweaks are saved.
// One tweak so far: default_drawn_whole_within_turns, a slider from 0 to 0.25 turn. The
// head redraws while it moves, the value is saved when it is let go; the mouse wheel over
// it steps the value (Q13).
// Colors as in the sketchpad, except the strokes drawn whole only because of the angle: red.
import "../../pages.css";
import { OrbitCamera, camera_view_projection, default_camera } from "../../src/camera";
import { TabletDocument, empty_document } from "../../src/document";
import { attach_orbit_controls } from "../../src/explainer/orbit_controls";
import { HeadMeshes, create_head_meshes, draw_head_meshes, update_head_meshes } from "../../src/head_meshes";
import { v3 } from "../../src/math";
import { apply_document_state } from "../../src/persistence";
import { Tweaks, load_tweaks, save_tweaks } from "../../src/tweaks";
import { Rgb } from "../../src/vertex_sink";

const PAGE_NAME = "tweaks";
const DOCUMENT_NAME = "head-corrected";
const LARGEST_TURNS = 0.25;
// Q13: one wheel notch, and a fifth of it with Shift held.
const TURNS_PER_WHEEL_NOTCH = 0.0025;
const SHIFT_WHEEL_FRACTION = 1 / 5;
// A run of wheel notches is saved once, this long after the last notch.
const WHEEL_SAVE_DELAY_MILLISECONDS = 500;
// The sketchpad's stroke color (src/sketchpad.ts STROKE_COLOR, one for both layers).
const NORMAL_STROKE_COLOR: Rgb = { r: 0.196, g: 0.196, b: 0.196 };
const DRAWN_BY_ANGLE_STROKE_COLOR: Rgb = { r: 0.91, g: 0.15, b: 0.16 };

type ShownHead = {
  tablet_document: TabletDocument;
  revision: string;
  meshes: HeadMeshes;
};

const camera: OrbitCamera = { pivot: v3(0, -0.25, 0), yaw: 0, pitch: 0, distance: 4.6 };
const canvas = document.getElementById("tweaks_canvas") as HTMLCanvasElement;
const default_turns_slider = document.getElementById("default_drawn_whole_within_turns") as HTMLInputElement;
const default_turns_readout = document.querySelector(`output[for="default_drawn_whole_within_turns"]`) as HTMLOutputElement;
const surfaces_checkbox = document.getElementById("surfaces_visible") as HTMLInputElement;
const skull_checkbox = document.getElementById("skull_visible") as HTMLInputElement;

const gl = canvas.getContext("webgl");
if (gl === null) console.error(`${PAGE_NAME}: no WebGL, the head cannot be shown`);

let shown_head: ShownHead | null = null;
let tweaks: Tweaks = {};
let wheel_save_timer: number | null = null;

async function fetch_shown_head(webgl: WebGLRenderingContext): Promise<ShownHead | null> {
  const response = await fetch(`/api/documents/${encodeURIComponent(DOCUMENT_NAME)}`, { cache: "no-store" });
  if (!response.ok) {
    console.error(`${PAGE_NAME}: document "${DOCUMENT_NAME}" did not load: HTTP ${response.status}`);
    return null;
  }
  const tablet_document = empty_document();
  if (!apply_document_state(await response.text(), tablet_document, default_camera())) {
    console.error(`${PAGE_NAME}: document "${DOCUMENT_NAME}" is not a document this app can read`);
    return null;
  }
  console.log(`${PAGE_NAME}: "${DOCUMENT_NAME}" loaded: ${tablet_document.vertices.length} vertices, ${tablet_document.strokes.length} strokes, ${tablet_document.patches.length} patches`);
  return {
    tablet_document: tablet_document,
    revision: response.headers.get("X-Revision") ?? "",
    meshes: create_head_meshes(webgl),
  };
}

function draw(): void {
  if (gl === null) return;
  const device_pixel_ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(canvas.clientWidth * device_pixel_ratio);
  canvas.height = Math.round(canvas.clientHeight * device_pixel_ratio);
  gl.viewport(0, 0, canvas.width, canvas.height);
  // The sketchpad's grey (src/render.ts), so the dark strokes show with surfaces off.
  gl.clearColor(0.384, 0.384, 0.384, 1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  if (canvas.height === 0) return;
  if (shown_head === null) return;
  const aspect = canvas.width / canvas.height;
  update_head_meshes(shown_head.meshes, shown_head.tablet_document, shown_head.revision, camera, {
    is_picture_view: true,
    skull_visible: skull_checkbox.checked,
    surfaces_visible: surfaces_checkbox.checked,
    strokes_visible: true,
    mirrored: shown_head.tablet_document.is_mirrored_across_midline === true,
    surface_opacity: 1,
    skin_stroke_color: NORMAL_STROKE_COLOR,
    skull_stroke_color: NORMAL_STROKE_COLOR,
    drawn_by_angle_stroke_color: DRAWN_BY_ANGLE_STROKE_COLOR,
    default_drawn_whole_within_turns: tweaks.default_drawn_whole_within_turns,
  });
  draw_head_meshes(shown_head.meshes, camera_view_projection(camera, aspect), camera);
}

// The slider and its number show the default; no default shows as 0 (off).
function show_default_turns(): void {
  const turns = tweaks.default_drawn_whole_within_turns ?? 0;
  default_turns_slider.value = String(turns);
  default_turns_readout.textContent = `${turns.toFixed(3)} turn`;
}

// Kept within 0 to LARGEST_TURNS and rounded to four decimals (a Shift notch is 0.0005), so
// the file holds no floating-point noise from adding notches; the number shows three.
function set_default_turns(turns: number): void {
  const clamped_turns = Math.min(LARGEST_TURNS, Math.max(0, turns));
  tweaks.default_drawn_whole_within_turns = Math.round(clamped_turns * 10000) / 10000;
  show_default_turns();
  draw();
}

function save_current_tweaks(): void {
  if (wheel_save_timer !== null) {
    window.clearTimeout(wheel_save_timer);
    wheel_save_timer = null;
  }
  void save_tweaks(tweaks).then((is_saved) => {
    if (is_saved) console.log(`${PAGE_NAME}: saved ${JSON.stringify(tweaks)}`);
  });
}

function look_from(yaw: number): void {
  camera.yaw = yaw;
  camera.pitch = 0;
  draw();
}

default_turns_slider.addEventListener("input", () => set_default_turns(Number(default_turns_slider.value)));
// "change" fires when the slider is let go (or stepped by a key).
default_turns_slider.addEventListener("change", save_current_tweaks);
default_turns_slider.addEventListener(
  "wheel",
  (event) => {
    // The page would scroll otherwise.
    event.preventDefault();
    // With Shift held, Chromium on Windows sends a vertical wheel as horizontal: the notch
    // comes in deltaX and deltaY is 0.
    let wheel_delta = event.deltaY;
    if (wheel_delta === 0) wheel_delta = event.deltaX;
    if (wheel_delta === 0) return;
    let step_turns = TURNS_PER_WHEEL_NOTCH;
    if (event.shiftKey) step_turns = TURNS_PER_WHEEL_NOTCH * SHIFT_WHEEL_FRACTION;
    // Wheel up (negative delta) raises the value, like a knob.
    let direction = 1;
    if (wheel_delta > 0) direction = -1;
    set_default_turns((tweaks.default_drawn_whole_within_turns ?? 0) + direction * step_turns);
    if (wheel_save_timer !== null) window.clearTimeout(wheel_save_timer);
    wheel_save_timer = window.setTimeout(save_current_tweaks, WHEEL_SAVE_DELAY_MILLISECONDS);
  },
  { passive: false },
);
document.getElementById("view_front")!.addEventListener("click", () => look_from(0));
document.getElementById("view_three_quarter")!.addEventListener("click", () => look_from(0.6));
document.getElementById("view_profile")!.addEventListener("click", () => look_from(Math.PI / 2));
for (const checkbox of [surfaces_checkbox, skull_checkbox]) checkbox.addEventListener("change", draw);

window.addEventListener("keydown", (event) => {
  const key = event.key.toLowerCase();
  if (key === "f") look_from(0);
  else if (key === "t") look_from(0.6);
  else if (key === "p") look_from(Math.PI / 2);
});
window.addEventListener("resize", draw);
attach_orbit_controls([canvas], camera, draw);

async function start(): Promise<void> {
  tweaks = await load_tweaks();
  show_default_turns();
  if (gl === null) return;
  shown_head = await fetch_shown_head(gl);
  draw();
}
void start();
