// The Web Worker of the difference shading (difference_shading.ts): builds a reference
// mesh's search grid (mesh_search_grid.ts) off the main thread. A build takes 30 to 450 ms a
// mesh, and a page builds several when it opens: on the main thread that froze the first
// frame for most of a second. Gets the mesh's corners, answers with the grid, all typed
// arrays, handed over without a copy.
import { MeshSearchGrid, build_mesh_search_grid_of_corners } from "./mesh_search_grid";
import type { TriangleRange } from "./reference";

export type SearchGridWorkerRequest = {
  mesh_number: number; // echoed back: which mesh the grid is of
  corners: Float64Array; // corners_of_mesh
  triangle_ranges_facing_out: TriangleRange[];
};

export type SearchGridWorkerAnswer =
  | { mesh_number: number; has_grid: true; grid: MeshSearchGrid; build_ms: number }
  | { mesh_number: number; has_grid: false; error_message: string };

// The worker's global scope; tsconfig's lib has the DOM types, not the WebWorker ones.
const worker_scope = self as unknown as Worker;

self.addEventListener("message", (event: MessageEvent<SearchGridWorkerRequest>) => {
  const request = event.data;
  try {
    const started_ms = performance.now();
    const grid = build_mesh_search_grid_of_corners(request.corners, request.triangle_ranges_facing_out);
    const answer: SearchGridWorkerAnswer = { mesh_number: request.mesh_number, has_grid: true, grid, build_ms: performance.now() - started_ms };
    // A Set: a buffer listed twice is refused (two arrays could share one).
    const transfer = new Set([grid.corners, grid.face_normals, grid.edge_pseudonormals, grid.vertex_pseudonormals, grid.cell_starts, grid.cell_triangles, grid.triangle_stamps].map((array) => array.buffer));
    worker_scope.postMessage(answer, [...transfer]);
  } catch (error) {
    console.error("difference shading worker: the search grid build failed", error);
    const answer: SearchGridWorkerAnswer = { mesh_number: request.mesh_number, has_grid: false, error_message: String(error instanceof Error ? error.message : error) };
    worker_scope.postMessage(answer);
  }
});
