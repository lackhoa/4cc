// Browser check of plan-bones-as-imported-meshes.md steps 3 and 4: draw page `a` against draw
// page `b`, all body layers on (skull layer active, arm and leg eyes on, mirror on), from the
// front, the side and three-quarter. For each: the triangle count of each reference mesh on
// the GPU (debug_uploaded_reference_mesh_triangle_counts) and a picture without the lines
// (debug_draw_without_lines), read straight from the canvas. Then a picture of `a` with the
// pixels that differ from `b` painted magenta, and, when any differ, an enlarged crop around
// them.
// Step 3: a = tmp-imported-meshes-trial-draw (the trial document with the large bones in its
// list), b = tmp-imported-meshes-main-copy-draw (the copy of the main model it was made
// from), cameras "body". Step 4 test 3: a = tmp-head-fit-trial-draw (the corrected head with
// its fit and bones near the head), b = tmp-head-fit-trial-without-fits-draw (the same without
// the fit), cameras "head".
// Read only: every non-GET request is aborted, the saved view settings and view state are
// answered as empty (both pages open on their record's defaults), fresh browser profile.
// The pages are temporary records in drawing_pages.ts, not committed.
// Usage (from tablet/, a dev server of this checkout on <port>):
//   node tmp/capture_two_pages_pictures.mjs <port> <output directory> <page a> <page b> <body|head>
import fs from "node:fs";
import path from "node:path";
import puppeteer from "file:///C:/Users/vodan/AppData/Roaming/npm/node_modules/@mermaid-js/mermaid-cli/node_modules/puppeteer/lib/puppeteer/puppeteer.js";

const [port, output_directory, page_a, page_b, camera_set_name] = process.argv.slice(2);
fs.mkdirSync(output_directory, { recursive: true });

const PAGES = { a: page_a, b: page_b };
const CAMERA_SETS = {
  // Framed on the body skeleton (world units: x -0.33..0.33, y -1.56..-0.03, z -0.06..0.37).
  body: {
    front: { pivot: { x: 0, y: -0.75, z: 0.12 }, distance: 2.3, yaw: 0, pitch: 0 },
    side: { pivot: { x: 0, y: -0.75, z: 0.12 }, distance: 2.3, yaw: Math.PI / 2, pitch: 0 },
    three_quarter: { pivot: { x: 0, y: -0.75, z: 0.12 }, distance: 2.3, yaw: 0.6, pitch: 0.25 },
  },
  // Framed on the head, the neck and the top of the chest.
  head: {
    front: { pivot: { x: 0, y: -0.09, z: 0.05 }, distance: 0.75, yaw: 0, pitch: 0 },
    side: { pivot: { x: 0, y: -0.09, z: 0.05 }, distance: 0.75, yaw: Math.PI / 2, pitch: 0 },
    three_quarter: { pivot: { x: 0, y: -0.09, z: 0.05 }, distance: 0.75, yaw: 0.6, pitch: 0.25 },
  },
};
const CAMERAS = CAMERA_SETS[camera_set_name];
// Layer states: the active layer, the layers whose eye is on, the "mirror" switch.
const LAYER_STATES = {
  all_body_layers: { active_layer: "skull", eyes_on: ["arm", "leg"], mirror_on: true },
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
// magenta (b = null: `a` as it is). Made in a blank page's canvas. When pixels differ, also
// writes `crop.<file_name>`: the box around them (padded, at most 400 px a side around its
// middle) enlarged three times.
async function write_png(canvas_page, file_name, a, b) {
  const { png_base64, crop_png_base64, differing_pixel_count } = await canvas_page.evaluate((a, b) => {
    const decode = (base64) => Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
    const a_pixels = decode(a.rgba_base64);
    const b_pixels = b === null ? null : decode(b.rgba_base64);
    const out = new Uint8ClampedArray(a_pixels.length);
    let differing_pixel_count = 0;
    let box = { left: a.width, right: -1, top: a.height, bottom: -1 };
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
          const screen_row = a.height - 1 - row;
          box = { left: Math.min(box.left, column), right: Math.max(box.right, column), top: Math.min(box.top, screen_row), bottom: Math.max(box.bottom, screen_row) };
        } else {
          out.set([a_pixels[from], a_pixels[from + 1], a_pixels[from + 2], 255], to);
        }
      }
    }
    const canvas = document.createElement("canvas");
    canvas.width = a.width;
    canvas.height = a.height;
    canvas.getContext("2d").putImageData(new ImageData(out, a.width, a.height), 0, 0);
    let crop_png_base64 = null;
    if (differing_pixel_count > 0) {
      const middle_x = (box.left + box.right) / 2;
      const middle_y = (box.top + box.bottom) / 2;
      const crop_width = Math.min(400, box.right - box.left + 40);
      const crop_height = Math.min(400, box.bottom - box.top + 40);
      const crop_left = Math.max(0, Math.round(middle_x - crop_width / 2));
      const crop_top = Math.max(0, Math.round(middle_y - crop_height / 2));
      const crop_canvas = document.createElement("canvas");
      crop_canvas.width = crop_width * 3;
      crop_canvas.height = crop_height * 3;
      const crop_context = crop_canvas.getContext("2d");
      crop_context.imageSmoothingEnabled = false;
      crop_context.drawImage(canvas, crop_left, crop_top, crop_width, crop_height, 0, 0, crop_width * 3, crop_height * 3);
      crop_png_base64 = crop_canvas.toDataURL("image/png").split(",")[1];
    }
    return { png_base64: canvas.toDataURL("image/png").split(",")[1], crop_png_base64, differing_pixel_count };
  }, a, b);
  fs.writeFileSync(path.join(output_directory, file_name), Buffer.from(png_base64, "base64"));
  if (crop_png_base64 !== null) fs.writeFileSync(path.join(output_directory, `crop.${file_name}`), Buffer.from(crop_png_base64, "base64"));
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
      const picture_a = pictures[`a.${state_name}.${camera_name}`];
      const picture_b = pictures[`b.${state_name}.${camera_name}`];
      await write_png(canvas_page, `${page_a}.${state_name}.${camera_name}.png`, picture_a, null);
      await write_png(canvas_page, `${page_b}.${state_name}.${camera_name}.png`, picture_b, null);
      const differing_pixel_count = await write_png(canvas_page, `difference.${page_a}_against_${page_b}.${state_name}.${camera_name}.png`, picture_a, picture_b);
      console.log(`difference ${page_a} against ${page_b}\t${state_name}\t${camera_name}\t${differing_pixel_count} pixels of ${picture_a.width * picture_a.height}`);
    }
  }
  console.log(`blocked requests: ${JSON.stringify(blocked_requests)}`);
} finally {
  await browser.close();
}
