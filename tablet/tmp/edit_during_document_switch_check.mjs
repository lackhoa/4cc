// Edit during a document switch (2026-12-09): the docs panel switch emptied the undo
// history before the new file's fetch, so a pen edit made while the fetch was on its way
// went into the cleared drawing with an undo entry holding that empty drawing; an undo
// after the fetch brought the empty drawing back, and the autosave wrote it over the new file.
// This opens plain /draw/ on document A, switches to document B in the docs panel with B's
// GET held back, draws a line with the line tool ("l" + a mouse drag) while it is
// held, lets the fetch finish, presses ctrl+z, waits out the autosave, and prints what both
// files on disk hold before and after.
// It WRITES both documents: run it on copies (documents/<copy>.json), never on documents
// that matter. Fresh browser profile (no crash buffer).
// Usage: node tmp/edit_during_document_switch_check.mjs <port> <document A> <document B> [fail]
//   fail: B's GET is answered 500 instead: the switch fails, and the page should take input
//   again with autosave OFF, write neither file, and switch back to A from the docs panel.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "file:///C:/Users/vodan/AppData/Roaming/npm/node_modules/@mermaid-js/mermaid-cli/node_modules/puppeteer/lib/puppeteer/puppeteer.js";

const AUTOSAVE_WAIT_MS = 5000;
const [port, document_a, document_b, mode] = process.argv.slice(2);
const switch_fails = mode === "fail";
if (port === undefined || document_a === undefined || document_b === undefined) throw new Error("usage: <port> <document A> <document B>");
const documents_folder = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "documents");

function file_summary(name) {
  const text = fs.readFileSync(path.join(documents_folder, `${name}.json`), "utf8");
  const parsed = JSON.parse(text).document;
  return `${name}: ${text.length} bytes, ${parsed.strokes.length} strokes, ${parsed.vertices.length} vertices, ${parsed.patches.length} patches`;
}
const both_files = () => `${file_summary(document_a)} | ${file_summary(document_b)}`;
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

console.log(`files before: ${both_files()}`);
const browser = await puppeteer.launch({ headless: true, args: ["--window-size=1200,900"] });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1200, height: 900 });
  page.on("console", (message) => { if (message.type() === "error" || message.type() === "warning") console.log(`  page ${message.type()}: ${message.text()}`); });
  page.on("dialog", async (dialog) => { console.log(`  dialog: ${dialog.message()}`); await dialog.dismiss(); });
  // Plain /draw/ opens the document it last had open (localStorage).
  await page.evaluateOnNewDocument((name) => localStorage.setItem("autodraw_tablet_current_document", name), document_a);
  let hold_b = false;
  let release_b = null;
  const b_released = new Promise((resolve) => { release_b = resolve; });
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === `/api/documents/${document_b}` || url.pathname === `/api/documents/${document_a}`) {
      const held = hold_b && request.method() === "GET" && url.pathname === `/api/documents/${document_b}`;
      console.log(`  ${request.method()} ${url.pathname}${url.search}${held ? " (held back)" : ""}`);
      if (held) {
        void b_released.then(() => (switch_fails ? request.respond({ status: 500, body: "check: switch fails" }) : request.continue()));
        return;
      }
    }
    void request.continue();
  });
  const status = () => page.$eval("#save_status", (element) => element.textContent);
  const undo_enabled = () => page.$eval("#undo_button", (element) => !element.disabled);
  const unsaved = () => page.evaluate(() => window.tablet_has_unsaved_edits());
  void page.goto(`http://127.0.0.1:${port}/draw/`, { waitUntil: "domcontentloaded", timeout: 0 }).catch(() => {});
  await page.waitForFunction(() => typeof window.tablet_has_unsaved_edits === "function", { timeout: 40000, polling: 200 });
  await page.waitForFunction(() => { const text = document.getElementById("save_status")?.textContent; return text !== undefined && text !== "autosave OFF"; }, { timeout: 30000 });
  await sleep(1000);
  console.log(`${document_a} loaded: save status "${await status()}"`);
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
  await page.click("#docs_button");
  const b_button = await page.waitForFunction((name) => [...document.querySelectorAll("#docs_panel button")].find((button) => button.textContent === name), { timeout: 10000 }, document_b);
  hold_b = true;
  await b_button.asElement().click();
  await sleep(500);
  console.log(`switching (fetch held): save status "${await status()}", undo enabled ${await undo_enabled()}`);
  await draw_line();
  console.log(`after a line drawn during the switch: unsaved edits ${await unsaved()}, undo enabled ${await undo_enabled()}`);
  release_b();
  if (switch_fails) {
    await sleep(2000);
    console.log(`after the failed switch: save status "${await status()}", undo enabled ${await undo_enabled()}`);
    await draw_line();
    console.log(`after a line drawn after the failed switch: unsaved edits ${await unsaved()}, undo enabled ${await undo_enabled()}`);
    await sleep(AUTOSAVE_WAIT_MS);
    console.log(`${AUTOSAVE_WAIT_MS} ms later: save status "${await status()}", files: ${both_files()}`);
    hold_b = false;
    await page.click("#docs_button");
    const a_button = await page.waitForFunction((name) => [...document.querySelectorAll("#docs_panel button")].find((button) => button.textContent === name), { timeout: 10000 }, document_a);
    await a_button.asElement().click();
    await page.waitForFunction(() => document.getElementById("save_status")?.textContent !== "autosave OFF", { timeout: 30000 });
    await sleep(AUTOSAVE_WAIT_MS);
    console.log(`switched back to ${document_a}: save status "${await status()}", unsaved edits ${await unsaved()}, undo enabled ${await undo_enabled()}`);
    await browser.close();
    console.log(`files after: ${both_files()}`);
    process.exit(0); // a module has no top-level return

  }
  await page.waitForFunction(() => document.getElementById("save_status")?.textContent !== "autosave OFF", { timeout: 30000 });
  await sleep(1000);
  console.log(`after the switch: save status "${await status()}", unsaved edits ${await unsaved()}, undo enabled ${await undo_enabled()}`);
  await page.keyboard.down("Control");
  await page.keyboard.press("z");
  await page.keyboard.up("Control");
  await sleep(300);
  console.log(`after ctrl+z: save status "${await status()}", unsaved edits ${await unsaved()}`);
  await sleep(AUTOSAVE_WAIT_MS);
  console.log(`${AUTOSAVE_WAIT_MS} ms later: save status "${await status()}"`);
  console.log(`files after the undo: ${both_files()}`);
  // Drawing after the switch works as before: the line is saved into B, and undoing it
  // saves B without it.
  await draw_line();
  console.log(`after a line drawn after the switch: unsaved edits ${await unsaved()}, undo enabled ${await undo_enabled()}`);
  await sleep(AUTOSAVE_WAIT_MS);
  console.log(`${AUTOSAVE_WAIT_MS} ms later: save status "${await status()}", ${file_summary(document_b)}`);
  await page.click("#undo_button");
  await sleep(AUTOSAVE_WAIT_MS);
  console.log(`undo button, ${AUTOSAVE_WAIT_MS} ms later: save status "${await status()}", undo enabled ${await undo_enabled()}`);
} finally {
  await browser.close();
}
console.log(`files after: ${both_files()}`);
