// Runs before the app's own code: the drawing comes out of this file, and nothing is saved anywhere.
const slider_page_data = JSON.parse(document.getElementById("slider_page_data").textContent);
const MOUSE_BUTTON_LEFT = 0;
const TURN_RADIANS_PER_PIXEL = 0.006;
const STEEPEST_PITCH = 1.55;

// How far each part has gone from today (0) to the target (100).
const part_percents = Object.fromEntries(Object.keys(slider_page_data.parts).map((name) => [name, 0]));

// The app asks for a document's revision to see whether it changed: here that is the percents.
function shown_revision() {
  return Object.values(part_percents).join();
}

function blended_document_json() {
  const blended = structuredClone(slider_page_data.today);
  for (const [name, changes] of Object.entries(slider_page_data.parts)) {
    const share = part_percents[name] / 100;
    if (share === 0) continue;
    for (const [path, step] of changes) {
      let holder = blended;
      for (const key of path.slice(0, -1)) holder = holder[key];
      holder[path[path.length - 1]] += step * share;
    }
  }
  return JSON.stringify(blended);
}

const fetch_from_server = window.fetch.bind(window); // the real one, only for saving picks
window.fetch = async (address, options = {}) => {
  const path = String(address);
  const headers = { "Content-Type": "application/json", "X-Revision": shown_revision() };
  const is_read = options.method === undefined || options.method === "GET";
  if (!is_read) return new Response("{}", { headers });
  if (path === "/api/documents") return new Response(JSON.stringify([{ name: "character-1", mtime_ms: 0, revision: shown_revision() }]), { headers });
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

// NOTE: the app takes no changed document while a pointer is down, so it must not see the
// pointer on the slider bar. These listeners come before the app's own.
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
