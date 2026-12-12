// Checks for plan-selection-keys.md: a selection key wins over a global key only while
// something is selected. Run: npx tsx tmp/check_selection_keys.ts
import { hotkey_action_of_key_press, text_with_hotkey } from "../src/keymap";

let failed = 0;
function check(name: string, actual: unknown, expected: unknown): void {
  const ok = actual === expected;
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${String(actual)}${ok ? "" : ` (expected ${String(expected)})`}`);
}
function press(key: string, modifiers: { ctrl?: boolean; shift?: boolean } = {}): KeyboardEvent {
  return { key, ctrlKey: modifiers.ctrl ?? false, metaKey: false, shiftKey: modifiers.shift ?? false, altKey: false } as KeyboardEvent;
}

check("s, nothing selected", hotkey_action_of_key_press(press("s"), false), "toggle_surfaces");
check("s, something selected", hotkey_action_of_key_press(press("s"), true), "split");
check("S with caps lock, something selected", hotkey_action_of_key_press(press("S"), true), "split");
check("ctrl+s, something selected", hotkey_action_of_key_press(press("s", { ctrl: true }), true), null);
check("m, something selected (global key still runs)", hotkey_action_of_key_press(press("m"), true), "merge");
check("r, something selected", hotkey_action_of_key_press(press("r"), true), "toggle_reference");
check("shift+arrowleft, something selected", hotkey_action_of_key_press(press("ArrowLeft", { shift: true }), true), "nudge_left");
check("label of split", text_with_hotkey("split here", "split"), "split here (S)");
check("label of merge", text_with_hotkey("merge", "merge"), "merge (M)");

console.log(failed === 0 ? "all passed" : `${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
