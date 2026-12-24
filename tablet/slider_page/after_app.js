// Runs after the app's own code: the slider bar, the keys and the address.
const ASK_APP_AGAIN_MS = 8;
const WRITE_ADDRESS_EVERY_MS = 400;
const big_slider = document.getElementById("big_slider");
const big_slider_percent = document.getElementById("big_slider_percent");
const flip_button = document.getElementById("flip_button");
const align_button = document.getElementById("align_button");
const recommended_button = document.getElementById("recommended_button");
const part_sliders = [...document.querySelectorAll("#slider_bar [data-part]")];
const back_to_mine_button = document.getElementById("back_to_mine_button");
const earlier_picks_menu = document.getElementById("earlier_picks_menu");
const picks_save_status = document.getElementById("picks_save_status");
const SAVE_AGAIN_MS = 3000;
const has_part_sliders = part_sliders.length > 0;
// What the review server filled in: the picks so far and the key to add one. null = the page was opened some other way.
const saved_picks = JSON.parse(document.getElementById("saved_picks").textContent);
const earlier_picks = saved_picks?.picks ?? []; // {time, percents}, the newest last
let is_app_catching_up = false;
// Where the small sliders stand: Khoa's numbers, or the recommendation as a preview.
const slider_percents = { ...part_percents };
// Khoa's own numbers. Only a small slider or the menu of earlier picks changes them.
let my_percents = { ...part_percents };
// The big slider: how far the model has gone from today (0) to where the small sliders stand (100).
let strength = 100;
let strength_behind_today = null; // where the big slider was, while space shows today

// The app takes a changed document over by itself and keeps the camera; this asks it to look until it has the newest.
function let_app_catch_up() {
  is_app_catching_up = window.debug_persistence.base_revision !== shown_revision();
  if (!is_app_catching_up) return;
  document.dispatchEvent(new Event("visibilitychange"));
  setTimeout(let_app_catch_up, ASK_APP_AGAIN_MS);
}

function show_sliders() {
  for (const [name, percent] of Object.entries(slider_percents)) part_percents[name] = percent * strength / 100;
  for (const slider of part_sliders) {
    const percent = slider_percents[slider.dataset.part];
    slider.value = percent;
    slider.closest("label").querySelector("output").textContent = `${percent}%`;
  }
  let big_percent = strength;
  if (!has_part_sliders) big_percent = part_percents.all;
  big_slider.value = big_percent;
  big_slider_percent.textContent = `${big_percent}%`;
  if (strength_behind_today === null) flip_button.textContent = "Show today";
  else flip_button.textContent = "Back";
  back_to_mine_button.hidden = is_same_percents(slider_percents, my_percents);
  if (!is_app_catching_up) let_app_catch_up();
}

function is_same_percents(first, second) {
  return Object.keys(part_percents).every((name) => first[name] === second[name]);
}

function every_part_at(percent) {
  return Object.fromEntries(Object.keys(part_percents).map((name) => [name, percent]));
}

function move_strength(percent) {
  strength_behind_today = null;
  strength = percent;
  show_sliders();
}

// Moves the small sliders and shows them at full strength.
function move_sliders(changed_percents) {
  Object.assign(slider_percents, changed_percents);
  move_strength(100);
}

function flip_to_today_and_back() {
  if (strength_behind_today !== null) {
    move_strength(strength_behind_today);
    return;
  }
  if (strength === 0) return;
  strength_behind_today = strength;
  strength = 0;
  show_sliders();
}

function pick_percents(changed_percents) {
  move_sliders(changed_percents);
  my_percents = { ...slider_percents };
  back_to_mine_button.hidden = true;
}

function show_earlier_picks() {
  earlier_picks_menu.replaceChildren(new Option("My earlier picks", ""));
  for (const pick of [...earlier_picks].reverse()) {
    const numbers = Object.entries(pick.percents).filter(([_name, percent]) => percent !== 0).map(([name, percent]) => {
      const label = slider_page_data.labels[name] ?? name;
      return `${label} ${percent}`;
    });
    const time = pick.time.slice(5, 16).replace("T", " ");
    const option = new Option(`${time}: ${numbers.join(", ") || "as today"}`, pick.time);
    option.percents = pick.percents;
    earlier_picks_menu.add(option);
  }
}

let is_saving = false;
async function save_my_percents() {
  if (saved_picks === null) {
    picks_save_status.textContent = "NOT saved: open this page through the review server";
    picks_save_status.className = "not_saved";
    return;
  }
  if (is_saving) return;
  const newest = earlier_picks.at(-1);
  if (newest !== undefined && is_same_percents({ ...every_part_at(0), ...newest.percents }, my_percents)) {
    picks_save_status.textContent = `Saved ${newest.time.slice(11, 16)}`;
    picks_save_status.className = "";
    return;
  }
  is_saving = true;
  let wait_ms = 0;
  try {
    const { save_path, page, key } = saved_picks;
    const response = await fetch_from_server(save_path, { method: "POST", keepalive: true, headers: { "Content-Type": "text/plain" }, body: JSON.stringify({ page, key, percents: my_percents }) });
    if (!response.ok) throw new Error(`the server answered ${response.status}`);
    earlier_picks.push(await response.json());
    show_earlier_picks();
  } catch (error) {
    picks_save_status.textContent = "NOT saved yet, trying again";
    picks_save_status.className = "not_saved";
    console.warn("the picks were not saved:", error);
    wait_ms = SAVE_AGAIN_MS;
  }
  is_saving = false;
  setTimeout(save_my_percents, wait_ms); // a slider may have moved meanwhile
}

// The app's own snap to the nearest front, side, back, top or bottom view; again goes back to the view before.
function align_view() {
  document.getElementById("view_button").click();
}

function look_from(yaw, pitch) {
  Object.assign(window.debug_camera, structuredClone(slider_page_data.opening_camera), { yaw, pitch });
  window.debug_request_camera_render();
}

big_slider.addEventListener("input", () => {
  const percent = Number(big_slider.value);
  if (has_part_sliders) move_strength(percent);
  else pick_percents({ all: percent });
});
if (!has_part_sliders) big_slider.addEventListener("change", save_my_percents);
for (const slider of part_sliders) {
  slider.addEventListener("input", () => pick_percents({ [slider.dataset.part]: Number(slider.value) }));
  slider.addEventListener("change", save_my_percents);
}
back_to_mine_button.addEventListener("click", () => {
  back_to_mine_button.blur();
  move_sliders(my_percents);
});
earlier_picks_menu.addEventListener("change", () => {
  const { percents } = earlier_picks_menu.selectedOptions[0];
  earlier_picks_menu.selectedIndex = 0;
  earlier_picks_menu.blur();
  if (percents === undefined) return;
  pick_percents({ ...every_part_at(0), ...percents });
  save_my_percents();
});
flip_button.addEventListener("click", () => {
  flip_button.blur();
  flip_to_today_and_back();
});
const fold_button = document.getElementById("fold_button");
const foldable = document.getElementById("foldable");
function fold(is_folded) {
  foldable.hidden = is_folded;
  if (is_folded) fold_button.textContent = "More";
  else fold_button.textContent = "Less";
}
fold(false);
fold_button.addEventListener("click", () => {
  fold_button.blur();
  fold(!foldable.hidden);
});
recommended_button.hidden = Object.keys(slider_page_data.recommended_percents).length === 0;
recommended_button.addEventListener("click", () => {
  recommended_button.blur();
  move_sliders(slider_page_data.recommended_percents);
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
  const percents = Object.entries(my_percents).map(([name, percent]) => `${name}=${percent}`);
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
  const newest_percents = earlier_picks.at(-1)?.percents ?? slider_page_data.opening_percents;
  const known_percents = Object.fromEntries(Object.entries(newest_percents).filter(([name]) => name in part_percents));
  const address_percents = percents_from_address(address_values);
  const opening_percents = { ...known_percents, ...address_percents };
  if (has_part_sliders && Object.keys(opening_percents).length === 0) {
    // Nothing picked yet: today, with the whole target at the other end of the big slider.
    pick_percents(every_part_at(100));
    move_strength(0);
  } else {
    pick_percents(opening_percents);
  }
  show_earlier_picks();
  // Numbers from an address may never have been saved: they are picks too. Ones that were saved
  // before stay where they are in the list, so an old tab does not become the newest pick.
  const is_saved_before = earlier_picks.some((pick) => is_same_percents({ ...every_part_at(0), ...pick.percents }, my_percents));
  if (Object.keys(address_percents).length > 0 && !is_saved_before) save_my_percents();
  setInterval(write_address, WRITE_ADDRESS_EVERY_MS);
}
restore_from_address_once_loaded();
