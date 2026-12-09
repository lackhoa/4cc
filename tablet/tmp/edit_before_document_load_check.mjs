// Edit before the document has loaded (2026-12-09): the page used to take a pen edit made
// while the document file was still on its way into the empty drawing, keep that edit's
// undo entry through the load, and an undo after the load brought back the empty drawing,
// which the autosave then wrote over the file.
// This holds the document's GET back DELAY_MS, draws a line with the line tool ("l" + a
// mouse drag) before it arrives, lets the load finish, presses ctrl+z, waits out the autosave, and prints what the file on disk holds before and after.
// It WRITES the document it is given: run it on a copy (documents/<copy>.json), never on
// a document that matters. Fresh browser profile (no crash buffer).
// Usage: node tmp/edit_before_document_load_check.mjs <port> <document name> [<page> <document address>]
//   <page> defaults to /draw/?document=<document name>, <document address> (the GET held
//   back) to /api/documents/<document name>. The one-bone page on the main model:
//   node tmp/edit_before_document_load_check.mjs 5175 skull-zanatomy "/pages/test-bone-shape-cuts/?bone=Femur.l" "/api/main-model-bone?bone=Femur.l"
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "file:///C:/Users/vodan/AppData/Roaming/npm/node_modules/@mermaid-js/mermaid-cli/node_modules/puppeteer/lib/puppeteer/puppeteer.js";

const DELAY_MS = 6000;
const AUTOSAVE_WAIT_MS = 5000;
const [port, document_name, page_address = `/draw/?document=${document_name}`, document_address = `/api/documents/${document_name}`] = process.argv.slice(2);
if (port === undefined || document_name === undefined) throw new Error("usage: <port> <document name>");
const document_path = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "documents", `${document_name}.json`);

function file_summary() {
  const text = fs.readFileSync(document_path, "utf8");
  const parsed = JSON.parse(text).document;
  return `${text.length} bytes, ${parsed.strokes.length} strokes, ${parsed.vertices.length} vertices, ${parsed.patches.length} patches`;
}
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

console.log(`file before: ${file_summary()}`);
const browser = await puppeteer.launch({ headless: true, args: ["--window-size=1200,900"] });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 900 });
  page.on("console", (message) => { if (message.type() === "error" || message.type() === "warning") console.log(`  page ${message.type()}: ${message.text()}`); });
  page.on("dialog", async (dialog) => { console.log(`  dialog: ${dialog.message()}`); await dialog.dismiss(); });
  let release_document = null;
  const document_released = new Promise((resolve) => { release_document = resolve; });
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname + url.search === document_address) {
      console.log(`  ${request.method()} ${document_address}${request.method() === "GET" ? " (held back)" : ""}`);
      if (request.method() === "GET") {
        void document_released.then(() => request.continue());
        return;
      }
    }
    void request.continue();
  });
  const status = () => page.$eval("#save_status", (element) => element.textContent);
  const undo_enabled = () => page.$eval("#undo_button", (element) => !element.disabled);
  // Not awaited: the page's load event may wait on the document held back.
  void page.goto(`http://127.0.0.1:${port}${page_address}`, { waitUntil: "domcontentloaded", timeout: 0 }).catch(() => {});
  await page.waitForFunction(() => typeof window.tablet_has_unsaved_edits === "function", { timeout: 40000, polling: 200 });
  await sleep(500);
  console.log(`before the load: save status "${await status()}", undo enabled ${await undo_enabled()}`);
  // A line with the line tool, in the middle of the canvas.
  const draw_line = async () => {
    await page.keyboard.press("l");
    const canvas = await page.$("canvas");
    const box = await canvas.boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x - 100, y);
    await page.mouse.down();
    for (let step = 1; step <= 10; step++) await page.mouse.move(x - 100 + step * 20, y + step * 5);
    await page.mouse.up();
    await sleep(300);
  };
  await draw_line();
  console.log(`after a line drawn before the load: unsaved edits ${await page.evaluate(() => window.tablet_has_unsaved_edits())}, undo enabled ${await undo_enabled()}`);
  release_document();
  await page.waitForFunction(() => document.getElementById("save_status")?.textContent !== "autosave OFF", { timeout: 30000 });
  await sleep(1000);
  console.log(`after the load: save status "${await status()}", unsaved edits ${await page.evaluate(() => window.tablet_has_unsaved_edits())}, undo enabled ${await undo_enabled()}`);
  await page.keyboard.down("Control");
  await page.keyboard.press("z");
  await page.keyboard.up("Control");
  await sleep(300);
  console.log(`after ctrl+z: save status "${await status()}", unsaved edits ${await page.evaluate(() => window.tablet_has_unsaved_edits())}`);
  await sleep(AUTOSAVE_WAIT_MS);
  console.log(`${AUTOSAVE_WAIT_MS} ms later: save status "${await status()}"`);
  console.log(`file after the undo: ${file_summary()}`);
  // Drawing after the load works as before: the line is saved, and undoing it saves the
  // document without it.
  await draw_line();
  console.log(`after a line drawn after the load: unsaved edits ${await page.evaluate(() => window.tablet_has_unsaved_edits())}, undo enabled ${await undo_enabled()}`);
  await sleep(AUTOSAVE_WAIT_MS);
  console.log(`${AUTOSAVE_WAIT_MS} ms later: save status "${await status()}", file: ${file_summary()}`);
  await page.click("#undo_button");
  await sleep(AUTOSAVE_WAIT_MS);
  console.log(`undo button, ${AUTOSAVE_WAIT_MS} ms later: save status "${await status()}", undo enabled ${await undo_enabled()}`);
} finally {
  await browser.close();
}
console.log(`file after: ${file_summary()}`);
