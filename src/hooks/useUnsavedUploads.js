import { useCallback, useEffect, useRef } from 'react';

// Files uploaded for a form that isn't saved yet. Leaving the page drops the form, so its file is deleted from the
// server too: nothing would list it any more. `deleteFile(fileId)` returns a promise.
// uploaded(fileId): call when an upload finishes; settled(fileId): once it's saved or discarded.
export function useUnsavedUploads(deleteFile) {
  const files = useRef(new Set());
  const open = useRef(true);
  const remove = useRef(deleteFile);

  useEffect(() => {
    open.current = true;
    const unsaved = files.current;
    const removeFile = remove.current;
    return () => {
      open.current = false;
      // React also runs this when it remounts the page in place (Fast Refresh keeps the forms), so wait and see
      setTimeout(() => {
        if (open.current) return;
        for (const id of unsaved) removeFile(id).catch(() => {});
        unsaved.clear();
      }, 1000);
    };
  }, []);

  const uploaded = useCallback((fileId) => {
    if (open.current) files.current.add(fileId);
    else remove.current(fileId).catch(() => {}); // the page was left during the upload
  }, []);
  const settled = useCallback((fileId) => files.current.delete(fileId), []);
  return { uploaded, settled };
}
