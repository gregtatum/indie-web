import * as React from 'react';
import { A, $, $$, Hooks, T } from 'frontend';
import {
  getDirName,
  getGeneration,
  getKeyboardString,
  getZipJs,
} from 'frontend/utils';
import type {
  FolderArtworkFile,
  WriteFolderArtworkResponse,
  WriteTrackTagsResponse,
} from 'shared/@types/shared';
import { compareTracksDefault, folderArtworkFields } from 'shared/music';
import {
  applyIndexedTrackChanges,
  loadTrackTags,
  writeTrackTagsInChunks,
  type MusicTrackSource,
} from 'frontend/logic/music/metadata';

/**
 * Pick the artwork file out of a drop. Only a single image applies cleanly —
 * a blank MIME type is still allowed through (the server validates the bytes),
 * but multiple files or a single non-image file are reported as an error so
 * the caller can tell the user why nothing happened.
 */
export function artworkFileFromDrop(
  dataTransfer: DataTransfer | null,
): { file: File } | { error: string } {
  const files = Array.from(dataTransfer?.files ?? []);
  if (files.length === 0) {
    return { error: 'No image found in the drop.' };
  }
  if (files.length > 1) {
    return { error: 'Drop a single image to set the folder artwork.' };
  }
  const [file] = files;
  if (file.type && !file.type.startsWith('image/')) {
    return { error: "That doesn't look like an image file." };
  }
  return { file };
}

async function readAllDirectoryEntries(
  reader: FileSystemDirectoryReader,
): Promise<FileSystemEntry[]> {
  const entries: FileSystemEntry[] = [];
  // readEntries only returns a batch at a time — call it until it's empty.
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
      reader.readEntries(resolve, reject),
    );
    if (batch.length === 0) {
      break;
    }
    entries.push(...batch);
  }
  return entries;
}

export interface DroppedFile {
  file: File;
  sourceFolder: string;
}

async function collectFilesFromEntry(
  entry: FileSystemEntry,
  parentFolder: string,
): Promise<DroppedFile[]> {
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) =>
      (entry as FileSystemFileEntry).file(resolve, reject),
    );
    return [{ file, sourceFolder: parentFolder }];
  }
  if (entry.isDirectory) {
    const folder = parentFolder ? `${parentFolder}/${entry.name}` : entry.name;
    const entries = await readAllDirectoryEntries(
      (entry as FileSystemDirectoryEntry).createReader(),
    );
    const nested = await Promise.all(
      entries.map((child) => collectFilesFromEntry(child, folder)),
    );
    return nested.flat();
  }
  return [];
}

function isZipFile(file: File): boolean {
  return file.type === 'application/zip' || /\.zip$/i.test(file.name);
}

async function expandZipFile(dropped: DroppedFile): Promise<DroppedFile[]> {
  const zip = await getZipJs();
  const reader = new zip.ZipReader(new zip.BlobReader(dropped.file));
  try {
    const entries = await reader.getEntries();
    const rootFolder = dropped.file.name.replace(/\.zip$/i, '');
    const baseFolder = dropped.sourceFolder
      ? `${dropped.sourceFolder}/${rootFolder}`
      : rootFolder;
    const files: DroppedFile[] = [];
    for (const entry of entries) {
      const name = entry.filename.split('/').pop() ?? '';
      if (entry.directory || name.startsWith('.')) {
        continue;
      }
      const blob = await entry.getData(new zip.BlobWriter());
      const folder = getDirName(`/${entry.filename}`).slice(1);
      files.push({
        file: new File([blob], name, { type: blob.type }),
        sourceFolder: folder ? `${baseFolder}/${folder}` : baseFolder,
      });
    }
    return files;
  } finally {
    await reader.close();
  }
}

async function expandZipFiles(files: DroppedFile[]): Promise<DroppedFile[]> {
  const expanded = await Promise.all(
    files.map((dropped) =>
      isZipFile(dropped.file) ? expandZipFile(dropped) : [dropped],
    ),
  );
  return expanded.flat();
}

export async function collectFilesFromDataTransfer(
  dataTransfer: DataTransfer | null,
): Promise<DroppedFile[]> {
  if (!dataTransfer) {
    return [];
  }
  const entries = Array.from(dataTransfer.items ?? [])
    .map((item) => item.webkitGetAsEntry?.())
    .filter((entry): entry is FileSystemEntry => entry !== null);

  if (entries.length === 0) {
    return expandZipFiles(
      Array.from(dataTransfer.files ?? []).map((file) => ({
        file,
        sourceFolder: '',
      })),
    );
  }

  const nested = await Promise.all(
    entries.map((entry) => collectFilesFromEntry(entry, '')),
  );
  return expandZipFiles(nested.flat());
}

/**
 * Pull an image off the async clipboard. Mirrors `artworkFileFromDrop`: it takes
 * the first image the clipboard offers. Returns null when the clipboard holds no
 * image, or the read is unavailable/denied — no permission, the document isn't
 * focused, or an older browser without `navigator.clipboard.read`.
 */
export async function artworkBlobFromClipboard(): Promise<Blob | null> {
  if (!navigator.clipboard?.read) {
    return null;
  }
  let items: ClipboardItem[];
  try {
    items = await navigator.clipboard.read();
  } catch {
    return null;
  }
  for (const item of items) {
    const type = item.types.find((entry) => entry.startsWith('image/'));
    if (type) {
      try {
        return await item.getType(type);
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * POST an image to `/music/artwork` (or, with no body, promote a track's
 * embedded picture) and track the shared save status. `onSaved` is called with
 * the written folder artwork once the write succeeds.
 */
export function useFolderArtworkSave(
  serverUrl: string,
  onSaved: (folderArtwork: FolderArtworkFile) => void,
) {
  const dispatch = Hooks.useDispatch();
  const saveStatus = $$.getMusicFolderArtworkSaveStatus();
  const [active, setActive] = React.useState(false);

  React.useEffect(() => {
    if (saveStatus === 'idle') {
      setActive(false);
    }
  }, [saveStatus]);

  const save = React.useCallback(
    (trackPath: string, body?: { data: Blob; contentType: string }) => {
      setActive(true);
      dispatch(A.musicFolderArtworkSaveStart());
      fetch(
        `${serverUrl}/music/artwork?path=${encodeURIComponent(trackPath)}`,
        body
          ? {
              method: 'POST',
              headers: { 'Content-Type': body.contentType },
              body: body.data,
            }
          : { method: 'POST' },
      )
        .then((res) => {
          if (!res.ok) {
            return res.text().then((t) => {
              throw new Error(t || `${res.status}`);
            });
          }
          return res.json() as Promise<WriteFolderArtworkResponse>;
        })
        .then((data) => {
          onSaved(data.folderArtwork);
          dispatch(A.musicFolderArtworkSaveSuccess());
        })
        .catch(() => dispatch(A.musicFolderArtworkSaveError()));
    },
    [dispatch, serverUrl, onSaved],
  );

  return { saveStatus, active, save };
}

/**
 * Returns a callback that patches the in-memory music index so every track in
 * the written folder carries the written folder artwork. This keeps the library
 * and edit views current without waiting for the next index load.
 */
export function useMusicIndexFolderArtworkPatch() {
  const dispatch = Hooks.useDispatch();
  const tracks = $$.getMusicTracks();
  const needsRescan = $$.getMusicNeedsRescan();
  const servedIndexVersion = $$.getMusicServedIndexVersion();

  return React.useCallback(
    (folderArtwork: FolderArtworkFile) => {
      const folderDir = getDirName(folderArtwork.path);
      dispatch(
        A.setMusicTracks(
          tracks.map((track) =>
            getDirName(track.path) === folderDir
              ? { ...track, ...folderArtworkFields(folderArtwork) }
              : track,
          ),
          needsRescan,
          servedIndexVersion,
        ),
      );
    },
    [dispatch, tracks, needsRescan, servedIndexVersion],
  );
}

export function useMusicIndexFolderArtworkClear() {
  const dispatch = Hooks.useDispatch();
  const tracks = $$.getMusicTracks();
  const needsRescan = $$.getMusicNeedsRescan();
  const servedIndexVersion = $$.getMusicServedIndexVersion();

  return React.useCallback(
    (folderDir: string) => {
      dispatch(
        A.setMusicTracks(
          tracks.map((track) =>
            getDirName(track.path) === folderDir && track.folderArtworkPath
              ? { ...track, ...folderArtworkFields(null) }
              : track,
          ),
          needsRescan,
          servedIndexVersion,
        ),
      );
    },
    [dispatch, tracks, needsRescan, servedIndexVersion],
  );
}

export function useFolderArtworkRemove(
  serverUrl: string,
  onRemoved?: () => void,
) {
  const dispatch = Hooks.useDispatch();
  const removeStatus = $$.getMusicFolderArtworkRemoveStatus();
  const clearIndex = useMusicIndexFolderArtworkClear();
  const [active, setActive] = React.useState(false);

  React.useEffect(() => {
    if (removeStatus === 'idle') {
      setActive(false);
    }
  }, [removeStatus]);

  const remove = React.useCallback(
    (trackPath: string) => {
      setActive(true);
      dispatch(A.musicFolderArtworkRemoveStart());
      fetch(
        `${serverUrl}/music/artwork/remove?path=${encodeURIComponent(trackPath)}`,
        { method: 'POST' },
      )
        .then((res) => {
          if (!res.ok) {
            return res.text().then((t) => {
              throw new Error(t || `${res.status}`);
            });
          }
          return res.json();
        })
        .then(() => {
          clearIndex(getDirName(trackPath));
          onRemoved?.();
          dispatch(A.musicFolderArtworkRemoveSuccess());
        })
        .catch(() => dispatch(A.musicFolderArtworkRemoveError()));
    },
    [dispatch, serverUrl, clearIndex, onRemoved],
  );

  return { removeStatus, active, remove };
}

interface FolderArtworkDropOptions {
  /** A track in the target folder; the written Folder.jpg lands beside it. */
  trackPath: string | null;
  serverUrl: string;
  /** When false, drags are ignored (no drop target, no `dragging` class). */
  canEdit?: boolean;
  /** Extra work after the write, on top of the in-memory index patch. */
  onSaved?: (folderArtwork: FolderArtworkFile) => void;
}

/**
 * Wires drag-and-drop of an image file onto an element so it becomes the folder
 * artwork for `trackPath`'s folder. Attach the returned `ref` to the drop
 * target; `dragging` is true while a valid file is hovering (the shared
 * Hooks.useFileDrop also toggles a `dragging` class on the element for styling).
 */
export function useFolderArtworkDrop({
  trackPath,
  serverUrl,
  canEdit = true,
  onSaved,
}: FolderArtworkDropOptions) {
  const ref = React.useRef<HTMLDivElement>(null);
  const dispatch = Hooks.useDispatch();
  const patchIndex = useMusicIndexFolderArtworkPatch();

  const handleSaved = React.useCallback(
    (folderArtwork: FolderArtworkFile) => {
      patchIndex(folderArtwork);
      onSaved?.(folderArtwork);
    },
    [patchIndex, onSaved],
  );

  const { saveStatus, save } = useFolderArtworkSave(serverUrl, handleSaved);

  const onDrop = React.useCallback(
    (event: DragEvent) => {
      if (!trackPath) {
        return;
      }
      const result = artworkFileFromDrop(event.dataTransfer);
      if ('error' in result) {
        dispatch(A.addMessage({ message: result.error, timeout: true }));
        return;
      }
      save(trackPath, {
        data: result.file,
        contentType: result.file.type || 'image/jpeg',
      });
    },
    [dispatch, save, trackPath],
  );

  const canAcceptDrop = React.useCallback(
    (event: DragEvent) =>
      canEdit &&
      !!trackPath &&
      saveStatus !== 'saving' &&
      Array.from(event.dataTransfer?.types ?? []).includes('Files'),
    [canEdit, trackPath, saveStatus],
  );

  const dragging = Hooks.useFileDrop(ref, onDrop, canAcceptDrop);

  return { ref, dragging, saveStatus };
}

interface FolderArtworkPasteOptions {
  trackPath: string | null;
  canEdit?: boolean;
  isActive?: () => boolean;
  onSaved?: (folderArtwork: FolderArtworkFile) => void;
  /** When provided, pasted images are handed over instead of written. */
  onPasteImage?: (blob: Blob) => void;
}

export function useFolderArtworkPaste({
  trackPath,
  canEdit = true,
  isActive,
  onSaved,
  onPasteImage,
}: FolderArtworkPasteOptions) {
  const serverUrl = $$.getCurrentServer().url;
  const patchIndex = useMusicIndexFolderArtworkPatch();

  const { saveStatus, save } = useFolderArtworkSave(
    serverUrl,
    (folderArtwork) => {
      patchIndex(folderArtwork);
      onSaved?.(folderArtwork);
    },
  );

  const latest = React.useRef({
    trackPath,
    canEdit,
    isActive,
    saveStatus,
    save,
    onPasteImage,
  });
  latest.current = {
    trackPath,
    canEdit,
    isActive,
    saveStatus,
    save,
    onPasteImage,
  };

  React.useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      const shortcut = getKeyboardString(event);
      if (shortcut !== 'Meta+V' && shortcut !== 'Control+V') {
        return;
      }
      const current = latest.current;
      if (
        !current.canEdit ||
        !current.trackPath ||
        current.saveStatus === 'saving' ||
        (current.isActive && !current.isActive())
      ) {
        return;
      }
      event.preventDefault();
      const targetPath = current.trackPath;
      artworkBlobFromClipboard()
        .then((blob) => {
          if (!blob) {
            return;
          }
          if (current.onPasteImage) {
            current.onPasteImage(blob);
          } else {
            current.save(targetPath, {
              data: blob,
              contentType: blob.type || 'image/jpeg',
            });
          }
        })
        .catch((error) => {
          console.error(error);
        });
    }

    document.body.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  return { saveStatus };
}

/**
 * A track source backed by the real, indexed music library.
 */
export function useMusicLibraryTrackSource(): MusicTrackSource {
  const dispatch = Hooks.useDispatch();
  const tracks = $$.getMusicTracks();
  const needsRescan = $$.getMusicNeedsRescan();
  const servedIndexVersion = $$.getMusicServedIndexVersion();

  return React.useMemo(
    () => ({
      tracks,
      updateTracks: (nextTracks: T.TrackMetadata[]) => {
        dispatch(
          A.setMusicTracks(
            [...nextTracks].sort(compareTracksDefault),
            needsRescan,
            servedIndexVersion,
          ),
        );
      },
    }),
    [dispatch, tracks, needsRescan, servedIndexVersion],
  );
}

const WRITE_PROGRESS_DELAY = 500;

export async function writeTrackTagsWithProgress({
  dispatch,
  serverUrl,
  paths,
  changes,
  verb,
  onChunk,
}: {
  dispatch: T.Dispatch;
  serverUrl: string;
  paths: string[];
  changes: T.TrackTagUpdate[];
  verb: string;
  onChunk: (response: WriteTrackTagsResponse) => void;
}): Promise<WriteTrackTagsResponse> {
  const generation = getGeneration();
  let loaded = 0;
  let isShown = false;
  const show = () => {
    dispatch(
      A.addMessage({
        message: `${verb} ${loaded.toLocaleString()} / ${paths.length.toLocaleString()} tracks`,
        progress: { loaded, total: paths.length },
        generation,
      }),
    );
  };
  const showTimeout = setTimeout(() => {
    isShown = true;
    show();
  }, WRITE_PROGRESS_DELAY);
  try {
    return await writeTrackTagsInChunks(serverUrl, paths, changes, {
      onChunk,
      onProgress: (written) => {
        loaded = written;
        if (isShown) {
          show();
        }
      },
    });
  } finally {
    clearTimeout(showTimeout);
    if (isShown) {
      dispatch(A.dismissMessage(generation));
    }
  }
}

const MAX_SAVE_FAILURES_SHOWN = 3;

function SaveFailureMessage({
  attemptedCount,
  result,
}: {
  attemptedCount: number;
  result: WriteTrackTagsResponse;
}) {
  const shown = result.errors.slice(0, MAX_SAVE_FAILURES_SHOWN);
  const hiddenCount = result.errors.length - shown.length;
  return (
    <>
      Saved {result.updated.length} of {attemptedCount} tracks.
      {result.errors.length === 0
        ? ' The server did not update any tracks.'
        : ` Could not save ${result.errors.length}:`}
      <ul className="messagesErrorList">
        {shown.map((error) => (
          <li key={`${error.path}:${error.message}`}>
            <span className="messagesErrorPath">{error.path}</span>
            {error.message}
          </li>
        ))}
        {hiddenCount > 0 && <li>and {hiddenCount} more</li>}
      </ul>
    </>
  );
}

export function useLoadTrackTags() {
  const dispatch = Hooks.useDispatch();
  const { getState } = Hooks.useStore();
  const serverUrl = $$.getCurrentServer().url;

  return React.useCallback(
    (paths: string[], options?: { full?: boolean }) =>
      loadTrackTags(
        {
          serverUrl,
          getCache: () => $.getMusicTrackTagsCache(getState()),
          addToCache: (entries) => dispatch(A.addMusicTrackTagsCache(entries)),
        },
        paths,
        options,
      ),
    [serverUrl, dispatch, getState],
  );
}

interface SaveTrackTagsResult {
  isSaved: boolean;
  updatedPaths: Set<string>;
}

export function useSaveTrackTags(trackSource: MusicTrackSource) {
  const dispatch = Hooks.useDispatch();
  const server = $$.getCurrentServer();
  const trackSourceRef = React.useRef(trackSource);
  trackSourceRef.current = trackSource;

  return React.useCallback(
    async (
      paths: string[],
      changes: T.TrackTagUpdate[],
      generation: number,
      onChunk?: (response: WriteTrackTagsResponse) => void,
    ): Promise<SaveTrackTagsResult> => {
      const updatedPaths = new Set<string>();
      try {
        let currentTracks = trackSourceRef.current.tracks;
        const result = await writeTrackTagsWithProgress({
          dispatch,
          serverUrl: server.url,
          paths,
          changes,
          verb: 'Saving',
          onChunk: (response) => {
            const chunkPaths = new Set(response.updated);
            response.updated.forEach((path) => updatedPaths.add(path));
            dispatch(A.invalidateMusicTrackTagsCache(response.updated));
            currentTracks = currentTracks.map((track) =>
              chunkPaths.has(track.path)
                ? applyIndexedTrackChanges(track, changes)
                : track,
            );
            trackSourceRef.current.updateTracks(currentTracks);
            onChunk?.(response);
          },
        });
        if (result.errors.length > 0 || result.updated.length === 0) {
          dispatch(
            A.addMessage({
              message: (
                <SaveFailureMessage
                  attemptedCount={paths.length}
                  result={result}
                />
              ),
              generation,
            }),
          );
          return { isSaved: false, updatedPaths };
        }
        if (result.index.status === 'error') {
          dispatch(
            A.addMessage({
              message: `Tags were saved, but the library index was not updated. ${result.index.message ?? ''} Scan the library if the list looks stale.`,
              timeout: true,
            }),
          );
        }
        return { isSaved: true, updatedPaths };
      } catch (error) {
        dispatch(
          A.addMessage({
            message: `Could not save track details. ${error instanceof Error ? error.message : ''}`,
            generation,
          }),
        );
        return { isSaved: false, updatedPaths };
      }
    },
    [server.url, dispatch],
  );
}

export function useWriteTrackTags() {
  const dispatch = Hooks.useDispatch();
  const { getState } = Hooks.useStore();
  const server = $$.getCurrentServer();
  const trackSource = useMusicLibraryTrackSource();
  const updateTracksRef = React.useRef(trackSource.updateTracks);
  updateTracksRef.current = trackSource.updateTracks;

  return React.useCallback(
    async (paths: string[], changes: T.TrackTagUpdate[]): Promise<boolean> => {
      try {
        const result = await writeTrackTagsWithProgress({
          dispatch,
          serverUrl: server.url,
          paths,
          changes,
          verb: 'Renaming',
          onChunk: ({ updated }) => {
            const updatedPaths = new Set(updated);
            updateTracksRef.current(
              $.getMusicTracks(getState()).map((track) =>
                updatedPaths.has(track.path)
                  ? applyIndexedTrackChanges(track, changes)
                  : track,
              ),
            );
          },
        });
        if (result.updated.length < paths.length) {
          throw new Error('Not every track was written.');
        }
        return true;
      } catch (error) {
        dispatch(
          A.addMessage({
            message: `Could not rename. ${error instanceof Error ? error.message : ''}`,
            timeout: true,
          }),
        );
        return false;
      }
    },
    [server.url, dispatch, getState],
  );
}

/**
 * A track source backed by the flat drag-and-drop staging pool, rather than
 * the real music index.
 */
export function useMusicStagingPoolTrackSource(): MusicTrackSource {
  const dispatch = Hooks.useDispatch();
  const tracks = $$.getMusicStagingPool();

  return React.useMemo(
    () => ({
      tracks,
      updateTracks: (nextTracks: T.TrackMetadata[]) => {
        dispatch(A.setMusicStagingPool(nextTracks));
      },
      removeTracks: (paths: string[]) => {
        void dispatch(A.removeMusicStagingPoolTracks(paths));
      },
    }),
    [dispatch, tracks],
  );
}

export function useDiscardStagingPool() {
  const dispatch = Hooks.useDispatch();
  const stagingPool = $$.getMusicStagingPool();
  const [discardConfirmPending, setDiscardConfirmPending] =
    React.useState(false);

  function handleDiscardClick() {
    if (discardConfirmPending) {
      void dispatch(
        A.removeMusicStagingPoolTracks(stagingPool.map((t) => t.path)),
      );
      setDiscardConfirmPending(false);
    } else {
      setDiscardConfirmPending(true);
    }
  }

  return { discardConfirmPending, handleDiscardClick };
}
