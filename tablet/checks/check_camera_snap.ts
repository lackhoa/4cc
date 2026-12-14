// Node check of camera_snap_to_axis_view (key A, view button): snapping to the nearest view,
// stepping on a drift, going back to a recent view, and never turning more than a quarter
// turn in one press (Khoa, 2026-12-14). Replaces tmp/check_camera_snap_top_bottom.ts. Run
// from tablet/:
//   node_modules/.bin/esbuild checks/check_camera_snap.ts --bundle --platform=node --format=esm --outfile=tmp/check_camera_snap.mjs && node tmp/check_camera_snap.mjs
import { CameraSnapState, CameraSnapView, OrbitCamera, PITCH_LIMIT, angle_between_views, camera_orbit, camera_snap_to_axis_view, default_camera } from "../src/camera";

const QUARTER_TURN = Math.PI / 2;
const TOP = PITCH_LIMIT;
const BOTTOM = -PITCH_LIMIT;
const front: CameraSnapView = { yaw: 0, pitch: 0 };
const right: CameraSnapView = { yaw: QUARTER_TURN, pitch: 0 };
const back: CameraSnapView = { yaw: 2 * QUARTER_TURN, pitch: 0 };
const left: CameraSnapView = { yaw: 3 * QUARTER_TURN, pitch: 0 };
const top_front: CameraSnapView = { yaw: 0, pitch: TOP };

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (!ok) failures++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : `: ${detail}`}`);
}

// The state the page starts with.
function start_state(): CameraSnapState {
  return { earlier_snap_views: [right], current_snap_view: front, free_view_before_snap: null };
}
function camera_at(yaw: number, pitch: number): OrbitCamera {
  return { ...default_camera(), yaw, pitch };
}
function view_text(view: CameraSnapView): string {
  return `yaw ${view.yaw.toFixed(3)} pitch ${view.pitch.toFixed(3)}`;
}
function same(a: CameraSnapView, b: CameraSnapView): boolean {
  return Math.abs(a.yaw - b.yaw) < 1e-12 && Math.abs(a.pitch - b.pitch) < 1e-12;
}
// Press A and check where the camera went.
function press(label: string, camera: OrbitCamera, state: CameraSnapState, expected: CameraSnapView): void {
  camera_snap_to_axis_view(camera, state);
  const got = { yaw: camera.yaw, pitch: camera.pitch };
  check(label, same(got, expected) && same(state.current_snap_view, got), `got ${view_text(got)}, expected ${view_text(expected)}`);
}

// Snapping from a free angle, as before.
press("far from the current view: to the nearest quarter turn", camera_at(1.0, 0.2), start_state(), right);
press("drifted right of front: one quarter turn on", camera_at(0.3, 0.1), start_state(), right);
press("yaw 6.2 from front: a quarter turn the short way", camera_at(6.2, 0), start_state(), left);
press("yaw -0.3 (unwrapped) from front: a quarter turn the short way", camera_at(-0.3, 0.1), start_state(), left);
press("pitch 1.0: top", camera_at(0.2, 1.0), start_state(), top_front);
press("pitch -1.0: bottom", camera_at(1.4, -1.0), start_state(), { yaw: QUARTER_TURN, pitch: BOTTOM });
press("pitch drift up from level only re-levels", camera_at(0.05, 0.3), start_state(), front);
press("default camera, first press: front level", default_camera(), start_state(), front);
{
  const state = start_state();
  state.current_snap_view = top_front;
  press("drift down from top: level", camera_at(0.05, TOP - 0.3), state, front);
}
{
  const state = start_state();
  state.current_snap_view = top_front;
  press("yaw drift at top: a quarter turn, still top", camera_at(0.4, TOP - 0.1), state, { yaw: QUARTER_TURN, pitch: TOP });
}

// On a snap view: back to a recent one.
{
  const camera = camera_at(0, 0);
  const state = start_state();
  press("on front at the start: to right (the starting earlier view)", camera, state, right);
  press("again: back to front", camera, state, front);
  press("again: right again (A toggles between two neighbours)", camera, state, right);
}
{
  const camera = camera_at(0.1, 1.0);
  const state = start_state();
  press("to top", camera, state, top_front);
  press("on top: back to front", camera, state, front);
  press("on front: top again", camera, state, top_front);
}
// The case that jumped half a turn: front, orbit to near the back, A, A.
{
  const camera = camera_at(0, 0);
  const state = start_state();
  camera.yaw = 2.9;
  press("orbit from front to near the back: back", camera, state, back);
  press("on back: front is half a turn away, so a quarter turn toward where the camera was (right)", camera, state, right);
  press("on right: back to back", camera, state, back);
}
// Front, right, back by steps: A on back goes to right, not front.
{
  const camera = camera_at(0.3, 0);
  const state = start_state();
  press("drift right of front: right", camera, state, right);
  camera.yaw = QUARTER_TURN + 0.3;
  press("drift right of right: back", camera, state, back);
  press("on back: the most recent near view, right", camera, state, right);
}

// Never more than a quarter turn in one press: random orbits and presses.
{
  let seed = 12345;
  const random = (): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  let worst = 0;
  let worst_text = "";
  for (let run = 0; run < 200; run++) {
    const camera = default_camera();
    const state = start_state();
    for (let step = 0; step < 50; step++) {
      if (random() < 0.4) camera_orbit(camera, (random() - 0.5) * 2 * Math.PI, (random() - 0.5) * Math.PI);
      const before = { yaw: camera.yaw, pitch: camera.pitch };
      camera_snap_to_axis_view(camera, state);
      const angle = angle_between_views(before, camera);
      if (angle > worst) {
        worst = angle;
        worst_text = `${view_text(before)} -> ${view_text(camera)}`;
      }
    }
  }
  check("no press turns the view more than a quarter turn (10000 presses)", worst <= QUARTER_TURN + 1e-9, `worst ${(worst * 180 / Math.PI).toFixed(1)} deg, ${worst_text}`);
}

console.log(failures === 0 ? "all checks pass" : `${failures} FAILED`);
if (failures > 0) process.exit(1);
