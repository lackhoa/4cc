// The Web Worker of the test-bone-merge-rules page (test_bone_merge_rules_page.ts): runs
// merge_bone_mesh_triangles_into_patches off the main thread, so the page stays responsive
// and can show that it is running. Gets one bone's welded mesh and the settings, answers with
// the result or with the error's message.
import { BoneMergeResult, BoneMergeRuleOptions, WeldedMesh, merge_bone_mesh_triangles_into_patches } from "./merge_bone_mesh_triangles_into_patches";

export type BoneMergeWorkerRequest = {
  run_number: number; // echoed back, so the page can drop the answer of a run it replaced
  mesh: WeldedMesh;
  limit_mm: number;
  options: BoneMergeRuleOptions;
};

export type BoneMergeWorkerAnswer =
  | { run_number: number; has_result: true; result: BoneMergeResult }
  | { run_number: number; has_result: false; error_message: string };

// The worker's global scope; tsconfig's lib has the DOM types, not the WebWorker ones.
const worker_scope = self as unknown as Worker;

self.addEventListener("message", (event: MessageEvent<BoneMergeWorkerRequest>) => {
  const request = event.data;
  console.log(`bone merge worker: run ${request.run_number}, ${request.mesh.triangles.length} triangles`);
  let answer: BoneMergeWorkerAnswer;
  try {
    const result = merge_bone_mesh_triangles_into_patches(request.mesh, request.limit_mm, request.options);
    answer = { run_number: request.run_number, has_result: true, result };
  } catch (error) {
    console.error("bone merge worker: the merge failed", error);
    answer = { run_number: request.run_number, has_result: false, error_message: String(error instanceof Error ? error.message : error) };
  }
  worker_scope.postMessage(answer);
});
