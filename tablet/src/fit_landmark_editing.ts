// The landmark editing of a page that fits the template to a plate
// (fit-head-to-loomis-girl): the file as a whole is the unit of undo, with a selected
// landmark that can be renamed or removed, "add landmark" that waits for a template point
// to be picked (where the page says: the head model pane, or the views of
// fit-head-to-native-head), and reset to the starting file. Written against
// what both files have, `landmarks` with a `name` and a `template_point` each; the page
// decides what a new landmark's marks are and what to do after an edit (save, draw).
//
// The bottom bar's elements are found by fixed ids (one editor per page):
// add_landmark_button, landmark_name_field, remove_landmark_button,
// undo_landmark_edit_button, redo_landmark_edit_button, reset_landmarks_button.
// Also, at the bottom: remove and add back of a body mark on fit-body-to-figure-drawing,
// whose marks are a fixed list rather than an editable one.
import { BodyLandmarkName } from "./body_landmarks";
import { FigureDrawingMarksFile, starting_figure_drawing_marks_file } from "./figure_drawing_frame";
import { TemplatePoint } from "./loomis_girl_plate";

export type EditableLandmark = { name: string; template_point: TemplatePoint };
export type EditableLandmarksFile<L extends EditableLandmark> = { landmarks: L[] };

export type FitLandmarkEditorListeners<F extends EditableLandmarksFile<EditableLandmark>> = {
  starting_file: () => F;
  // The landmark "add" makes for a picked template point, null when it can't (the point
  // has no position in the loaded document). Its name is given by the editor.
  new_landmark: (template_point: TemplatePoint, name: string) => F["landmarks"][number] | null;
  // After the file changed (an edit, an undo, a reset): save it, redraw.
  on_edited: () => void;
  // After the selection or the "adding" state changed without the file changing: redraw.
  on_view_changed: () => void;
  // The text of the add button while adding is armed: says where to tap.
  armed_add_button_text: string;
};

export type FitLandmarkEditor<F extends EditableLandmarksFile<EditableLandmark>> = {
  file: F; // replaced as a whole by undo and reset: read it through the editor, don't keep a copy
  selected_landmark_index: number | null;
  is_adding_landmark: boolean; // "add landmark" is armed: the next template point picked becomes one
  // Call before changing `file`, then `landmarks_edited` after.
  remember_for_undo: () => void;
  landmarks_edited: () => void;
  undo_landmark_edit: () => void;
  redo_landmark_edit: () => void;
  select_landmark: (landmark_index: number | null) => void;
  add_landmark_at: (template_point: TemplatePoint) => void;
  remove_selected_landmark: () => void;
  rename_selected_landmark: (name: string) => void;
  reset_landmarks: () => void;
  // Enables / labels the bottom bar's buttons and name field for the current state. The
  // page calls it after its own state changes too (it is cheap).
  update_bottom_bar: () => void;
};

export function create_fit_landmark_editor<F extends EditableLandmarksFile<EditableLandmark>>(file: F, listeners: FitLandmarkEditorListeners<F>): FitLandmarkEditor<F> {
  const undo_stack: F[] = []; // the file as it was before each edit, oldest first
  const redo_stack: F[] = []; // the file as it was before each undo, oldest first
  const add_landmark_button = document.getElementById("add_landmark_button") as HTMLButtonElement;
  const landmark_name_field = document.getElementById("landmark_name_field") as HTMLInputElement;
  const remove_landmark_button = document.getElementById("remove_landmark_button") as HTMLButtonElement;
  const undo_button = document.getElementById("undo_landmark_edit_button") as HTMLButtonElement;
  const reset_button = document.getElementById("reset_landmarks_button") as HTMLButtonElement;
  const redo_button = document.getElementById("redo_landmark_edit_button") as HTMLButtonElement;

  const editor: FitLandmarkEditor<F> = {
    file,
    selected_landmark_index: null,
    is_adding_landmark: false,

    remember_for_undo: () => {
      undo_stack.push(structuredClone(editor.file));
      redo_stack.length = 0; // a new edit: what was undone can no longer be put back
    },

    landmarks_edited: () => {
      editor.update_bottom_bar();
      listeners.on_edited();
    },

    undo_landmark_edit: () => {
      const before = undo_stack.pop();
      if (before === undefined) return;
      redo_stack.push(editor.file);
      editor.file = before;
      if (editor.selected_landmark_index !== null && editor.selected_landmark_index >= editor.file.landmarks.length) editor.selected_landmark_index = null;
      editor.landmarks_edited();
    },

    redo_landmark_edit: () => {
      const after = redo_stack.pop();
      if (after === undefined) return;
      undo_stack.push(editor.file);
      editor.file = after;
      if (editor.selected_landmark_index !== null && editor.selected_landmark_index >= editor.file.landmarks.length) editor.selected_landmark_index = null;
      editor.landmarks_edited();
    },

    select_landmark: (landmark_index) => {
      editor.selected_landmark_index = landmark_index;
      editor.update_bottom_bar();
      listeners.on_view_changed();
    },

    // The new landmark is "landmark N" for the first free N, and becomes the selection.
    add_landmark_at: (template_point) => {
      const names = new Set(editor.file.landmarks.map((landmark) => landmark.name));
      let number = editor.file.landmarks.length + 1;
      while (names.has(`landmark ${number}`)) number++;
      const landmark = listeners.new_landmark(template_point, `landmark ${number}`);
      if (landmark === null) return;
      editor.remember_for_undo();
      editor.file.landmarks.push(landmark);
      editor.selected_landmark_index = editor.file.landmarks.length - 1;
      editor.is_adding_landmark = false;
      editor.landmarks_edited();
    },

    remove_selected_landmark: () => {
      if (editor.selected_landmark_index === null) return;
      editor.remember_for_undo();
      editor.file.landmarks.splice(editor.selected_landmark_index, 1);
      editor.selected_landmark_index = null;
      editor.landmarks_edited();
    },

    rename_selected_landmark: (name) => {
      const trimmed = name.trim();
      if (editor.selected_landmark_index === null || trimmed === "" || trimmed === editor.file.landmarks[editor.selected_landmark_index].name) {
        editor.update_bottom_bar();
        return;
      }
      editor.remember_for_undo();
      editor.file.landmarks[editor.selected_landmark_index].name = trimmed;
      editor.landmarks_edited();
    },

    reset_landmarks: () => {
      editor.remember_for_undo();
      editor.file = listeners.starting_file();
      editor.selected_landmark_index = null;
      editor.landmarks_edited();
    },

    update_bottom_bar: () => {
      const selected = editor.selected_landmark_index === null ? null : editor.file.landmarks[editor.selected_landmark_index];
      if (document.activeElement !== landmark_name_field) landmark_name_field.value = selected === null ? "" : selected.name;
      landmark_name_field.disabled = selected === null;
      remove_landmark_button.disabled = selected === null;
      undo_button.disabled = undo_stack.length === 0;
      redo_button.disabled = redo_stack.length === 0;
      add_landmark_button.classList.toggle("armed", editor.is_adding_landmark);
      add_landmark_button.textContent = editor.is_adding_landmark ? listeners.armed_add_button_text : "add landmark";
    },
  };

  const toggle_adding = (is_adding: boolean): void => {
    if (editor.is_adding_landmark === is_adding) return;
    editor.is_adding_landmark = is_adding;
    editor.update_bottom_bar();
    listeners.on_view_changed();
  };

  add_landmark_button.addEventListener("click", () => toggle_adding(!editor.is_adding_landmark));
  remove_landmark_button.addEventListener("click", editor.remove_selected_landmark);
  undo_button.addEventListener("click", editor.undo_landmark_edit);
  redo_button.addEventListener("click", editor.redo_landmark_edit);
  reset_button.addEventListener("click", editor.reset_landmarks);
  landmark_name_field.addEventListener("change", () => editor.rename_selected_landmark(landmark_name_field.value));
  landmark_name_field.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === "Escape") landmark_name_field.blur();
  });

  // Ctrl+Z undoes, Ctrl+Y or Ctrl+Shift+Z redoes, Delete removes the selected landmark,
  // Escape disarms "add landmark".
  window.addEventListener("keydown", (e) => {
    if (document.activeElement === landmark_name_field) return; // the keys belong to the name being typed
    const is_command = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (is_command && (key === "y" || (key === "z" && e.shiftKey))) {
      e.preventDefault();
      editor.redo_landmark_edit();
    } else if (is_command && key === "z") {
      e.preventDefault();
      editor.undo_landmark_edit();
    } else if (e.key === "Delete") {
      e.preventDefault();
      editor.remove_selected_landmark();
    } else if (e.key === "Escape") {
      toggle_adding(false);
    }
  });

  editor.update_bottom_bar();
  return editor;
}

// ---- the body marks of fit-body-to-figure-drawing ------------------------------------------
// A body landmark is one of a fixed list (BODY_LANDMARK_NAMES), so its mark is not deleted:
// "remove" keeps it in the marks file, marked removed (the views draw no mark for it, the fit
// leaves it out), and "add back" puts its mark at the starting place again. The page passes
// its own undo: remember_for_undo is called before the file changes; the page saves and
// redraws after.

export function remove_body_mark(marks_file: FigureDrawingMarksFile, name: BodyLandmarkName, remember_for_undo: () => void): void {
  remember_for_undo();
  const mark = marks_file.body_marks.find((body_mark) => body_mark.name === name)!;
  mark.is_removed = true;
  console.log(`body mark ${name}: removed`);
}

export function add_body_mark_back(marks_file: FigureDrawingMarksFile, name: BodyLandmarkName, remember_for_undo: () => void): void {
  remember_for_undo();
  const mark = marks_file.body_marks.find((body_mark) => body_mark.name === name)!;
  const starting_mark = starting_figure_drawing_marks_file().body_marks.find((body_mark) => body_mark.name === name)!;
  mark.front_half_width_pixels = starting_mark.front_half_width_pixels;
  mark.row_pixels = starting_mark.row_pixels;
  mark.side_column_pixels = starting_mark.side_column_pixels;
  mark.read_from_front = starting_mark.read_from_front;
  mark.read_from_side = starting_mark.read_from_side;
  mark.note = starting_mark.note;
  delete mark.is_removed;
  console.log(`body mark ${name}: added back at the starting mark (row ${mark.row_pixels}, side column ${mark.side_column_pixels})`);
}
