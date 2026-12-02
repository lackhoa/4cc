// Whole-head pictures of native-head (page native-head-draw) in the picture view, from the
// front, three-quarter (40 degrees from the stored side, +x) and profile, to compare the
// border pieces of its hidden strokes before and after hidden strokes stopped getting them.
// Written beside this script as native_head.<label>.<view>.png. Same browser setup as
// capture_eye_corner_pictures.mjs: a fresh profile, every non-GET request aborted (no save).
// The pivot is the middle of the head's vertex box (x mirrored, so 0), far enough back that
// the whole head fits.
// Usage (from tablet/): node tmp/eye_inner_corner/capture_native_head_pictures.mjs <port> <label>
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "file:///C:/Users/vodan/AppData/Roaming/npm/node_modules/@mermaid-js/mermaid-cli/node_modules/puppeteer/lib/puppeteer/puppeteer.js";

const output_directory = path.dirname(fileURLToPath(import.meta.url));
const port = process.argv[2];
const label = process.argv[3];
if (port === undefined || label === undefined) throw new Error("usage: capture_native_head_pictures.mjs <port> <label>");
const HEAD_CENTER = { x: 0, y: -0.027, z: 0.01 };
const DISTANCE = 0.4;
// yaw in radians, > 0 from the stored side (+x).
const VIEWS = {
  front: { yaw: 0, pitch: 0 },
  three_quarter_40: { yaw: (40 * Math.PI) / 180, pitch: 0 },
  profile: { yaw: Math.PI / 2, pitch: 0 },
};

const browser = await puppeteer.launch({
  executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true,
  args: ["--use-angle=d3d11", "--ignore-gpu-blocklist", "--enable-gpu", "--window-size=1280,900"],
});
const blocked_requests = [];
const page_errors = [];
try {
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
    if (message.type() === "error") page_errors.push(message.text());
  });
  page.on("pageerror", (error) => page_errors.push(`pageerror: ${error.message}`));
  await page.goto(`http://localhost:${port}/draw/?page=native-head-draw`, { waitUntil: "load" });
  await page.waitForFunction(() => typeof window.debug_frame_vertex_hash === "function", { timeout: 30000 });
  await new Promise((resolve) => setTimeout(resolve, 1000));
  await page.click("#picture_button");
  for (const [view_name, view] of Object.entries(VIEWS)) {
    await page.evaluate((view, pivot, distance) => {
      Object.assign(window.debug_camera, { pivot: { ...pivot }, yaw: view.yaw, pitch: view.pitch, distance });
      window.debug_set_hover_screen(null);
      window.debug_request_render();
      window.debug_render_now();
    }, view, HEAD_CENTER, DISTANCE);
    await new Promise((resolve) => setTimeout(resolve, 400));
    const picture_path = path.join(output_directory, `native_head.${label}.${view_name}.png`);
    await page.screenshot({ path: picture_path });
    console.log(`wrote ${picture_path}`);
  }
  console.log(JSON.stringify({ blocked_requests, page_errors }));
} finally {
  await browser.close();
}
