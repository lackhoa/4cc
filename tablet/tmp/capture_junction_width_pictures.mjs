// Before/after pictures for the stroke width and lightness by length fraction change
// (2026-11-23), view only. Like capture_camera_pixels.mjs, but it serves the CURRENT bytes of
// documents/<name>.json read into memory at start (never written), opens /draw/?document=<name>
// (no reference mesh), aborts and lists every non-GET request, fresh browser profile, no hover,
// nothing selected. Writes tmp/document_picture.<label>.<doc>.<camera>.png and .rgba.
// Usage: node tmp/capture_document_pictures.mjs <label> <port> <document name>...
//        node tmp/capture_document_pictures.mjs --compare <label_a> <label_b> <document name>...
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "file:///C:/Users/vodan/AppData/Roaming/npm/node_modules/@mermaid-js/mermaid-cli/node_modules/puppeteer/lib/puppeteer/puppeteer.js";

const tmp_directory = path.dirname(fileURLToPath(import.meta.url));
// The main clone's documents (head-corrected with its uncommitted edits lives there), read only.
const documents_directory = path.join(tmp_directory, "..", "..", "..", "..", "code", "tablet", "documents");
const CAMERAS = {
  front: { yaw: 0, pitch: 0 },
  profile: { yaw: Math.PI / 2, pitch: 0 },
  three_quarter_above: { yaw: 0.7, pitch: 0.5 },
  from_below: { yaw: 0.3, pitch: -0.7 },
};
const REVISION = "read-only-capture";

function picture_path(label, document_name, camera_name, extension) {
  return path.join(tmp_directory, `document_picture.${label}.${document_name}.${camera_name}.${extension}`);
}

if (process.argv[2] === "--compare") {
  const [label_a, label_b, ...document_names] = process.argv.slice(3);
  for (const document_name of document_names) {
    for (const camera_name of Object.keys(CAMERAS)) {
      const a = fs.readFileSync(picture_path(label_a, document_name, camera_name, "rgba"));
      const b = fs.readFileSync(picture_path(label_b, document_name, camera_name, "rgba"));
      let max_difference = 0;
      let differing_pixels = 0;
      let pixels_over_8 = 0;
      for (let p = 0; p < a.length; p += 4) {
        let pixel_max = 0;
        for (let c = 0; c < 4; c++) pixel_max = Math.max(pixel_max, Math.abs(a[p + c] - b[p + c]));
        if (pixel_max > 0) differing_pixels++;
        if (pixel_max > 8) pixels_over_8++;
        max_difference = Math.max(max_difference, pixel_max);
      }
      console.log(`${document_name}\t${camera_name}\tmax_difference=${max_difference}\tdiffering_pixels=${differing_pixels}\tpixels_over_8=${pixels_over_8}\tof=${a.length / 4}`);
    }
  }
  process.exit(0);
}

const [label, port, ...document_names] = process.argv.slice(2);
const document_bytes = new Map(document_names.map((name) => [name, fs.readFileSync(path.join(documents_directory, `${name}.json`))]));
const browser = await puppeteer.launch({
  executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true,
  args: ["--use-angle=d3d11", "--ignore-gpu-blocklist", "--enable-gpu", "--window-size=1280,800"],
});
const blocked_requests = [];
try {
  for (const document_name of document_names) {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
    await page.setRequestInterception(true);
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (request.method() !== "GET") {
        blocked_requests.push(`${request.method()} ${url.pathname}`);
        request.abort();
        return;
      }
      if (url.pathname === `/api/documents/${document_name}`) {
        request.respond({ status: 200, headers: { "Content-Type": "application/json", "X-Revision": REVISION }, body: document_bytes.get(document_name) });
        return;
      }
      if (url.pathname.startsWith("/api/documents")) {
        request.respond({ status: 200, contentType: "application/json", body: JSON.stringify([{ name: document_name, mtime_ms: 0, revision: REVISION }]) });
        return;
      }
      request.continue();
    });
    page.on("console", (message) => {
      if (message.type() === "error") console.log("page error:", message.text());
    });
    await page.goto(`http://localhost:${port}/draw/?document=${document_name}`, { waitUntil: "load" });
    await page.waitForFunction(() => window.tablet_document?.strokes?.length > 0 && typeof window.debug_frame_timings === "function", { timeout: 30000 });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    // PICTURE_VIEW=1: the picture view (key "v") instead of the edit view.
    if (process.env.PICTURE_VIEW === "1") {
      await page.keyboard.press("v");
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    for (const [camera_name, angles] of Object.entries(CAMERAS)) {
      // Pixels read straight after the frame, in the same task, before the browser composites.
      const { rgba_base64, png_data_url } = await page.evaluate((angles) => {
        const camera = window.debug_camera;
        window.debug_set_hover_screen(null);
        // Framed on the vertex bounding box (bone-space positions), not the document's saved camera.
        const positions = window.tablet_document.vertices.map((vertex) => vertex.position);
        const low = { x: Math.min(...positions.map((p) => p.x)), y: Math.min(...positions.map((p) => p.y)), z: Math.min(...positions.map((p) => p.z)) };
        const high = { x: Math.max(...positions.map((p) => p.x)), y: Math.max(...positions.map((p) => p.y)), z: Math.max(...positions.map((p) => p.z)) };
        camera.pivot = { x: (low.x + high.x) / 2, y: (low.y + high.y) / 2, z: (low.z + high.z) / 2 };
        camera.distance = 0.95 * Math.hypot(high.x - low.x, high.y - low.y, high.z - low.z);
        camera.yaw = angles.yaw;
        camera.pitch = angles.pitch;
        window.debug_request_render();
        window.debug_render_now();
        const canvas = document.querySelector("canvas");
        const gl = canvas.getContext("webgl");
        const width = canvas.width;
        const height = canvas.height;
        const pixels = new Uint8Array(width * height * 4);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        // readPixels is bottom row first: flip for the PNG.
        const flipped = new Uint8ClampedArray(pixels.length);
        for (let row = 0; row < height; row++) flipped.set(pixels.subarray(row * width * 4, (row + 1) * width * 4), (height - 1 - row) * width * 4);
        const picture = document.createElement("canvas");
        picture.width = width;
        picture.height = height;
        picture.getContext("2d").putImageData(new ImageData(flipped, width, height), 0, 0);
        let binary = "";
        for (let i = 0; i < pixels.length; i += 0x8000) binary += String.fromCharCode(...pixels.subarray(i, i + 0x8000));
        return { rgba_base64: btoa(binary), png_data_url: picture.toDataURL("image/png") };
      }, angles);
      fs.writeFileSync(picture_path(label, document_name, camera_name, "rgba"), Buffer.from(rgba_base64, "base64"));
      fs.writeFileSync(picture_path(label, document_name, camera_name, "png"), Buffer.from(png_data_url.split(",")[1], "base64"));
    }
    await page.close();
  }
  console.log(JSON.stringify({ label, document_names, cameras: CAMERAS, blocked_requests }));
} finally {
  await browser.close();
}
