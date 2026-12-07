// Page `test-first-block-on-mesh` (pages/test-first-block-on-mesh/): the first block on a mesh
// (plan-first-block-on-a-mesh, in ~/notes/tasks/autodraw_draw_as_data/). This file only draws and
// handles input; the geometry is in first_block_on_mesh.ts.
//
// Step 1: the phalanx in 3D, shaded (mesh_picture.ts, as on test-outline-curves), with its start
// box round it: the 12 edges and the 8 corners of the box. A drag on the canvas turns the camera
// (side_view_turned, a trackball as on test-outline-curves). The line above the canvas gives the
// box's three side lengths in mm.
//
// Step 2: the block. Its 8 block corners (each start box corner moved to the nearest point of the
// mesh), its 12 straight lines and its 6 patches (bilinear, filled half see-through so the bone
// shows through them). The start box stays, fainter. The line above the canvas adds how far the
// mesh is from the patches, mean and largest, in mm and as a share of the start box's longest
// side; the console logs how far each block corner moved.
//
// Step 3: the 12 lines fitted onto the mesh as curves, the patches filled from them (Coons). A
// switch above the canvas shows the block with straight lines or with fitted curves (the
// default); the text line gives the distances of both. The point of the mesh furthest from the
// shown block is marked (red dot, a short line to its nearest point on the block). The console
// logs per curve the largest move of its sampled points onto the mesh.
//
// Step 4: the block can be laid on the bone's convex hull instead of the bone (a choice above the
// canvas, the hull by default), so that it bounds the bone from outside. The distance is still
// from the bone's points; the text line adds how many of them are outside the block and the
// furthest outside, for the target chosen (straight and fitted). The red dot is the bone point
// furthest outside the shown block, or, when none is outside, the furthest from it as in step 3.
// The console logs all four blocks (bone or hull, straight or fitted).
//
// Step 5: the outer bound by flat cuts (outer_bound_by_flat_cuts.ts), a third choice of what to
// show (the default). A slider sets how many flat cuts (0 to 40); the outer bound's faces are
// drawn see-through with their edges, cut faces green, the newest cut yellow, what is left of the
// start box orange. The outer bound is convex and holds the bone, so its faces turned away from
// the eye are all behind the bone and the ones turned towards it all in front: drawn before and
// after the mesh, no sorting needed. The text line gives the mean and largest distance from the
// bone to the outer bound for the cuts shown and for every number of cuts, and a small chart
// shows them; the red dot is the bone point furthest from the outer bound.
//
// Step 6: curved cuts after the flat cuts (outer_bound_by_curved_cuts.ts), a second slider (0 to
// 4, 0 at first). The curved cuts are computed per number of flat cuts when it is first shown,
// then kept. With curved cuts the outer bound is no longer convex, so the back/front trick of
// step 5 no longer holds: its faces are cut into small pieces (outer_bound_pieces), sorted in
// among the mesh triangles; curved cut pieces blue, the newest curved cut yellow, the flat cuts
// all green. With 0 curved cuts the picture is step 5's. The text line adds the mean and largest
// for the cuts shown and for 0 to 4 curved cuts at the number of flat cuts shown.
//
// After step 6 (Khoa): one kind of cut, one slider. A flat cut is a curved cut with bend 0; all
// CUTS_COMPUTED cuts are chosen from the start box alone out of one candidate set (flat and bent),
// computed once at load (a short list since: the best ranked are solved for their deepest line
// and bend, see outer_bound_by_curved_cuts). One slider "cuts" (0 to 16) replaces the two; the chart and the text line
// are against the number of cuts. Bend-0 cuts green, bent blue, the newest yellow. Always drawn
// as pieces (the step 5 drawing above is gone from the page); the pieces' borders are clipped
// smooth. A face on a flat cut or the start box rests on a plane that holds the whole outer bound
// and the bone, so turned away it is behind both everywhere and facing it in front of both: those
// are drawn first and last, only the bent pieces are sorted in among the mesh triangles.
// "solid" (a checkbox): the outer bound opaque and shaded by the mesh's light, only the pieces
// facing the eye, without the bone, to see the shape the cuts make.
//
// Drawn on a plain 2D canvas, far to near (no depth buffer): the box's edges and corners behind
// its centre are drawn before the mesh, so the mesh covers them where it is in front, and the
// others after it; the block's lines and block corners the same way. The block's patches are
// sorted in among the mesh triangles (painter's algorithm): each patch cut into its grid's small
// quads, each by its centre's depth. Where a quad cuts through mesh triangles the order is only
// roughly right.
import { convex_hull_of_mesh } from "./convex_hull_of_mesh";
import { load_body_skeleton_obj_world } from "./drawing_page_meshes";
import {
  BLOCK_PATCH_GRID_CELLS,
  Block,
  MeshToBlockDistance,
  StartBox,
  block_line_point,
  block_on_mesh_from_start_box,
  block_patch_grid_points,
  block_with_curves_fitted_to_mesh,
  distance_from_mesh_to_block,
  start_box_half_diagonal,
  start_box_of_mesh,
} from "./first_block_on_mesh";
import { V2, V3, v3_add, v3_dot, v3_lerp, v3_normalize, v3_scale, v3_sub } from "./math";
import { MeshPictureTriangle, mesh_picture_triangles } from "./mesh_picture";
import { MeshTriangles, SideView, picture_point_mm, side_view_turned, side_view_where_mesh_is_thinnest } from "./outline_of_mesh";
import { OuterBoundByFlatCuts, outer_bound_by_flat_cuts } from "./outer_bound_by_flat_cuts";
import { WORLD_PER_MM } from "./reference_skull_view";
import {
  CUTS_COMPUTED,
  CurvedCut,
  OuterBoundEdgePiece,
  OuterBoundPiece,
  OuterBoundWithCurvedCuts,
  curved_cut_candidates,
  curved_cut_offset_touching,
  curved_cut_sheet_grid,
  curved_cuts_after_flat_cuts,
  outer_bound_pieces,
  room_below_curved_cut,
} from "./outer_bound_by_curved_cuts";

const PAGE_NAME = "test-first-block-on-mesh";
// The one test shape of step 1, named here only; the block code reads triangles only. Step 5
// adds the other three test shapes of test-outline-curves (TEST_SHAPES there).
const TEST_SHAPE = { label: "proximal phalanx (finger)", object_name: "Proximal phalanx of second finger of hand.l" };
// Free space round the start box, in CSS pixels.
const MARGIN_PIXELS = 30;
const MESH_EDGE_COLOR = "rgba(230, 230, 239, 0.22)";
// Warm, so the box stands apart from the grey mesh.
const START_BOX_COLOR = "#ffa94d";
// The edges and corners behind the box's centre: the same colour, fainter. Step 2: the whole
// start box fainter than in step 1 (1 in front, 0.45 behind), so the block reads first.
const START_BOX_FRONT_ALPHA = 0.5;
const START_BOX_BEHIND_ALPHA = 0.2;
// The block: lines and block corners strong, patches half see-through. Blue, apart from the
// warm start box and the grey mesh. Chosen by Claude.
const BLOCK_LINE_COLOR = "#4dabf7";
const BLOCK_CORNER_COLOR = "#a5d8ff";
const BLOCK_PATCH_FILL_COLOR = "rgba(77, 171, 247, 0.3)";
// The block lines and block corners behind the start box's centre: the same colours, fainter.
const BLOCK_BEHIND_ALPHA = 0.45;
// Pieces each block line is drawn in (it may be a curve).
const BLOCK_LINE_DRAWN_PIECES = 24;
// The mesh point furthest from the block: a colour used nowhere else on the page.
const FURTHEST_POINT_COLOR = "#ff3b5c";
// The first view: the side where the mesh is thinnest looks straight along one own direction
// of the box, so the box would show as a flat rectangle. Turned from it by these angles (as by
// a drag) so the box reads in 3D from the start. Chosen by Claude.
const FIRST_VIEW_ACROSS_DEGREES = 35;
const FIRST_VIEW_UP_DOWN_DEGREES = 25;
// Step 5, the outer bound's faces: made by a flat cut (green), the newest cut (yellow), what is
// left of the start box (orange, as the start box). Fill see-through, edges solid; the faces
// turned away from the eye fainter. Chosen by Claude.
const FLAT_CUT_FACE_COLOR = "81, 207, 102";
const NEWEST_FLAT_CUT_FACE_COLOR = "255, 212, 59";
const START_BOX_FACE_COLOR = "255, 169, 77";
const OUTER_BOUND_FILL_ALPHA = 0.22;
const OUTER_BOUND_EDGE_ALPHA = 0.9;
const OUTER_BOUND_BEHIND_ALPHA = 0.4;
// Step 6, the pieces made by a curved cut (the newest one yellow, as a newest flat cut). Chosen by
// Claude.
const CURVED_CUT_FACE_COLOR = "116, 143, 252";
// The edges on the solid outer bound ("solid" on). Chosen by Claude.
const OUTER_BOUND_SOLID_EDGE_COLOR = "rgba(20, 20, 30, 0.7)";
// The cut animation (Khoa: "Can you animate the cut?"): the cut's whole sheet comes in along its
// normal from clear of the start box to where it rests on the bone, then fades out. Times in ms;
// "play all" pauses between cuts. Chosen by Claude.
const CUT_ANIMATION_MOVE_MS = 1000;
const CUT_ANIMATION_FADE_MS = 400;
const CUT_ANIMATION_PAUSE_MS = 300;
// While the sheet moves in, the outer bound is shown carved by the cut at this many offsets
// between where the sheet first touches it and its real offset (the last one the real cut),
// built before the move, one per frame (each about 20 to 120 ms on the phalanx, too slow for
// every frame).
const CUT_ANIMATION_CARVE_STEPS = 8;
// The sheet: cells each way, how much wider than the start box, and how far (share of the start
// box's half diagonal) it starts clear of the start box. Yellow, as the newest cut.
const CUT_SHEET_CELLS = 16;
const CUT_SHEET_WIDTH_SHARE = 1.15;
const CUT_SHEET_CLEARANCE_SHARE = 0.1;
// Steps each way of the lattice through the start box the sheet starts clear of.
const CUT_SHEET_BOX_LATTICE_STEPS = 8;
const CUT_SHEET_FILL_ALPHA = 0.28;
const CUT_SHEET_LINE_ALPHA = 0.75;

const canvas = document.getElementById("block_canvas") as HTMLCanvasElement;
const status_line = document.getElementById("block_status") as HTMLParagraphElement;
// Checked: the block with fitted curves; else with straight lines.
const fitted_curves_switch = document.getElementById("block_fitted_curves") as HTMLInputElement;
// Step 4: what the block is laid on, "bone" or "hull" (the bone's convex hull). Step 5: or
// "outer_bound", the outer bound by flat cuts instead of a block.
const block_target_choice = document.getElementById("block_target") as HTMLSelectElement;
const block_fitted_curves_label = document.getElementById("block_fitted_curves_label") as HTMLLabelElement;
// Step 5: how many cuts the outer bound shows, and that number written next to the slider (after
// step 6: one slider for flat and bent cuts, which replaced "flat cuts" and "curved cuts").
const cut_count_slider = document.getElementById("cut_count") as HTMLInputElement;
const cut_count_label = document.getElementById("cut_count_label") as HTMLLabelElement;
const cut_count_shown = document.getElementById("cut_count_shown") as HTMLSpanElement;
const cut_chart = document.getElementById("cut_chart") as HTMLCanvasElement;
// Checked: the outer bound drawn as an opaque shaded solid, without the bone.
const outer_bound_solid_switch = document.getElementById("outer_bound_solid") as HTMLInputElement;
const outer_bound_solid_label = document.getElementById("outer_bound_solid_label") as HTMLLabelElement;
// The cut animation's buttons: play the cut the slider is on again, or every cut from 0 up to it.
const cut_play_buttons = document.getElementById("cut_play_buttons") as HTMLSpanElement;
const play_cut_button = document.getElementById("play_cut") as HTMLButtonElement;
const play_all_cuts_button = document.getElementById("play_all_cuts") as HTMLButtonElement;

// What a block is laid on (step 4): the bone's mesh itself, or its convex hull.
type BlockTarget = "bone" | "hull";
// What the page shows (step 5): a block on a target, or the outer bound.
type ShownKind = BlockTarget | "outer_bound";
const BLOCK_TARGET_WORDS: Record<BlockTarget, string> = { bone: "on the bone", hull: "on the bone's convex hull" };

// One target's block twice (straight lines of step 2, curves fitted in step 3), each with its
// distance from the bone.
type BlocksOnTarget = { straight_block: Block; straight_distance: MeshToBlockDistance; fitted_block: Block; fitted_distance: MeshToBlockDistance };

// The shape shown, its start box and its blocks per target; null until it has loaded.
let shown_shape: {
  label: string;
  mesh: MeshTriangles;
  start_box: StartBox;
  blocks_on_target: Record<BlockTarget, BlocksOnTarget>;
  // The start box's planes and the measured points (its flat cuts are no longer shown).
  outer_bound: OuterBoundByFlatCuts;
  // The CUTS_COMPUTED cuts (flat and bent) from the start box alone, computed once at load.
  cuts: OuterBoundWithCurvedCuts;
} | null = null;
// Where it is seen from; its centre is the start box's centre, so turning keeps the box in place.
let shown_view: SideView | null = null;
// Far to near, so drawn in this order the nearer ones cover the farther ones.
let shown_mesh_triangles: MeshPictureTriangle[] = [];

function show_status(text: string, is_error: boolean): void {
  status_line.textContent = text;
  status_line.classList.toggle("is_error", is_error);
}

// The test shape's mesh in world units, or a text saying why there is none. As test_shape_mesh
// on test-outline-curves: the whole skeleton's positions with the shape's triangles only.
async function test_shape_mesh(): Promise<MeshTriangles | string> {
  const obj_world = await load_body_skeleton_obj_world(PAGE_NAME);
  if (obj_world === null) return "the body skeleton did not load (see the console)";
  const triangle_indices: number[] = [];
  obj_world.triangle_object_names.forEach((object_name, triangle) => {
    if (object_name !== TEST_SHAPE.object_name) return;
    triangle_indices.push(obj_world.triangle_indices[3 * triangle], obj_world.triangle_indices[3 * triangle + 1], obj_world.triangle_indices[3 * triangle + 2]);
  });
  if (triangle_indices.length === 0) return `the body skeleton has no object named "${TEST_SHAPE.object_name}"`;
  return { positions: obj_world.positions, triangle_indices };
}

// How far `position` is behind the box's centre, seen along `view` (positive = further from
// the eye), in world units.
function depth_behind_start_box_centre(view: SideView, position: V3): number {
  return v3_dot(v3_sub(position, view.centre), view.view_direction);
}

// The start box's edges and corners, those behind its centre (`is_behind`) or the others.
function draw_start_box_part(context: CanvasRenderingContext2D, start_box: StartBox, is_behind: boolean, canvas_point_of_world: (position: V3) => V2): void {
  const view = shown_view!;
  context.globalAlpha = is_behind ? START_BOX_BEHIND_ALPHA : START_BOX_FRONT_ALPHA;
  context.beginPath();
  for (const edge of start_box.start_box_edges) {
    const edge_middle = v3_lerp(start_box.start_box_corners[edge.from], start_box.start_box_corners[edge.to], 0.5);
    if (depth_behind_start_box_centre(view, edge_middle) > 0 !== is_behind) continue;
    const from = canvas_point_of_world(start_box.start_box_corners[edge.from]);
    const to = canvas_point_of_world(start_box.start_box_corners[edge.to]);
    context.moveTo(from.x, from.y);
    context.lineTo(to.x, to.y);
  }
  context.strokeStyle = START_BOX_COLOR;
  context.lineWidth = 2;
  context.lineCap = "round";
  context.stroke();
  for (const start_box_corner of start_box.start_box_corners) {
    if (depth_behind_start_box_centre(view, start_box_corner) > 0 !== is_behind) continue;
    const point = canvas_point_of_world(start_box_corner);
    context.beginPath();
    context.arc(point.x, point.y, 5, 0, 2 * Math.PI);
    context.fillStyle = START_BOX_COLOR;
    context.fill();
    context.strokeStyle = "#000000";
    context.lineWidth = 1;
    context.stroke();
  }
  context.globalAlpha = 1;
}

// One thing to draw in the painter's order: `depth` along the view direction in world units
// (larger = further, as MeshPictureTriangle's depth), drawn far to near.
type PictureItem = { depth: number; draw_item: (context: CanvasRenderingContext2D) => void };

// A mesh triangle as draw_mesh_picture_triangles (mesh_picture.ts) draws it, but one at a time so
// the block can go in between: fill, a stroke in its own colour over the seams, its faint edges.
function mesh_triangle_item(triangle: MeshPictureTriangle, canvas_point: (point_mm: V2) => V2): PictureItem {
  return {
    depth: triangle.depth,
    draw_item: (context) => {
      const [a, b, c] = triangle.corners_mm.map(canvas_point);
      context.beginPath();
      context.moveTo(a.x, a.y);
      context.lineTo(b.x, b.y);
      context.lineTo(c.x, c.y);
      context.closePath();
      const color = `rgb(${triangle.grey}, ${triangle.grey}, ${triangle.grey})`;
      context.fillStyle = color;
      context.fill();
      context.strokeStyle = color;
      context.lineWidth = 0.75;
      context.stroke();
      context.strokeStyle = MESH_EDGE_COLOR;
      context.lineWidth = 0.5;
      context.stroke();
    },
  };
}

// The block's patches as picture items: each patch's grid quads (no outline, so a faint seam may
// show where two half see-through quads meet).
function block_patch_items(block: Block, view: SideView, canvas_point_of_world: (position: V3) => V2): PictureItem[] {
  const depth_of = (position: V3): number => v3_dot(position, view.view_direction);
  const items: PictureItem[] = [];
  const cells = BLOCK_PATCH_GRID_CELLS;
  block.block_patches.forEach((_, patch_number) => {
    const grid = block_patch_grid_points(block, patch_number, cells);
    for (let row = 0; row < cells; row++) {
      for (let column = 0; column < cells; column++) {
        const k = row * (cells + 1) + column;
        const quad = [grid[k], grid[k + 1], grid[k + cells + 2], grid[k + cells + 1]];
        const quad_centre = v3_scale(v3_add(v3_add(quad[0], quad[1]), v3_add(quad[2], quad[3])), 0.25);
        items.push({
          depth: depth_of(quad_centre),
          draw_item: (context) => {
            const points = quad.map(canvas_point_of_world);
            context.beginPath();
            context.moveTo(points[0].x, points[0].y);
            for (const point of points.slice(1)) context.lineTo(point.x, point.y);
            context.closePath();
            context.fillStyle = BLOCK_PATCH_FILL_COLOR;
            context.fill();
          },
        });
      }
    }
  });
  return items;
}

// The block's lines and block corners, those behind the start box's centre (`is_behind`) or the
// others, as draw_start_box_part does for the start box. Not sorted in among the mesh triangles:
// tried first (lines cut into 10 pieces, moved towards the eye by 2 % of the half diagonal), on
// the phalanx the lines came out as broken dashes, since a straight line between two block
// corners on the surface runs inside the bone at the convex ends and the centroid sort hides
// pieces of it at random. So the lines in front are drawn over the mesh, the ones behind under it.
function draw_block_lines_and_corners_part(context: CanvasRenderingContext2D, block: Block, is_behind: boolean, canvas_point_of_world: (position: V3) => V2): void {
  const view = shown_view!;
  context.globalAlpha = is_behind ? BLOCK_BEHIND_ALPHA : 1;
  context.beginPath();
  for (const line of block.block_lines) {
    // Step 3: the line may be a curve; its middle is its point at t = 0.5, and it is drawn in
    // BLOCK_LINE_DRAWN_PIECES straight pieces.
    const line_number = block.block_lines.indexOf(line);
    const line_middle = block_line_point(block, line_number, 0.5);
    if (depth_behind_start_box_centre(view, line_middle) > 0 !== is_behind) continue;
    const from = canvas_point_of_world(block.block_corners[line.from]);
    context.moveTo(from.x, from.y);
    for (let piece = 1; piece <= BLOCK_LINE_DRAWN_PIECES; piece++) {
      const along = canvas_point_of_world(block_line_point(block, line_number, piece / BLOCK_LINE_DRAWN_PIECES));
      context.lineTo(along.x, along.y);
    }
  }
  context.strokeStyle = BLOCK_LINE_COLOR;
  context.lineWidth = 2.5;
  context.lineCap = "round";
  context.stroke();
  for (const block_corner of block.block_corners) {
    if (depth_behind_start_box_centre(view, block_corner) > 0 !== is_behind) continue;
    const point = canvas_point_of_world(block_corner);
    context.beginPath();
    context.arc(point.x, point.y, 5, 0, 2 * Math.PI);
    context.fillStyle = BLOCK_CORNER_COLOR;
    context.fill();
    context.strokeStyle = "#000000";
    context.lineWidth = 1;
    context.stroke();
  }
  context.globalAlpha = 1;
}

// The mesh point furthest from the block (`distance`) and a short line to its nearest point on
// the block, if behind the start box's centre (`is_behind`, fainter, under the mesh) or not, as
// draw_block_lines_and_corners_part splits the lines. Split by the mesh point.
// Step 4: the point furthest outside the block when any is outside, else the furthest from it.
function draw_furthest_point_part(context: CanvasRenderingContext2D, distance: MeshToBlockDistance, is_behind: boolean, canvas_point_of_world: (position: V3) => V2): void {
  const furthest_mesh_point = distance.furthest_outside_mesh_point ?? distance.furthest_mesh_point;
  const nearest_block_point = distance.nearest_block_point_of_outside ?? distance.nearest_block_point;
  draw_red_dot_part(context, furthest_mesh_point, nearest_block_point, is_behind, canvas_point_of_world);
}

// The red dot at `furthest_mesh_point` and a short line to `nearest_point` (on the block or, step
// 5, the outer bound), if the dot is behind the start box's centre (`is_behind`) or not.
function draw_red_dot_part(context: CanvasRenderingContext2D, furthest_mesh_point: V3, nearest_point: V3, is_behind: boolean, canvas_point_of_world: (position: V3) => V2): void {
  if (depth_behind_start_box_centre(shown_view!, furthest_mesh_point) > 0 !== is_behind) return;
  context.globalAlpha = is_behind ? BLOCK_BEHIND_ALPHA : 1;
  const mesh_point = canvas_point_of_world(furthest_mesh_point);
  const block_point = canvas_point_of_world(nearest_point);
  context.beginPath();
  context.moveTo(mesh_point.x, mesh_point.y);
  context.lineTo(block_point.x, block_point.y);
  context.strokeStyle = FURTHEST_POINT_COLOR;
  context.lineWidth = 2;
  context.lineCap = "round";
  context.stroke();
  context.beginPath();
  context.arc(mesh_point.x, mesh_point.y, 5, 0, 2 * Math.PI);
  context.fillStyle = FURTHEST_POINT_COLOR;
  context.fill();
  context.strokeStyle = "#000000";
  context.lineWidth = 1;
  context.stroke();
  context.globalAlpha = 1;
}

// The number of cuts the slider asks for (flat and bent).
function cut_count(): number {
  return Math.min(Number(cut_count_slider.value), CUTS_COMPUTED);
}

// All CUTS_COMPUTED cuts from the start box alone, from `candidates` (about 0.5 s in node on the
// phalanx, with the best ranked solved for their deepest line and bend; was 2 to 3 s with the
// long list), logged, and checked: every vertex of the bone and every edge's midpoint inside every
// cut chosen (they rest on the bone).
function cuts_from_start_box(mesh: MeshTriangles, outer_bound: OuterBoundByFlatCuts, candidates: ReturnType<typeof curved_cut_candidates>): OuterBoundWithCurvedCuts {
  const started = performance.now();
  const cuts = curved_cuts_after_flat_cuts(candidates, outer_bound, 0, CUTS_COMPUTED);
  console.log(
    `${PAGE_NAME}: ${CUTS_COMPUTED} cuts from the start box (${(performance.now() - started).toFixed(0)} ms), mean / largest in mm: ` +
      cuts.distance_after_curved_cuts.map((distance, count) => `${count}: ${(distance.mean / WORLD_PER_MM).toFixed(3)} / ${(distance.largest / WORLD_PER_MM).toFixed(3)}`).join(", ") +
      `; ${cut_kinds_text(cuts)}`,
  );
  const checked_points = [...new Set(mesh.triangle_indices)].map((index) => mesh.positions[index]);
  for (let corner = 0; corner < mesh.triangle_indices.length; corner += 3) {
    for (let k = 0; k < 3; k++) {
      checked_points.push(v3_lerp(mesh.positions[mesh.triangle_indices[corner + k]], mesh.positions[mesh.triangle_indices[corner + ((k + 1) % 3)]], 0.5));
    }
  }
  const largest_beyond = Math.max(...cuts.curved_cuts.flatMap((cut) => checked_points.map((point) => -room_below_curved_cut(cut, point))));
  if (largest_beyond / WORLD_PER_MM > 1e-6) console.error(`${PAGE_NAME}: a bone vertex or edge midpoint is ${(largest_beyond / WORLD_PER_MM).toExponential(2)} mm beyond a cut`);
  return cuts;
}

// Per chosen cut whether it is flat (bend 0) or bent: "1: bent, 2: flat, ...".
function cut_kinds_text(cuts: OuterBoundWithCurvedCuts): string {
  return cuts.curved_cuts.map((cut, number) => `${number + 1}: ${cut.bend === 0 ? "flat" : "bent"}`).join(", ");
}

// The outer bound's pieces for the first `count` cuts, kept per count once built (a drag redraws
// often; the cut animation needs n - 1 and n cuts; at most CUTS_COMPUTED + 1 counts).
type OuterBoundPieces = ReturnType<typeof outer_bound_pieces>;
const outer_bound_pieces_kept = new Map<number, OuterBoundPieces>();
function outer_bound_pieces_shown(count: number): OuterBoundPieces {
  let kept = outer_bound_pieces_kept.get(count);
  if (kept === undefined) {
    const started = performance.now();
    kept = outer_bound_pieces(shown_shape!.outer_bound, shown_shape!.start_box, 0, shown_shape!.cuts.curved_cuts.slice(0, count));
    outer_bound_pieces_kept.set(count, kept);
    console.log(`${PAGE_NAME}: outer bound with ${count} cuts: ${kept.pieces.length} pieces, ${kept.edge_pieces.length} edge pieces (${(performance.now() - started).toFixed(0)} ms)`);
  }
  return kept;
}

// ---- the cut animation ----
// Playing cut n: "preparing" (the outer bound with n - 1 cuts, the sheet still clear of the start
// box; one carve step built per frame), "moving" (the sheet in along its normal, eased, the outer
// bound shown carved as far as the sheet has come), "fading" (the outer bound with n cuts, the
// sheet fading out), and in "play all" "pausing" before the next cut. requestAnimationFrame only;
// stopped by the slider, the "show" select and the buttons.
type CutAnimation = {
  cut_number: number;
  // "play all": the cuts after this one up to here play next.
  last_cut_number: number;
  phase: "preparing" | "moving" | "fading" | "pausing";
  phase_started_ms: number;
  // The sheet's offset at the start, clear of the start box.
  raised_offset: number;
  // The outer bound carved by the cut at offsets going in, the last the real cut.
  carve_steps: { offset: number; pieces: OuterBoundPieces }[];
  // What is still to build before the move, one per frame.
  preparations_left: (() => void)[];
  frame_request: number;
};
let cut_animation: CutAnimation | null = null;

function cut_animation_of(cut_number: number, last_cut_number: number, now_ms: number): CutAnimation {
  const { start_box, cuts } = shown_shape!;
  const cut = cuts.curved_cuts[cut_number - 1];
  // Clear of the start box: touching a lattice through it (the largest n·p at a corner would be
  // safe but far too high for a bent cut, whose arms rise), plus the clearance.
  const lattice: V3[] = [];
  for (let i = 0; i <= CUT_SHEET_BOX_LATTICE_STEPS; i++) {
    for (let j = 0; j <= CUT_SHEET_BOX_LATTICE_STEPS; j++) {
      for (let k = 0; k <= CUT_SHEET_BOX_LATTICE_STEPS; k++) {
        lattice.push(
          [i, j, k].reduce(
            (point, step, axis) => v3_add(point, v3_scale(start_box.own_directions[axis], start_box.half_sizes[axis] * ((2 * step) / CUT_SHEET_BOX_LATTICE_STEPS - 1))),
            start_box.centre,
          ),
        );
      }
    }
  }
  const raised_offset = curved_cut_offset_touching(cut, lattice) + CUT_SHEET_CLEARANCE_SHARE * start_box_half_diagonal(start_box);
  const animation: CutAnimation = { cut_number, last_cut_number, phase: "preparing", phase_started_ms: now_ms, raised_offset, carve_steps: [], preparations_left: [], frame_request: 0 };
  animation.preparations_left.push(() => {
    const before = outer_bound_pieces_shown(cut_number - 1);
    const touching_offset = Math.min(raised_offset, curved_cut_offset_touching(cut, before.pieces.flatMap((piece) => piece.corners)));
    for (let step = 1; step < CUT_ANIMATION_CARVE_STEPS; step++) {
      const offset = touching_offset + ((cut.offset - touching_offset) * step) / CUT_ANIMATION_CARVE_STEPS;
      animation.preparations_left.push(() => {
        const cuts_carving = [...cuts.curved_cuts.slice(0, cut_number - 1), { ...cut, offset }];
        animation.carve_steps.push({ offset, pieces: outer_bound_pieces(shown_shape!.outer_bound, start_box, 0, cuts_carving) });
      });
    }
    animation.preparations_left.push(() => animation.carve_steps.push({ offset: cut.offset, pieces: outer_bound_pieces_shown(cut_number) }));
  });
  return animation;
}

function stop_cut_animation(): void {
  if (cut_animation === null) return;
  if (cut_animation.frame_request !== 0) cancelAnimationFrame(cut_animation.frame_request);
  cut_animation = null;
}

// Plays cuts first_cut_number .. last_cut_number one after another (stopping what plays).
function play_cuts(first_cut_number: number, last_cut_number: number): void {
  stop_cut_animation();
  if (shown_shape === null || chosen_shown_kind() !== "outer_bound" || first_cut_number < 1 || first_cut_number > last_cut_number) return;
  cut_animation = cut_animation_of(first_cut_number, last_cut_number, performance.now());
  cut_animation.frame_request = requestAnimationFrame(cut_animation_frame);
}

let cut_animation_frame_ms_largest = 0;
function cut_animation_frame(now_ms: number): void {
  const animation = cut_animation;
  if (animation === null) return;
  animation.frame_request = 0;
  const frame_started = performance.now();
  const elapsed = now_ms - animation.phase_started_ms;
  // Frames that build a carve step are not counted in the slowest frame logged.
  const was_preparing = animation.phase === "preparing";
  if (animation.phase === "preparing") {
    animation.preparations_left.shift()?.();
    if (animation.preparations_left.length === 0) {
      animation.phase = "moving";
      animation.phase_started_ms = performance.now();
    }
  } else if (animation.phase === "moving" && elapsed >= CUT_ANIMATION_MOVE_MS) {
    animation.phase = "fading";
    animation.phase_started_ms = now_ms;
  } else if (animation.phase === "fading" && elapsed >= CUT_ANIMATION_FADE_MS) {
    console.log(`${PAGE_NAME}: cut ${animation.cut_number} played, slowest frame while moving or fading ${cut_animation_frame_ms_largest.toFixed(1)} ms`);
    cut_animation_frame_ms_largest = 0;
    if (animation.cut_number >= animation.last_cut_number) {
      cut_animation = null;
      draw();
      return;
    }
    animation.phase = "pausing";
    animation.phase_started_ms = now_ms;
  } else if (animation.phase === "pausing" && elapsed >= CUT_ANIMATION_PAUSE_MS) {
    cut_animation = cut_animation_of(animation.cut_number + 1, animation.last_cut_number, now_ms);
  }
  draw();
  if (!was_preparing) cut_animation_frame_ms_largest = Math.max(cut_animation_frame_ms_largest, performance.now() - frame_started);
  cut_animation!.frame_request = requestAnimationFrame(cut_animation_frame);
}

// What the outer bound view draws now: the number of cuts (its red dot), the pieces, the count
// its colours are for (the newest yellow), and the cut's sheet with how strongly, if any.
function outer_bound_drawn_now(): { count: number; color_count: number; pieces: OuterBoundPieces; sheet: { cut: CurvedCut; alpha: number } | null } {
  const animation = cut_animation;
  if (animation === null) {
    const count = cut_count();
    return { count, color_count: count, pieces: outer_bound_pieces_shown(count), sheet: null };
  }
  const n = animation.cut_number;
  const cut = shown_shape!.cuts.curved_cuts[n - 1];
  const share = Math.min(1, Math.max(0, (performance.now() - animation.phase_started_ms) / (animation.phase === "moving" ? CUT_ANIMATION_MOVE_MS : CUT_ANIMATION_FADE_MS)));
  if (animation.phase === "preparing") return { count: n - 1, color_count: n, pieces: outer_bound_pieces_shown(n - 1), sheet: { cut: { ...cut, offset: animation.raised_offset }, alpha: 1 } };
  if (animation.phase === "moving") {
    // Eased in and out (smoothstep).
    const eased = share * share * (3 - 2 * share);
    const offset = animation.raised_offset + (cut.offset - animation.raised_offset) * eased;
    // The deepest carve step the sheet has reached (offsets going down).
    let pieces = outer_bound_pieces_shown(n - 1);
    for (const step of animation.carve_steps) if (step.offset >= offset - 1e-12) pieces = step.pieces;
    return { count: n - 1, color_count: n, pieces, sheet: { cut: { ...cut, offset }, alpha: 1 } };
  }
  if (animation.phase === "fading") return { count: n, color_count: n, pieces: outer_bound_pieces_shown(n), sheet: { cut, alpha: 1 - share } };
  return { count: n, color_count: n, pieces: outer_bound_pieces_shown(n), sheet: null };
}

// The cut's whole sheet, half see-through yellow with its grid lines, `alpha` times as strong.
function draw_cut_sheet(context: CanvasRenderingContext2D, cut: CurvedCut, alpha: number, canvas_point_of_world: (position: V3) => V2): void {
  if (alpha <= 0) return;
  const grid = curved_cut_sheet_grid(cut, shown_shape!.start_box, CUT_SHEET_CELLS, CUT_SHEET_WIDTH_SHARE).map((row) => row.map(canvas_point_of_world));
  context.fillStyle = `rgba(${NEWEST_FLAT_CUT_FACE_COLOR}, ${CUT_SHEET_FILL_ALPHA * alpha})`;
  for (let row = 0; row < CUT_SHEET_CELLS; row++) {
    for (let column = 0; column < CUT_SHEET_CELLS; column++) {
      const corners = [grid[row][column], grid[row + 1][column], grid[row + 1][column + 1], grid[row][column + 1]];
      context.beginPath();
      context.moveTo(corners[0].x, corners[0].y);
      for (const corner of corners.slice(1)) context.lineTo(corner.x, corner.y);
      context.closePath();
      context.fill();
    }
  }
  context.strokeStyle = `rgba(${NEWEST_FLAT_CUT_FACE_COLOR}, ${CUT_SHEET_LINE_ALPHA * alpha})`;
  context.lineWidth = 1;
  context.beginPath();
  for (let k = 0; k <= CUT_SHEET_CELLS; k++) {
    const along_row = grid[k], along_column = grid.map((row) => row[k]);
    for (const line of [along_row, along_column]) {
      context.moveTo(line[0].x, line[0].y);
      for (const point of line.slice(1)) context.lineTo(point.x, point.y);
    }
  }
  context.stroke();
}

// Whether a piece lies on a plane: a start box face or a cut of bend 0.
function is_piece_on_plane(piece: OuterBoundPiece | OuterBoundEdgePiece): boolean {
  return piece.curved_cut_number === null || shown_shape!.cuts.curved_cuts[piece.curved_cut_number - 1].bend === 0;
}

// The colour of a piece of the outer bound with `count` cuts shown: the newest cut yellow, the
// other bent cuts blue, the flat (bend 0) cuts green, the start box orange.
function outer_bound_piece_color(piece: OuterBoundPiece | OuterBoundEdgePiece, count: number): string {
  if (piece.curved_cut_number === null) return START_BOX_FACE_COLOR;
  if (piece.curved_cut_number === count) return NEWEST_FLAT_CUT_FACE_COLOR;
  return shown_shape!.cuts.curved_cuts[piece.curved_cut_number - 1].bend === 0 ? FLAT_CUT_FACE_COLOR : CURVED_CUT_FACE_COLOR;
}

// The outer bound's pieces and edge pieces as picture items in three lists:
// - `behind_all`: those on a plane turned away from the eye (the plane holds the whole outer
//   bound and the bone, so along every line of sight they are behind both), drawn first;
// - `sorted`: those on a bent cut, each by its centre's depth, sorted in among the mesh triangles;
// - `in_front_of_all`: those on a plane facing the eye (in front of everything), drawn last.
// Edge pieces after the pieces in each list, the sorted ones moved a little towards the eye, so
// they draw over the pieces they border. See-through: pieces fainter when turned away (as step
// 5's faces). `is_solid`: only what faces the eye, the pieces opaque and shaded by the mesh's
// light (mesh_picture.ts) by their outward normal, each stroked in its own colour over the seams.
type OuterBoundPictureItems = { behind_all: PictureItem[]; sorted: PictureItem[]; in_front_of_all: PictureItem[] };
function outer_bound_piece_items(pieces: OuterBoundPiece[], edge_pieces: OuterBoundEdgePiece[], count: number, view: SideView, canvas_point_of_world: (position: V3) => V2, is_solid: boolean): OuterBoundPictureItems {
  const depth_of = (position: V3): number => v3_dot(position, view.view_direction);
  const toward_light = v3_normalize(v3_add(v3_scale(view.view_direction, -1), v3_add(v3_scale(view.picture_x, 0.35), v3_scale(view.picture_y, 0.5))));
  const items: OuterBoundPictureItems = { behind_all: [], sorted: [], in_front_of_all: [] };
  const add_item = (piece: OuterBoundPiece | OuterBoundEdgePiece, is_turned_away: boolean, item: PictureItem): void => {
    if (!is_piece_on_plane(piece)) items.sorted.push(item);
    else if (is_turned_away) items.behind_all.push(item);
    else items.in_front_of_all.push(item);
  };
  for (const piece of pieces) {
    const is_turned_away = v3_dot(piece.outward_normal, view.view_direction) > 0;
    if (is_solid && is_turned_away) continue;
    const centre = v3_scale(piece.corners.reduce(v3_add), 1 / piece.corners.length);
    const color = outer_bound_piece_color(piece, count);
    const brightness = 0.35 + 0.65 * Math.max(0, v3_dot(piece.outward_normal, toward_light));
    const solid_color = `rgb(${color.split(",").map((part) => Math.round(Number(part) * brightness)).join(", ")})`;
    add_item(piece, is_turned_away, {
      depth: depth_of(centre),
      draw_item: (context) => {
        const points = piece.corners.map(canvas_point_of_world);
        context.beginPath();
        context.moveTo(points[0].x, points[0].y);
        for (const point of points.slice(1)) context.lineTo(point.x, point.y);
        context.closePath();
        if (is_solid) {
          context.fillStyle = solid_color;
          context.fill();
          context.strokeStyle = solid_color;
          context.lineWidth = 0.75;
          context.lineJoin = "round";
          context.stroke();
          return;
        }
        context.globalAlpha = is_turned_away ? OUTER_BOUND_BEHIND_ALPHA : 1;
        context.fillStyle = `rgba(${color}, ${OUTER_BOUND_FILL_ALPHA})`;
        context.fill();
        context.globalAlpha = 1;
      },
    });
  }
  for (const edge_piece of edge_pieces) {
    const is_turned_away = v3_dot(edge_piece.outward_normal, view.view_direction) > 0;
    if (is_solid && is_turned_away) continue;
    const color = outer_bound_piece_color(edge_piece, count);
    const middle = v3_lerp(edge_piece.from, edge_piece.to, 0.5);
    add_item(edge_piece, is_turned_away, {
      depth: depth_of(middle) - 1e-6,
      draw_item: (context) => {
        const from = canvas_point_of_world(edge_piece.from), to = canvas_point_of_world(edge_piece.to);
        context.beginPath();
        context.moveTo(from.x, from.y);
        context.lineTo(to.x, to.y);
        // On the solid the made-by colour would vanish on a lit face: dark lines instead.
        context.strokeStyle = is_solid ? OUTER_BOUND_SOLID_EDGE_COLOR : `rgba(${color}, ${OUTER_BOUND_EDGE_ALPHA})`;
        context.lineWidth = is_solid ? 1 : 1.5;
        context.lineCap = "round";
        context.stroke();
      },
    });
  }
  return items;
}

// Step 5: the small chart of the mean (solid) and largest (dashed) distance against the number of
// flat cuts, 0 at the left; the number shown marked with dots. y from 0 to the largest at 0 cuts.
// After step 6: against the number of cuts (flat and bent), 0 to CUTS_COMPUTED.
function draw_cut_chart(): void {
  const device_pixel_ratio = window.devicePixelRatio || 1;
  cut_chart.width = Math.round(cut_chart.clientWidth * device_pixel_ratio);
  cut_chart.height = Math.round(cut_chart.clientHeight * device_pixel_ratio);
  const context = cut_chart.getContext("2d")!;
  context.setTransform(device_pixel_ratio, 0, 0, device_pixel_ratio, 0, 0);
  const width = cut_chart.clientWidth, height = cut_chart.clientHeight;
  context.clearRect(0, 0, width, height);
  if (shown_shape === null) return;
  const distances = shown_shape.cuts.distance_after_curved_cuts;
  const left = 36, right = 8, top = 8, bottom = 18;
  const highest_mm = Math.max(...distances.map((distance) => distance.largest)) / WORLD_PER_MM;
  const x_of = (cut_count: number) => left + ((width - left - right) * cut_count) / Math.max(1, distances.length - 1);
  const y_of = (length_mm: number) => top + (height - top - bottom) * (1 - length_mm / highest_mm);
  context.font = "10px sans-serif";
  context.fillStyle = "rgba(230, 230, 239, 0.7)";
  context.strokeStyle = "rgba(230, 230, 239, 0.3)";
  context.lineWidth = 1;
  context.beginPath();
  context.moveTo(left, top);
  context.lineTo(left, height - bottom);
  context.lineTo(width - right, height - bottom);
  context.stroke();
  context.fillText(`${highest_mm.toFixed(1)} mm`, 0, top + 8);
  context.fillText("0", left - 10, height - bottom);
  context.fillText(`cuts 0 .. ${distances.length - 1}`, left + 4, height - 4);
  const shown_count = cut_count();
  for (const [measure, dash] of [["mean", []], ["largest", [4, 3]]] as const) {
    context.beginPath();
    distances.forEach((distance, cut_count) => {
      const point = { x: x_of(cut_count), y: y_of(distance[measure] / WORLD_PER_MM) };
      if (cut_count === 0) context.moveTo(point.x, point.y);
      else context.lineTo(point.x, point.y);
    });
    context.setLineDash([...dash]);
    context.strokeStyle = "#51cf66";
    context.lineWidth = 1.5;
    context.stroke();
    context.setLineDash([]);
    context.beginPath();
    context.arc(x_of(shown_count), y_of(distances[shown_count][measure] / WORLD_PER_MM), 3, 0, 2 * Math.PI);
    context.fillStyle = "#ffd43b";
    context.fill();
  }
}

function draw(): void {
  const device_pixel_ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(canvas.clientWidth * device_pixel_ratio);
  canvas.height = Math.round(canvas.clientHeight * device_pixel_ratio);
  const context = canvas.getContext("2d")!;
  // Drawn in CSS pixels; the canvas has device pixels, so lines stay crisp on high-dpi screens.
  context.setTransform(device_pixel_ratio, 0, 0, device_pixel_ratio, 0, 0);
  context.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
  if (shown_shape === null || shown_view === null) return;
  const { start_box } = shown_shape;

  // One scale for every side: the box fits in a circle of its half diagonal round its centre,
  // so it stays inside the canvas and the picture does not grow and shrink while turning.
  const room = Math.min(canvas.clientWidth, canvas.clientHeight) - 2 * MARGIN_PIXELS;
  if (room <= 0) return;
  const half_diagonal_mm = start_box_half_diagonal(start_box) / WORLD_PER_MM;
  const pixels_per_mm = room / (2 * half_diagonal_mm);
  // The box's centre in the canvas's middle; y up in the picture, down on the canvas.
  const canvas_point = (point_mm: V2): V2 => ({ x: canvas.clientWidth / 2 + point_mm.x * pixels_per_mm, y: canvas.clientHeight / 2 - point_mm.y * pixels_per_mm });
  const view = shown_view;
  const canvas_point_of_world = (position: V3): V2 => canvas_point(picture_point_mm(view, position, 1 / WORLD_PER_MM));

  const shown_kind = chosen_shown_kind();
  if (shown_kind === "outer_bound") {
    // Step 5. The start box stays, faint, so what the cuts removed can be seen. After step 6
    // always as pieces (the step 5 drawing, faces before and after the mesh, is gone): the pieces
    // on planes turned away first, then the bent pieces sorted in among the mesh triangles with
    // the red dot behind the start box's centre (a little towards the eye, so the triangle it is
    // on goes first), then the pieces on planes facing the eye.
    // The cut animation, when one plays, says what is drawn (outer_bound_drawn_now).
    const drawn = outer_bound_drawn_now();
    const is_solid = outer_bound_solid_switch.checked;
    const distance = shown_shape.cuts.distance_after_curved_cuts[drawn.count];
    const { pieces, edge_pieces } = drawn.pieces;
    const piece_items = outer_bound_piece_items(pieces, edge_pieces, drawn.color_count, view, canvas_point_of_world, is_solid);
    draw_start_box_part(context, start_box, true, canvas_point_of_world);
    for (const item of piece_items.behind_all) item.draw_item(context);
    // Solid: the bone is not drawn, and the red dot (on the bone, so inside the solid) is drawn
    // after the solid, whole, so it still shows.
    const items: PictureItem[] = is_solid
      ? [...piece_items.sorted]
      : [
          ...shown_mesh_triangles.map((triangle) => mesh_triangle_item(triangle, canvas_point)),
          ...piece_items.sorted,
          {
            depth: v3_dot(distance.furthest_point, view.view_direction) - 1e-6,
            draw_item: (item_context: CanvasRenderingContext2D) => draw_red_dot_part(item_context, distance.furthest_point, distance.nearest_bound_point, true, canvas_point_of_world),
          },
        ];
    items.sort((first, second) => second.depth - first.depth);
    for (const item of items) item.draw_item(context);
    for (const item of piece_items.in_front_of_all) item.draw_item(context);
    draw_start_box_part(context, start_box, false, canvas_point_of_world);
    // The animated cut's sheet on top of everything (see-through, and in solid mode not sorted in
    // either: it is mostly outside the solid, and on top it is always seen).
    if (drawn.sheet !== null) draw_cut_sheet(context, drawn.sheet.cut, drawn.sheet.alpha, canvas_point_of_world);
    if (is_solid) draw_red_dot_part(context, distance.furthest_point, distance.nearest_bound_point, true, canvas_point_of_world);
    draw_red_dot_part(context, distance.furthest_point, distance.nearest_bound_point, false, canvas_point_of_world);
    return;
  }
  const is_fitted_shown = fitted_curves_switch.checked;
  const blocks = shown_shape.blocks_on_target[shown_kind];
  const block = is_fitted_shown ? blocks.fitted_block : blocks.straight_block;
  const distance = is_fitted_shown ? blocks.fitted_distance : blocks.straight_distance;

  draw_start_box_part(context, start_box, true, canvas_point_of_world);
  draw_block_lines_and_corners_part(context, block, true, canvas_point_of_world);
  draw_furthest_point_part(context, distance, true, canvas_point_of_world);
  const items = [...shown_mesh_triangles.map((triangle) => mesh_triangle_item(triangle, canvas_point)), ...block_patch_items(block, view, canvas_point_of_world)];
  items.sort((first, second) => second.depth - first.depth);
  for (const item of items) item.draw_item(context);
  draw_start_box_part(context, start_box, false, canvas_point_of_world);
  draw_block_lines_and_corners_part(context, block, false, canvas_point_of_world);
  draw_furthest_point_part(context, distance, false, canvas_point_of_world);
}

function chosen_shown_kind(): ShownKind {
  const value = block_target_choice.value;
  return value === "bone" || value === "outer_bound" ? value : "hull";
}

// The shape's size: the start box's longest side in mm (half_sizes is longest first).
function shape_size_mm(start_box: StartBox): number {
  return (2 * start_box.half_sizes[0]) / WORLD_PER_MM;
}

// One distance as the text line gives it: mean and largest in mm and as a share of the shape,
// and (step 4) how many bone points are outside the block, and the furthest outside.
function distance_text(distance: MeshToBlockDistance, size_mm: number): string {
  const share = (length_mm: number): string => `${((100 * length_mm) / size_mm).toFixed(1)} %`;
  const mean_mm = distance.mean / WORLD_PER_MM, largest_mm = distance.largest / WORLD_PER_MM;
  return (
    `mean ${mean_mm.toFixed(2)} mm (${share(mean_mm)}), largest ${largest_mm.toFixed(2)} mm (${share(largest_mm)}), ` +
    `${distance.outside_count} of ${distance.sample_count} points of the bone outside, furthest ${(distance.largest_outside / WORLD_PER_MM).toFixed(2)} mm`
  );
}

// The text line above the canvas, for the target chosen (both straight and fitted).
function show_block_status(): void {
  if (shown_shape === null) return;
  const { start_box, mesh, label } = shown_shape;
  const shown_kind = chosen_shown_kind();
  // Step 5: each control only where it applies.
  block_fitted_curves_label.hidden = shown_kind === "outer_bound";
  cut_count_label.hidden = shown_kind !== "outer_bound";
  cut_chart.hidden = shown_kind !== "outer_bound";
  outer_bound_solid_label.hidden = shown_kind !== "outer_bound";
  cut_play_buttons.hidden = shown_kind !== "outer_bound";
  play_cut_button.disabled = cut_count() === 0;
  play_all_cuts_button.disabled = cut_count() === 0;
  cut_count_shown.textContent = String(cut_count());
  const size_mm = shape_size_mm(start_box);
  const shape_text =
    `${label}: start box ${start_box.half_sizes.map((half_size) => ((2 * half_size) / WORLD_PER_MM).toFixed(1)).join(" x ")} mm ` +
    `(along the mesh's own three directions, longest first); ${mesh.triangle_indices.length / 3} triangles. `;
  if (shown_kind === "outer_bound") {
    const in_mm = (length: number) => (length / WORLD_PER_MM).toFixed(2);
    // After step 6: one kind of cut (flat = bend 0), all chosen from the start box alone.
    const count = cut_count();
    const distances = shown_shape.cuts.distance_after_curved_cuts;
    show_status(
      shape_text +
        `Outer bound, ${count} cuts: mean ${in_mm(distances[count].mean)} mm, largest ${in_mm(distances[count].largest)} mm ` +
        `(${shown_shape.outer_bound.measured_points.length} points of the bone, each to the nearest border of the outer bound). ` +
        `Mean / largest in mm for 0 to ${distances.length - 1} cuts: ` +
        distances.map((distance, number) => `${number}: ${in_mm(distance.mean)} / ${in_mm(distance.largest)}`).join(", ") +
        `. Cuts: ${cut_kinds_text(shown_shape.cuts)}` +
        `. The red dot is the bone point furthest from the outer bound. Drag on the picture to turn it.`,
      false,
    );
    draw_cut_chart();
    return;
  }
  const target = shown_kind;
  const blocks = shown_shape.blocks_on_target[target];
  show_status(
    shape_text +
      `Bone to block ${BLOCK_TARGET_WORDS[target]} (${blocks.straight_distance.sample_count} points of the bone, each to the nearest point of the 6 patches; shares of ${size_mm.toFixed(1)} mm, the start box's longest side): ` +
      `straight lines ${distance_text(blocks.straight_distance, size_mm)}; fitted curves ${distance_text(blocks.fitted_distance, size_mm)}. ` +
      `The red dot is the bone point furthest outside the block shown (furthest from it when none is outside). Drag on the picture to turn it.`,
    false,
  );
}

fitted_curves_switch.addEventListener("change", draw);
block_target_choice.addEventListener("change", () => {
  stop_cut_animation();
  show_block_status();
  draw();
});
cut_count_slider.max = String(CUTS_COMPUTED);
// The slider's number before its last change: up by exactly one plays the new cut; any other
// change (and any change during an animation, which stops it) shows the result at once.
let cut_count_before_input = cut_count();
cut_count_slider.addEventListener("input", () => {
  stop_cut_animation();
  const count = cut_count();
  if (count === cut_count_before_input + 1) play_cuts(count, count);
  cut_count_before_input = count;
  show_block_status();
  draw();
});
play_cut_button.addEventListener("click", () => {
  play_cuts(cut_count(), cut_count());
  draw();
});
play_all_cuts_button.addEventListener("click", () => {
  play_cuts(1, cut_count());
  draw();
});
outer_bound_solid_switch.addEventListener("change", draw);

// Turning by dragging on the canvas, as on test-outline-curves: a trackball (each turn about
// the picture's own axes), half a turn per canvas width.
let drag_last: V2 | null = null;

function turn_shown_view(across_pixels: number, up_down_pixels: number): void {
  const radians_per_pixel = Math.PI / Math.max(1, canvas.clientWidth);
  shown_view = side_view_turned(shown_view!, across_pixels * radians_per_pixel, up_down_pixels * radians_per_pixel);
  shown_mesh_triangles = mesh_picture_triangles(shown_shape!.mesh, shown_view, 1 / WORLD_PER_MM);
  draw();
}

canvas.addEventListener("pointerdown", (event) => {
  if (shown_shape === null) return;
  canvas.setPointerCapture(event.pointerId);
  drag_last = { x: event.clientX, y: event.clientY };
});
canvas.addEventListener("pointermove", (event) => {
  if (drag_last === null) return;
  const across = event.clientX - drag_last.x, up_down = event.clientY - drag_last.y;
  if (across === 0 && up_down === 0) return;
  drag_last = { x: event.clientX, y: event.clientY };
  turn_shown_view(across, up_down);
});
function end_drag(): void {
  drag_last = null;
}
canvas.addEventListener("pointerup", end_drag);
canvas.addEventListener("pointercancel", end_drag);
window.addEventListener("resize", () => {
  draw();
  if (chosen_shown_kind() === "outer_bound") draw_cut_chart();
});

async function show_test_shape(): Promise<void> {
  show_status(`loading ${TEST_SHAPE.label} ...`, false);
  const mesh = await test_shape_mesh();
  if (typeof mesh === "string") {
    console.error(`${PAGE_NAME}: ${mesh}`);
    show_status(mesh, true);
    return;
  }
  const start_box = start_box_of_mesh(mesh);
  const side_lengths_mm = start_box.half_sizes.map((half_size) => (2 * half_size) / WORLD_PER_MM);
  console.log(`${PAGE_NAME}: ${TEST_SHAPE.label}: ${mesh.triangle_indices.length / 3} triangles, start box ${side_lengths_mm.map((length) => length.toFixed(2)).join(" x ")} mm`);
  // Step 4: the hull is the mesh the hull-wrapped block is laid on; the start box stays the bone's.
  const hull = convex_hull_of_mesh(mesh);
  console.log(`${PAGE_NAME}: convex hull: ${hull.positions.length} of ${new Set(mesh.triangle_indices).size} vertices, ${hull.triangle_indices.length / 3} triangles`);
  const size_mm = shape_size_mm(start_box);
  // The same block functions on either target; the distance is always from the bone.
  const blocks_on = (target: BlockTarget, target_mesh: MeshTriangles): BlocksOnTarget => {
    const straight_block = block_on_mesh_from_start_box(target_mesh, start_box);
    const fitted = block_with_curves_fitted_to_mesh(target_mesh, straight_block);
    straight_block.block_corner_moves.forEach((move, block_corner_number) => {
      console.log(`${PAGE_NAME}: ${target}: block corner ${block_corner_number} moved ${(move / WORLD_PER_MM).toFixed(2)} mm from its start box corner`);
    });
    fitted.largest_sample_moves.forEach((move, line_number) => {
      const line = straight_block.block_lines[line_number];
      console.log(`${PAGE_NAME}: ${target}: curve ${line_number} (block corner ${line.from} to ${line.to}): its sampled points moved up to ${(move / WORLD_PER_MM).toFixed(2)} mm onto the ${target}`);
    });
    const blocks = {
      straight_block,
      straight_distance: distance_from_mesh_to_block(mesh, straight_block),
      fitted_block: fitted.block,
      fitted_distance: distance_from_mesh_to_block(mesh, fitted.block),
    };
    for (const [name, distance] of [["straight lines", blocks.straight_distance], ["fitted curves", blocks.fitted_distance]] as const) {
      console.log(`${PAGE_NAME}: bone to block ${BLOCK_TARGET_WORDS[target]} with ${name}: ${distance_text(distance, size_mm)}`);
    }
    return blocks;
  };
  // Step 5: the outer bound by flat cuts, all FLAT_CUTS_COMPUTED cuts at once.
  const outer_bound = outer_bound_by_flat_cuts(mesh, start_box);
  console.log(
    `${PAGE_NAME}: outer bound by flat cuts, mean / largest in mm: ` +
      outer_bound.distance_after_cuts.map((distance, count) => `${count}: ${(distance.mean / WORLD_PER_MM).toFixed(3)} / ${(distance.largest / WORLD_PER_MM).toFixed(3)}`).join(", "),
  );
  // The check of step 5: every vertex of the bone inside or on every flat cut (they rest on it).
  const bone_vertices = [...new Set(mesh.triangle_indices)].map((index) => mesh.positions[index]);
  const largest_beyond_a_cut = Math.max(...outer_bound.flat_cuts.flatMap((cut) => bone_vertices.map((vertex) => v3_dot(cut.normal, vertex) - cut.offset)));
  if (largest_beyond_a_cut / WORLD_PER_MM > 1e-6) console.error(`${PAGE_NAME}: a bone vertex is ${(largest_beyond_a_cut / WORLD_PER_MM).toExponential(2)} mm beyond a flat cut`);
  // Step 6 and after: the cut candidates (bent, and flat = bend 0), once, then all CUTS_COMPUTED
  // cuts from the start box alone, once.
  const candidates_started = performance.now();
  const candidates = curved_cut_candidates(mesh, outer_bound.measured_points, WORLD_PER_MM);
  console.log(`${PAGE_NAME}: ${candidates.offsets.length} bent and ${candidates.flat_offsets.length} flat cut candidates (${(performance.now() - candidates_started).toFixed(0)} ms)`);
  shown_shape = {
    label: TEST_SHAPE.label,
    mesh,
    start_box,
    blocks_on_target: { bone: blocks_on("bone", mesh), hull: blocks_on("hull", hull) },
    outer_bound,
    cuts: cuts_from_start_box(mesh, outer_bound, candidates),
  };
  const degrees = Math.PI / 180;
  shown_view = side_view_turned({ ...side_view_where_mesh_is_thinnest(mesh), centre: start_box.centre }, FIRST_VIEW_ACROSS_DEGREES * degrees, FIRST_VIEW_UP_DOWN_DEGREES * degrees);
  shown_mesh_triangles = mesh_picture_triangles(mesh, shown_view, 1 / WORLD_PER_MM);
  show_block_status();
  draw();
}

show_test_shape().catch((error) => {
  console.error(`${PAGE_NAME}: failed`, error);
  show_status(`failed: ${error instanceof Error ? error.message : String(error)}`, true);
});
