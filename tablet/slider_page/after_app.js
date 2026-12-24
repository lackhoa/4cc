// Runs after the app's own code: the slider bar, the keys and the address.
const ASK_APP_AGAIN_MS = 8;
const WRITE_ADDRESS_EVERY_MS = 400;
const big_slider = document.getElementById("big_slider");
const big_slider_percent = document.getElementById("big_slider_percent");
const flip_button = document.getElementById("flip_button");
const align_button = document.getElementById("align_button");
const recommended_button = document.getElementById("recommended_button");
const part_sliders = [...document.querySelectorAll("#slider_bar [data-part]")];
let is_app_catching_up = false;
let percents_behind_today = null; // where the sliders were, while space shows today
let percents_before_recommended = null; // where the sliders were, before the Recommended button moved them

// The app takes a changed document over by itself and keeps the camera; this asks it to look until it has the newest.
function let_app_catch_up() {
  is_app_catching_up = window.debug_persistence.base_revision !== shown_revision();
  if (!is_app_catching_up) return;
  document.dispatchEvent(new Event("visibilitychange"));
  setTimeout(let_app_catch_up, ASK_APP_AGAIN_MS);
}

function show_percents(changed_percents) {
  Object.assign(part_percents, changed_percents);
  for (const slider of part_sliders) {
    const percent = part_percents[slider.dataset.part];
    slider.value = percent;
    slider.parentElement.querySelector("output").textContent = `${percent}%`;
  }
  const all_percents = Object.values(part_percents);
  const average = all_percents.reduce((sum, percent) => sum + percent, 0) / all_percents.length;
  big_slider.value = average;
  big_slider_percent.textContent = `${Math.round(average)}%`;
  if (percents_behind_today === null) flip_button.textContent = "Show today (space)";
  else flip_button.textContent = "Back to the slider (space)";
  if (is_recommendation_shown() && percents_before_recommended !== null) recommended_button.textContent = "Back to my numbers";
  else recommended_button.textContent = "Recommended";
  if (!is_app_catching_up) let_app_catch_up();
}

function every_part_at(percent) {
  return Object.fromEntries(Object.keys(part_percents).map((name) => [name, percent]));
}

function move_sliders(changed_percents) {
  percents_behind_today = null;
  show_percents(changed_percents);
}

function flip_to_today_and_back() {
  if (percents_behind_today !== null) {
    move_sliders(percents_behind_today);
    return;
  }
  const is_today = Object.values(part_percents).every((percent) => percent === 0);
  if (is_today) return;
  percents_behind_today = { ...part_percents };
  show_percents(every_part_at(0));
}

function is_recommendation_shown() {
  const recommended = slider_page_data.recommended_percents;
  return Object.entries(part_percents).every(([name, percent]) => percent === recommended[name]);
}

function move_to_recommendation_and_back() {
  const percents_to_go_back_to = percents_before_recommended;
  if (is_recommendation_shown()) {
    if (percents_to_go_back_to === null) return;
    percents_before_recommended = null;
    move_sliders(percents_to_go_back_to);
    return;
  }
  percents_before_recommended = { ...(percents_behind_today ?? part_percents) };
  move_sliders(slider_page_data.recommended_percents);
}

// The app's own snap to the nearest front, side, back, top or bottom view; again goes back to the view before.
function align_view() {
  document.getElementById("view_button").click();
}

function look_from(yaw, pitch) {
  Object.assign(window.debug_camera, structuredClone(slider_page_data.opening_camera), { yaw, pitch });
  window.debug_request_camera_render();
}

big_slider.addEventListener("input", () => move_sliders(every_part_at(Number(big_slider.value))));
for (const slider of part_sliders) slider.addEventListener("input", () => move_sliders({ [slider.dataset.part]: Number(slider.value) }));
flip_button.addEventListener("click", () => {
  flip_button.blur();
  flip_to_today_and_back();
});
recommended_button.hidden = Object.keys(slider_page_data.recommended_percents).length === 0;
recommended_button.addEventListener("click", () => {
  recommended_button.blur();
  move_to_recommendation_and_back();
});
align_button.addEventListener("click", () => {
  align_button.blur();
  align_view();
});

// Of the app's own keys only A (align) works here; the arrows still move a slider that has the focus.
for (const type of ["keydown", "keyup"]) {
  window.addEventListener(type, (event) => {
    const is_space = event.code === "Space";
    if (is_space) event.preventDefault();
    const is_first_press = type === "keydown" && !event.repeat;
    const is_align = event.key.toLowerCase() === "a" && !event.ctrlKey && !event.metaKey && !event.altKey;
    if (is_space && is_first_press) flip_to_today_and_back();
    if (is_align && is_first_press) align_view();
    if (is_space || event.target.type !== "range") event.stopImmediatePropagation();
  }, true);
}
for (const type of ["mousedown", "click"]) app_canvas.addEventListener(type, (event) => event.stopImmediatePropagation(), true);
app_canvas.addEventListener("dblclick", (event) => {
  event.stopImmediatePropagation();
  look_from(0, 0);
}, true);

// The address: #<part>=80&...&view=yaw,pitch,distance,pivot x,y,z
function percents_from_address(address_values) {
  const percents = {};
  for (const name of Object.keys(part_percents)) {
    if (!address_values.has(name)) continue;
    const percent = Number(address_values.get(name));
    if (percent >= 0 && percent <= 100) percents[name] = percent;
  }
  return percents;
}

function restore_camera_from_address(address_values) {
  const numbers = (address_values.get("view") ?? "").split(",").map(Number);
  if (numbers.length !== 6 || !numbers.every(Number.isFinite)) return;
  const [yaw, pitch, distance, x, y, z] = numbers;
  Object.assign(window.debug_camera, { yaw, pitch, distance, pivot: { x, y, z } });
  window.debug_request_camera_render();
}

let written_address = location.hash;
function write_address() {
  const { yaw, pitch, distance, pivot } = window.debug_camera;
  const view = [yaw, pitch, distance, pivot.x, pivot.y, pivot.z].map((number) => Number(number.toFixed(4))).join();
  const percents = Object.entries(percents_behind_today ?? part_percents).map(([name, percent]) => `${name}=${percent}`);
  const address = `#${[...percents, `view=${view}`].join("&")}`;
  if (address === written_address) return;
  written_address = address;
  location.replace(address);
}

function restore_from_address_once_loaded() {
  // NOTE: the app sets its own opening camera when the drawing arrives, so the saved one goes in after that.
  const is_drawing_loaded = Boolean(window.debug_persistence?.base_revision);
  if (!is_drawing_loaded) {
    setTimeout(restore_from_address_once_loaded, 20);
    return;
  }
  const address_values = new URLSearchParams(location.hash.slice(1));
  restore_camera_from_address(address_values);
  show_percents({ ...slider_page_data.opening_percents, ...percents_from_address(address_values) });
  setInterval(write_address, WRITE_ADDRESS_EVERY_MS);
}
restore_from_address_once_loaded();
