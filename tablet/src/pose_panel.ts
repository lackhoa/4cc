// The DOM of the pose panel, the page's optional `#pose_panel`: the animation editor. It shows a
// PosePanelState and reports what the user does (PosePanelActions); what an action does to the
// document and to the pose on screen is the sketchpad's.
import { AnimationPoseBox, AnimationPoseValues } from "./animation";
import { PoseValueName } from "./animation_edit";
import { BodyPart, FramesBeforePose, MoveKind, PartWeight, PartWeights, PoseMoveSettings } from "./animation_moves";

export const SLOWEST_FRAMES_PER_SECOND = 1;
export const FASTEST_FRAMES_PER_SECOND = 60;

export type PosePanelState = {
  animation_names: string[];
  chosen_animation: number; // index into animation_names
  frames_per_second: number;
  boxes: AnimationPoseBox[];
  marked_pose: number | null; // index into boxes
  shown_frame: number; // of the marked pose
  loop_part: LoopPartFrames | null; // the frames that play; null = all
  pose_values: AnimationPoseValues; // of the marked pose, or on screen while the loop plays or none is marked
  // Of the marked pose; null = none is marked.
  marked_pose_values: AnimationPoseValues | null;
  set_values: PoseValueName[] | null; // the others run through from the pose before
  move: PoseMoveSettings | null; // how she gets into it
  frames_before_pose: FramesBeforePose | null; // null also when no value moves into it
  moves_in_timeline: LoopPartFrames[]; // the frames of the moves into all poses
  part_weights: PartWeights;
  // Of the poses before and after the marked one; null = none is marked.
  previous_pose_values: AnimationPoseValues | null;
  next_pose_values: AnimationPoseValues | null;
};

export type NeighborPose = "previous" | "next";

// Both ends included.
export type LoopPartFrames = { first_frame: number; last_frame: number };

export type PosePanelActions = {
  choose_animation: (index: number) => void;
  add_animation: () => void;
  copy_animation: () => void;
  rename_animation: () => void;
  delete_animation: () => void;
  set_frames_per_second: (frames_per_second: number) => void;
  hold_pose: (pose_index: number) => void;
  // Null: the whole animation.
  play_loop_part: (part: LoopPartFrames | null) => void;
  add_pose: () => void;
  add_in_between: () => void;
  cut_pose: () => void;
  delete_pose: () => void;
  change_pose_length: (added_frames: 1 | -1) => void;
  // A slider is pressed, moved (each time its value changes) and let go.
  pose_slider_pressed: () => void;
  pose_slider_moved: (name: PoseValueName, value: number) => void;
  pose_slider_released: (label: string) => void;
  copy_value_from_neighbor_pose: (neighbor: NeighborPose, name: PoseValueName, label: string) => void;
  // Sets the value in the marked pose as it is there, or lets it go: then it runs through again.
  change_value_is_set: (name: PoseValueName, is_set: boolean, label: string) => void;
  change_pose_move: (move: PoseMoveSettings, label: string) => void;
  // A slider of the move, between pose_slider_pressed and pose_slider_released.
  pose_move_slider_moved: (move: PoseMoveSettings) => void;
  change_part_weight: (part: BodyPart, weight: PartWeight) => void;
};

// One slider. Its own value is in the unit shown beside it: the pose value times `shown_per_value`.
type PoseSlider = { pose_value: PoseValueName; label: string; shown_per_value: number; min: number; max: number; step: number; unit: string; title: string };

const DEGREES_PER_TURN = 360;
// The eyes go as far as the toolbar's sliders, 0.13 turns, in steps of 0.001 turns.
const EYE_SLIDER_RANGE = { shown_per_value: DEGREES_PER_TURN, min: -46.8, max: 46.8, step: 0.36, unit: "\u00b0" };
const POSE_SLIDERS: readonly PoseSlider[] = [
  { pose_value: "head_yaw_turns", label: "turn", shown_per_value: DEGREES_PER_TURN, min: -45, max: 45, step: 1, unit: "\u00b0", title: "head left-right" },
  // A negative nod lifts the chin.
  { pose_value: "head_nod_turns", label: "chin up", shown_per_value: -DEGREES_PER_TURN, min: -25, max: 25, step: 1, unit: "\u00b0", title: "head up-down" },
  { pose_value: "head_roll_turns", label: "tilt", shown_per_value: DEGREES_PER_TURN, min: -45, max: 45, step: 1, unit: "\u00b0", title: "head toward a shoulder" },
  { pose_value: "blink_weight", label: "blink", shown_per_value: 100, min: 0, max: 100, step: 1, unit: "%", title: "0 = open, 100 = shut" },
  { pose_value: "eye_yaw_turns", label: "eyes \u2194", ...EYE_SLIDER_RANGE, title: "eyes left-right" },
  { pose_value: "eye_pitch_turns", label: "eyes \u2195", ...EYE_SLIDER_RANGE, title: "eyes up-down" },
  { pose_value: "arm_elbow_turns", label: "elbow", shown_per_value: DEGREES_PER_TURN, min: 0, max: 140, step: 1, unit: "\u00b0", title: "right arm: bends the elbow" },
  // Beyond 155 degrees her forearm looks lumpy, and a real one hardly turns further (plan-forearm-twist.md Q3).
  { pose_value: "arm_forearm_twist_turns", label: "forearm", shown_per_value: DEGREES_PER_TURN, min: -20, max: 155, step: 1, unit: "\u00b0", title: "right arm: turns the palm from front to back" },
  { pose_value: "arm_wrist_turns", label: "wrist", shown_per_value: DEGREES_PER_TURN, min: -60, max: 60, step: 1, unit: "\u00b0", title: "right arm: bends the hand, positive = toward the palm" },
];
// A dragged value is stored with this many decimals: 10 / 360 has no end.
const STORED_DECIMALS = 6;

const MOVE_KINDS: readonly { kind: MoveKind; label: string }[] = [
  { kind: "hold_then_jump", label: "hold, then jump" },
  { kind: "even", label: "even" },
  { kind: "slow_start", label: "slow start, sudden stop" },
  { kind: "slow_start_and_end", label: "slow start and end" },
];
const LARGEST_WIND_UP_PERCENT = 40;
const LARGEST_OVERSHOOT_PERCENT = 40;
const MOST_MOVE_FRAMES = 24;
const MOST_WIND_UP_FRAMES = 12;
const BODY_PARTS: readonly BodyPart[] = ["head", "eyes", "arm", "hand"];
const PART_WEIGHT_CHOICES: readonly PartWeight[] = ["light", "normal", "heavy"];

// How near the pointer must be to an end of the loop bar to grab it. Less than half a frame of a
// short animation, so the middle of a one-frame bar still takes a click.
const LOOP_BAR_END_GRAB_PX = 6;

export type PosePanel = { show_state: (state: PosePanelState) => void };

export function create_pose_panel(panel: HTMLElement, actions: PosePanelActions): PosePanel {
  function add_button(row: HTMLElement, text: string, title: string, on_click: () => void): HTMLButtonElement {
    const button = document.createElement("button");
    button.textContent = text;
    button.title = title;
    button.addEventListener("click", on_click);
    row.append(button);
    return button;
  }
  function add_row(class_name: string): HTMLElement {
    const row = document.createElement("div");
    row.className = class_name;
    panel.append(row);
    return row;
  }

  // The animations of the drawing.
  const animation_row = add_row("pose_panel_row");
  const animation_select = document.createElement("select");
  animation_select.title = "the animation that plays";
  animation_select.addEventListener("change", () => {
    const chosen = animation_select.selectedIndex;
    animation_select.blur(); // else the page's hotkeys choose another animation
    actions.choose_animation(chosen);
  });
  animation_row.append(animation_select);
  add_button(animation_row, "new", "a new animation: one pose at rest", actions.add_animation);
  add_button(animation_row, "copy", "a copy of this animation", actions.copy_animation);
  add_button(animation_row, "rename", "rename this animation", actions.rename_animation);
  const delete_animation_button = add_button(animation_row, "delete", "delete this animation (undo brings it back)", actions.delete_animation);
  const speed_input = document.createElement("input");
  speed_input.type = "number";
  speed_input.min = String(SLOWEST_FRAMES_PER_SECOND);
  speed_input.max = String(FASTEST_FRAMES_PER_SECOND);
  speed_input.step = "1";
  let shown_frames_per_second = 0;
  speed_input.addEventListener("change", () => {
    const frames_per_second = Number(speed_input.value);
    const is_allowed = Number.isInteger(frames_per_second) && frames_per_second >= SLOWEST_FRAMES_PER_SECOND && frames_per_second <= FASTEST_FRAMES_PER_SECOND;
    if (is_allowed) actions.set_frames_per_second(frames_per_second);
    else speed_input.value = String(shown_frames_per_second);
  });
  const speed_label = document.createElement("label");
  speed_label.className = "pose_panel_at_end";
  speed_label.title = `speed, ${SLOWEST_FRAMES_PER_SECOND} to ${FASTEST_FRAMES_PER_SECOND} frames per second`;
  speed_label.append(speed_input, " fps");
  animation_row.append(speed_label);

  // The poses of the chosen animation.
  const pose_row = add_row("pose_panel_row");
  const pose_label = document.createElement("span");
  pose_label.title = "the left and right arrow keys step one frame, while no point is selected";
  pose_row.append(pose_label);
  const add_pose_button = add_button(pose_row, "+ pose", "adds a copy of what is on screen after the marked pose, or at the end when none is marked", actions.add_pose);
  add_pose_button.className = "pose_panel_at_end";
  const in_between_button = add_button(pose_row, "+ in-between", "adds a pose of one frame, halfway between the marked pose and the next one (after the last: the first)", actions.add_in_between);
  const cut_button = add_button(pose_row, "cut", "cuts the pose in two before the marked frame, which starts the second one; the length stays the same", actions.cut_pose);
  const shorter_button = add_button(pose_row, "\u2212", "holds the pose one frame shorter", () => actions.change_pose_length(-1));
  const longer_button = add_button(pose_row, "+", "holds the pose one frame longer", () => actions.change_pose_length(1));
  const delete_pose_button = add_button(pose_row, "delete", "deletes the pose (undo brings it back)", actions.delete_pose);

  // The strip over the timeline. Its bar covers the frames that play: a drag along the strip plays
  // the frames it went over, a drag of one end of the bar moves that end, a click plays the whole
  // animation.
  const loop_strip = add_row("pose_loop_strip");
  loop_strip.title = "drag along here to loop only those frames, drag an end of the bar to move it; click to loop the whole animation again";
  const loop_bar = document.createElement("div");
  loop_strip.append(loop_bar);
  let shown_frame_count = 1; // of the whole animation
  let shown_loop_part: LoopPartFrames | null = null;
  // The part reaches from the start frame to the current one, which follows the pointer. The start
  // frame is the one that was pressed, or for an end of the bar the frame at its other end.
  type LoopStripDrag = {
    moves_end: boolean;
    start_frame: number;
    current_frame: number;
    pointer_offset_px: number; // from the middle of the end's frame to where it was grabbed
  };
  let loop_strip_drag: LoopStripDrag | null = null;

  function loop_strip_frame_at(client_x: number): number {
    const strip_box = loop_strip.getBoundingClientRect();
    const frame = Math.floor(((client_x - strip_box.left) / strip_box.width) * shown_frame_count);
    return Math.min(Math.max(frame, 0), shown_frame_count - 1);
  }
  // The end of the shown part that the pointer is on, the nearer one of two. Null: on neither, or
  // the whole animation plays.
  function loop_bar_end_at(client_x: number): "first" | "last" | null {
    if (shown_loop_part === null) return null;
    const bar_box = loop_bar.getBoundingClientRect();
    const first_distance = Math.abs(client_x - bar_box.left);
    const last_distance = Math.abs(client_x - bar_box.right);
    if (Math.min(first_distance, last_distance) > LOOP_BAR_END_GRAB_PX) return null;
    if (first_distance < last_distance) return "first";
    return "last";
  }
  function start_loop_strip_drag(client_x: number): LoopStripDrag {
    const end = loop_bar_end_at(client_x);
    if (end === null || shown_loop_part === null) {
      const frame = loop_strip_frame_at(client_x);
      return { moves_end: false, start_frame: frame, current_frame: frame, pointer_offset_px: 0 };
    }
    const { first_frame, last_frame } = shown_loop_part;
    const bar_box = loop_bar.getBoundingClientRect();
    const half_frame_px = bar_box.width / (last_frame - first_frame + 1) / 2;
    if (end === "first") {
      return { moves_end: true, start_frame: last_frame, current_frame: first_frame, pointer_offset_px: client_x - (bar_box.left + half_frame_px) };
    }
    return { moves_end: true, start_frame: first_frame, current_frame: last_frame, pointer_offset_px: client_x - (bar_box.right - half_frame_px) };
  }
  // Null while the pointer is still at the frame where it was pressed: a click so far.
  function dragged_loop_part(): LoopPartFrames | null {
    if (loop_strip_drag === null) return null;
    const { moves_end, start_frame, current_frame } = loop_strip_drag;
    if (start_frame === current_frame && !moves_end) return null;
    return { first_frame: Math.min(start_frame, current_frame), last_frame: Math.max(start_frame, current_frame) };
  }
  function show_loop_bar(): void {
    const part = dragged_loop_part() ?? shown_loop_part;
    loop_strip.classList.toggle("loops_part", part !== null);
    const { first_frame, last_frame } = part ?? { first_frame: 0, last_frame: shown_frame_count - 1 };
    loop_bar.style.left = `${(first_frame / shown_frame_count) * 100}%`;
    loop_bar.style.width = `${((last_frame - first_frame + 1) / shown_frame_count) * 100}%`;
  }
  loop_strip.addEventListener("pointerdown", (event) => {
    if (!event.isPrimary || event.button !== 0) return;
    loop_strip.setPointerCapture(event.pointerId);
    loop_strip_drag = start_loop_strip_drag(event.clientX);
  });
  loop_strip.addEventListener("pointermove", (event) => {
    if (loop_strip_drag === null) {
      loop_strip.classList.toggle("on_bar_end", loop_bar_end_at(event.clientX) !== null);
      return;
    }
    loop_strip_drag.current_frame = loop_strip_frame_at(event.clientX - loop_strip_drag.pointer_offset_px);
    show_loop_bar();
  });
  loop_strip.addEventListener("pointerup", () => {
    if (loop_strip_drag === null) return;
    const part = dragged_loop_part();
    loop_strip_drag = null;
    actions.play_loop_part(part);
  });
  loop_strip.addEventListener("pointercancel", () => {
    loop_strip_drag = null;
    show_loop_bar();
  });

  // One box per pose, as wide as the frames it is held.
  const timeline = add_row("pose_timeline");
  let timeline_text = ""; // the boxes and moves it was made from
  let timeline_boxes: HTMLButtonElement[] = [];

  const slider_grid = add_row("pose_sliders");
  let pressed_slider_label: string | null = null;
  // NOTE: not the slider's `change`: it does not come when a drag ends where it began. On the
  // window, because the pointer may leave the slider before it is lifted.
  function release_pressed_slider(): void {
    if (pressed_slider_label === null) return;
    actions.pose_slider_released(pressed_slider_label);
    pressed_slider_label = null;
  }
  // One drag of a slider, or one key press on it, is one undo.
  function connect_slider(input: HTMLInputElement, label: string, on_moved: () => void): void {
    input.addEventListener("pointerdown", () => {
      pressed_slider_label = label;
      actions.pose_slider_pressed();
    });
    input.addEventListener("input", on_moved);
    // After a drag this comes after the release above; alone it is a key press on the slider.
    input.addEventListener("change", () => {
      input.blur(); // else the arrow keys move the slider and the selected point
      if (pressed_slider_label === null) actions.pose_slider_released(label);
    });
  }
  window.addEventListener("pointerup", release_pressed_slider);
  window.addEventListener("pointercancel", release_pressed_slider);
  // Let go where the page did not hear of it, for example over another window.
  window.addEventListener("pointermove", (event) => {
    if (event.buttons === 0) release_pressed_slider();
  });
  const sliders = POSE_SLIDERS.map((slider) => {
    const input = document.createElement("input");
    input.type = "range";
    input.min = String(slider.min);
    input.max = String(slider.max);
    input.step = String(slider.step);
    const number = document.createElement("output");
    const label = document.createElement("label");
    label.title = slider.title;
    label.append(slider.label, input, number);
    const copy_previous_title = `${slider.label}: the same as in the previous pose (before the first: the last)`;
    const copy_previous_button = add_button(label, "prev", copy_previous_title, () => actions.copy_value_from_neighbor_pose("previous", slider.pose_value, slider.label));
    const copy_next_title = `${slider.label}: the same as in the next pose (after the last: the first)`;
    const copy_next_button = add_button(label, "next", copy_next_title, () => actions.copy_value_from_neighbor_pose("next", slider.pose_value, slider.label));
    // Drawn before the name (draw/index.html).
    const set_dot = add_button(label, "", "", () => actions.change_value_is_set(slider.pose_value, !set_dot.classList.contains("is_set"), slider.label));
    set_dot.className = "pose_set_dot";
    slider_grid.append(label);
    connect_slider(input, slider.label, () => {
      const value = Number((Number(input.value) / slider.shown_per_value).toFixed(STORED_DECIMALS));
      actions.pose_slider_moved(slider.pose_value, value + 0); // + 0: -0 becomes 0
    });
    return { slider, label, input, number, copy_previous_button, copy_next_button, set_dot };
  });

  // How she gets into the marked pose.
  const move_box = add_row("pose_move_box");
  const move_title = document.createElement("div");
  move_box.append(move_title);
  let shown_move: PoseMoveSettings | null = null;
  function add_move_row(): HTMLElement {
    const row = document.createElement("div");
    row.className = "pose_panel_row";
    move_box.append(row);
    return row;
  }
  function add_text(row: HTMLElement, text: string): HTMLElement {
    const span = document.createElement("span");
    span.textContent = text;
    row.append(span);
    return span;
  }
  function change_move(change: Partial<PoseMoveSettings>, label: string): void {
    if (shown_move !== null) actions.change_pose_move({ ...shown_move, ...change }, label);
  }
  const kind_row = add_move_row();
  const kind_buttons = MOVE_KINDS.map(({ kind, label }) => ({ kind, button: add_button(kind_row, label, "", () => change_move({ kind }, label)) }));
  let shown_move_frame_count = 0;
  const fewer_move_frames_button = add_button(kind_row, "\u2212", "the move takes one frame less", () => change_move({ move_frame_count: shown_move_frame_count - 1 }, "shorter move"));
  fewer_move_frames_button.classList.add("pose_panel_at_end");
  const move_frames_text = add_text(kind_row, "");
  const more_move_frames_button = add_button(kind_row, "+", "the move takes one more of the frames before this pose", () => change_move({ move_frame_count: shown_move_frame_count + 1 }, "longer move"));

  function add_move_slider(row: HTMLElement, label: string, title: string, largest_percent: number, changed_move: (fraction: number) => Partial<PoseMoveSettings>): HTMLInputElement {
    add_text(row, label).title = title;
    const input = document.createElement("input");
    input.type = "range";
    input.min = "0";
    input.max = String(largest_percent);
    input.step = "1";
    input.title = title;
    row.append(input);
    connect_slider(input, label, () => {
      if (shown_move !== null) actions.pose_move_slider_moved({ ...shown_move, ...changed_move(Number(input.value) / 100) });
    });
    return input;
  }
  const swing_row = add_move_row();
  const wind_up_input = add_move_slider(swing_row, "wind-up", "first a little the other way", LARGEST_WIND_UP_PERCENT, (fraction) => ({ wind_up_fraction: fraction }));
  const wind_up_text = add_text(swing_row, "");
  let shown_wind_up_frame_count = 0;
  const fewer_wind_up_frames_button = add_button(swing_row, "\u2212", "the wind-up takes one frame less", () => change_move({ wind_up_frame_count: shown_wind_up_frame_count - 1 }, "shorter wind-up"));
  const wind_up_frames_text = add_text(swing_row, "");
  const more_wind_up_frames_button = add_button(swing_row, "+", "the wind-up takes one frame more", () => change_move({ wind_up_frame_count: shown_wind_up_frame_count + 1 }, "longer wind-up"));
  const overshoot_input = add_move_slider(swing_row, "overshoot", "a little too far, then back; the weights below say how fast", LARGEST_OVERSHOOT_PERCENT, (fraction) => ({ overshoot_fraction: fraction }));
  const overshoot_text = add_text(swing_row, "");

  const weight_row = add_row("pose_panel_row pose_weights");
  add_text(weight_row, "weight").title = "in every animation of this drawing: a heavy part takes longer to come back from an overshoot";
  const weight_selects = BODY_PARTS.map((part) => {
    const label = document.createElement("label");
    const select = document.createElement("select");
    select.replaceChildren(...PART_WEIGHT_CHOICES.map((weight) => new Option(weight)));
    select.addEventListener("change", () => {
      select.blur(); // else the page's hotkeys choose another weight
      actions.change_part_weight(part, PART_WEIGHT_CHOICES[select.selectedIndex]);
    });
    label.append(part, " ", select);
    weight_row.append(label);
    return { part, select };
  });

  // The largest way of a value that is set in the marked pose, in the unit of its slider.
  function largest_way_into_pose(state: PosePanelState): { size: number; unit: string } | null {
    if (state.set_values === null || state.marked_pose_values === null || state.previous_pose_values === null) return null;
    let largest: { size: number; unit: string } | null = null;
    for (const slider of POSE_SLIDERS) {
      if (!state.set_values.includes(slider.pose_value)) continue;
      const way = state.marked_pose_values[slider.pose_value] - state.previous_pose_values[slider.pose_value];
      const size = Math.abs(way * slider.shown_per_value);
      if (size > (largest?.size ?? 0)) largest = { size, unit: slider.unit };
    }
    return largest;
  }
  function frames_text(frame_count: number): string {
    return `${frame_count} ${frame_count === 1 ? "frame" : "frames"}`;
  }
  function show_move(state: PosePanelState): void {
    const { move, frames_before_pose } = state;
    shown_move = move;
    move_box.classList.toggle("has_no_pose", move === null);
    move_title.textContent = move === null ? "How she gets into a pose: choose one" : `How she gets into pose ${state.marked_pose! + 1}`;
    for (const { kind, button } of kind_buttons) {
      button.disabled = move === null;
      button.classList.toggle("current", kind === move?.kind);
    }
    wind_up_input.disabled = move === null;
    overshoot_input.disabled = move === null;

    // What fits before this pose, or what is stored while nothing moves into it.
    const has_move_frames = move !== null && move.kind !== "hold_then_jump";
    const has_wind_up = move !== null && move.wind_up_fraction > 0;
    shown_move_frame_count = frames_before_pose !== null && has_move_frames ? frames_before_pose.move_frame_count : move?.move_frame_count ?? 0;
    shown_wind_up_frame_count = frames_before_pose !== null && has_wind_up ? frames_before_pose.wind_up_frame_count : move?.wind_up_frame_count ?? 0;
    let has_free_frame = true;
    if (frames_before_pose !== null) has_free_frame = frames_before_pose.move_frame_count + frames_before_pose.wind_up_frame_count < frames_before_pose.room;
    move_frames_text.textContent = has_move_frames ? frames_text(shown_move_frame_count) : "no frames";
    fewer_move_frames_button.disabled = !has_move_frames || shown_move_frame_count <= 1;
    more_move_frames_button.disabled = !has_move_frames || !has_free_frame || shown_move_frame_count >= MOST_MOVE_FRAMES;
    wind_up_frames_text.textContent = has_wind_up ? frames_text(shown_wind_up_frame_count) : "no frames";
    fewer_wind_up_frames_button.disabled = !has_wind_up || shown_wind_up_frame_count <= 1;
    more_wind_up_frames_button.disabled = !has_wind_up || !has_free_frame || shown_wind_up_frame_count >= MOST_WIND_UP_FRAMES;

    const largest_way = largest_way_into_pose(state);
    function show_fraction(input: HTMLInputElement, text: HTMLElement, fraction: number): void {
      const percent = Math.round(fraction * 100);
      input.value = String(percent);
      text.textContent = `${percent}%`;
      if (largest_way !== null && percent > 0) text.textContent += ` = ${Math.round(largest_way.size * fraction)}${largest_way.unit}`;
    }
    show_fraction(wind_up_input, wind_up_text, move?.wind_up_fraction ?? 0);
    show_fraction(overshoot_input, overshoot_text, move?.overshoot_fraction ?? 0);
    for (const { part, select } of weight_selects) select.selectedIndex = PART_WEIGHT_CHOICES.indexOf(state.part_weights[part]);
  }

  function make_timeline(boxes: readonly AnimationPoseBox[], moves: readonly LoopPartFrames[]): void {
    const frame_count = boxes[boxes.length - 1].last_frame + 1;
    timeline.style.gridTemplateColumns = `repeat(${frame_count}, minmax(0, 1fr))`;
    timeline.replaceChildren();
    timeline_boxes = [];
    for (const [i, box] of boxes.entries()) {
      const box_button = add_button(timeline, String(i + 1), pose_box_frames_text(box), () => actions.hold_pose(i));
      // Grid lines count from 1, and the end line is the one after the last frame.
      box_button.style.gridColumn = `${box.first_frame + 1} / ${box.last_frame + 2}`;
      timeline_boxes.push(box_button);
    }
    for (const move of moves) {
      const stripes = document.createElement("div");
      stripes.className = "pose_move_stripes";
      stripes.style.gridColumn = `${move.first_frame + 1} / ${move.last_frame + 2}`;
      timeline.append(stripes);
    }
  }

  function show_state(state: PosePanelState): void {
    const option_names = Array.from(animation_select.options).map((option) => option.text);
    if (JSON.stringify(option_names) !== JSON.stringify(state.animation_names)) {
      animation_select.replaceChildren(...state.animation_names.map((name) => new Option(name)));
    }
    animation_select.selectedIndex = state.chosen_animation;
    delete_animation_button.disabled = state.animation_names.length === 1;
    if (document.activeElement !== speed_input || shown_frames_per_second !== state.frames_per_second) speed_input.value = String(state.frames_per_second);
    shown_frames_per_second = state.frames_per_second;

    const boxes_text = JSON.stringify([state.boxes, state.moves_in_timeline]);
    if (boxes_text !== timeline_text) {
      timeline_text = boxes_text;
      make_timeline(state.boxes, state.moves_in_timeline);
    }
    for (const [i, box_button] of timeline_boxes.entries()) box_button.classList.toggle("current", i === state.marked_pose);
    const marked_box = state.marked_pose === null ? null : state.boxes[state.marked_pose];
    // The line at the shown frame (draw/index.html).
    const frame_count = state.boxes[state.boxes.length - 1].last_frame + 1;
    timeline.classList.toggle("shows_frame", marked_box !== null);
    timeline.style.setProperty("--shown_frame_left", `${(state.shown_frame / frame_count) * 100}%`);
    timeline.style.setProperty("--shown_frame_width", `${100 / frame_count}%`);
    shown_frame_count = frame_count;
    shown_loop_part = state.loop_part;
    show_loop_bar();
    if (marked_box === null) {
      pose_label.textContent = `none of the ${state.boxes.length} poses`;
    } else {
      pose_label.textContent = `pose ${state.marked_pose! + 1} of ${state.boxes.length}, frame ${state.shown_frame}`;
    }
    delete_pose_button.disabled = marked_box === null || state.boxes.length === 1;
    in_between_button.disabled = marked_box === null || state.boxes.length === 1;
    cut_button.disabled = marked_box === null || state.shown_frame === marked_box.first_frame;
    longer_button.disabled = marked_box === null;
    shorter_button.disabled = marked_box === null || marked_box.first_frame === marked_box.last_frame;

    show_move(state);
    for (const { slider, label, input, number, copy_previous_button, copy_next_button, set_dot } of sliders) {
      const is_set = state.set_values === null || state.set_values.includes(slider.pose_value);
      label.classList.toggle("runs_through", !is_set);
      set_dot.classList.toggle("is_set", is_set);
      set_dot.disabled = state.set_values === null || state.marked_pose === 0;
      if (state.marked_pose === 0) set_dot.title = "the first pose sets every value";
      else if (is_set) set_dot.title = "set in this pose, exact in its first frame; click: it runs through from the pose before";
      else set_dot.title = "runs through from the pose before; click or move the slider: set in this pose";
      // Off where there is nothing to copy: the two poses have the same value.
      const previous_value = state.previous_pose_values?.[slider.pose_value] ?? null;
      copy_previous_button.disabled = previous_value === null || previous_value === state.pose_values[slider.pose_value];
      const next_value = state.next_pose_values?.[slider.pose_value] ?? null;
      copy_next_button.disabled = next_value === null || next_value === state.pose_values[slider.pose_value];
      const shown_value = state.pose_values[slider.pose_value] * slider.shown_per_value;
      // A slider under the finger is at the value already, but for the rounding.
      if (Math.abs(Number(input.value) - shown_value) > slider.step / 2) input.value = String(shown_value);
      number.textContent = `${Math.round(shown_value) + 0}${slider.unit}`; // + 0: -0 reads 0
    }
  }
  return { show_state };
}

function pose_box_frames_text(box: AnimationPoseBox): string {
  if (box.first_frame === box.last_frame) return `frame ${box.first_frame}`;
  return `frame ${box.first_frame} to ${box.last_frame}`;
}
