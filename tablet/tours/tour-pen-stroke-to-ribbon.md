# Tour: A pen stroke, from pointer event to ribbon on screen

The line tool is armed and the mouse drags across empty space. Only the mouse
edits; a pen or fingers on a tablet only move the view. The code still calls
the mouse's handlers "pen" (`on_pen_down` and the others), and so does this
tour. It follows that one drag: the browser event, the rubber-band preview while the pen moves,
the new stroke entering the document at pen up, the undo entry, and the frame
that turns the stroke into a camera-facing ribbon and draws it.

The prose of each stop lives in the source, right above the code it is about.
Within a stop, the code blocks are in file order, which is not always call
order.

## The browser event is sorted: the mouse edits, pen and fingers move the view
`pen-or-finger` 351fefd4

## Pen down opens a history step and picks a mode
`pen-down-picks-mode` 57b5db36

## The line tool places the start point
`line-start-point` c488f9bd

## Pen move drags the end, the preview shows it
`rubber-band-preview` 03a1bae3

## Pen up tells a tap from a drag
`pen-up-commits-line` b745463b

> c1, Khoa, 2026-12-01 09:59, on "pen_history_merge":
> when do we set this value to true?
>
> Claude: In one place only: `edit_mode_pen_up`, `src/sketchpad.ts` line 1280, when the pen up ends a drag of a control point of a stroke (`edit_state.dragging !== null`). The line above it sets the label to `move <point> of stroke <id>`.
>
> Every pen down sets it back to `false` (line 2365), so it is `true` only between that pen up branch and the `end_history_step` call at line 2480. There it means: if the previous history entry has the same label, extend that entry instead of adding one. So ten drags of the same control point are one undo.
>
> In this tour's flow (line tool) it is always `false`: each drawn line is its own undo entry. Line 1280 is in no stop, so I add no stop for it; I add one sentence to the prose of this stop saying the line tool never sets it.

The pen-up handler is the last block; `line_mode_pen_up` above it is what it
calls for the line tool.

## The stroke enters the document
`stroke-enters-document` e394eb47

`line_pen_up`, the last block, calls the two above it.

## One drag is one undo entry
`one-drag-one-undo-entry` d0a9a6bd

## A render request becomes one frame
`render-request-to-frame` 2ceef16d

## One ribbon per stroke
`one-ribbon-per-stroke` 5186d581

`append_stroke_ribbon` is called from the loop in `rebuild_stroke_mesh`, once
per side the stroke is drawn on.

## Upload and draw
`upload-and-draw` aa2fcd37
