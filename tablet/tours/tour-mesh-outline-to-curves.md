# Tour: every heuristic of the outline curves program

A mesh goes in. A few cubic curves come out that stay within the allowed distance of the mesh's outline, seen from one side. The test page is `pages/test-outline-curves`. Its "rule" choice (step 9) swaps the furthest distance limit for a limit on each curve's area or on its average distance, to compare the three; under those two the distance is only reported, not kept.

A heuristic here means a rule or a number that was chosen, not derived. Each one could be
different, and the result would change. Each stop says the rule, its value, who chose it, why,
and its known weakness.

Who chose what: Khoa chose the allowed distance (the one steering number, a slider), the price
factor 2 and the turn limit 60°, by eye on the phalanx, mandible, scapula and pelvis. The rest
were chosen by Claude and not tested on their own.

The stops are in the order the program runs: the mesh to the outline (`outline_of_mesh.ts`),
the outline to curves (`curves_for_outline.ts`), then what the page adds. Within a stop, the
code blocks are in file order.

What is weakest, in Claude's view:

1. The 35° corner angle with the 1 % span. Everything starts from the corners, both numbers are
   Claude's, and on a shape with small details the span is too coarse.
2. Greedy splitting: within the allowed distance, but not with the fewest curves.
3. The turn limit only stops drops. A curve that turns far by itself after the splits stays.
4. Separate pieces get nothing. From some sides a real part of the shape gets no curves.

## The side shown first
`side-shown-first` d44f8468

## The outline is traced on a grid of cells
`grid-of-cells` f693a9bd

## Which closed lines are kept
`kept-lines` b0b1077d

Weakest point 4.

## The whole program, and its one steering number
`whole-program` 873ca361

## Measuring a direction over 1 % of the length
`measuring-a-direction` 417a92f4

Weakest point 1, with the next stop.

## What a corner is
`what-a-corner-is` 777eda30

## The start points
`start-points` 2aa25399

## Corner or smooth join
`corner-or-smooth-join` 0e822ba1

## Fitting one curve
`fitting-one-curve` 3f77594e

## How distance and area are measured
`distance-and-area` 41c2b331

## Splitting at the furthest-off point
`splitting` ed8215a6

Weakest point 2.

## Limit rules: furthest distance, area per curve, average distance
`limit-rules` eefac26e

## Dropping joins by loss
`dropping-joins` 5fde379a

## The turn of a curve and the 60° limit
`turn-limit` 2d287ed0

Weakest point 3.

## What the page adds
`the-page` 35bd1227
