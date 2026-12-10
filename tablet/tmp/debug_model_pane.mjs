// Debug: why the model pane of fit-body-to-figure-drawing shows no bones. Prints the page's
// console and the bone canvases' sizes. Usage: node tmp/debug_model_pane.mjs <port> <picture>
import { pathToFileURL } from "node:url";

const [port, picture_path] = process.argv.slice(2);
const puppeteer_module_path = "C:/Users/vodan/AppData/Roaming/npm/node_modules/@mermaid-js/mermaid-cli/node_modules/puppeteer/lib/puppeteer/puppeteer.js";
const { default: puppeteer } = await import(pathToFileURL(puppeteer_module_path).href);
const browser = await puppeteer.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: "new", args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1500, height: 950, deviceScaleFactor: 1 });
  page.on("console", (message) => console.log(`console ${message.type()}: ${message.text()}`));
  page.on("pageerror", (error) => console.log(`page error: ${error}`));
  await page.goto(`http://localhost:${port}/pages/fit-body-to-figure-drawing/?template=tmp-body-landmarks-with-points`, { waitUntil: "networkidle0" });
  await new Promise((resolve) => setTimeout(resolve, 3000));
  console.log(await page.evaluate(() => [...document.querySelectorAll(".model_view canvas")].map((canvas) => `${canvas.width}x${canvas.height} css ${canvas.clientWidth}x${canvas.clientHeight}`).join("; ")));
  // A resize redraws at once; read the bone canvas in the same task, before it is presented.
  console.log(await page.evaluate(() => {
    const canvas = document.querySelector("#model_front_view canvas");
    const gl = canvas.getContext("webgl");
    window.dispatchEvent(new Event("resize"));
    const pixels = new Uint8Array(canvas.width * canvas.height * 4);
    gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    let bright = 0;
    for (let at = 0; at < pixels.length; at += 4) if (pixels[at] > 60) bright += 1;
    return `clear ${[...gl.getParameter(gl.COLOR_CLEAR_VALUE)].map((v) => v.toFixed(2))} viewport ${[...gl.getParameter(gl.VIEWPORT)]} first pixel ${pixels.slice(0, 4)} bright pixels ${bright} error ${gl.getError()}`;
  }));
  await page.screenshot({ path: picture_path });
} finally {
  await browser.close();
}
