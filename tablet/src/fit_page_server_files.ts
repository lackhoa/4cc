// What a fit page (a page where marks are placed on a drawing, beside a model, and a fit is
// worked out from them) reads from and saves to the server, whatever its subject: a document,
// the page's marks file by name, and saves that run one after another.
import { default_camera } from "./camera";
import { TabletDocument, empty_document } from "./document";
import { apply_document_state } from "./persistence";

export type DocumentReadFromServer =
  | { kind: "read"; tablet_document: TabletDocument }
  | { kind: "refused"; http_status: number }
  | { kind: "unreadable" };

// Throws when the server cannot be reached. The page says what a document it does not get means.
export async function read_document_from_server(document_name: string): Promise<DocumentReadFromServer> {
  const response = await fetch(`/api/documents/${encodeURIComponent(document_name)}`, { cache: "no-store" });
  if (!response.ok) return { kind: "refused", http_status: response.status };
  const tablet_document = empty_document();
  const is_readable = apply_document_state(await response.text(), tablet_document, default_camera());
  if (!is_readable) return { kind: "unreadable" };
  return { kind: "read", tablet_document };
}

// The parsed JSON of fit-landmarks/<name>.json; null = the server has no such file. The caller
// says what type it is and what the starting marks are.
// NOTE: throws when the request failed otherwise: taken for a missing file, the page would show
// the starting marks, and its next save would replace the file that could not be read.
export async function read_marks_file_from_server(name: string): Promise<unknown> {
  const response = await fetch(`/api/fit-landmarks/${encodeURIComponent(name)}`, { cache: "no-store" });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`fit-landmarks/${name}.json: HTTP ${response.status}`);
  return await response.json();
}

// The returned function runs each save after the ones given to it before, so an older save
// never lands after a newer one.
// NOTE: a save that rejects stops the saves after it: a save handles its own failure.
export function create_save_queue(): <Result>(save: () => Promise<Result>) => Promise<Result> {
  let last_save: Promise<unknown> = Promise.resolve();
  return (save) => {
    const this_save = last_save.then(save);
    last_save = this_save;
    return this_save;
  };
}
