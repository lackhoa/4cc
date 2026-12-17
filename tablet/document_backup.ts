// Automatic document backup (plan-tablet-document-auto-backup.md), the tablet twin of
// game/game_document_backup.cpp. Runs inside the document server, right before a save
// writes a file, so a backup holds the documents as they were before that edit.
//
//   <root>/YYYY-MM-DD_HH-MM/*.json                 one folder per 10-minute slot that had a save
//   <root>/YYYY-MM-DD_HH-MM/fit-landmarks/*.json   the landmark files (fit-landmarks/), when there are any
//
// Two tiers, one mechanism: the newest RECENT_BACKUP_COUNT folders are always kept (by
// count, not by age: the last hour of actual work, even days later). A folder pushed
// past that count survives only if it is the earliest of its day. On top of that, the
// oldest folders go while the root is over DOCUMENT_BACKUP_MAX_BYTES.
//
// Backups are never loaded by the app; restoring is a manual copy back into documents/.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DOCUMENT_BACKUP_MAX_BYTES = 100 * 1024 * 1024;
const BACKUP_SLOT_MINUTES = 10;
const RECENT_BACKUP_COUNT = 6;
const BACKUP_FOLDER_PATTERN = /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}$/;

const repository_directory_of_this_server = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

// In a git worktree `.git` is a file that points at the main checkout; there it is a folder.
// Anything else (a missing `.git` too) counts as the main checkout, so a doubt means a backup.
function directory_is_git_worktree(repository_directory: string): boolean {
  const git_entry = fs.statSync(path.join(repository_directory, ".git"), { throwIfNoEntry: false });
  return git_entry !== undefined && git_entry.isFile();
}

let worktree_was_reported = false;

// A sibling of the C++ app's autodraw-backup, not inside it: each app prunes the oldest
// folder under its own root and would delete the other's backups. Null (no backup, the
// reason logged) in two cases:
// - the server runs from a git worktree: its documents are that branch's own copies, and
//   backing them up would take the slot of the main checkout's documents;
// - Google Drive is not mounted, so no stray folder appears in the home directory.
export function default_document_backup_root(repository_directory: string = repository_directory_of_this_server): string | null {
  if (directory_is_git_worktree(repository_directory)) {
    if (!worktree_was_reported) console.log("document backup: off, this server runs from a worktree");
    worktree_was_reported = true;
    return null;
  }
  const drive = path.join(os.homedir(), "personal-drive");
  if (!fs.existsSync(drive)) {
    console.error("document backup: no backup location (Google Drive not mounted?)");
    return null;
  }
  return path.join(drive, "autodraw-tablet-backup");
}

function two_digits(value: number): string {
  return value.toString().padStart(2, "0");
}

// Local time, minutes floored to the slot. Sorts chronologically as a plain string.
export function backup_folder_name(now: Date): string {
  const minutes = Math.floor(now.getMinutes() / BACKUP_SLOT_MINUTES) * BACKUP_SLOT_MINUTES;
  return `${now.getFullYear()}-${two_digits(now.getMonth() + 1)}-${two_digits(now.getDate())}_${two_digits(now.getHours())}-${two_digits(minutes)}`;
}

function backup_folders_oldest_first(root: string): string[] {
  return fs.readdirSync(root).filter((name) => BACKUP_FOLDER_PATTERN.test(name)).sort();
}

function delete_backup_folder(root: string, name: string): void {
  fs.rmSync(path.join(root, name), { recursive: true, force: true });
}

function thin_old_backups(root: string): void {
  const folders = backup_folders_oldest_first(root);
  const old_folders = folders.slice(0, Math.max(0, folders.length - RECENT_BACKUP_COUNT));
  const days_seen = new Set<string>();
  for (const name of old_folders) {
    const day = name.slice(0, "YYYY-MM-DD".length);
    if (days_seen.has(day)) delete_backup_folder(root, name);
    else days_seen.add(day); // oldest first, so the first one seen is the day's earliest
  }
}

function folder_bytes(folder: string): number {
  let bytes = 0;
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const entry_path = path.join(folder, entry.name);
    bytes += entry.isDirectory() ? folder_bytes(entry_path) : fs.statSync(entry_path).size;
  }
  return bytes;
}

function prune_over_size_cap(root: string, max_bytes: number): void {
  const folders = backup_folders_oldest_first(root);
  const sizes = folders.map((name) => folder_bytes(path.join(root, name)));
  let total_bytes = sizes.reduce((sum, size) => sum + size, 0);
  // Never the last folder: one oversized backup beats none.
  for (let i = 0; i < folders.length - 1 && total_bytes > max_bytes; i++) {
    delete_backup_folder(root, folders[i]);
    total_bytes -= sizes[i];
    console.log(`document backup: over the size cap, deleted ${folders[i]}`);
  }
}

// Only files named as the server names documents (letters, digits, - and _): not the main
// model's daily safety copies ("skull-zanatomy.before-puts-<day>.json", vite.config.ts),
// which are backups already.
function json_file_names(directory: string): string[] {
  return fs.existsSync(directory) ? fs.readdirSync(directory).filter((file_name) => /^[A-Za-z0-9_-]+\.json$/.test(file_name)) : [];
}

// Copy every documents/*.json and fit-landmarks/*.json into this slot's folder unless the
// slot already has one, then thin and prune. `root` null = no backup
// (default_document_backup_root has said why). Never throws: a failed backup must not block
// the save.
export function document_backup(documents_directory: string, fit_landmarks_directory: string, root: string | null, now: Date = new Date(), max_bytes: number = DOCUMENT_BACKUP_MAX_BYTES): void {
  if (root === null) return;
  try {
    const slot_folder = path.join(root, backup_folder_name(now));
    if (fs.existsSync(slot_folder)) return;
    const file_names = json_file_names(documents_directory);
    const fit_landmarks_file_names = json_file_names(fit_landmarks_directory);
    if (file_names.length === 0 && fit_landmarks_file_names.length === 0) return;
    // Copy into a scratch folder and rename, so a half-copied folder is never mistaken
    // for a finished backup (which would also block this slot from retrying).
    const partial_folder = `${slot_folder}.partial`;
    fs.rmSync(partial_folder, { recursive: true, force: true });
    fs.mkdirSync(partial_folder, { recursive: true });
    for (const file_name of file_names) fs.copyFileSync(path.join(documents_directory, file_name), path.join(partial_folder, file_name));
    if (fit_landmarks_file_names.length > 0) {
      fs.mkdirSync(path.join(partial_folder, "fit-landmarks"));
      for (const file_name of fit_landmarks_file_names) fs.copyFileSync(path.join(fit_landmarks_directory, file_name), path.join(partial_folder, "fit-landmarks", file_name));
    }
    fs.renameSync(partial_folder, slot_folder);
    console.log(`document backup: copied to ${slot_folder}`);
    thin_old_backups(root);
    prune_over_size_cap(root, max_bytes);
  } catch (error) {
    console.error(`document backup FAILED: ${error}`);
  }
}
