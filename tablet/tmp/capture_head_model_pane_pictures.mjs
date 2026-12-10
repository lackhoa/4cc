// Pictures of the head model pane of fit-head-to-loomis-girl and fit-head-to-native-head after
// a fixed sequence (load, orbit drag, wheel zoom, tap), to compare the pane before and after a
// change of its code: same pictures = same behaviour. Also prints the selected landmark after
// the tap. Moves no landmark and saves nothing (a tap only selects, a drag only turns).
// Usage (from tablet/):
//   node tmp/capture_head_model_pane_pictures.mjs <port> <picture directory>
// then compare two directories with:
//   node tmp/capture_head_model_pane_pictures.mjs --compare <directory a> <directory b>
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

if (process.argv[2] === "--compare") {
  const [directory_a, directory_b] = process.argv.slice(3);
  let differing = 0;
  for (const name of fs.readdirSync(directory_a).sort()) {
    const same = fs.readFileSync(path.join(directory_a, name)).equals(fs.readFileSync(path.join(directory_b, name)));
    console.log(`${same ? "same" : "DIFFERENT"} ${name}`);
    if (!same) differing += 1;
  }
  console.log(differing === 0 ? "all pictures the same" : `${differing} pictures differ`);
  process.exit(differing === 0 ? 0 : 1);
}

const [port, picture_directory] = process.argv.slice(2);
if (picture_directory === undefined) throw new Error("usage: node tmp/capture_head_model_pane_pictures.mjs <port> <picture directory>");
fs.mkdirSync(picture_directory, { recursive: true });
const puppeteer_module_path = "C:/Users/vodan/AppData/Roaming/npm/node_modules/@mermaid-js/mermaid-cli/node_modules/puppeteer/lib/puppeteer/puppeteer.js";
const { default: puppeteer } = await import(pathToFileURL(puppeteer_module_path).href);
const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

const browser = await puppeteer.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: "new", args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
try {
  for (const page_name of ["fit-head-to-loomis-girl", "fit-head-to-native-head"]) {
    const page = await browser.newPage();
    await page.setViewport({ width: 1500, height: 950, deviceScaleFactor: 1 });
    const console_errors = [];
    page.on("pageerror", (error) => console_errors.push(String(error)));
    page.on("console", (message) => { if (message.type() === "error") console_errors.push(message.text()); });
    await page.goto(`http://localhost:${port}/pages/${page_name}/`, { waitUntil: "networkidle0" });
    await wait(2500);
    // NOTE: fit-head-to-native-head keeps its model pane in a closed "More views" section
    await page.evaluate(() => { for (const details of document.querySelectorAll("details")) details.open = true; });
    await wait(1000);
    const pane = await page.$("#head_model_overlay_canvas");
    await pane.scrollIntoView();
    await wait(300);
    const box = await pane.boundingBox();
    console.log(`${page_name}: pane ${Math.round(box.width)}x${Math.round(box.height)}`);
    // NOTE: the whole window, not an element's picture: an element's picture scrolls the page,
    // and the pane's own box can be away from where it is drawn (fit-head-to-native-head).
    const shot = async (step) => {
      await page.screenshot({ path: path.join(picture_directory, `${page_name}.${step}.png`) });
    };
    await shot("1-loaded");
    const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await page.mouse.move(centre.x, centre.y);
    await page.mouse.down();
    await page.mouse.move(centre.x + 60, centre.y + 15, { steps: 10 });
    await page.mouse.up();
    await wait(300);
    await shot("2-orbited");
    await page.mouse.wheel({ deltaY: -200 });
    await wait(300);
    await shot("3-zoomed");
    // a tap at a few places, the selected landmark printed after each
    for (const [index, offset] of [[0, { x: 0, y: 0 }], [1, { x: -30, y: -40 }], [2, { x: 25, y: 30 }]]) {
      await page.mouse.click(centre.x + offset.x, centre.y + offset.y);
      await wait(300);
      await shot(`4-tap-${index}`);
      const selected = await page.evaluate(() => [...document.querySelectorAll("tr.selected, .selected, [aria-selected=true]")].map((element) => element.textContent.trim().slice(0, 40)));
      console.log(`${page_name}: after tap ${index} selected ${JSON.stringify(selected)}`);
    }
    console.log(`${page_name}: console errors ${JSON.stringify(console_errors)}`);
    await page.close();
  }
} finally {
  await browser.close();
}
