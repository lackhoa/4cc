// plan-eye-inner-corner-caruncle.md step 2: pictures of the stored side's eye on the page
// head-corrected-draw, picture view, the loop stopped, eye open and shut (blink slider at 1),
// from the front, 40 degrees from each side, from below and from above. Written beside this
// script as <label>.<pose>.<camera>.png. Opens the dev server's real page with a fresh
// browser profile and aborts every non-GET request (listed at the end), so no document is
// saved. Same browser setup as tmp/capture_junction_width_pictures.mjs.
// Usage (from tablet/): node tmp/eye_inner_corner/capture_eye_corner_pictures.mjs <port> <label>
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "file:///C:/Users/vodan/AppData/Roaming/npm/node_modules/@mermaid-js/mermaid-cli/node_modules/puppeteer/lib/puppeteer/puppeteer.js";

const output_directory = path.dirname(fileURLToPath(import.meta.url));
const port = process.argv[2];
const label = process.argv[3];
if (port === undefined || label === undefined) throw new Error("usage: capture_eye_corner_pictures.mjs <port> <label>");
const EYEBALL_CENTER = { x: 0.03, y: -0.03, z: 0.06 };
const DISTANCE = 0.07;
// yaw > 0: from the eye's lateral side (+x), looking toward the nose; yaw < 0: from the
// nose side. pitch > 0: from above.
const MIRRORED_EYEBALL_CENTER = { x: -0.03, y: -0.03, z: 0.06 };
const CAMERAS = {
  front: { yaw: 0, pitch: 0, pivot: EYEBALL_CENTER },
  lateral_40: { yaw: 0.7, pitch: 0, pivot: EYEBALL_CENTER },
  medial_40: { yaw: -0.7, pitch: 0, pivot: EYEBALL_CENTER },
  below_40: { yaw: 0, pitch: -0.7, pivot: EYEBALL_CENTER },
  above_40: { yaw: 0, pitch: 0.7, pivot: EYEBALL_CENTER },
  // The mirrored eye (-x) from its own lateral side, looking toward the nose.
  mirrored_lateral_40: { yaw: -0.7, pitch: 0, pivot: MIRRORED_EYEBALL_CENTER },
  mirrored_front: { yaw: 0, pitch: 0, pivot: MIRRORED_EYEBALL_CENTER },
};
const POSES = { open: 0, shut: 1 };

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
  await page.goto(`http://localhost:${port}/draw/?page=head-corrected-draw`, { waitUntil: "load" });
  await page.waitForFunction(() => typeof window.debug_frame_vertex_hash === "function", { timeout: 30000 });
  await new Promise((resolve) => setTimeout(resolve, 1000));
  // Stop the loop (the head goes to rest) and switch to the picture view.
  const play_button_text = await page.evaluate(() => document.getElementById("animation_play_button").textContent);
  if (play_button_text === "stop") await page.click("#animation_play_button");
  await page.click("#picture_button");
  for (const [pose_name, blink_weight] of Object.entries(POSES)) {
    await page.evaluate((blink_weight) => {
      const slider = document.getElementById("blink_slider");
      slider.value = String(blink_weight);
      slider.dispatchEvent(new Event("input"));
    }, blink_weight);
    for (const [camera_name, view] of Object.entries(CAMERAS)) {
      await page.evaluate((view, pivot, distance) => {
        Object.assign(window.debug_camera, { pivot: { ...pivot }, yaw: view.yaw, pitch: view.pitch, distance });
        window.debug_set_hover_screen(null);
        window.debug_request_render();
        window.debug_render_now();
      }, view, view.pivot, DISTANCE);
      await new Promise((resolve) => setTimeout(resolve, 400));
      const picture_path = path.join(output_directory, `${label}.${pose_name}.${camera_name}.png`);
      await page.screenshot({ path: picture_path });
      console.log(`wrote ${picture_path}`);
    }
  }
  const final_play_button_text = await page.evaluate(() => document.getElementById("animation_play_button").textContent);
  // The loop still plays: start it again from the front view and sample what the frames
  // draw (the stroke sink hash changes while the head and lids move).
  await page.evaluate((pivot, distance) => {
    Object.assign(window.debug_camera, { pivot: { ...pivot }, yaw: 0, pitch: 0, distance });
  }, EYEBALL_CENTER, DISTANCE);
  if (final_play_button_text === "play") await page.click("#animation_play_button");
  const stroke_hashes_while_playing = [];
  for (let sample = 0; sample < 12; sample++) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    stroke_hashes_while_playing.push(await page.evaluate(() => window.debug_frame_vertex_hash().strokes));
  }
  const play_button_text_after_restart = await page.evaluate(() => document.getElementById("animation_play_button").textContent);
  console.log(JSON.stringify({
    play_button_text_before: play_button_text, final_play_button_text, play_button_text_after_restart,
    distinct_stroke_hashes_while_playing: new Set(stroke_hashes_while_playing).size, blocked_requests, page_errors,
  }));
} finally {
  await browser.close();
}
