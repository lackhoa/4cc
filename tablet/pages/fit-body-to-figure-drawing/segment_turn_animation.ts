// The in-between pictures of "show how the marks were turned" (fit-body-to-figure-drawing):
// limb segments swinging about their joints, in one view's picture plane (drawing pixels),
// from where the marks were drawn to where the fit's pose puts them.
// A segment's end mark at t (0 = as drawn, 1 = turned) is its joint's mark at t plus the
// segment's direction turned by t times its whole turn, at a length going linearly from the
// drawn length to the turned length. Child segments start at their parent's end, so they ride
// along with it, as in a chain. Pure math, no DOM: tmp scripts test it under node.
import { V2 } from "../../src/math";

// A segment of a chain: the mark end_name swings about the mark joint_name.
export type ChainSegment = { joint_name: string; end_name: string };

// NOTE: a segment shorter than this (in pixels) at either end has no direction to turn from
// or to; it keeps the other end's direction and shows no angle.
const SHORTEST_SEGMENT_WITH_DIRECTION_PIXELS = 1e-9;

export type SegmentTurn = {
  joint_name: string;
  end_name: string;
  drawn_length_pixels: number;
  turned_length_pixels: number;
  drawn_angle: number; // radians, atan2 of the drawn direction in pixel coordinates (y down)
  // The whole turn, radians in (-pi, pi]: the shorter way round. Positive turns clockwise
  // on the screen (pixel y points down).
  turn_angle: number;
  has_direction_at_both_ends: boolean;
};

export type SegmentTurnAnimation = {
  segment_turns: SegmentTurn[]; // parents before children
  // The chains' first joints (the marks no segment ends at), drawn and turned.
  root_names: string[];
  drawn_pixels: Map<string, V2>;
  turned_pixels: Map<string, V2>;
};

function pixel_named(pixels: Map<string, V2>, name: string): V2 {
  const pixel = pixels.get(name);
  if (pixel === undefined) throw new Error(`segment turn animation: no pixel for "${name}"`);
  return pixel;
}

// The angle b - a brought to (-pi, pi].
function shorter_turn(a: number, b: number): number {
  let turn = b - a;
  while (turn > Math.PI) turn -= 2 * Math.PI;
  while (turn <= -Math.PI) turn += 2 * Math.PI;
  return turn;
}

// `segments` must list a parent segment before the segments hanging from its end.
export function segment_turn_animation(segments: readonly ChainSegment[], drawn_pixels: Map<string, V2>, turned_pixels: Map<string, V2>): SegmentTurnAnimation {
  const end_names = new Set(segments.map((segment) => segment.end_name));
  const root_names = [...new Set(segments.map((segment) => segment.joint_name).filter((name) => !end_names.has(name)))];
  const segment_turns = segments.map((segment): SegmentTurn => {
    const drawn_joint = pixel_named(drawn_pixels, segment.joint_name);
    const drawn_end = pixel_named(drawn_pixels, segment.end_name);
    const turned_joint = pixel_named(turned_pixels, segment.joint_name);
    const turned_end = pixel_named(turned_pixels, segment.end_name);
    const drawn_dx = drawn_end.x - drawn_joint.x;
    const drawn_dy = drawn_end.y - drawn_joint.y;
    const turned_dx = turned_end.x - turned_joint.x;
    const turned_dy = turned_end.y - turned_joint.y;
    const drawn_length_pixels = Math.hypot(drawn_dx, drawn_dy);
    const turned_length_pixels = Math.hypot(turned_dx, turned_dy);
    const drawn_has_direction = drawn_length_pixels > SHORTEST_SEGMENT_WITH_DIRECTION_PIXELS;
    const turned_has_direction = turned_length_pixels > SHORTEST_SEGMENT_WITH_DIRECTION_PIXELS;
    let drawn_angle = Math.atan2(drawn_dy, drawn_dx);
    let turned_angle = Math.atan2(turned_dy, turned_dx);
    if (!drawn_has_direction) drawn_angle = turned_angle;
    if (!turned_has_direction) turned_angle = drawn_angle;
    return {
      joint_name: segment.joint_name,
      end_name: segment.end_name,
      drawn_length_pixels,
      turned_length_pixels,
      drawn_angle,
      turn_angle: shorter_turn(drawn_angle, turned_angle),
      has_direction_at_both_ends: drawn_has_direction && turned_has_direction,
    };
  });
  return { segment_turns, root_names, drawn_pixels, turned_pixels };
}

// Every mark of the animation at t in [0, 1].
export function segment_marks_at(animation: SegmentTurnAnimation, t: number): Map<string, V2> {
  const pixels = new Map<string, V2>();
  for (const name of animation.root_names) {
    const drawn = pixel_named(animation.drawn_pixels, name);
    const turned = pixel_named(animation.turned_pixels, name);
    pixels.set(name, { x: drawn.x + (turned.x - drawn.x) * t, y: drawn.y + (turned.y - drawn.y) * t });
  }
  for (const turn of animation.segment_turns) {
    const joint = pixel_named(pixels, turn.joint_name);
    const angle = turn.drawn_angle + turn.turn_angle * t;
    const length = turn.drawn_length_pixels + (turn.turned_length_pixels - turn.drawn_length_pixels) * t;
    pixels.set(turn.end_name, { x: joint.x + Math.cos(angle) * length, y: joint.y + Math.sin(angle) * length });
  }
  return pixels;
}
