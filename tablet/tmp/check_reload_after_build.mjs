// Which open pages reload after a build. Builds this checkout, serves it on a port of its own, and changes source files
// for a moment (put back at the end). Run it in a worktree with nothing uncommitted in the files it changes.
// Usage: node tmp/check_reload_after_build.mjs <port>
import { execSync, spawn } from "node:child_process"; import fs from "node:fs";
import puppeteer from "puppeteer-core";
const port = process.argv[2]; const build = () => execSync("npx vite build", { stdio: "pipe" });
const wait = (ms) => new Promise((r) => setTimeout(r, ms)); let failures = 0;
const check = (ok, what) => { console.log(ok ? "ok  " : "FAIL", what); if (!ok) failures++; };
build();
const server = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "preview", "--port", port, "--strictPort"], { stdio: "ignore" });
const browser = await puppeteer.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true, args: ["--use-angle=d3d11", "--ignore-gpu-blocklist", "--enable-gpu"] });
const originals = new Map();
const change = (file) => { const text = fs.readFileSync(file, "utf8"); if (!originals.has(file)) originals.set(file, text); fs.writeFileSync(file, text + `\n(globalThis as any).__reload_check = ${Date.now()};\n`); };
try {
  await wait(1200);
  const open = async (path) => {
    const page = await browser.newPage(); page.loads = 0; await page.setRequestInterception(true);
    page.on("request", (r) => (r.method() === "GET" || r.method() === "HEAD" ? r.continue() : r.abort())); page.on("load", () => page.loads++);
    await page.goto(`http://localhost:${port}${path}`, { waitUntil: "load" }); return page;
  };
  const draw = await open("/draw/?document=character-1"), list = await open("/pages/bone-list/");
  const loads_after = async (step) => { draw.loads = 0; list.loads = 0; await step(); await wait(2600); return `draw ${draw.loads} list ${list.loads}`; };
  const expect = async (what, wanted, step) => { const got = await loads_after(step); check(got === wanted, `${what}: ${got} (wanted ${wanted})`); };
  await expect("no build", "draw 0 list 0", async () => {});
  await expect("the same code again", "draw 0 list 0", async () => build());
  const list_script = "pages/bone-list/main.ts";
  await expect(`only the bone list (${list_script})`, "draw 0 list 1", async () => { change(list_script); build(); });
  await expect("only the drawing page (src/sketchpad.ts)", "draw 1 list 0", async () => { change("src/sketchpad.ts"); build(); });
  await expect("code of both (src/view_link.ts)", "draw 1 list 1", async () => { change("src/view_link.ts"); build(); });
  await draw.evaluate(() => window.dispatchEvent(new PointerEvent("pointerdown")));
  await expect("pen held", "draw 0 list 0", async () => { change("src/sketchpad.ts"); build(); });
  await expect("pen lifted", "draw 1 list 0", () => draw.evaluate(() => window.dispatchEvent(new PointerEvent("pointerup"))));
  await draw.evaluate(() => { window.__real = window.tablet_has_unsaved_edits; window.tablet_has_unsaved_edits = () => true; });
  await expect("unsaved edit", "draw 0 list 0", async () => { change("src/sketchpad.ts"); build(); });
  await expect("saved", "draw 1 list 0", () => draw.evaluate(() => { window.tablet_has_unsaved_edits = window.__real; }));
} finally {
  for (const [file, text] of originals) fs.writeFileSync(file, text);
  await browser.close(); server.kill();
}
console.log(failures === 0 ? "all passed" : `${failures} failed`); process.exit(failures === 0 ? 0 : 1);
