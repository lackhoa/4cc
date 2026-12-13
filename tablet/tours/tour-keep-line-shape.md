# Tour: dragging an end keeps the line's shape

When you drag an end of a line, the line keeps the shape it had and continues along its own
curve: it grows by more of the same curve, or is trimmed back along it, and is then turned
onto the pen. Where its own curve can't reach the pen (it curls back, or a trim would pass a
pinned point), T is held and the line is magnified instead. The plan and the decisions
(Q1-Q7) are in `~/notes/tasks/autodraw_keep_line_shape/plan-keep-line-shape.md`.

The stops follow one drag: pen-down, each pen move, pen-up. Most of the work is in
`move_vertex_continuing_lines` and `continue_parameter` in `document.ts`. The drag starts in
`edit_mode.ts` (an end of the selected line) or in `sketchpad.ts` (a point selected alone).
Within a stop, the code blocks are in file order.

The check is `checks/check_keep_line_shape.ts` (the command to run it is in its header). It
drags every end of skull-zanatomy, read-only, and checks that:
- dragging out and back gives the start line again;
- the old part keeps its shape and pins keep their spot;
- one-handle lines stay one-handle;
- curling lines and trims past pins are magnified;
- nothing jumps across t_low and t_high.
It also reports the time per frame.

## Pen-down takes the start lines
`pen-down` faa9914b

## A start line: the curve read from the end that stays
`start-lines` 84b3b261

## Each pen move continues every line on the vertex
`each-pen-move` aa5cfb8e

## Choosing T, between t_low and t_high
`choosing-t` 8c44a01d

## Cutting the piece [0, T]
`cutting-the-piece` a9809d0a

## Turning onto the pen, and magnify
`turn-and-magnify` 3602fe2f

## Pins move to start t / T
`pins-at-t-over-t` f8e1f675

## The knot order: the leading line leads last
`knot-order` f74f565b

## Pen-up forgets the start lines
`pen-up` a84f6c4f
