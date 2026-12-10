// Pictures of the body landmark points (tmp/add_body_landmark_points.ts) in the draw page:
// the bones shown (skull layer active, arm and leg layers' eyes on, skin off), and every
// named vertex of the page's document whose name is in LANDMARK_NAMES ringed in magenta
// with its name. The rings are drawn over the picture, not depth-tested: a joint centre is
// inside the bone, so the ring shows where it is even behind bone. The positions are read
// from the page's own document (what the app read), not from the script's table.
// Each close region is taken from the front and from the side (a single view cannot show
// a depth error). Side views have the mirror switch off, so the other side's limbs do not
// cover the stored side.
// Starts its own dev server of this checkout on <port> (the worktree config,
// tmp/vite_worktree_dev_server.config.ts) and stops it at the end. Every non-GET request is
// aborted, so nothing is saved. Needs a draw page record whose document is the output of
// add_body_landmark_points.ts (a temporary record in src/drawing_pages.ts, not committed;
// with patches_shaded_at_start false, else the shaded trunk patches cover the sternum).
// Environment: PUPPETEER_MODULE_PATH (path of puppeteer's lib/puppeteer/puppeteer.js) and
// CHROME_EXECUTABLE_PATH (the Chrome to run).
// Usage (from tablet/):
//   node tmp/capture_body_landmark_pictures.mjs <port> <output directory> <page> [<file prefix> [<view>,<view>,...]]
// Files are <output directory>/<file prefix>.<view>.png; the prefix defaults to
// body-landmarks, the views to all of VIEWS. (The one-fit trial, tmp/try_one_fit_head_and_body.ts,
// uses prefix one-fit.<run> and views body_front,body_side.)
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

const [port, output_directory, page_name, file_prefix_argument, view_names_argument] = process.argv.slice(2);
if (page_name === undefined) throw new Error("usage: node tmp/capture_body_landmark_pictures.mjs <port> <output directory> <page> [<file prefix> [<view>,<view>,...]]");
const file_prefix = file_prefix_argument ?? "body-landmarks";
const puppeteer_module_path = process.env.PUPPETEER_MODULE_PATH;
const chrome_executable_path = process.env.CHROME_EXECUTABLE_PATH;
if (puppeteer_module_path === undefined || chrome_executable_path === undefined) throw new Error("set PUPPETEER_MODULE_PATH and CHROME_EXECUTABLE_PATH");
const { default: puppeteer } = await import(pathToFileURL(puppeteer_module_path).href);
fs.mkdirSync(output_directory, { recursive: true });

const LANDMARK_NAMES = [
  "pit_of_neck", "breastbone_lower_end", "navel_height", "crotch", "neck_base_back", "coccyx_tip",
  "shoulder_joint", "elbow", "wrist", "middle_finger_tip", "collarbone_outer_end", "lowest_rib_side",
  "iliac_crest_top", "hip_joint", "knee", "ankle", "heel", "big_toe_tip",
];

// World units (meters), stored side +x. yaw 0 = from the front, yaw pi/2 = from the side,
// yaw pi = from the back. `points`: the landmarks ringed in the view (all when absent), so
// the labels of the others do not cover them.
const FRONT = 0;
const SIDE = Math.PI / 2;
const BACK = Math.PI;
const TRUNK_POINTS = ["pit_of_neck", "breastbone_lower_end", "collarbone_outer_end", "shoulder_joint", "lowest_rib_side"];
const PELVIS_POINTS = ["navel_height", "iliac_crest_top", "hip_joint", "crotch", "coccyx_tip"];
const ARM_POINTS = ["shoulder_joint", "elbow", "wrist"];
const VIEWS = {
  body_front: { pivot: { x: 0, y: -0.78, z: 0.1 }, distance: 2.4, yaw: FRONT, pitch: 0, mirror_on: true },
  body_side: { pivot: { x: 0, y: -0.78, z: 0.1 }, distance: 2.4, yaw: SIDE, pitch: 0, mirror_on: false },
  shoulder_chest_front: { pivot: { x: 0.08, y: -0.25, z: 0.06 }, distance: 0.75, yaw: FRONT, pitch: 0, mirror_on: true, points: TRUNK_POINTS },
  shoulder_chest_side: { pivot: { x: 0.08, y: -0.25, z: 0.06 }, distance: 0.75, yaw: SIDE, pitch: 0, mirror_on: false, points: TRUNK_POINTS },
  neck_back_back: { pivot: { x: 0.03, y: -0.16, z: -0.03 }, distance: 0.45, yaw: BACK, pitch: 0, mirror_on: true, points: ["neck_base_back", "collarbone_outer_end", "shoulder_joint"] },
  neck_back_side: { pivot: { x: 0.03, y: -0.16, z: -0.03 }, distance: 0.45, yaw: SIDE, pitch: 0, mirror_on: false, points: ["neck_base_back", "pit_of_neck"] },
  arm_front: { pivot: { x: 0.2, y: -0.5, z: 0.06 }, distance: 0.8, yaw: FRONT, pitch: 0, mirror_on: true, points: ARM_POINTS },
  arm_side: { pivot: { x: 0.2, y: -0.5, z: 0.06 }, distance: 0.8, yaw: SIDE, pitch: 0, mirror_on: false, points: ARM_POINTS },
  waist_pelvis_hip_front: { pivot: { x: 0.05, y: -0.63, z: 0.08 }, distance: 0.7, yaw: FRONT, pitch: 0, mirror_on: true, points: PELVIS_POINTS },
  waist_pelvis_hip_side: { pivot: { x: 0.05, y: -0.63, z: 0.08 }, distance: 0.7, yaw: SIDE, pitch: 0, mirror_on: false, points: PELVIS_POINTS },
  knee_front: { pivot: { x: 0.074, y: -1.14, z: 0.141 }, distance: 0.35, yaw: FRONT, pitch: 0, mirror_on: true, points: ["knee"] },
  knee_side: { pivot: { x: 0.074, y: -1.14, z: 0.141 }, distance: 0.35, yaw: SIDE, pitch: 0, mirror_on: false, points: ["knee"] },
  foot_front: { pivot: { x: 0.08, y: -1.5, z: 0.25 }, distance: 0.45, yaw: FRONT, pitch: 0, mirror_on: true, points: ["ankle", "heel", "big_toe_tip"] },
  foot_side: { pivot: { x: 0.08, y: -1.5, z: 0.25 }, distance: 0.45, yaw: SIDE, pitch: 0, mirror_on: false, points: ["ankle", "heel", "big_toe_tip"] },
  hand_front: { pivot: { x: 0.27, y: -0.78, z: 0.17 }, distance: 0.45, yaw: FRONT, pitch: 0, mirror_on: true, points: ["wrist", "middle_finger_tip"] },
  hand_side: { pivot: { x: 0.27, y: -0.78, z: 0.17 }, distance: 0.45, yaw: SIDE, pitch: 0, mirror_on: false, points: ["wrist", "middle_finger_tip"] },
};
const view_names = view_names_argument === undefined ? Object.keys(VIEWS) : view_names_argument.split(",");
for (const view_name of view_names) {
  if (!(view_name in VIEWS)) throw new Error(`no view ${view_name}; the views are ${Object.keys(VIEWS).join(", ")}`);
}
// Layer state: the active layer, the layers whose eye is on.
const LAYER_STATE = { active_layer: "skull", eyes_on: ["arm", "leg"] };

const server = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "--config", "tmp/vite_worktree_dev_server.config.ts", "--configLoader", "runner", "--port", port, "--strictPort"], { stdio: "ignore" });
console.log(`dev server started, process id ${server.pid}, port ${port}`);
let browser = null;
try {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(`http://localhost:${port}/draw/?page=${page_name}`);
      if (response.ok) break;
    } catch {}
    if (attempt > 100) throw new Error("the dev server did not come up");
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  browser = await puppeteer.launch({
    executablePath: chrome_executable_path,
    headless: true,
    args: ["--use-angle=d3d11", "--ignore-gpu-blocklist", "--enable-gpu", "--window-size=1280,800"],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() !== "GET") {
      console.log(`aborted ${request.method()} ${url.pathname}`);
      return request.abort();
    }
    if (url.pathname.startsWith("/api/page-view-settings/") || url.pathname.startsWith("/api/view-state/")) return request.respond({ status: 200, contentType: "application/json", body: "{}" });
    request.continue();
  });
  page.on("pageerror", (error) => console.log(`page error: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") console.log(`console error: ${message.text()}`);
  });
  await page.goto(`http://localhost:${port}/draw/?page=${page_name}`, { waitUntil: "load" });
  await page.waitForFunction(() => window.tablet_document?.strokes?.length > 0 && typeof window.debug_uploaded_reference_mesh_triangle_counts === "function", { timeout: 60000 });

  const landmark_vertices = await page.evaluate((landmark_names) => window.tablet_document.vertices.filter((vertex) => landmark_names.includes(vertex.name)), LANDMARK_NAMES);
  console.log(`landmark vertices in the page's document: ${landmark_vertices.length} of ${LANDMARK_NAMES.length}`);
  for (const vertex of landmark_vertices) console.log(`  ${vertex.id} ${vertex.name} ${JSON.stringify(vertex.position)}`);
  if (landmark_vertices.length !== LANDMARK_NAMES.length) throw new Error("not every landmark is in the page's document");

  // Sets the layer panel and the mirror switch through their buttons, then waits until the
  // reference meshes on the GPU stay the same for a second and a half.
  async function set_layer_state(mirror_on) {
    await page.evaluate((layer_state, mirror_on) => {
      const rows = [...document.querySelectorAll("#layer_panel .layer_panel_row")];
      const row_of = (layer) => rows.find((row) => row.querySelector(".layer_panel_name").textContent.trim() === layer);
      row_of(layer_state.active_layer).querySelector(".layer_panel_name").click();
      for (const row of rows) {
        const layer = row.querySelector(".layer_panel_name").textContent.trim();
        if (layer === layer_state.active_layer) continue;
        const eye = row.querySelector(".layer_panel_eye");
        const eye_is_on = eye.classList.contains("armed");
        if (eye_is_on !== layer_state.eyes_on.includes(layer)) eye.click();
      }
      const mirror_button = document.getElementById("mirror_button");
      if (mirror_button.classList.contains("armed") !== mirror_on) mirror_button.click();
    }, LAYER_STATE, mirror_on);
    let last_counts = "";
    let stable_since = Date.now();
    while (Date.now() - stable_since <= 1500) {
      const counts = await page.evaluate(() => {
        window.debug_request_render();
        window.debug_render_now();
        return JSON.stringify(window.debug_uploaded_reference_mesh_triangle_counts());
      });
      if (counts !== last_counts) {
        last_counts = counts;
        stable_since = Date.now();
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return last_counts;
  }

  for (const view_name of view_names) {
    const view = VIEWS[view_name];
    const triangle_counts = await set_layer_state(view.mirror_on);
    const png_base64 = await page.evaluate(async (view, landmark_vertices) => {
      const { camera_world_to_screen } = await import("/src/camera.ts");
      const camera = window.debug_camera;
      window.debug_set_hover_screen(null);
      camera.pivot = { ...view.pivot };
      camera.distance = view.distance;
      camera.yaw = view.yaw;
      camera.pitch = view.pitch;
      window.debug_request_render();
      window.debug_render_now();
      const canvas = document.querySelector("canvas");
      const gl = canvas.getContext("webgl");
      const pixels = new Uint8Array(canvas.width * canvas.height * 4);
      gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      const out = new Uint8ClampedArray(pixels.length);
      for (let row = 0; row < canvas.height; row++) {
        const from = row * canvas.width * 4;
        const to = (canvas.height - 1 - row) * canvas.width * 4; // readPixels is bottom row first
        out.set(pixels.subarray(from, from + canvas.width * 4), to);
      }
      for (let i = 3; i < out.length; i += 4) out[i] = 255;
      const picture = document.createElement("canvas");
      picture.width = canvas.width;
      picture.height = canvas.height;
      const context = picture.getContext("2d");
      context.putImageData(new ImageData(out, canvas.width, canvas.height), 0, 0);
      const pixels_per_client_pixel = canvas.width / canvas.clientWidth;
      context.font = "bold 13px sans-serif";
      for (const vertex of landmark_vertices) {
        if (view.points !== undefined && !view.points.includes(vertex.name)) continue;
        const screen = camera_world_to_screen(camera, vertex.position, canvas.clientWidth, canvas.clientHeight);
        if (screen === null) continue;
        const x = screen.x * pixels_per_client_pixel;
        const y = screen.y * pixels_per_client_pixel;
        context.strokeStyle = "#ff00ff";
        context.lineWidth = 2;
        context.beginPath();
        context.arc(x, y, 9, 0, 2 * Math.PI);
        context.stroke();
        context.fillStyle = "#ff00ff";
        context.fillRect(x - 1, y - 1, 3, 3);
        context.lineWidth = 3;
        context.strokeStyle = "#000000";
        context.strokeText(vertex.name, x + 12, y + 4);
        context.fillStyle = "#ffff66";
        context.fillText(vertex.name, x + 12, y + 4);
      }
      return picture.toDataURL("image/png").split(",")[1];
    }, view, landmark_vertices);
    const file_path = path.join(output_directory, `${file_prefix}.${view_name}.png`);
    fs.writeFileSync(file_path, Buffer.from(png_base64, "base64"));
    console.log(`wrote ${file_path} (mirror ${view.mirror_on ? "on" : "off"}; reference triangles ${triangle_counts})`);
  }
} finally {
  if (browser !== null) await browser.close();
  server.kill();
  console.log(`dev server process ${server.pid} stopped`);
}
