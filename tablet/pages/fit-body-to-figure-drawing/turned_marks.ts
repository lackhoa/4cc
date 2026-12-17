// What "show how the marks were turned" (fit-body-to-figure-drawing) shows: the fit runs in
// the man's pose (posed_body_landmarks, src/body_fit.ts), so the drawing's limb marks are
// turned to his directions before the fit. Per view, the limb segments' marks as drawn and as
// turned, in drawing pixels; the turned marks are posed_body_landmarks' targets through the
// same world -> pixel mapping the marks use, so the picture cannot disagree with the fit.
// No DOM: tmp scripts test it under node.
import { posed_body_landmarks, turned_limb_segments_with_both_ends_drawn } from "../../src/body_fit";
import { BodyLandmark } from "../../src/body_landmarks";
import { TabletDocument } from "../../src/document";
import {
  FigureDrawingFrame, FigureDrawingMarksFile, body_landmarks_of_figure_drawing, figure_to_man_height_ratio, front_pixel_of_world, side_pixel_of_world,
} from "../../src/figure_drawing_frame";
import { V2, V3 } from "../../src/math";
import { SegmentTurnAnimation, segment_turn_animation } from "./segment_turn_animation";

// The arm and the leg of the stored side (the figure's left, right of the front view's
// picture) in one view: the side the drawing's marks are on.
export type TurnedMarksOfView = { is_front_view: boolean; animation: SegmentTurnAnimation };

function pixel_of_world(frame: FigureDrawingFrame, is_front_view: boolean, p: V3): V2 {
  if (is_front_view) return front_pixel_of_world(frame, p);
  return side_pixel_of_world(frame, p);
}

function pixels_of_landmarks(frame: FigureDrawingFrame, is_front_view: boolean, landmarks: readonly BodyLandmark[]): Map<string, V2> {
  const pixels = new Map<string, V2>();
  for (const landmark of landmarks) pixels.set(landmark.vertex_name, pixel_of_world(frame, is_front_view, landmark.target_position));
  return pixels;
}

// Throws as posed_body_landmarks does when the template lacks one of the limb points. A
// segment with a removed end is not shown: the drawing neither turns nor sizes it.
export function turned_marks_of_figure_drawing(template_document: TabletDocument, frame: FigureDrawingFrame, marks_file: FigureDrawingMarksFile): TurnedMarksOfView[] {
  const drawn = body_landmarks_of_figure_drawing(frame, marks_file, template_document);
  const height_ratio = figure_to_man_height_ratio(template_document, frame, marks_file);
  const posed = posed_body_landmarks(template_document, drawn, height_ratio);
  const segments = turned_limb_segments_with_both_ends_drawn(drawn);
  return [true, false].map((is_front_view) => ({
    is_front_view,
    animation: segment_turn_animation(
      segments,
      pixels_of_landmarks(frame, is_front_view, drawn),
      pixels_of_landmarks(frame, is_front_view, posed),
    ),
  }));
}
