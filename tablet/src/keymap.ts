// The sketchpad's hotkeys: which keys run which action. To rebind an action, change its
// keys here; the button labels follow. What each action does is `hotkey_actions` in
// sketchpad.ts.
//
// An action can have several keys; the first one is shown on its button. No keys = no hotkey.
// "ctrl+" is cmd too on a Mac. Letters are written in lower case, whatever Caps Lock says.
//
// Two groups (plan-selection-keys.md Q3): a selection key runs only while something is
// selected (a line, a vertex, a handle or a patch; an armed tool does not count), and then
// it wins over a global key on the same key. With nothing selected the global key runs. A
// key may be in both groups once; twice inside one group is an error at load.

export type HotkeyAction = GlobalHotkeyAction | SelectionHotkeyAction;

export type SelectionHotkeyAction =
  | "split"
  | "toggle_one_handle"
  | "other_handle"
  | "fit";

export type GlobalHotkeyAction =
  | "draw_line"
  | "merge"
  | "patch_or_pin"
  | "extrude"
  | "toggle_always_drawn"
  | "toggle_style"
  | "delete"
  | "unselect_all"
  | "undo"
  | "redo"
  | "snap_camera"
  | "toggle_reference"
  | "toggle_reference_only"
  | "toggle_surfaces"
  | "toggle_picture_view"
  | "toggle_reference_angle"
  | "copy_camera_angle"
  | "toggle_history"
  | "command_palette"
  | "play_or_stop"
  | NudgeAction;

// A nudge reads shift (a bigger step) and ctrl (inside the line's plane) itself, so its keys
// are written without them, and work with them held too. Do not bind another action to ctrl
// or shift + a nudge key: it would take that press from the nudge.
export type NudgeAction =
  | "nudge_left"
  | "nudge_right"
  | "nudge_down"
  | "nudge_up"
  | "nudge_away"
  | "nudge_closer";

type Letter = "a" | "b" | "c" | "d" | "e" | "f" | "g" | "h" | "i" | "j" | "k" | "l" | "m"
  | "n" | "o" | "p" | "q" | "r" | "s" | "t" | "u" | "v" | "w" | "x" | "y" | "z";
type Digit = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9";
type NamedKey = "arrowleft" | "arrowright" | "arrowdown" | "arrowup" | "delete" | "backspace" | "escape" | "enter" | "tab" | "space";
type Punctuation = "`" | "-" | "=" | "[" | "]" | "\\" | ";" | "'" | "," | "." | "/";
type Key = Letter | Digit | NamedKey | Punctuation;
export type Hotkey = `${"" | "ctrl+"}${"" | "shift+"}${Key}`;

export const selection_keymap: Record<SelectionHotkeyAction, Hotkey[]> = {
  split: ["s"], // "split here" with a pinned vertex selected, else "split patches" with a line selected whose ends sit on other lines; nothing when no split fits
  toggle_one_handle: ["1", "2"], // the "1 handle" button: one handle <-> two handles, either key (Khoa, 2026-12-13)
  other_handle: ["tab"], // a handle selected: the line's other handle; only a line selected: its p1 (Khoa, 2026-12-14)
  fit: ["f"], // the selected vertex or lines onto the reference surface (auto_fit.ts, plan-auto-fit.md Q13)
};

export const global_keymap: Record<GlobalHotkeyAction, Hotkey[]> = {
  draw_line: ["l"],
  merge: ["m"],
  patch_or_pin: ["p"], // whichever of the two buttons fits the selection
  extrude: ["e"],
  toggle_always_drawn: ["k"],
  toggle_style: ["w"],
  delete: ["d", "delete", "backspace"], // a Mac keyboard's "delete" is backspace
  unselect_all: ["escape"],

  undo: ["ctrl+z"],
  redo: ["ctrl+shift+z"],

  snap_camera: ["a"],
  toggle_reference: ["r", "q"],
  toggle_reference_only: ["shift+r"], // only the reference, to flip between it and the model (Khoa, 2026-12-14)
  toggle_surfaces: ["s"],
  toggle_picture_view: ["v"],
  toggle_reference_angle: ["c"], // the small second view with its own camera (reference_angle.ts)
  copy_camera_angle: ["shift+c"], // a link to the view the page shows, onto the clipboard (Khoa, 2026-12-22)
  toggle_history: ["h"], // the history panel (Khoa, 2026-12-13)
  command_palette: [";"], // command_palette.ts (Khoa, 2026-12-15)
  play_or_stop: ["space"], // the document's loops (Khoa, 2026-12-26)

  nudge_left: ["arrowleft"],
  nudge_right: ["arrowright"],
  nudge_down: ["arrowdown"],
  nudge_up: ["arrowup"],
  nudge_away: ["i"], // in, away from the viewer
  nudge_closer: ["o"],
};

function action_of_each_hotkey<Action extends HotkeyAction>(group: Record<Action, Hotkey[]>): Map<string, Action> {
  const action_by_hotkey = new Map<string, Action>();
  for (const action of Object.keys(group) as Action[]) {
    for (const hotkey of group[action]) {
      const other_action = action_by_hotkey.get(hotkey);
      if (other_action !== undefined) {
        const message = `keymap.ts: "${hotkey}" is bound to both ${other_action} and ${action}`;
        if (typeof document !== "undefined") document.body.textContent = message; // else the page is just blank
        throw new Error(message);
      }
      action_by_hotkey.set(hotkey, action);
    }
  }
  return action_by_hotkey;
}
const global_action_by_hotkey = action_of_each_hotkey(global_keymap);
const selection_action_by_hotkey = action_of_each_hotkey(selection_keymap);

export function is_nudge_action(action: HotkeyAction): action is NudgeAction {
  return action.startsWith("nudge_");
}

export function is_selection_action(action: HotkeyAction): action is SelectionHotkeyAction {
  return action in selection_keymap;
}

// The action a key press runs, or null. While something is selected a selection key wins
// over a global key on the same key.
export function hotkey_action_of_key_press(event: KeyboardEvent, something_is_selected: boolean): HotkeyAction | null {
  if (event.altKey) return null;
  let key = event.key.toLowerCase();
  if (key === " ") key = "space";
  let hotkey = key;
  if (event.shiftKey) hotkey = `shift+${hotkey}`;
  if (event.ctrlKey || event.metaKey) hotkey = `ctrl+${hotkey}`;
  if (something_is_selected) {
    const selection_action = selection_action_by_hotkey.get(hotkey);
    if (selection_action !== undefined) return selection_action;
  }
  const action = global_action_by_hotkey.get(hotkey);
  if (action !== undefined) return action;

  const action_of_bare_key = global_action_by_hotkey.get(key);
  if (action_of_bare_key !== undefined && is_nudge_action(action_of_bare_key)) return action_of_bare_key;
  return null;
}

// True while the focus is in a field the keyboard writes into (a name, a width number):
// the page's shortcut keys then belong to that field. A slider or a checkbox that still
// has the focus from the last click does not count.
export function keyboard_is_typing_into_a_field(): boolean {
  const active = document.activeElement;
  if (active instanceof HTMLTextAreaElement) return true;
  if (!(active instanceof HTMLInputElement)) return false;
  if (active.type === "range") return false;
  if (active.type === "checkbox") return false;
  return true;
}

// The editor's rule for every field (what keyboard_is_typing_into_a_field counts): Escape or
// Enter leaves it, as a click elsewhere would, so the typed text applies (the blur fires the
// field's change) and the page's keys work again. A field needs no key code of its own for
// this. The key press ends there: the page's own Escape (dropping the selection) does not
// also fire. Listens on the document while bubbling, so a field's own handler runs first and
// one that stops the key (the command palette's search) keeps it.
export function leave_field_on_escape_or_enter(): void {
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" && event.key !== "Enter") return;
    if (!keyboard_is_typing_into_a_field()) return;
    if (event.key === "Enter" && document.activeElement instanceof HTMLTextAreaElement) return; // a new line there
    event.stopPropagation(); // the page's key handlers listen on the window, after the document
    (document.activeElement as HTMLElement).blur();
  });
}

// The keys of an action, whichever group it is in.
function hotkeys_of(action: HotkeyAction): Hotkey[] {
  if (is_selection_action(action)) return selection_keymap[action];
  return global_keymap[action];
}

// A button's text with the action's first key after it: "merge (M)".
export function text_with_hotkey(text: string, action: HotkeyAction): string {
  const hotkeys = hotkeys_of(action);
  if (hotkeys.length === 0) return text;
  return `${text} (${hotkeys[0].toUpperCase()})`;
}
