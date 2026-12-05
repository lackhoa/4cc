// The Web Worker of the test-bone-shape-cuts page (test_bone_shape_cuts_page.ts,
// plan-bone-patches-from-simple-shape-refined-by-cuts.md step 9): the program's shapes and the
// distances of Q6 off the main thread (a cut on the femur takes about 2 s), so the page stays
// responsive and can show that it is working. The page runs two of these: one for the
// program's shapes, one for the distances of the user's model, so neither waits on the other.
//
// Messages in (the page sends the bone first, once):
// - { kind: "bone", triangle_positions_mm }: the bone, 3 positions per triangle, mm.
// - { kind: "program", ring_count, points_per_ring, layer }: the shapes of these settings, the
//   first shape (tube_patches_of_bone_mesh) then one cut at a time up to MOST_CUTS. Each state
//   is answered as soon as it is made. A later "program" message wins: the earlier settings
//   stop after the cut under way, and go on from where they stopped when asked for again.
// - { kind: "user", run_number, shape }: the distances of one shape (the user's model).
//
// Messages out:
// - { kind: "program", ring_count, points_per_ring, cuts, shape, cut, distances }: the shape
//   after `cuts` cuts (0 = the first shape), `cut` the one that made it (null at 0).
// - { kind: "program_finished", ring_count, points_per_ring, cuts }: no shape after `cuts`
//   cuts: MOST_CUTS was reached, or next_cut_of_bone_shape_patches found no cut.
// - { kind: "program_failed", ring_count, points_per_ring, cuts, error_message }
// - { kind: "user", run_number, distances } or { kind: "user_failed", run_number, error_message }
import { PointsPerRing } from "./convert_reference_bone_meshes_to_patches";
import {
  BoneShapeCut, BoneShapePatches, bone_shape_patches_with_cut, distances_between_bone_mesh_and_patches, next_cut_of_bone_shape_patches, tube_patches_of_bone_mesh,
} from "./cut_simple_shape_to_bone_mesh";
import { Layer } from "./document";
import { V3 } from "./math";

// The "Cuts" slider's right end.
const MOST_CUTS = 12;

// The worker's global scope; tsconfig's lib has the DOM types, not the WebWorker ones.
const worker_scope = self as unknown as Worker;

let triangle_positions_mm: V3[] = [];

// One setting's shapes so far: the last one made (null before the first shape), how many cuts
// it has, and whether no further shape comes.
type ProgramRun = { ring_count: number; points_per_ring: PointsPerRing; layer: Layer; last_shape: BoneShapePatches | null; cuts: number; is_finished: boolean };
const program_runs = new Map<string, ProgramRun>();
let wanted_run: ProgramRun | null = null;
let program_loop_is_running = false;

function error_text(error: unknown): string {
  return String(error instanceof Error ? error.message : error);
}

// The next state of `run`: the first shape, or one more cut.
function make_next_program_state(run: ProgramRun): void {
  const settings = { ring_count: run.ring_count, points_per_ring: run.points_per_ring };
  try {
    let shape: BoneShapePatches;
    let cut: BoneShapeCut | null = null;
    if (run.last_shape === null) {
      shape = tube_patches_of_bone_mesh(triangle_positions_mm, run.ring_count, run.points_per_ring, run.layer);
    } else {
      if (run.cuts >= MOST_CUTS) {
        run.is_finished = true;
        worker_scope.postMessage({ kind: "program_finished", ...settings, cuts: run.cuts });
        return;
      }
      cut = next_cut_of_bone_shape_patches(run.last_shape, triangle_positions_mm);
      if (cut === null) {
        console.log(`bone shape cuts worker: ${run.ring_count} x ${run.points_per_ring}: no cut after ${run.cuts}`);
        run.is_finished = true;
        worker_scope.postMessage({ kind: "program_finished", ...settings, cuts: run.cuts });
        return;
      }
      shape = bone_shape_patches_with_cut(run.last_shape, cut, triangle_positions_mm);
      run.cuts += 1;
    }
    run.last_shape = shape;
    const distances = distances_between_bone_mesh_and_patches(triangle_positions_mm, shape);
    worker_scope.postMessage({ kind: "program", ...settings, cuts: run.cuts, shape, cut, distances });
  } catch (error) {
    console.error(`bone shape cuts worker: ${run.ring_count} x ${run.points_per_ring}, after ${run.cuts} cuts, failed`, error);
    run.is_finished = true;
    worker_scope.postMessage({ kind: "program_failed", ...settings, cuts: run.cuts, error_message: error_text(error) });
  }
}

// Makes the wanted run's states one at a time, letting a newer message in between two.
async function run_program_loop(): Promise<void> {
  if (program_loop_is_running) return;
  program_loop_is_running = true;
  while (wanted_run !== null && !wanted_run.is_finished) {
    make_next_program_state(wanted_run);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  program_loop_is_running = false;
}

self.addEventListener("message", (event: MessageEvent) => {
  const request = event.data;
  if (request.kind === "bone") {
    triangle_positions_mm = request.triangle_positions_mm;
    console.log(`bone shape cuts worker: bone of ${triangle_positions_mm.length / 3} triangles`);
    return;
  }
  if (request.kind === "program") {
    const key = `${request.ring_count}x${request.points_per_ring}`;
    let run = program_runs.get(key);
    if (run === undefined) {
      run = { ring_count: request.ring_count, points_per_ring: request.points_per_ring, layer: request.layer, last_shape: null, cuts: 0, is_finished: false };
      program_runs.set(key, run);
    }
    wanted_run = run;
    void run_program_loop();
    return;
  }
  if (request.kind === "user") {
    try {
      const distances = distances_between_bone_mesh_and_patches(triangle_positions_mm, request.shape);
      worker_scope.postMessage({ kind: "user", run_number: request.run_number, distances });
    } catch (error) {
      console.error("bone shape cuts worker: the distances of your model failed", error);
      worker_scope.postMessage({ kind: "user_failed", run_number: request.run_number, error_message: error_text(error) });
    }
    return;
  }
  console.error("bone shape cuts worker: unknown message", request);
});
