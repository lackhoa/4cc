// plan-body-reference-model.md step 5: front and side pictures of the whole body on
// skull-draw and skin-draw, written beside this script as <page>.<setup>.<camera>.png.
// Opens the dev server's real pages with a fresh browser profile and aborts every non-GET
// request (listed at the end), so no document is saved. Same browser setup as
// tmp/capture_junction_width_pictures.mjs.
// Usage (from tablet/): node tmp/body_reference/capture_body_pictures.mjs <port>
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "file:///C:/Users/vodan/AppData/Roaming/npm/node_modules/@mermaid-js/mermaid-cli/node_modules/puppeteer/lib/puppeteer/puppeteer.js";

const output_directory = path.dirname(fileURLToPath(import.meta.url));
const port = process.argv[2];
// The whole body: pivot halfway down, far enough back for 1.75 m.
const CAMERAS = {
  front: { yaw: 0, pitch: 0, distance: 2.3, pivot: { x: 0, y: -0.72, z: 0 } },
  side: { yaw: Math.PI / 2, pitch: 0, distance: 2.3, pivot: { x: 0, y: -0.72, z: 0 } },
  neck_side: { yaw: Math.PI / 2, pitch: 0, distance: 0.35, pivot: { x: 0, y: -0.07, z: 0 } },
};
// What to click and set before the pictures. `triangles`: the reference triangle count to wait for.
const SETUPS = [
  { page_name: "skull-draw", setup_name: "ref", buttons: [], reference_alpha: null, triangles: 107942 },
  { page_name: "skin-draw", setup_name: "ref", buttons: [], reference_alpha: null, triangles: 52544 },
];

const browser = await puppeteer.launch({
  executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true,
  args: ["--use-angle=d3d11", "--ignore-gpu-blocklist", "--enable-gpu", "--window-size=1280,900"],
});
const blocked_requests = [];
const page_errors = [];
try {
  for (const setup of SETUPS) {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
    await page.setRequestInterception(true);
    page.on("request", (request) => {
      if (request.method() !== "GET") {
        blocked_requests.push(`${request.method()} ${new URL(request.url()).pathname}`);
        request.abort();
        return;
      }
      request.continue();
    });
    page.on("console", (message) => {
      if (message.type() === "error") page_errors.push(`${setup.page_name}: ${message.text()}`);
    });
    await page.goto(`http://localhost:${port}/draw/?page=${setup.page_name}`, { waitUntil: "load" });
    await page.waitForFunction(() => typeof window.debug_frame_vertex_hash === "function", { timeout: 30000 });
    for (const button_id of setup.buttons) await page.click(`#${button_id}`);
    if (setup.reference_alpha !== null) {
      await page.evaluate((alpha) => {
        const slider = document.getElementById("reference_alpha");
        slider.value = String(alpha);
        slider.dispatchEvent(new Event("input"));
      }, setup.reference_alpha);
    }
    // 9 floats per vertex, 27 per triangle (render.ts ReferenceModel).
    await page.waitForFunction((triangles) => {
      window.debug_render_now();
      return window.debug_frame_vertex_hash().reference.startsWith(`${triangles * 27}:`);
    }, { timeout: 60000, polling: 500 }, setup.triangles);
    for (const [camera_name, view] of Object.entries(CAMERAS)) {
      await page.evaluate((view) => {
        const camera = window.debug_camera;
        camera.yaw = view.yaw;
        camera.pitch = view.pitch;
        camera.distance = view.distance;
        camera.pivot = view.pivot;
        window.debug_set_hover_screen(null);
        window.debug_request_render();
        window.debug_render_now();
      }, view);
      await new Promise((resolve) => setTimeout(resolve, 300));
      const picture_path = path.join(output_directory, `${setup.page_name}.${setup.setup_name}.${camera_name}.png`);
      await page.screenshot({ path: picture_path });
      console.log(`wrote ${picture_path}`);
    }
    await page.close();
  }
  console.log(JSON.stringify({ blocked_requests, page_errors }));
} finally {
  await browser.close();
}
