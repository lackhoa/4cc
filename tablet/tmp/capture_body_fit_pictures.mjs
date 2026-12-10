// Pictures of the two body-fit pages (plan-body-landmarks.md steps 6 and 7):
//  - fit-body-to-figure-drawing: the front view and the side view of the figure drawing
//    with the marks, page widened so the drawing shows at about 2 screen pixels per drawing
//    pixel: <output directory>/figure-marks.front.png, figure-marks.side.png;
//  - try-body-fit, legs as drawn and legs in the man's direction, from the front and the
//    side: body-fit.<legs-as-drawn|legs-man-direction>.<front|side>.png, and the page's
//    numbers text and limb bone table printed;
//  - try-body-fit with the default template, to print what it says when the template
//    lacks the body points.
// Starts its own dev server of this checkout on <port> (tmp/vite_worktree_dev_server.config.ts)
// and stops it at the end. Every non-GET request is aborted, so nothing is saved.
// Environment: PUPPETEER_MODULE_PATH (puppeteer's lib/puppeteer/puppeteer.js) and
// CHROME_EXECUTABLE_PATH.
// Usage (from tablet/):
//   node tmp/capture_body_fit_pictures.mjs <port> <output directory> <template for the fits>
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

const [port, output_directory, template_name] = process.argv.slice(2);
if (template_name === undefined) throw new Error("usage: node tmp/capture_body_fit_pictures.mjs <port> <output directory> <template for the fits>");
const puppeteer_module_path = process.env.PUPPETEER_MODULE_PATH;
const chrome_executable_path = process.env.CHROME_EXECUTABLE_PATH;
if (puppeteer_module_path === undefined || chrome_executable_path === undefined) throw new Error("set PUPPETEER_MODULE_PATH and CHROME_EXECUTABLE_PATH");
const { default: puppeteer } = await import(pathToFileURL(puppeteer_module_path).href);
fs.mkdirSync(output_directory, { recursive: true });

const server = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "--config", "tmp/vite_worktree_dev_server.config.ts", "--configLoader", "runner", "--port", port, "--strictPort"], { stdio: "ignore" });
console.log(`dev server started, process id ${server.pid}, port ${port}`);
let browser = null;

async function open_page(url, viewport_width, viewport_height) {
  const page = await browser.newPage();
  await page.setViewport({ width: viewport_width, height: viewport_height, deviceScaleFactor: 1 });
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    if (request.method() !== "GET") {
      console.log(`aborted ${request.method()} ${new URL(request.url()).pathname}`);
      return request.abort();
    }
    request.continue();
  });
  page.on("pageerror", (error) => console.log(`page error: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "log") console.log(`console ${message.type()}: ${message.text()}`);
  });
  console.log(`opening ${url}`);
  await page.goto(url, { waitUntil: "load" });
  return page;
}

try {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(`http://localhost:${port}/`);
      if (response.ok) break;
    } catch {}
    if (attempt > 100) throw new Error("the dev server did not come up");
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  browser = await puppeteer.launch({
    executablePath: chrome_executable_path,
    headless: true,
    args: ["--use-angle=d3d11", "--ignore-gpu-blocklist", "--enable-gpu"],
  });

  // ---- the marks page ----
  // NOTE: the viewport is taller than the views (3293 px) so each view is captured whole;
  // a shorter viewport shows a red horizontal line across the view at the viewport's height.
  // That line is the bottom edge of the test-branch warning frame (src/test_branch_warning.ts:
  // a red position: fixed frame around the window, drawn only when the server's checkout is
  // not on master), not a fault of the page; master shows no frame.
  const marks_page = await open_page(`http://localhost:${port}/pages/fit-body-to-figure-drawing/`, 2400, 3600);
  // Wider than the page's own column, so the views show the drawing larger.
  await marks_page.addStyleTag({ content: "main { max-width: none !important; width: 2350px !important; }" });
  await marks_page.evaluate(() => window.dispatchEvent(new Event("resize")));
  await marks_page.waitForFunction(() => document.querySelectorAll("#mark_table tbody tr").length > 0, { timeout: 30000 });
  await new Promise((resolve) => setTimeout(resolve, 1500)); // the drawing image
  console.log(`marks page status: ${await marks_page.$eval("#fit_status", (element) => element.textContent)}`);
  console.log(`marks page frame: ${await marks_page.$eval("#frame_text", (element) => element.textContent)}`);
  const mark_rows = await marks_page.$$eval("#mark_table tbody tr", (rows) => rows.map((row) => [...row.cells].slice(0, 5).map((cell) => cell.querySelector("select")?.value ?? cell.textContent).join(" | ")));
  for (const row of mark_rows) console.log(`  ${row}`);
  for (const [view_id, file_view_name] of [["figure_front_view", "front"], ["figure_side_view", "side"]]) {
    const element = await marks_page.$(`#${view_id}`);
    const box = await element.boundingBox();
    const file_path = path.join(output_directory, `figure-marks.${file_view_name}.png`);
    await element.screenshot({ path: file_path });
    console.log(`wrote ${file_path} (${Math.round(box.width)} x ${Math.round(box.height)})`);
  }
  await marks_page.close();

  // ---- the fit page ----
  for (const [legs_parameter, file_legs_name] of [["as-drawn", "legs-as-drawn"], ["man-direction", "legs-man-direction"]]) {
    for (const view of ["front", "side"]) {
      const fit_page = await open_page(`http://localhost:${port}/pages/try-body-fit/?template=${template_name}&legs=${legs_parameter}&view=${view}`, 1400, 1100);
      await fit_page.waitForFunction(() => document.querySelectorAll("#limb_bone_table tbody tr").length > 0 || (document.getElementById("fit_status").textContent ?? "").length > 8, { timeout: 120000 });
      await new Promise((resolve) => setTimeout(resolve, 500));
      if (view === "front") {
        console.log(`fit page (${file_legs_name}) status: ${await fit_page.$eval("#fit_status", (element) => element.textContent)}`);
        console.log(await fit_page.$eval("#numbers_text", (element) => element.innerText));
        const bone_rows = await fit_page.$$eval("#limb_bone_table tbody tr", (rows) => rows.map((row) => [...row.cells].map((cell) => cell.textContent).join(" | ")));
        for (const row of bone_rows) console.log(`  ${row}`);
      }
      const element = await fit_page.$("#body_box");
      const file_path = path.join(output_directory, `body-fit.${file_legs_name}.${view}.png`);
      await element.screenshot({ path: file_path });
      console.log(`wrote ${file_path}`);
      await fit_page.close();
    }
  }

  // ---- the default template, which in a worktree lacks the body points ----
  const default_page = await open_page(`http://localhost:${port}/pages/try-body-fit/`, 1400, 1100);
  await default_page.waitForFunction(() => (document.getElementById("fit_status").textContent ?? "").length > 8 && document.getElementById("fit_status").textContent !== "fitting…", { timeout: 120000 });
  console.log(`fit page with the default template: ${await default_page.$eval("#fit_status", (element) => element.textContent)}`);
} finally {
  if (browser !== null) await browser.close();
  server.kill();
  console.log(`dev server stopped, process id ${server.pid}`);
}
