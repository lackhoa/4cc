// Runs before the app's own code: the drawing comes out of this file, and nothing is saved anywhere.
const slider_page_data = JSON.parse(document.getElementById("slider_page_data").textContent);
const MOUSE_BUTTON_LEFT = 0;
const TURN_RADIANS_PER_PIXEL = 0.006;
const STEEPEST_PITCH = 1.55;

// What the review server filled in: the picks so far and the key to add one. null = the page was opened some other way.
const saved_picks = JSON.parse(document.getElementById("saved_picks").textContent);
const earlier_picks = saved_picks?.picks ?? []; // {time, percents}, the newest last

// The address: #<part>=80&...&view=yaw,pitch,distance,pivot x,y,z
const address_values_at_opening = new URLSearchParams(location.hash.slice(1));

function percents_from_address(address_values) {
  const percents = {};
  for (const name of Object.keys(slider_page_data.parts)) {
    if (!address_values.has(name)) continue;
    const percent = Number(address_values.get(name));
    if (percent >= 0 && percent <= 100) percents[name] = percent;
  }
  return percents;
}

function percents_at_opening() {
  const newest_percents = earlier_picks.at(-1)?.percents ?? slider_page_data.opening_percents;
  const known_percents = Object.fromEntries(Object.entries(newest_percents).filter(([name]) => name in slider_page_data.parts));
  return { ...known_percents, ...percents_from_address(address_values_at_opening) };
}

// The sliders the page opens at a number of its own; empty = nothing picked yet.
const opening_percents = percents_at_opening();

// How far each part has gone from today (0) to the target (100).
const part_percents = Object.fromEntries(Object.keys(slider_page_data.parts).map((name) => [name, opening_percents[name] ?? 0]));

// Every number that a slider changes, once, with the steps of all the parts that change it.
function changing_numbers_of_all_parts() {
  const changing_numbers = new Map();
  for (const [part_name, changes] of Object.entries(slider_page_data.parts)) {
    for (const [path, step] of changes) {
      const path_text = path.join("/");
      if (!changing_numbers.has(path_text)) {
        const holder_path = path.slice(0, -1);
        const key = path.at(-1);
        const number_today = object_at(slider_page_data.today, holder_path)[key];
        changing_numbers.set(path_text, { holder_path, key, number_today, steps: [] });
      }
      changing_numbers.get(path_text).steps.push({ part_name, step });
    }
  }
  return [...changing_numbers.values()];
}

function object_at(root, path) {
  let found = root;
  for (const key of path) found = found[key];
  return found;
}

const changing_numbers = changing_numbers_of_all_parts();

// Always from today's numbers, never on top of what is there: many small moves must not add up to an error.
// NOTE: the objects are looked up each time, because the app gives a pinned point a new position object.
function set_numbers_at_percents(drawing) {
  for (const { holder_path, key, number_today, steps } of changing_numbers) {
    let number = number_today;
    for (const { part_name, step } of steps) number += step * part_percents[part_name] / 100;
    object_at(drawing, holder_path)[key] = number;
  }
}

function blended_document_json() {
  const blended = structuredClone(slider_page_data.today);
  set_numbers_at_percents(blended);
  return JSON.stringify(blended);
}

// The app asks every 2 s whether the document has another revision and would load it again. It never
// has: the app loads the drawing once, and the sliders change it in place (after_app.js).
const ONLY_REVISION = "opened";

const fetch_from_server = window.fetch.bind(window); // the real one, only for saving picks
window.fetch = async (address, options = {}) => {
  const path = String(address);
  const headers = { "Content-Type": "application/json", "X-Revision": ONLY_REVISION };
  const is_read = options.method === undefined || options.method === "GET";
  if (!is_read) return new Response("{}", { headers });
  if (path === "/api/documents") return new Response(JSON.stringify([{ name: "character-1", mtime_ms: 0, revision: ONLY_REVISION }]), { headers });
  if (path.startsWith("/api/documents/")) return new Response(blended_document_json(), { headers });
  if (path.startsWith("/api/page-view-settings/")) return new Response(JSON.stringify(slider_page_data.settings), { headers });
  return new Response("", { status: 404 });
};

// NOTE: the review server shows the page in a sandbox where the real localStorage throws.
const stored_in_page = new Map();
Object.defineProperty(window, "localStorage", {
  value: {
    getItem: (key) => stored_in_page.get(key) ?? null,
    setItem: (key, value) => stored_in_page.set(key, String(value)),
    removeItem: (key) => stored_in_page.delete(key),
  },
});

// The app must not take the pointer on the slider bar for one on the drawing. These listeners
// come before the app's own.
for (const type of ["pointerdown", "pointermove", "pointerup"]) {
  window.addEventListener(type, (event) => {
    const is_on_slider_bar = event.target instanceof Element && event.target.closest("#slider_bar") !== null;
    if (is_on_slider_bar) event.stopImmediatePropagation();
  }, true);
}

// A left drag turns the model and never reaches the drawing tools. Right drag, wheel and touch are the app's own.
const app_canvas = document.getElementById("canvas");
let turning_from = null; // the pointer's last place during a left drag

function start_turning(event) {
  if (event.pointerType === "touch" || event.target !== app_canvas || event.button !== MOUSE_BUTTON_LEFT) return;
  turning_from = { x: event.clientX, y: event.clientY };
  app_canvas.setPointerCapture(event.pointerId);
  event.stopImmediatePropagation();
}

function turn_or_hover(event) {
  if (turning_from !== null) {
    const camera = window.debug_camera;
    const pitch = camera.pitch + (event.clientY - turning_from.y) * TURN_RADIANS_PER_PIXEL;
    camera.yaw -= (event.clientX - turning_from.x) * TURN_RADIANS_PER_PIXEL;
    camera.pitch = Math.max(-STEEPEST_PITCH, Math.min(STEEPEST_PITCH, pitch));
    turning_from = { x: event.clientX, y: event.clientY };
    window.debug_request_camera_render();
    event.stopImmediatePropagation();
    return;
  }
  const is_hover = event.pointerType !== "touch" && event.target === app_canvas && event.buttons === 0;
  if (is_hover) event.stopImmediatePropagation(); // no highlight of what a click would pick
}

function stop_turning(event) {
  if (turning_from === null) return;
  turning_from = null;
  event.stopImmediatePropagation();
}

window.addEventListener("pointerdown", start_turning, true);
window.addEventListener("pointermove", turn_or_hover, true);
window.addEventListener("pointerup", stop_turning, true);
window.addEventListener("pointercancel", stop_turning, true);
