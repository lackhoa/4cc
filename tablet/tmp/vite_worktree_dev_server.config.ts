// The dev server of a worktree whose node_modules is a junction to the main checkout's: the
// tablet's own config, with vite's cache moved into this worktree (the default,
// node_modules/.vite, would be the main checkout's, shared with its running server) and
// without the type checker plugin (its tsc --watch writes its build info under
// node_modules/.cache, again the main checkout's). Type check by hand instead:
//   node node_modules/typescript/bin/tsc --noEmit --incremental false
// Run from tablet/ with --configLoader runner: vite's default config loader bundles the
// config into node_modules/.vite-temp/, again through the junction into the main checkout;
// the runner loads it in memory.
//   node node_modules/vite/bin/vite.js --config tmp/vite_worktree_dev_server.config.ts --configLoader runner --port <port> --strictPort
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PluginOption, UserConfig } from "vite";
import tablet_config from "../vite.config";

const tablet_directory = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

function is_type_checker_plugin(plugin: PluginOption): boolean {
  return typeof plugin === "object" && plugin !== null && "name" in plugin && plugin.name === "vite-plugin-checker";
}

const config = tablet_config as UserConfig;
export default {
  ...config,
  root: tablet_directory,
  cacheDir: path.join(tablet_directory, "tmp", "vite-cache-of-worktree"),
  plugins: (config.plugins ?? []).flat().filter((plugin) => !is_type_checker_plugin(plugin as PluginOption)),
} satisfies UserConfig;
