// Browser check of plan-remove-bone-parts-from-main-model.md step 1: draw page `before`
// against draw page `after` as the user sees them, lines and patches ON (unlike
// tmp/capture_two_pages_pictures.mjs, which draws without lines: here the difference IS the
// lines and patches). All body layers on (skull active, skin, arm and leg eyes on), mirror
// on. Views: the body from the front, the side and three-quarter, closer views of one leg and
// one hand, and the head alone (framed so that no arm or leg line is in the picture: there no
// pixel should differ). For each view: a picture of `before`, of `after`, and of `after` with
// the pixels that differ from `before` painted magenta; the count of differing pixels both
// above 8 in a channel and at all (threshold 0).
// Then the frame time while the camera turns, leg layer active, on each page: a real mouse
// drag on an empty spot of the canvas (the pen orbit, camera-only frames, drawn by the page's
// own requestAnimationFrame), read from the page's own timings (debug_frame_timings,
// `frame.total`: the CPU time of render_now, not the GPU's); and a synchronous loop that
// turns the camera, draws a full frame (debug_render_now) and reads one pixel back (so the
// GPU has finished), wall time per frame.
// Nearly read only: every non-GET request puppeteer sees is aborted, the saved view settings
// and view state are answered as empty (both pages open on their record's defaults), fresh
// browser profile. But the view state save made as the page closes gets past the
// interception: on 2026-12-10 the server wrote view_state/<page>.json for both pages (the
// camera, nothing of the document). Run it on temporary pages only.
// The pages are temporary records in drawing_pages.ts, not committed.
// Usage (from tablet/, a dev server of this checkout on <port>):
//   node tmp/capture_lines_on_pictures.mjs <port> <output directory> <page before> <page after>
import fs from "node:fs";
import path from "node:path";
import puppeteer from "file:///C:/Users/vodan/AppData/Roaming/npm/node_modules/@mermaid-js/mermaid-cli/node_modules/puppeteer/lib/puppeteer/puppeteer.js";

const [port, output_directory, page_before, page_after] = process.argv.slice(2);
if (page_after === undefined) throw new Error("usage: node tmp/capture_lines_on_pictures.mjs <port> <output directory> <page before> <page after>");
fs.mkdirSync(output_directory, { recursive: true });

const PAGES = { before: page_before, after: page_after };
// World units (meters), the stored side is +x. Framed on the body skeleton (x -0.33..0.33,
// y -1.56..-0.03), the left leg's knee and shin (femur y -1.14..-0.71, tibia y -1.48..-1.15,
// x 0.04..0.15), the left hand (x 0.23..0.33, y -0.86..-0.71) and the head (the skull's head
// part and the skin, y about -0.09..0.13; the arm lines start at y -0.50).
const CAMERAS = {
  body_front: { pivot: { x: 0, y: -0.75, z: 0.12 }, distance: 2.3, yaw: 0, pitch: 0 },
  body_side: { pivot: { x: 0, y: -0.75, z: 0.12 }, distance: 2.3, yaw: Math.PI / 2, pitch: 0 },
  body_three_quarter: { pivot: { x: 0, y: -0.75, z: 0.12 }, distance: 2.3, yaw: 0.6, pitch: 0.25 },
  leg_closer: { pivot: { x: 0.09, y: -1.12, z: 0.15 }, distance: 0.9, yaw: 0.6, pitch: 0.1 },
  hand_closer: { pivot: { x: 0.28, y: -0.78, z: 0.17 }, distance: 0.45, yaw: 0.6, pitch: 0.1 },
  head_only_front: { pivot: { x: 0, y: 0.02, z: 0.03 }, distance: 0.45, yaw: 0, pitch: 0 },
  head_only_side: { pivot: { x: 0, y: 0.02, z: 0.03 }, distance: 0.45, yaw: Math.PI / 2, pitch: 0 },
};
// Layer states: the active layer, the layers whose eye is on, the "mirror" switch.
const PICTURE_LAYER_STATE = { active_layer: "skull", eyes_on: ["skin", "arm", "leg"], mirror_on: true };
const TIMING_LAYER_STATE = { active_layer: "leg", eyes_on: ["skull", "skin", "arm"], mirror_on: true };
const ORBIT_DRAG_MOVES = 80;
const SYNCHRONOUS_FRAMES = 40;

const browser = await puppeteer.launch({
  executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true,
  args: ["--use-angle=d3d11", "--ignore-gpu-blocklist", "--enable-gpu", "--window-size=1280,800"],
});
const blocked_requests = [];
const console_errors = [];

async function open_page(page_label, page_name) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() !== "GET") {
      blocked_requests.push(`${page_label}: ${request.method()} ${url.pathname}`);
      request.abort();
      return;
    }
    if (url.pathname.startsWith("/api/page-view-settings/") || url.pathname.startsWith("/api/view-state/")) {
      request.respond({ status: 200, contentType: "application/json", body: "{}" });
      return;
    }
    request.continue();
  });
  page.on("console", (message) => {
    if (message.type() === "error") console_errors.push(`${page_label} console error: ${message.text()} ${JSON.stringify(message.location())}`);
  });
  page.on("pageerror", (error) => console_errors.push(`${page_label} page error: ${error.message}`));
  page.on("dialog", async (dialog) => {
    console_errors.push(`${page_label} dialog: ${dialog.message()}`);
    await dialog.dismiss();
  });
  await page.goto(`http://localhost:${port}/draw/?page=${page_name}`, { waitUntil: "load" });
  await page.waitForFunction(() => window.tablet_document?.strokes?.length > 0 && typeof window.debug_uploaded_reference_mesh_triangle_counts === "function", { timeout: 60000 });
  return page;
}

// Sets the layer panel and the mirror switch through their buttons, then waits until the
// reference meshes on the GPU stay the same for a second and a half (the loads have arrived).
async function set_layer_state(page, layer_state) {
  await page.evaluate((layer_state) => {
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
    if (mirror_button.classList.contains("armed") !== layer_state.mirror_on) mirror_button.click();
  }, layer_state);
  let last_counts = "";
  let stable_since = Date.now();
  for (;;) {
    const counts = await page.evaluate(() => {
      window.debug_request_render();
      window.debug_render_now();
      return JSON.stringify(window.debug_uploaded_reference_mesh_triangle_counts());
    });
    if (counts !== last_counts) {
      last_counts = counts;
      stable_since = Date.now();
    }
    if (Date.now() - stable_since > 1500) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return page.evaluate(() => ({
    triangle_counts: window.debug_uploaded_reference_mesh_triangle_counts(),
    layer_panel: [...document.querySelectorAll("#layer_panel .layer_panel_row")].map((row) => `${row.querySelector(".layer_panel_name").textContent.trim()}${row.querySelector(".layer_panel_name").classList.contains("active") ? "*" : ""}:${row.querySelector(".layer_panel_eye").classList.contains("armed") ? "eye on" : "eye off"}`).join(" "),
    mirror_on: document.getElementById("mirror_button").classList.contains("armed"),
    stroke_count: window.tablet_document.strokes.length,
    patch_count: window.tablet_document.patches.length,
  }));
}

// The picture as the page draws it (lines and patches on), read in the same task as the frame.
async function read_picture(page, camera_setting) {
  return page.evaluate((camera_setting) => {
    const camera = window.debug_camera;
    window.debug_set_hover_screen(null);
    camera.pivot = { ...camera_setting.pivot };
    camera.distance = camera_setting.distance;
    camera.yaw = camera_setting.yaw;
    camera.pitch = camera_setting.pitch;
    window.debug_request_render();
    window.debug_render_now();
    const canvas = document.querySelector("canvas");
    const gl = canvas.getContext("webgl");
    const pixels = new Uint8Array(canvas.width * canvas.height * 4);
    gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let binary = "";
    for (let i = 0; i < pixels.length; i += 0x8000) binary += String.fromCharCode(...pixels.subarray(i, i + 0x8000));
    return { width: canvas.width, height: canvas.height, rgba_base64: btoa(binary) };
  }, camera_setting);
}

// A PNG of picture `a`, its pixels that differ from `b` by more than 8 in a channel painted
// magenta (b = null: `a` as it is). Made in a blank page's canvas. Returns the count of pixels
// differing by more than 8 and the count differing at all.
async function write_png(canvas_page, file_name, a, b) {
  const { png_base64, differing_pixel_count, differing_at_all_pixel_count } = await canvas_page.evaluate((a, b) => {
    const decode = (base64) => Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
    const a_pixels = decode(a.rgba_base64);
    const b_pixels = b === null ? null : decode(b.rgba_base64);
    const out = new Uint8ClampedArray(a_pixels.length);
    let differing_pixel_count = 0;
    let differing_at_all_pixel_count = 0;
    for (let row = 0; row < a.height; row++) {
      for (let column = 0; column < a.width; column++) {
        const from = (row * a.width + column) * 4;
        const to = ((a.height - 1 - row) * a.width + column) * 4; // readPixels is bottom row first
        let is_different = false;
        let is_different_at_all = false;
        if (b_pixels !== null) {
          for (let channel = 0; channel < 3; channel++) {
            const channel_difference = Math.abs(a_pixels[from + channel] - b_pixels[from + channel]);
            if (channel_difference > 8) is_different = true;
            if (channel_difference > 0) is_different_at_all = true;
          }
        }
        if (is_different_at_all) differing_at_all_pixel_count++;
        if (is_different) {
          differing_pixel_count++;
          out.set([255, 0, 255, 255], to);
        } else {
          out.set([a_pixels[from], a_pixels[from + 1], a_pixels[from + 2], 255], to);
        }
      }
    }
    const canvas = document.createElement("canvas");
    canvas.width = a.width;
    canvas.height = a.height;
    canvas.getContext("2d").putImageData(new ImageData(out, a.width, a.height), 0, 0);
    return { png_base64: canvas.toDataURL("image/png").split(",")[1], differing_pixel_count, differing_at_all_pixel_count };
  }, a, b);
  fs.writeFileSync(path.join(output_directory, file_name), Buffer.from(png_base64, "base64"));
  return { differing_pixel_count, differing_at_all_pixel_count };
}

// Frame time while the camera turns (see the top of the file).
async function measure_frame_times(page) {
  await page.evaluate((camera_setting) => {
    const camera = window.debug_camera;
    camera.pivot = { ...camera_setting.pivot };
    camera.distance = camera_setting.distance;
    camera.yaw = camera_setting.yaw;
    camera.pitch = camera_setting.pitch;
    window.debug_request_render();
    window.debug_render_now();
  }, CAMERAS.body_front);
  const two_animation_frames = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await two_animation_frames();
  // The pen orbit: press on an empty spot right of the body, drag left.
  const box = await (await page.$("canvas")).boundingBox();
  const start_x = box.x + box.width * 0.85;
  const start_y = box.y + box.height * 0.5;
  await page.mouse.move(start_x, start_y);
  await page.mouse.down();
  await page.evaluate(() => window.debug_reset_frame_timings());
  const yaw_before = await page.evaluate(() => window.debug_camera.yaw);
  const drag_started_ms = Date.now();
  for (let move = 1; move <= ORBIT_DRAG_MOVES; move++) {
    await page.mouse.move(start_x - move * 6, start_y);
    await two_animation_frames();
  }
  const drag_wall_ms = Date.now() - drag_started_ms;
  const orbit_timings = await page.evaluate(() => JSON.parse(JSON.stringify(window.debug_frame_timings())));
  const yaw_after = await page.evaluate(() => window.debug_camera.yaw);
  await page.mouse.up();
  // The synchronous loop: full frames, the GPU finished by a one-pixel read.
  const synchronous = await page.evaluate((frame_count) => {
    const camera = window.debug_camera;
    const gl = document.querySelector("canvas").getContext("webgl");
    const pixel = new Uint8Array(4);
    window.debug_set_hover_screen(null);
    window.debug_render_now();
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    const frame_ms = [];
    for (let frame = 0; frame < frame_count; frame++) {
      camera.yaw += 0.02;
      const started_ms = performance.now();
      window.debug_render_now();
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      frame_ms.push(performance.now() - started_ms);
    }
    return frame_ms;
  }, SYNCHRONOUS_FRAMES);
  const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const frame_total_ms = orbit_timings.milliseconds_by_part["frame.total"] ?? 0;
  return {
    orbit_frames: orbit_timings.frame_count,
    orbit_camera_requests: orbit_timings.camera_request_count,
    orbit_full_requests: orbit_timings.full_request_count,
    orbit_frame_total_ms_per_frame: orbit_timings.frame_count === 0 ? null : frame_total_ms / orbit_timings.frame_count,
    orbit_yaw_turned: yaw_after - yaw_before,
    orbit_drag_wall_ms_per_move: drag_wall_ms / ORBIT_DRAG_MOVES,
    synchronous_full_frame_ms_median: median(synchronous),
    synchronous_full_frame_ms_mean: mean(synchronous),
    synchronous_full_frame_ms_min: Math.min(...synchronous),
    synchronous_full_frame_ms_max: Math.max(...synchronous),
  };
}

try {
  const pictures = {};
  const frame_times = {};
  for (const [page_label, page_name] of Object.entries(PAGES)) {
    const page = await open_page(page_label, page_name);
    const state = await set_layer_state(page, PICTURE_LAYER_STATE);
    console.log(`${page_label} (${page_name})\tstrokes ${state.stroke_count}, patches ${state.patch_count}\t${state.layer_panel}\tmirror ${state.mirror_on ? "on" : "off"}\ttriangles per mesh ${JSON.stringify(state.triangle_counts)}`);
    for (const [camera_name, camera_setting] of Object.entries(CAMERAS)) {
      pictures[`${page_label}.${camera_name}`] = await read_picture(page, camera_setting);
    }
    const timing_state = await set_layer_state(page, TIMING_LAYER_STATE);
    console.log(`${page_label} timing layer state: ${timing_state.layer_panel}\tmirror ${timing_state.mirror_on ? "on" : "off"}`);
    frame_times[page_label] = await measure_frame_times(page);
    await page.close();
  }
  const canvas_page = await browser.newPage();
  for (const camera_name of Object.keys(CAMERAS)) {
    const picture_before = pictures[`before.${camera_name}`];
    const picture_after = pictures[`after.${camera_name}`];
    await write_png(canvas_page, `${camera_name}.before.png`, picture_before, null);
    await write_png(canvas_page, `${camera_name}.after.png`, picture_after, null);
    const { differing_pixel_count, differing_at_all_pixel_count } = await write_png(canvas_page, `${camera_name}.difference.png`, picture_after, picture_before);
    console.log(`difference\t${camera_name}\t${differing_pixel_count} pixels differ by more than 8, ${differing_at_all_pixel_count} at all, of ${picture_after.width * picture_after.height}`);
  }
  for (const [page_label, times] of Object.entries(frame_times)) console.log(`frame times ${page_label}: ${JSON.stringify(times)}`);
  console.log(`console errors (${console_errors.length}):`);
  for (const line of console_errors) console.log(`  ${line}`);
  console.log(`blocked requests: ${JSON.stringify(blocked_requests)}`);
} finally {
  await browser.close();
}
