// Browser check of plan-bones-as-imported-meshes.md step 2: the main model's page
// (skull-draw, no imported meshes) against a page on the trial document
// (tmp-imported-meshes-trial, a copy of the main model with a list of imported meshes), in
// the same layer states and from the same cameras. For each: the triangle count of each
// reference mesh on the GPU (debug_uploaded_reference_mesh_triangle_counts) and a picture
// without the lines (debug_draw_without_lines), read straight from the canvas. Then
// pictures with the differing pixels painted magenta: trial against main model, and the
// trial with its mirror on against off.
// Read only: every non-GET request is aborted, the saved view settings and view state are
// answered as empty (both pages open on their record's defaults), fresh browser profile.
// The trial page is a temporary record in drawing_pages.ts, not committed: a copy of the
// skull-draw record with page_name "tmp-imported-meshes-trial-draw" and document_name
// "tmp-imported-meshes-trial" (made by tmp/make_imported_meshes_trial_document.ts).
// Usage (from tablet/, a dev server of this checkout on <port>):
//   node tmp/capture_imported_meshes_pictures.mjs <port> <output directory>
import fs from "node:fs";
import path from "node:path";
import puppeteer from "file:///C:/Users/vodan/AppData/Roaming/npm/node_modules/@mermaid-js/mermaid-cli/node_modules/puppeteer/lib/puppeteer/puppeteer.js";

const [port, output_directory] = process.argv.slice(2);
fs.mkdirSync(output_directory, { recursive: true });

const PAGES = { main_model: "skull-draw", trial: "tmp-imported-meshes-trial-draw" };
// Framed on the body skeleton (world units: x -0.33..0.33, y -1.56..-0.03, z -0.06..0.37).
const CAMERAS = {
  front: { pivot: { x: 0, y: -0.8, z: 0.15 }, distance: 2.1, yaw: 0, pitch: 0 },
  pelvis_three_quarter: { pivot: { x: 0, y: -0.85, z: 0.12 }, distance: 0.9, yaw: 0.6, pitch: 0.25 },
};
// Layer states: the active layer, the layers whose eye is on, the "mirror" switch.
const LAYER_STATES = {
  skull_layer: { active_layer: "skull", eyes_on: [], mirror_on: true },
  skull_layer_mirror_off: { active_layer: "skull", eyes_on: [], mirror_on: false },
  all_body_layers: { active_layer: "skull", eyes_on: ["arm", "leg"], mirror_on: true },
  arm_layer_alone: { active_layer: "arm", eyes_on: [], mirror_on: true },
  leg_layer_alone: { active_layer: "leg", eyes_on: [], mirror_on: true },
};

const browser = await puppeteer.launch({
  executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true,
  args: ["--use-angle=d3d11", "--ignore-gpu-blocklist", "--enable-gpu", "--window-size=1280,800"],
});
const blocked_requests = [];
const results = {};

async function open_page(page_name) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() !== "GET") {
      blocked_requests.push(`${page_name}: ${request.method()} ${url.pathname}`);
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
    if (message.type() === "error") console.log(`${page_name} page error:`, message.text());
  });
  await page.goto(`http://localhost:${port}/draw/?page=${page_name}`, { waitUntil: "load" });
  await page.waitForFunction(() => window.tablet_document?.strokes?.length > 0 && typeof window.debug_uploaded_reference_mesh_triangle_counts === "function", { timeout: 30000 });
  return page;
}

// Sets the layer panel and the mirror switch through their buttons, then waits until the
// reference meshes on the GPU stay the same for a second (the loads have arrived).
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
  }));
}

// The picture without the lines, read in the same task as the frame.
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
    window.debug_draw_without_lines();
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
// magenta (b = null: `a` as it is). Made in a blank page's canvas.
async function write_png(canvas_page, file_name, a, b) {
  const { png_base64, differing_pixel_count } = await canvas_page.evaluate((a, b) => {
    const decode = (base64) => Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
    const a_pixels = decode(a.rgba_base64);
    const b_pixels = b === null ? null : decode(b.rgba_base64);
    const out = new Uint8ClampedArray(a_pixels.length);
    let differing_pixel_count = 0;
    for (let row = 0; row < a.height; row++) {
      for (let column = 0; column < a.width; column++) {
        const from = (row * a.width + column) * 4;
        const to = ((a.height - 1 - row) * a.width + column) * 4; // readPixels is bottom row first
        let is_different = false;
        if (b_pixels !== null) {
          for (let channel = 0; channel < 3; channel++) if (Math.abs(a_pixels[from + channel] - b_pixels[from + channel]) > 8) is_different = true;
        }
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
    return { png_base64: canvas.toDataURL("image/png").split(",")[1], differing_pixel_count };
  }, a, b);
  fs.writeFileSync(path.join(output_directory, file_name), Buffer.from(png_base64, "base64"));
  return differing_pixel_count;
}

try {
  const pictures = {};
  for (const [page_label, page_name] of Object.entries(PAGES)) {
    const page = await open_page(page_name);
    for (const [state_name, layer_state] of Object.entries(LAYER_STATES)) {
      const state = await set_layer_state(page, layer_state);
      results[`${page_label} ${state_name}`] = state;
      console.log(`${page_label}\t${state_name}\t${state.layer_panel}\tmirror ${state.mirror_on ? "on" : "off"}\ttriangles per mesh ${JSON.stringify(state.triangle_counts)}\ttotal ${state.triangle_counts.reduce((sum, count) => sum + count, 0)}`);
      for (const [camera_name, camera_setting] of Object.entries(CAMERAS)) {
        pictures[`${page_label}.${state_name}.${camera_name}`] = await read_picture(page, camera_setting);
      }
    }
    await page.close();
  }
  const canvas_page = await browser.newPage();
  for (const state_name of Object.keys(LAYER_STATES)) {
    for (const camera_name of Object.keys(CAMERAS)) {
      const trial = pictures[`trial.${state_name}.${camera_name}`];
      const main_model = pictures[`main_model.${state_name}.${camera_name}`];
      await write_png(canvas_page, `trial.${state_name}.${camera_name}.png`, trial, null);
      await write_png(canvas_page, `main_model.${state_name}.${camera_name}.png`, main_model, null);
      const differing_pixel_count = await write_png(canvas_page, `difference.trial_against_main_model.${state_name}.${camera_name}.png`, trial, main_model);
      console.log(`difference trial against main model\t${state_name}\t${camera_name}\t${differing_pixel_count} pixels of ${trial.width * trial.height}`);
    }
  }
  for (const camera_name of Object.keys(CAMERAS)) {
    for (const page_label of Object.keys(PAGES)) {
      const differing_pixel_count = await write_png(canvas_page, `difference.${page_label}_mirror_on_against_off.${camera_name}.png`, pictures[`${page_label}.skull_layer.${camera_name}`], pictures[`${page_label}.skull_layer_mirror_off.${camera_name}`]);
      console.log(`difference ${page_label} mirror on against off (skull layer)\t${camera_name}\t${differing_pixel_count} pixels`);
    }
  }
  console.log(`blocked requests: ${JSON.stringify(blocked_requests)}`);
} finally {
  await browser.close();
}
