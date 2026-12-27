// Exports the loops of a drawing to an MP4 in which every pose comes exactly on time, however
// long the page takes to draw one.
//
//   node export_video.mjs '<link>' <seconds> [--fps 12] [--out video.mp4] [--size 1600x1000] [--pixel-ratio 1]
//
// The page's "video" button runs it through the server (POST /api/animation-video).
//
// <link>: what the page's "Copy camera angle" button copies; its camera and view are the video's.
// Quote it: it contains `&`. The page's server must run. Needs Chrome and ffmpeg.
//
// The loops start at frame 0. A key that falls between two video frames is shown from the next
// one on. 60 frames a second (the default) keep that under 17 ms. At the frame rate of a loop
// one video frame is one frame of that loop.
//
// Afterwards every frame of the file is compared with the picture it should show, and the script
// fails when one is wrong. Nothing is saved: the page's writes to the server are refused.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import puppeteer from "puppeteer-core";

const DEFAULT_WINDOW_SIZE = "1600x1000"; // CSS pixels
const DEFAULT_FRAMES_PER_SECOND = 60;
// A video frame is sampled this long after its own start: a key at the same time must count as reached.
const AFTER_FRAME_START_MS = 0.5;
// What a view link selects would be marked in the picture.
const SELECTION_PARAMETERS = ["stroke", "side", "select_layer", "strokes", "patch", "points"];
// The check compares small gray pictures.
const CHECK_SIZE = { width: 400, height: 250 };
const CHECKED_NEIGHBOUR_COUNT = 3; // pictures before and after the wanted one
const LARGEST_COMPRESSION_DIFFERENCE = 1.5; // mean, of 255 gray levels
// H.264 takes only even sizes: an odd last row or column goes.
const VIDEO_FORMAT_FILTER = "crop=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p";

function read_arguments() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { fps: { type: "string" }, out: { type: "string" }, size: { type: "string" }, "pixel-ratio": { type: "string" } } });
  if (positionals.length !== 2) throw new Error("usage: node export_video.mjs '<link>' <seconds> [--fps 12] [--out video.mp4]");
  const link = new URL(positionals[0]);
  for (const name of SELECTION_PARAMETERS) link.searchParams.delete(name);
  const seconds = Number(positionals[1]);
  const frames_per_second = Number(values.fps ?? DEFAULT_FRAMES_PER_SECOND);
  if (!(seconds > 0)) throw new Error(`bad number of seconds: ${positionals[1]}`);
  if (!(frames_per_second > 0)) throw new Error(`bad --fps: ${values.fps}`);
  const size_match = /^(\d+)x(\d+)$/.exec(values.size ?? DEFAULT_WINDOW_SIZE);
  if (size_match === null) throw new Error(`bad --size: ${values.size}`);
  const pixel_ratio = Number(values["pixel-ratio"] ?? 1);
  if (!(pixel_ratio > 0)) throw new Error(`bad --pixel-ratio: ${values["pixel-ratio"]}`);
  const viewport = { width: Number(size_match[1]), height: Number(size_match[2]), deviceScaleFactor: pixel_ratio };
  return { link, seconds, frames_per_second, viewport, output_path: values.out ?? null };
}

async function open_page_without_saving(browser, link, viewport) {
  const page = await browser.newPage();
  await page.setViewport(viewport);
  page.on("pageerror", (error) => console.log("page error:", String(error)));
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    if (request.method() === "GET") request.continue();
    else request.abort();
  });
  await page.goto(link.href, { waitUntil: "load" });
  await page.waitForFunction(() => window.tablet_document?.animations?.length > 0, { timeout: 20000 });
  await page.evaluate(() => window.debug_set_simple_view(false)); // the full picture, though the loops play
  // From here on only draw_picture plays the loops: the page's own playing slows them while poses are made.
  await page.evaluate(async () => {
    const next_display_frame = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = () => 0;
    // What the page asked for before still comes, with the next display frame.
    await new Promise((resolve) => next_display_frame(() => next_display_frame(resolve)));
  });
  return page;
}

// For each new pose: the video frame it starts at. Frames in between hold it.
function first_frames_of_poses(animations, frame_count, frames_per_second) {
  const first_frames = [];
  let last_pose = null;
  for (let frame = 0; frame < frame_count; frame++) {
    const seconds = (frame / frames_per_second) + AFTER_FRAME_START_MS / 1000;
    const values = animations.flatMap((animation) => {
      const frame_in_loop = Math.floor(seconds * animation.frames_per_second) % animation.frame_count;
      return animation.tracks.map((track) => track.keys.findLast((key) => key.frame <= frame_in_loop)?.value);
    });
    const pose = JSON.stringify(values);
    if (pose !== last_pose) first_frames.push(frame);
    last_pose = pose;
  }
  return first_frames;
}

// Restarts the loops and returns the page time at which they are at frame 0.
// NOTE: the click handler reads the clock itself, some ms after anything read outside it, so the
// clock stands still during the click.
function restart_loops(page) {
  return page.evaluate(() => {
    const play_button = document.getElementById("animation_play_button");
    if (play_button.textContent === "stop") play_button.click();
    const loop_started_at_ms = performance.now();
    performance.now = () => loop_started_at_ms;
    play_button.click();
    delete performance.now; // the browser's own again
    return loop_started_at_ms;
  });
}

// The pose is set and drawn and the canvas read in one go: the page's own playing cannot come in between.
async function draw_picture(page, time_ms) {
  const data_url = await page.evaluate((time_ms) => {
    window.debug_apply_animation_frame_at_time(time_ms);
    window.debug_render_now();
    return document.getElementById("canvas").toDataURL("image/png");
  }, time_ms);
  return Buffer.from(data_url.split(",")[1], "base64");
}

// Runs ffmpeg with `inputs` on its stdin, one after the other. Each piece of its output goes to `on_output`.
async function run_ffmpeg(ffmpeg_arguments, inputs, on_output) {
  const ffmpeg = spawn("ffmpeg", ["-y", "-v", "error", ...ffmpeg_arguments], { stdio: ["pipe", "pipe", "inherit"] });
  const ended = new Promise((resolve, reject) => {
    ffmpeg.on("error", reject);
    ffmpeg.on("close", resolve);
  });
  ffmpeg.stdout.on("data", on_output);
  for (const input of inputs) {
    if (!ffmpeg.stdin.write(input)) await Promise.race([new Promise((resolve) => ffmpeg.stdin.once("drain", resolve)), ended]);
  }
  ffmpeg.stdin.end();
  const exit_code = await ended;
  if (exit_code !== 0) throw new Error(`ffmpeg ended with exit code ${exit_code}`);
}

// NOTE: every frame is handed over, a held picture again and again. ffmpeg can also take a list of
// pictures with their lengths, but rounds the lengths to a clock of its own.
function* picture_of_every_frame(pictures, first_frames, frame_count) {
  let shown = 0;
  for (let frame = 0; frame < frame_count; frame++) {
    if (first_frames[shown + 1] === frame) shown++;
    yield pictures[shown];
  }
}

function write_video(pictures, first_frames, frame_count, frames_per_second, output_path) {
  const input = ["-f", "image2pipe", "-c:v", "png", "-framerate", String(frames_per_second), "-i", "-"];
  const output = ["-vf", VIDEO_FORMAT_FILTER, "-c:v", "libx264", "-crf", "16", "-movflags", "+faststart", output_path];
  return run_ffmpeg([...input, ...output], picture_of_every_frame(pictures, first_frames, frame_count), () => {});
}

// Small gray pictures of a video file, or of PNGs when `pngs` is given.
async function small_gray_pictures(input_arguments, pngs, on_picture) {
  const picture_bytes = CHECK_SIZE.width * CHECK_SIZE.height;
  const filter = `${VIDEO_FORMAT_FILTER},scale=${CHECK_SIZE.width}:${CHECK_SIZE.height}:flags=area,format=gray`;
  let rest = Buffer.alloc(0);
  await run_ffmpeg([...input_arguments, "-vf", filter, "-fps_mode", "passthrough", "-f", "rawvideo", "-"], pngs, (output) => {
    rest = Buffer.concat([rest, output]);
    while (rest.length >= picture_bytes) {
      on_picture(rest.subarray(0, picture_bytes));
      rest = rest.subarray(picture_bytes);
    }
  });
}

function mean_difference(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

// Throws unless each frame of the file is most like the picture it should show.
async function check_video(output_path, pictures, first_frames, frame_count) {
  const wanted_pictures = [];
  await small_gray_pictures(["-f", "image2pipe", "-c:v", "png", "-i", "-"], pictures, (picture) => wanted_pictures.push(Buffer.from(picture)));
  const wrong_frames = [];
  let frame = 0;
  let wanted = 0;
  await small_gray_pictures(["-i", output_path], [], (picture) => {
    if (first_frames[wanted + 1] === frame) wanted++;
    const difference = mean_difference(picture, wanted_pictures[wanted]);
    const neighbours = wanted_pictures.slice(Math.max(0, wanted - CHECKED_NEIGHBOUR_COUNT), wanted + CHECKED_NEIGHBOUR_COUNT + 1);
    const smallest_difference = Math.min(...neighbours.map((neighbour) => mean_difference(picture, neighbour)));
    if (difference > smallest_difference || difference > LARGEST_COMPRESSION_DIFFERENCE) wrong_frames.push(frame);
    frame++;
  });
  if (frame !== frame_count) throw new Error(`the video has ${frame} frames, not ${frame_count}`);
  if (wrong_frames.length > 0) throw new Error(`the video shows a wrong picture at frames ${wrong_frames.join(", ")}`);
}

async function main() {
  const { link, seconds, frames_per_second, viewport, output_path: wanted_output_path } = read_arguments();
  const frame_count = Math.round(seconds * frames_per_second);
  const browser = await puppeteer.launch({ channel: "chrome", headless: true, args: ["--ignore-gpu-blocklist", "--enable-gpu"] });
  try {
    const page = await open_page_without_saving(browser, link, viewport);
    const animations = await page.evaluate(() => window.tablet_document.animations.filter((animation) => animation.is_off !== true));
    const document_name = link.searchParams.get("document") ?? link.searchParams.get("page") ?? "drawing";
    const videos_folder = path.join(path.dirname(fileURLToPath(import.meta.url)), "tmp", "videos");
    const output_path = path.resolve(wanted_output_path ?? path.join(videos_folder, `${document_name}-${frames_per_second}-fps.mp4`));
    fs.mkdirSync(path.dirname(output_path), { recursive: true });

    const first_frames = first_frames_of_poses(animations, frame_count, frames_per_second);
    console.log(`${document_name}: ${frame_count} frames, ${first_frames.length} pictures to draw`);
    const loop_started_at_ms = await restart_loops(page);
    const pictures = [];
    for (const frame of first_frames) {
      pictures.push(await draw_picture(page, loop_started_at_ms + (frame * 1000) / frames_per_second + AFTER_FRAME_START_MS));
    }
    const loop_started_at_ms_after = await page.evaluate(() => window.debug_animation_playback().loop_started_at_ms);
    if (loop_started_at_ms_after !== loop_started_at_ms) {
      throw new Error(`the loops were moved by ${loop_started_at_ms_after - loop_started_at_ms} ms while the pictures were drawn: poses come at the wrong time`);
    }
    console.log("pictures drawn, writing the video");
    await write_video(pictures, first_frames, frame_count, frames_per_second, output_path);
    await check_video(output_path, pictures, first_frames, frame_count);
    console.log(`checked, every frame shows the right picture: ${output_path.replaceAll("\\", "/")}`);
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(`export failed: ${error.message}`);
  process.exitCode = 1;
});
