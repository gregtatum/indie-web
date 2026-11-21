import { ClientError, colors, type MountPath } from '../route-utils.ts';
import type { T } from '../index.ts';
import { Dirent, createReadStream, promises as fs } from 'node:fs';
import { basename, extname, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { parseFile } from 'music-metadata';
import { hashAudioPayload } from './audio-hash.ts';
import {
  APP_FRAME_IDS,
  ID3V1_TAG_SIZE,
  MUSIC_INDEX_FILENAME,
  MUSIC_INDEX_VERSION,
  PREFER_COMPOSER_GROUPING_TAG_DESCRIPTION,
  IMPORTABLE_AUDIO_EXTENSIONS,
  buildId3v1TagBuffer,
  compareTracksDefault,
  folderArtworkFields,
  getAlbumArtworkKey,
  getTrackCapabilities,
  isStagedPath,
  isFolderArtworkFilename,
  matchFolderArtworkFilename,
  nativePrivateTextTagValue,
  parseBooleanTagValue,
  parsePreferComposerGroupingTag,
  resolveTagValue,
} from '../../shared/music.ts';
import type { Id3v1TagFields } from '../../shared/music.ts';
import {
  Id3UnsupportedError,
  removeId3Artwork,
  writeId3Artwork,
  writeId3Tags,
} from './id3.ts';
import {
  FlacUnsupportedError,
  removeFlacArtwork,
  writeFlacArtwork,
  writeFlacTags,
} from './flac.ts';
import {
  M4aUnsupportedError,
  removeM4aArtwork,
  writeM4aArtwork,
  writeM4aTags,
} from './m4a.ts';
import { isIgnorableOsFile } from '../../shared/utils.ts';

const AUDIO_EXTENSIONS = new Set([
  '.mp3',
  '.flac',
  '.m4a',
  '.ogg',
  '.wav',
  '.aac',
]);

const ID3_TEXT_FRAME_IDS = new Set([
  'TIT2',
  'TPE1',
  'TPE2',
  'TALB',
  'TRCK',
  'TPOS',
  'TYER',
  'TCON',
  'TBPM',
  'TCOM',
  'TEXT',
]);

/**
 * When writing new folder artwork, remove any older folder artwork with all
 * variants from FOLDER_ARTWORK_FILENAMES.
 */
export async function removeOutdatedFolderArtwork(
  mountPath: MountPath,
  dirFullPath: string,
  dirClientPath: string,
  keepFilename: string,
): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await fs.readdir(dirFullPath, { withFileTypes: true });
  } catch {
    return [];
  }
  const keepLower = keepFilename.toLowerCase();
  const removed: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) {
      continue;
    }
    if (
      entry.name.toLowerCase() === keepLower ||
      !isFolderArtworkFilename(entry.name)
    ) {
      continue;
    }
    const fullPath = mountPath.joinWithinMount(dirFullPath, entry.name);
    if (!fullPath) {
      continue;
    }
    try {
      await fs.unlink(fullPath);
      removed.push(dirClientPath + '/' + entry.name);
    } catch {
      // Leave the file in place; the new folder image is still written.
    }
  }
  return removed;
}

interface ScanCallbacks {
  onTotalTracksCounted: (count: number) => void;
  onTrackScanned: (scanCount: number, path: string) => void;
}

/**
 * Corrupt or malformed audio files can trigger bugs in music-metadata's
 * underlying parsers (e.g. strtok3) that throw from a detached background
 * read rather than the awaited parseFile() call, escaping the per-file
 * try/catch below entirely and crashing the whole process. Install a
 * temporary safety net only for the duration of a scan so a bad file can't
 * take down the server, while leaving crashes elsewhere in the app
 * untouched — those should still fail loudly.
 * Returns a function that uninstalls the guard; always call it when the
 * scan finishes (success, error, or otherwise).
 */
export function installScanCrashGuard(): () => void {
  function onCrash(error: unknown) {
    console.error(
      `${colors.FgRed}[scan-guard]${colors.Reset} Suppressed a crash during a music scan (likely a corrupt/malformed audio file):`,
      error,
    );
  }
  process.on('uncaughtException', onCrash);
  process.on('unhandledRejection', onCrash);
  return () => {
    process.off('uncaughtException', onCrash);
    process.off('unhandledRejection', onCrash);
  };
}

export interface IndexUpdateResult {
  status: 'updated' | 'skipped' | 'error';
  message: string | null;
}

type IndexTransformResult = { tracks: T.TrackMetadata[] } | { skip: string };

const indexWriteQueues = new Map<string, Promise<unknown>>();

function enqueueIndexWrite<R>(
  indexPath: string,
  task: () => Promise<R>,
): Promise<R> {
  const previous = indexWriteQueues.get(indexPath) ?? Promise.resolve();
  const next = previous.then(task, task);
  indexWriteQueues.set(
    indexPath,
    next.catch(() => {}),
  );
  return next;
}

async function writeIndexAtomically(
  indexPath: string,
  tmpPath: string,
  index: T.MusicIndex,
): Promise<void> {
  try {
    await fs.writeFile(tmpPath, JSON.stringify(index, null, '\t'));
    await fs.rename(tmpPath, indexPath);
  } catch (error) {
    await fs.unlink(tmpPath).catch((unlinkError: any) => {
      if (unlinkError?.code !== 'ENOENT') {
        console.error('Failed to clean up temporary music index.', unlinkError);
      }
    });
    throw error;
  }
}

/**
 * Every patch of the durable music index goes through this function so that
 * concurrent file operations are serialized rather than overwriting each other.
 * The action describes what happened, e.g. "deleting tracks", for the error
 * messages.
 */
export function updateMusicIndex(
  mountPath: MountPath,
  action: string,
  transform: (
    index: T.MusicIndex,
  ) => IndexTransformResult | Promise<IndexTransformResult>,
): Promise<IndexUpdateResult> {
  const indexPath = mountPath.joinOnMount(MUSIC_INDEX_FILENAME);
  const tmpPath = mountPath.joinOnMount(MUSIC_INDEX_FILENAME + '.tmp');
  if (!indexPath || !tmpPath) {
    return Promise.resolve({
      status: 'error',
      message: 'Unexpected: music index path escaped the mount.',
    });
  }

  return enqueueIndexWrite(indexPath, async (): Promise<IndexUpdateResult> => {
    let index: T.MusicIndex;
    try {
      index = JSON.parse(await fs.readFile(indexPath, 'utf-8')) as T.MusicIndex;
    } catch (error: any) {
      if (error?.code === 'ENOENT') {
        return { status: 'skipped', message: 'Music index not found.' };
      }
      return {
        status: 'error',
        message:
          error instanceof Error
            ? error.message
            : `Failed to read music index after ${action}.`,
      };
    }
    if (index.version !== MUSIC_INDEX_VERSION) {
      return {
        status: 'skipped',
        message: 'Music index version does not match the server version.',
      };
    }

    try {
      const result = await transform(index);
      if ('skip' in result) {
        return { status: 'skipped', message: result.skip };
      }
      await writeIndexAtomically(indexPath, tmpPath, {
        ...index,
        scannedAt: new Date().toISOString(),
        tracks: result.tracks,
      });
      return { status: 'updated', message: null };
    } catch (error) {
      return {
        status: 'error',
        message:
          error instanceof Error
            ? error.message
            : `Failed to write music index after ${action}.`,
      };
    }
  });
}

/**
 * Core scan implementation shared by the POST and SSE routes.
 * Walks the mount directory, reads metadata (incrementally), writes the index
 * atomically, and fires optional progress callbacks.
 */
export async function performScan(
  mountPath: MountPath,
  callbacks?: ScanCallbacks,
  force = false,
): Promise<T.MusicIndex> {
  const indexPath = mountPath.joinOnMount(MUSIC_INDEX_FILENAME);
  const tmpPath = mountPath.joinOnMount(MUSIC_INDEX_FILENAME + '.tmp');
  if (!indexPath || !tmpPath) {
    throw new Error('Unexpected: index path escaped the mount.');
  }

  // Read the existing index to enable incremental scanning: individual track
  // entries whose mtime and size are unchanged can skip tag re-parsing.
  // Only track entries are reused — version, scannedAt, and all other root
  // fields are always written fresh from the current scan.
  //
  // If the format version has changed, skip the existing index entirely and
  // rescan all files from scratch. Reusing track entries from an older format
  // would produce an incomplete index (e.g. v1 entries have no genre field).
  // A full rescan is the simplest correct strategy.
  const existingTracks = new Map<string, T.TrackMetadata>();
  if (!force) {
    try {
      const contents = await fs.readFile(indexPath, 'utf-8');
      const raw = JSON.parse(contents) as { version?: unknown };
      if (raw.version === MUSIC_INDEX_VERSION) {
        const existing = raw as T.MusicIndex;
        for (const track of existing.tracks) {
          existingTracks.set(track.path, track);
        }
      }
    } catch {
      // No existing index — scan all files.
    }
  }

  const audioFiles = await findAudioFiles(mountPath);
  callbacks?.onTotalTracksCounted(audioFiles.length);

  // Cache folder artwork lookups per album directory — probed once per unique dir.
  const folderArtworkDirCache = new Map<string, T.FolderArtworkFile | null>();

  const tracks: T.TrackMetadata[] = [];
  for (let i = 0; i < audioFiles.length; i++) {
    const { clientPath, fullPath } = audioFiles[i];
    const stats = await fs.stat(fullPath);
    const mtime = stats.mtime.toISOString();
    const size = stats.size;

    const folderArtwork = await probeFolderArtworkForDir(
      mountPath,
      dirname(clientPath),
      dirname(fullPath),
      folderArtworkDirCache,
    );

    const existingTrack = existingTracks.get(clientPath);
    if (
      existingTrack &&
      existingTrack.mtime === mtime &&
      existingTrack.size === size
    ) {
      // Re-apply freshly probed folder artwork so changes to image files are
      // picked up on rescan even when the audio file itself is unchanged.
      tracks.push({ ...existingTrack, ...folderArtworkFields(folderArtwork) });
    } else {
      const parsedTrack = await scanSingleAudioFile(
        mountPath,
        clientPath,
        fullPath,
        stats,
        folderArtwork,
        folderArtworkDirCache,
      );
      tracks.push(parsedTrack);
    }

    callbacks?.onTrackScanned(i + 1, clientPath);
  }

  tracks.sort(compareTracksDefault);

  const index: T.MusicIndex = {
    version: MUSIC_INDEX_VERSION,
    scannedAt: new Date().toISOString(),
    tracks,
  };

  await enqueueIndexWrite(indexPath, () =>
    writeIndexAtomically(indexPath, tmpPath, index),
  );

  return index;
}

/**
 * The size of a file as it is now, and a fingerprint that changes whenever the
 * file is modified.
 */
export function getFileFingerprint(stats: {
  size: number;
  mtimeMs: number;
}): string {
  return `${stats.size}-${Math.trunc(stats.mtimeMs)}`;
}

export async function statFolderArtwork(
  mountPath: MountPath,
  clientPath: string,
): Promise<T.FolderArtworkFile | null> {
  const fullPath = mountPath.resolve(clientPath);
  if (!fullPath) {
    return null;
  }
  try {
    const stats = await fs.stat(fullPath);
    return {
      path: clientPath,
      fingerprint: getFileFingerprint(stats),
      size: stats.size,
    };
  } catch {
    return null;
  }
}

async function probeFolderArtworkForDir(
  mountPath: MountPath,
  dirClientPath: string,
  dirFullPath: string,
  folderArtworkDirCache: Map<string, T.FolderArtworkFile | null>,
): Promise<T.FolderArtworkFile | null> {
  if (folderArtworkDirCache.has(dirClientPath)) {
    return folderArtworkDirCache.get(dirClientPath)!;
  }
  let folderArtwork: T.FolderArtworkFile | null = null;
  try {
    const entries = await fs.readdir(dirFullPath);
    const actual = matchFolderArtworkFilename(entries);
    if (actual) {
      folderArtwork = await statFolderArtwork(
        mountPath,
        dirClientPath + '/' + actual,
      );
    }
  } catch {
    // directory unreadable, no folder artwork
  }
  folderArtworkDirCache.set(dirClientPath, folderArtwork);
  return folderArtwork;
}

async function scanSingleAudioFile(
  mountPath: MountPath,
  clientPath: string,
  fullPath: string,
  stats: { mtime: Date; size: number },
  folderArtworkIn: T.FolderArtworkFile | null,
  folderArtworkDirCache: Map<string, T.FolderArtworkFile | null>,
  extractEmbeddedArtwork = true,
): Promise<T.TrackMetadata> {
  const mtime = stats.mtime.toISOString();
  const size = stats.size;
  const dirClientPath = dirname(clientPath);
  const dirFullPath = dirname(fullPath);
  let folderArtwork = folderArtworkIn;

  let title: string | null = null;
  let artist: string | null = null;
  let albumArtist: string | null = null;
  let composer: string | null = null;
  let album: string | null = null;
  let genre: string | null = null;
  let preferComposerGrouping: boolean | null = null;
  let track: number | null = null;
  let disc: number | null = null;
  let duration: number | null = null;
  let hasEmbeddedArtwork = false;
  let year: string | null = null;
  try {
    const meta = await parseFile(fullPath, { duration: true });
    const blocks = serializeTagBlocks(meta.native ?? {});
    title = resolveTagValue(blocks, 'TIT2') ?? null;
    artist = resolveTagValue(blocks, 'TPE1') ?? null;
    albumArtist = resolveTagValue(blocks, 'TPE2') ?? null;
    composer = resolveTagValue(blocks, 'TCOM') ?? null;
    album = resolveTagValue(blocks, 'TALB') ?? null;
    genre = resolveTagValue(blocks, 'TCON') ?? null;
    preferComposerGrouping = parsePreferComposerGroupingTag(
      getNativePrivateTextTags(meta.native),
    );
    track = parseLeadingInt(resolveTagValue(blocks, 'TRCK'));
    disc = parseLeadingInt(resolveTagValue(blocks, 'TPOS'));
    duration = meta.format.duration ?? null;
    hasEmbeddedArtwork = (meta.common.picture?.length ?? 0) > 0;
    year = resolveTagValue(blocks, 'TYER') ?? null;

    // If no folder artwork exists but this file has an embedded artwork
    // frame, write it to disk so the /music/artwork endpoint can serve it.
    if (extractEmbeddedArtwork && !folderArtwork && hasEmbeddedArtwork) {
      const picture = meta.common.picture![0];
      const filename =
        picture.format === 'image/png' ? 'Folder.png' : 'Folder.jpg';
      const artworkFullPath = mountPath.joinWithinMount(dirFullPath, filename);
      if (!artworkFullPath) {
        throw new Error('Unexpected: folder artwork path escaped the mount.');
      }
      await fs.writeFile(artworkFullPath, picture.data);
      folderArtwork = await statFolderArtwork(
        mountPath,
        dirClientPath + '/' + filename,
      );
      folderArtworkDirCache.set(dirClientPath, folderArtwork);
    }
  } catch {
    // If tag reading fails, store what we have.
  }
  return {
    path: clientPath,
    title,
    artist,
    albumArtist,
    composer,
    album,
    genre,
    year,
    preferComposerGrouping,
    track,
    disc,
    duration,
    size,
    mtime,
    ...folderArtworkFields(folderArtwork),
    hasEmbeddedArtwork,
  };
}

/**
 * Unlike `performScan`, never reads or writes `.music-index.json`.
 */
export async function scanTrackFiles(
  mountPath: MountPath,
  clientPaths: string[],
): Promise<Array<{ clientPath: string; track: T.TrackMetadata | null }>> {
  const folderArtworkDirCache = new Map<string, T.FolderArtworkFile | null>();
  const results: Array<{ clientPath: string; track: T.TrackMetadata | null }> =
    [];
  for (const clientPath of clientPaths) {
    const fullPath = mountPath.resolve(clientPath);
    if (!fullPath) {
      results.push({ clientPath, track: null });
      continue;
    }
    let stats: Awaited<ReturnType<typeof fs.stat>>;
    try {
      stats = await fs.stat(fullPath);
    } catch {
      results.push({ clientPath, track: null });
      continue;
    }
    const isStaged = isStagedPath(clientPath);
    const folderArtwork = isStaged
      ? null
      : await probeFolderArtworkForDir(
          mountPath,
          dirname(clientPath),
          dirname(fullPath),
          folderArtworkDirCache,
        );
    const track = await scanSingleAudioFile(
      mountPath,
      clientPath,
      fullPath,
      stats,
      folderArtwork,
      folderArtworkDirCache,
      !isStaged,
    );
    results.push({ clientPath, track });
  }
  return results;
}

export const MUSIC_STAGING_DIRNAME = '.music-staging';

const STAGING_INDEX_FILENAME = '.staging-index.json';
const STAGING_ARTWORK_DIRNAME = '.artwork';
const STAGING_ARTWORK_GRACE_MS = 60_000;
const GENERATED_STAGING_ROOT_ARTWORK = new Set(['Folder.jpg', 'Folder.png']);
const CONTENT_ADDRESSED_STAGING_ARTWORK = new RegExp(
  `^/${MUSIC_STAGING_DIRNAME}/${STAGING_ARTWORK_DIRNAME}/[0-9a-f]{64}\\.(jpg|png)$`,
);
const STAGING_INDEX_VERSION = 1;

interface StagingIndexEntry {
  hash: string;
  audioHash?: string;
  size: number;
  mtime: string;
  folderArtworkPath?: string | null;
}

interface StagingIndex {
  version: number;
  entries: Record<string, StagingIndexEntry>;
  albumArtwork: Record<string, string | null>;
}

export interface StagingPoolEntry {
  path: string;
  hash: string;
  audioHash: string;
  size: number;
  mtime: string;
  folderArtworkPath: string | null;
}

async function hashFile(fullPath: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(fullPath), hash);
  return hash.digest('hex');
}

function stagingIndexPaths(
  mountPath: MountPath,
): { indexPath: string; tmpPath: string } | null {
  const indexPath = mountPath.joinOnMount(
    `${MUSIC_STAGING_DIRNAME}/${STAGING_INDEX_FILENAME}`,
  );
  const tmpPath = mountPath.joinOnMount(
    `${MUSIC_STAGING_DIRNAME}/${STAGING_INDEX_FILENAME}.tmp`,
  );
  return indexPath && tmpPath ? { indexPath, tmpPath } : null;
}

async function readStagingIndex(mountPath: MountPath): Promise<StagingIndex> {
  const paths = stagingIndexPaths(mountPath);
  if (paths) {
    try {
      const raw = JSON.parse(await fs.readFile(paths.indexPath, 'utf-8'));
      if (raw?.version === STAGING_INDEX_VERSION) {
        return {
          version: STAGING_INDEX_VERSION,
          entries: raw.entries ?? {},
          albumArtwork: raw.albumArtwork ?? {},
        };
      }
    } catch {
      // No existing index — start fresh.
    }
  }
  return { version: STAGING_INDEX_VERSION, entries: {}, albumArtwork: {} };
}

async function writeStagingIndex(
  mountPath: MountPath,
  index: StagingIndex,
): Promise<void> {
  const paths = stagingIndexPaths(mountPath);
  if (!paths) {
    return;
  }
  await fs.writeFile(paths.tmpPath, JSON.stringify(index, null, '\t'));
  await fs.rename(paths.tmpPath, paths.indexPath);
}

export async function scanStagingPool(
  mountPath: MountPath,
): Promise<StagingPoolEntry[]> {
  const stagingRoot = mountPath.joinOnMount(MUSIC_STAGING_DIRNAME);
  if (!stagingRoot) {
    return [];
  }
  let entries: Dirent[];
  try {
    entries = await fs.readdir(stagingRoot, { withFileTypes: true });
  } catch {
    return [];
  }

  const index = await readStagingIndex(mountPath);
  const nextEntries: StagingIndex['entries'] = {};
  const results: StagingPoolEntry[] = [];

  for (const entry of entries) {
    if (!entry.isFile() || entry.name.startsWith('.')) {
      continue;
    }
    const fullPath = mountPath.joinWithinMount(stagingRoot, entry.name);
    if (!fullPath) {
      continue;
    }
    if (GENERATED_STAGING_ROOT_ARTWORK.has(entry.name)) {
      await fs.rm(fullPath, { force: true });
      continue;
    }
    if (
      !IMPORTABLE_AUDIO_EXTENSIONS.includes(extname(entry.name).toLowerCase())
    ) {
      continue;
    }
    const clientPath = `/${MUSIC_STAGING_DIRNAME}/${entry.name}`;
    const stats = await fs.stat(fullPath);
    const mtime = stats.mtime.toISOString();
    const cached = index.entries[clientPath];
    const unchanged =
      cached && cached.mtime === mtime && cached.size === stats.size;
    const hash = unchanged ? cached.hash : await hashFile(fullPath);
    const audioHash =
      unchanged && cached.audioHash
        ? cached.audioHash
        : await hashAudioPayload(fullPath, stats.size);
    const folderArtworkPath = cached?.folderArtworkPath ?? null;

    nextEntries[clientPath] = {
      hash,
      audioHash,
      size: stats.size,
      mtime,
      folderArtworkPath,
    };
    results.push({
      path: clientPath,
      hash,
      audioHash,
      size: stats.size,
      mtime,
      folderArtworkPath,
    });
  }

  await writeStagingIndex(mountPath, {
    version: STAGING_INDEX_VERSION,
    entries: nextEntries,
    albumArtwork: index.albumArtwork,
  });
  return results;
}

export async function dedupeStagedTracks(
  mountPath: MountPath,
  candidatePaths: string[],
): Promise<{ paths: string[]; duplicateCount: number }> {
  const candidateSet = new Set(candidatePaths);
  const pool = await scanStagingPool(mountPath);
  const poolHashByPath = new Map(
    pool.map((entry) => [entry.path, entry.audioHash]),
  );

  const seenHashes = new Set<string>();
  for (const entry of pool) {
    if (!candidateSet.has(entry.path)) {
      seenHashes.add(entry.audioHash);
    }
  }

  const paths: string[] = [];
  let duplicateCount = 0;
  for (const path of candidatePaths) {
    const hash = poolHashByPath.get(path);
    if (hash && seenHashes.has(hash)) {
      const fullPath = mountPath.resolve(path);
      if (fullPath) {
        await fs.rm(fullPath, { force: true });
      }
      duplicateCount += 1;
      continue;
    }
    if (hash) {
      seenHashes.add(hash);
    }
    paths.push(path);
  }

  if (duplicateCount > 0) {
    await scanStagingPool(mountPath);
  }

  return { paths, duplicateCount };
}

async function storeStagingArtwork(
  mountPath: MountPath,
  data: Buffer,
  mimeType: 'image/jpeg' | 'image/png',
): Promise<string> {
  const hash = createHash('sha256').update(data).digest('hex');
  const filename = `${hash}.${mimeType === 'image/png' ? 'png' : 'jpg'}`;
  const fullPath = mountPath.joinOnMount(
    `${MUSIC_STAGING_DIRNAME}/${STAGING_ARTWORK_DIRNAME}/${filename}`,
  );
  if (!fullPath) {
    throw new Error('Unexpected: staging artwork path escaped the mount.');
  }
  await fs.mkdir(dirname(fullPath), { recursive: true });
  await fs.writeFile(fullPath, data, { flag: 'wx' }).catch((error) => {
    if (error.code !== 'EEXIST') {
      throw error;
    }
  });
  return `/${MUSIC_STAGING_DIRNAME}/${STAGING_ARTWORK_DIRNAME}/${filename}`;
}

async function canonicalizeStagingArtwork(
  mountPath: MountPath,
  clientPath: string,
): Promise<string | null> {
  if (CONTENT_ADDRESSED_STAGING_ARTWORK.test(clientPath)) {
    return clientPath;
  }
  const fullPath = mountPath.resolve(clientPath);
  if (!fullPath) {
    return null;
  }
  let data: Buffer;
  try {
    data = await fs.readFile(fullPath);
  } catch {
    return null;
  }
  const mimeType = sniffImageMimeType(data);
  if (!mimeType) {
    return null;
  }
  const stored = await storeStagingArtwork(mountPath, data, mimeType);
  if (
    clientPath.startsWith(
      `/${MUSIC_STAGING_DIRNAME}/${STAGING_ARTWORK_DIRNAME}/`,
    )
  ) {
    await fs.rm(dirname(fullPath), { recursive: true, force: true });
  }
  return stored;
}

async function collectStagingArtwork(
  mountPath: MountPath,
  index: StagingIndex,
): Promise<void> {
  const artworkDir = mountPath.joinOnMount(
    `${MUSIC_STAGING_DIRNAME}/${STAGING_ARTWORK_DIRNAME}`,
  );
  if (!artworkDir) {
    return;
  }
  const referenced = new Set<string>();
  for (const entry of Object.values(index.entries)) {
    if (entry.folderArtworkPath) {
      referenced.add(entry.folderArtworkPath);
    }
  }
  for (const artworkPath of Object.values(index.albumArtwork)) {
    if (artworkPath) {
      referenced.add(artworkPath);
    }
  }
  let names: string[];
  try {
    names = await fs.readdir(artworkDir);
  } catch {
    return;
  }
  const now = Date.now();
  for (const name of names) {
    const clientPath = `/${MUSIC_STAGING_DIRNAME}/${STAGING_ARTWORK_DIRNAME}/${name}`;
    if (referenced.has(clientPath)) {
      continue;
    }
    const fullPath = mountPath.joinWithinMount(artworkDir, name);
    if (!fullPath) {
      continue;
    }
    try {
      const stats = await fs.stat(fullPath);
      if (now - stats.mtimeMs > STAGING_ARTWORK_GRACE_MS) {
        await fs.rm(fullPath, { recursive: true, force: true });
      }
    } catch {
      // Already gone.
    }
  }
}

function resolveStagedArtwork(
  index: StagingIndex,
  track: T.TrackMetadata,
): string | null {
  const key = getAlbumArtworkKey(track);
  if (key !== null && key in index.albumArtwork) {
    return index.albumArtwork[key];
  }
  return index.entries[track.path]?.folderArtworkPath ?? null;
}

async function withStagedArtwork(
  mountPath: MountPath,
  index: StagingIndex,
  tracks: T.TrackMetadata[],
): Promise<T.TrackMetadata[]> {
  const artworkByPath = new Map<string, Promise<T.FolderArtworkFile | null>>();
  return Promise.all(
    tracks.map(async (track) => {
      const artworkPath = resolveStagedArtwork(index, track);
      if (artworkPath === null) {
        return { ...track, ...folderArtworkFields(null) };
      }
      if (!artworkByPath.has(artworkPath)) {
        artworkByPath.set(
          artworkPath,
          statFolderArtwork(mountPath, artworkPath),
        );
      }
      const artwork = await artworkByPath.get(artworkPath)!;
      return { ...track, ...folderArtworkFields(artwork) };
    }),
  );
}

export async function listStagingPoolTracks(
  mountPath: MountPath,
): Promise<T.TrackMetadata[]> {
  const stagingRoot = mountPath.joinOnMount(MUSIC_STAGING_DIRNAME);
  if (!stagingRoot || !(await fs.stat(stagingRoot).catch(() => null))) {
    return [];
  }
  const pool = await scanStagingPool(mountPath);
  const index = await readStagingIndex(mountPath);
  const results = await scanTrackFiles(
    mountPath,
    pool.map((entry) => entry.path),
  );
  const tracks = results.flatMap((result) =>
    result.track ? [result.track] : [],
  );

  const canonicalPaths = new Map<string, string | null>();
  for (const entry of Object.values(index.entries)) {
    const artworkPath = entry.folderArtworkPath;
    if (artworkPath && !canonicalPaths.has(artworkPath)) {
      canonicalPaths.set(
        artworkPath,
        await canonicalizeStagingArtwork(mountPath, artworkPath),
      );
    }
    if (artworkPath) {
      entry.folderArtworkPath = canonicalPaths.get(artworkPath) ?? null;
    }
  }

  const presentKeys = new Set(tracks.map((track) => getAlbumArtworkKey(track)));
  for (const key of Object.keys(index.albumArtwork)) {
    if (!presentKeys.has(key)) {
      delete index.albumArtwork[key];
    }
  }

  await writeStagingIndex(mountPath, index);
  await collectStagingArtwork(mountPath, index);
  return withStagedArtwork(mountPath, index, tracks);
}

export async function addStagedTracks(
  mountPath: MountPath,
  paths: string[],
  folderArtworkPathByPath: Record<string, string>,
): Promise<T.TrackMetadata[]> {
  const index = await readStagingIndex(mountPath);
  const canonicalPaths = new Map<string, string | null>();
  for (const [path, artworkPath] of Object.entries(folderArtworkPathByPath)) {
    const entry = index.entries[path];
    if (!entry) {
      continue;
    }
    if (!canonicalPaths.has(artworkPath)) {
      canonicalPaths.set(
        artworkPath,
        await canonicalizeStagingArtwork(mountPath, artworkPath),
      );
    }
    entry.folderArtworkPath = canonicalPaths.get(artworkPath) ?? null;
  }

  const results = await scanTrackFiles(mountPath, paths);
  const tracks = results.flatMap((result) =>
    result.track ? [result.track] : [],
  );

  const keysByArtwork = new Map<string, Set<string | null>>();
  for (const track of tracks) {
    const artworkPath = index.entries[track.path]?.folderArtworkPath;
    if (artworkPath) {
      const keys = keysByArtwork.get(artworkPath) ?? new Set();
      keys.add(getAlbumArtworkKey(track));
      keysByArtwork.set(artworkPath, keys);
    }
  }
  for (const [artworkPath, keys] of keysByArtwork) {
    const [key] = keys;
    if (keys.size === 1 && key !== null && !(key in index.albumArtwork)) {
      index.albumArtwork[key] = artworkPath;
    }
  }

  await writeStagingIndex(mountPath, index);
  return withStagedArtwork(mountPath, index, tracks);
}

/**
 * Sets (or with null, clears) the artwork for a staged track's album. A track
 * with no album tag has no album to key on, so only that track is affected.
 */
export async function setStagedTrackArtwork(
  mountPath: MountPath,
  trackClientPath: string,
  artwork: { data: Buffer; mimeType: 'image/jpeg' | 'image/png' } | null,
): Promise<string | null> {
  const [{ track }] = await scanTrackFiles(mountPath, [trackClientPath]);
  if (!track) {
    throw new ClientError('Staged track not found.');
  }
  const index = await readStagingIndex(mountPath);
  const artworkPath = artwork
    ? await storeStagingArtwork(mountPath, artwork.data, artwork.mimeType)
    : null;
  const key = getAlbumArtworkKey(track);
  if (key !== null) {
    index.albumArtwork[key] = artworkPath;
  } else if (index.entries[trackClientPath]) {
    index.entries[trackClientPath].folderArtworkPath = artworkPath;
  }
  await writeStagingIndex(mountPath, index);
  return artworkPath;
}

/**
 * Parses a TRCK-style frame value ("4", "4/16") into its leading track number.
 */
function parseLeadingInt(value: string | undefined): number | null {
  if (value === undefined) {
    return null;
  }
  const n = parseInt(value, 10);
  return Number.isNaN(n) ? null : n;
}

function getNativePrivateTextTags(
  native: Record<string, Array<{ id: string; value: unknown }>>,
) {
  return Object.values(native).flatMap((frames) =>
    frames.flatMap((frame) => {
      if (frame.id.startsWith('TXXX:') && typeof frame.value === 'string') {
        return [
          {
            description: frame.id.slice('TXXX:'.length),
            value: frame.value,
          },
        ];
      }
      if (frame.id !== 'TXXX') {
        return [];
      }
      const tag = nativePrivateTextTagValue(frame.value);
      return tag ? [tag] : [];
    }),
  );
}

/**
 * True if every character is an ASCII digit and the string is non-empty.
 */
function isDigitsOnly(value: string): boolean {
  if (value.length === 0) {
    return false;
  }
  for (const char of value) {
    if (char < '0' || char > '9') {
      return false;
    }
  }
  return true;
}

/**
 * TRCK/TPOS values are a plain integer, or "N/total" (e.g. "4/16").
 */
function isValidSplitNumericValue(value: string): boolean {
  const parts = value.split('/');
  return parts.length <= 2 && parts.every(isDigitsOnly);
}

/**
 * Frames whose ID3 spec defines a numeric-string format, and the validator
 * for the shape that's valid for each.
 */
const NUMERIC_FRAME_VALIDATORS: Record<string, (value: string) => boolean> = {
  TRCK: isValidSplitNumericValue,
  TPOS: isValidSplitNumericValue,
  TYER: isDigitsOnly,
  TBPM: isDigitsOnly,
};

function isNumericGenreReference(value: string): boolean {
  return /^\s*\d+\s*$/.test(value) || /^\s*\(\d+\)/.test(value);
}

export function validateTagChanges(
  changes: T.WriteTrackTagsRequest['changes'],
): void {
  for (const change of changes) {
    if (typeof change !== 'object' || change === null) {
      throw new ClientError('Invalid tag change.');
    }
    const { frameId, value, description } = change;
    if (typeof frameId !== 'string' || !frameId) {
      throw new ClientError('Invalid frame ID.');
    }
    if (typeof value !== 'string') {
      throw new ClientError('Invalid tag value.');
    }
    const numericValidator = NUMERIC_FRAME_VALIDATORS[frameId];
    if (numericValidator && value !== '' && !numericValidator(value)) {
      throw new ClientError(`${frameId} must be numeric, got: "${value}"`);
    }
    if (frameId === 'TCON' && isNumericGenreReference(value)) {
      throw new ClientError(
        `The genre "${value}" can't be just a number, because players treat numbers as preset genres. Try a word, like "1980s".`,
      );
    }
    if (frameId === 'TXXX') {
      if (description !== PREFER_COMPOSER_GROUPING_TAG_DESCRIPTION) {
        throw new ClientError(`Unsupported TXXX description: ${description}`);
      }
    } else if (frameId !== 'COMM' && !ID3_TEXT_FRAME_IDS.has(frameId)) {
      throw new ClientError(`Unsupported frame ID: ${frameId}`);
    }
  }
}

/**
 * serializeTag JSON-stringifies a COMM frame's value into an object with
 * language, descriptor, and text fields. This function extracts just the
 * text. The frontend's detailFieldValues() duplicates this same parsing.
 * Keep the two in sync.
 */
function extractCommentText(rawValue: string): string {
  try {
    const parsed = JSON.parse(rawValue) as { text?: string };
    return parsed.text ?? '';
  } catch {
    return rawValue;
  }
}

/**
 * Computes fields to backfill into ID3v2.3 during a write. Each
 * APP_FRAME_IDS field missing from the ID3v2.3 block gets its value from
 * another embedded tag block, chosen by TAG_FORMAT_PRIORITY. Fields the
 * caller is already writing are skipped, since an explicit change always
 * wins.
 *
 * This function assumes the ID3v2.3 tag, when present, is the file's
 * leading tag. That holds for every tag this app writes and for the common
 * re-tagger case of prepending a fresh tag over an old one. writeId3Tags()
 * only edits the leading tag, so a non-leading legacy ID3v2.3 tag will not
 * migrate. This is an accepted, atypical edge case.
 */
async function computeId3v23Backfills(
  resolvedPath: string,
  changes: T.TrackTagUpdate[],
): Promise<T.TrackTagUpdate[]> {
  const requestedFrameIds = new Set(changes.map((change) => change.frameId));
  let blocks: T.TrackTagsResponse['blocks'];
  try {
    const meta = await parseFile(resolvedPath);
    blocks = serializeTagBlocks(meta.native ?? {});
  } catch {
    // This function can't read the file's tag blocks for gap-fill. The
    // write below will still be attempted and will surface any real error
    // on its own.
    return [];
  }

  const v23Tags = blocks.find((block) => block.format === 'ID3v2.3');
  const v23FrameIds = new Set(v23Tags?.tags.map((tag) => tag.id) ?? []);

  const gapFill: T.TrackTagUpdate[] = [];
  for (const frameId of APP_FRAME_IDS) {
    if (v23FrameIds.has(frameId) || requestedFrameIds.has(frameId)) {
      continue;
    }
    const rawValue = resolveTagValue(blocks, frameId);
    if (rawValue === undefined) {
      continue;
    }
    gapFill.push({
      frameId,
      value: frameId === 'COMM' ? extractCommentText(rawValue) : rawValue,
    });
  }
  return gapFill;
}

/**
 * Maps the file's just-written ID3v2.3 fields into what ID3v1 can hold.
 */
function extractId3v1Fields(
  blocks: T.TrackTagsResponse['blocks'],
): Id3v1TagFields {
  const v23 = blocks.find((block) => block.format === 'ID3v2.3');
  const get = (frameId: string): string | undefined =>
    v23?.tags.find((tag) => tag.id === frameId && tag.binary === undefined)
      ?.value;
  return {
    title: get('TIT2') ?? null,
    artist: get('TPE1') ?? null,
    album: get('TALB') ?? null,
    year: get('TYER') ?? null,
    genre: get('TCON') ?? null,
    track: parseLeadingInt(get('TRCK')),
  };
}

/**
 * Regenerates the trailing ID3v1 tag from the current ID3v2.3 fields, replacing or
 * appending it. This is a best-effort, a failure here shouldn't fail a write whose
 * ID3v2 portion already succeeded.
 */
async function backfillId3v1Tag(resolvedPath: string): Promise<void> {
  try {
    const meta = await parseFile(resolvedPath);
    const blocks = serializeTagBlocks(meta.native ?? {});
    const block = buildId3v1TagBuffer(extractId3v1Fields(blocks));

    const stats = await fs.stat(resolvedPath);
    const handle = await fs.open(resolvedPath, 'r+');
    try {
      let offset = stats.size;
      if (stats.size >= ID3V1_TAG_SIZE) {
        const marker = Buffer.alloc(3);
        await handle.read(marker, 0, 3, stats.size - ID3V1_TAG_SIZE);
        if (marker.toString('latin1') === 'TAG') {
          offset = stats.size - ID3V1_TAG_SIZE;
        }
      }
      await handle.write(block, 0, block.length, offset);
    } finally {
      await handle.close();
    }
  } catch {
    // Unable to read the file's tags or write the trailing block — leave
    // the file as-is.
  }
}

export type WriteTrackTagsForPathResult =
  | {
      type: 'success';
      clientPath: string;
      resolvedPath: string;
      id3v23Backfills: T.TrackTagUpdate[];
    }
  | { type: 'error'; message: string; code: T.TrackWriteErrorCode };

export async function writeTrackTagsForPath(
  mountPath: MountPath,
  clientPath: string,
  changes: T.TrackTagUpdate[],
): Promise<WriteTrackTagsForPathResult> {
  try {
    const resolvedPath = mountPath.resolve(clientPath);
    if (!resolvedPath) {
      return { type: 'error', message: 'Invalid path.', code: 'invalid-path' };
    }
    const extension = extname(resolvedPath).toLowerCase();
    const { writableFrameIds } = getTrackCapabilities(resolvedPath);
    if (writableFrameIds.length === 0) {
      return {
        type: 'error',
        message: 'Only MP3, M4A, and FLAC files are supported for tag writing.',
        code: 'unsupported-format',
      };
    }
    const unsupported = changes.find(
      ({ frameId }) => !writableFrameIds.includes(frameId),
    );
    if (unsupported) {
      return {
        type: 'error',
        message: `${unsupported.frameId} cannot be written to ${extension} files.`,
        code: 'unsupported-frame',
      };
    }
    try {
      await fs.stat(resolvedPath);
    } catch (err: any) {
      if (err?.code === 'ENOENT') {
        return { type: 'error', message: 'File not found.', code: 'not-found' };
      }
      return {
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to read file.',
        code: 'write-failed',
      };
    }

    if (extension === '.m4a' || extension === '.flac') {
      try {
        if (extension === '.flac') {
          await writeFlacTags(resolvedPath, changes);
        } else {
          await writeM4aTags(resolvedPath, changes);
        }
      } catch (error) {
        if (
          error instanceof M4aUnsupportedError ||
          error instanceof FlacUnsupportedError
        ) {
          return {
            type: 'error',
            message: error.message,
            code: 'unsupported-format',
          };
        }
        throw error;
      }
      return { type: 'success', clientPath, resolvedPath, id3v23Backfills: [] };
    }

    const id3v23Backfills = await computeId3v23Backfills(resolvedPath, changes);
    const allChanges = [...id3v23Backfills, ...changes];
    validateTagChanges(allChanges);
    try {
      await writeId3Tags(resolvedPath, allChanges);
    } catch (error) {
      if (error instanceof Id3UnsupportedError) {
        return {
          type: 'error',
          message: error.message,
          code: 'unsupported-format',
        };
      }
      throw error;
    }
    await backfillId3v1Tag(resolvedPath);
    return {
      type: 'success',
      clientPath,
      resolvedPath,
      id3v23Backfills,
    };
  } catch (error) {
    return {
      type: 'error',
      message: error instanceof Error ? error.message : 'Unable to write tags.',
      code: 'write-failed',
    };
  }
}

/**
 * Keeps the durable music index aligned with a successful tag write, so the
 * next library load does not show stale metadata or force an incremental rescan.
 */
export async function updateIndexAfterTrackTagWrites(
  mountPath: MountPath,
  updatedTracks: Extract<WriteTrackTagsForPathResult, { type: 'success' }>[],
  changes: T.WriteTrackTagsRequest['changes'],
): Promise<T.WriteTrackTagsResponse['index']> {
  if (updatedTracks.length === 0) {
    return { status: 'skipped', message: 'No tracks were updated.' };
  }
  const pathToUpdatedTrack = new Map(
    updatedTracks.map((track) => [track.clientPath, track]),
  );
  const statErrors: Array<{ path: string; message: string }> = [];
  const statErrorPaths = () => statErrors.map((error) => error.path).join(', ');

  const result = await updateMusicIndex(
    mountPath,
    'writing track tags',
    async (index) => {
      let didUpdateIndex = false;
      const tracks = await Promise.all(
        index.tracks.map(async (track) => {
          const updated = pathToUpdatedTrack.get(track.path);
          if (!updated) {
            return track;
          }
          let stats: Awaited<ReturnType<typeof fs.stat>>;
          try {
            stats = await fs.stat(updated.resolvedPath);
          } catch (error) {
            statErrors.push({
              path: updated.clientPath,
              message:
                error instanceof Error
                  ? error.message
                  : 'Failed to stat updated track.',
            });
            return track;
          }
          didUpdateIndex = true;
          const updatedTrack = { ...track };
          updatedTrack.size = stats.size;
          updatedTrack.mtime = stats.mtime.toISOString();

          for (const { frameId, value, description } of [
            ...updated.id3v23Backfills,
            ...changes,
          ]) {
            switch (frameId) {
              case 'TIT2':
                updatedTrack.title = value || null;
                break;
              case 'TPE1':
                updatedTrack.artist = value || null;
                break;
              case 'TPE2':
                updatedTrack.albumArtist = value || null;
                break;
              case 'TALB':
                updatedTrack.album = value || null;
                break;
              case 'TCON':
                updatedTrack.genre = value || null;
                break;
              case 'TCOM':
                updatedTrack.composer = value || null;
                break;
              case 'TXXX':
                if (description === PREFER_COMPOSER_GROUPING_TAG_DESCRIPTION) {
                  updatedTrack.preferComposerGrouping =
                    parseBooleanTagValue(value);
                }
                break;
              case 'TRCK': {
                const num = parseInt(value.split('/')[0], 10);
                updatedTrack.track = isNaN(num) ? null : num;
                break;
              }
              case 'TPOS': {
                const num = parseInt(value.split('/')[0], 10);
                updatedTrack.disc = isNaN(num) ? null : num;
                break;
              }
              default:
                break;
            }
          }
          return updatedTrack;
        }),
      );
      if (!didUpdateIndex) {
        return {
          skip: 'No updated tracks were present in the music index.',
        };
      }
      return { tracks: tracks.sort(compareTracksDefault) };
    },
  );

  if (statErrors.length > 0) {
    if (result.status === 'updated') {
      return {
        status: 'error',
        message: `Some updated tracks could not be patched in the index: ${statErrorPaths()}`,
      };
    }
    if (result.status === 'skipped') {
      return {
        status: 'error',
        message: `Failed to stat updated tracks: ${statErrorPaths()}`,
      };
    }
  }
  return result;
}

/**
 * Best-effort patch of the durable music index after a folder artwork image is
 * written, so the change survives without a rescan. Points every track in the
 * artwork's directory at the new file, and marks any freshly embedded tracks as
 * having embedded artwork.
 */
export async function updateIndexAfterFolderArtworkWrite(
  mountPath: MountPath,
  folderArtworkClientPath: string,
  embeddedTrackClientPaths: string[] = [],
): Promise<IndexUpdateResult> {
  const folderArtwork = await statFolderArtwork(
    mountPath,
    folderArtworkClientPath,
  );
  if (!folderArtwork) {
    return { status: 'skipped', message: 'Folder artwork file is missing.' };
  }
  return updateMusicIndex(mountPath, 'writing folder artwork', (index) => {
    const folderDir = dirname(folderArtworkClientPath);
    const embedded = new Set(embeddedTrackClientPaths);
    let changed = false;
    const tracks = index.tracks.map((track) => {
      let next = track;
      if (
        dirname(track.path) === folderDir &&
        track.folderArtworkFingerprint !== folderArtwork.fingerprint
      ) {
        next = { ...next, ...folderArtworkFields(folderArtwork) };
        changed = true;
      }
      if (embedded.has(track.path) && !next.hasEmbeddedArtwork) {
        next = { ...next, hasEmbeddedArtwork: true };
        changed = true;
      }
      return next;
    });
    return changed
      ? { tracks }
      : { skip: 'Index already matched the artwork.' };
  });
}

export async function updateIndexAfterFolderArtworkRemoval(
  mountPath: MountPath,
  folderDirClientPath: string,
): Promise<IndexUpdateResult> {
  return updateMusicIndex(mountPath, 'removing folder artwork', (index) => {
    const folderDir = folderDirClientPath.startsWith('/')
      ? folderDirClientPath
      : '/' + folderDirClientPath;
    let changed = false;
    const tracks = index.tracks.map((track) => {
      if (
        dirname(track.path) === folderDir &&
        track.folderArtworkPath !== null
      ) {
        changed = true;
        return { ...track, ...folderArtworkFields(null) };
      }
      return track;
    });
    return changed
      ? { tracks }
      : { skip: 'Index had no folder artwork for this directory.' };
  });
}

export interface DeleteTrackSuccess {
  clientPath: string;
}

export interface DeleteTrackFailure {
  path: string;
  message: string;
}

async function directoryHasAudioFiles(dirFullPath: string): Promise<boolean> {
  let entries: Dirent[];
  try {
    entries = await fs.readdir(dirFullPath, { withFileTypes: true });
  } catch {
    return false;
  }
  return entries.some(
    (entry) =>
      entry.isFile() && AUDIO_EXTENSIONS.has(extname(entry.name).toLowerCase()),
  );
}

async function removeEmptyDirectoriesUpward(
  mountPath: MountPath,
  dirClientPath: string,
): Promise<void> {
  let currentClientPath = dirClientPath;
  for (;;) {
    const dirFullPath = mountPath.resolve(
      currentClientPath,
      /* expectedFolder */ true,
    );
    if (!dirFullPath || mountPath.isEqualToMountPath(dirFullPath)) {
      return;
    }
    let entries: string[];
    try {
      entries = await fs.readdir(dirFullPath);
    } catch {
      return;
    }
    if (entries.some((name) => !isIgnorableOsFile(name))) {
      return;
    }
    try {
      for (const name of entries) {
        const junkFilePath = mountPath.joinWithinMount(dirFullPath, name);
        if (junkFilePath) {
          await fs.rm(junkFilePath, { recursive: true, force: true });
        }
      }
      await fs.rmdir(dirFullPath);
    } catch {
      return;
    }
    const parentClientPath = dirname(currentClientPath);
    if (parentClientPath === currentClientPath) {
      return;
    }
    currentClientPath = parentClientPath;
  }
}

export async function cleanUpDirectoriesAfterTrackDeletion(
  mountPath: MountPath,
  deletedClientPaths: string[],
): Promise<void> {
  const dirClientPaths = new Set(
    deletedClientPaths.map((path) => dirname(path)),
  );
  for (const dirClientPath of dirClientPaths) {
    const dirFullPath = mountPath.resolve(
      dirClientPath,
      /* expectedFolder */ true,
    );
    if (!dirFullPath) {
      continue;
    }
    if (await directoryHasAudioFiles(dirFullPath)) {
      continue;
    }
    await removeOutdatedFolderArtwork(
      mountPath,
      dirFullPath,
      dirClientPath,
      '',
    );
    await removeEmptyDirectoriesUpward(mountPath, dirClientPath);
  }
}

export async function deleteTrackFile(
  mountPath: MountPath,
  clientPath: string,
): Promise<DeleteTrackSuccess | DeleteTrackFailure> {
  const resolvedPath = mountPath.resolve(clientPath);
  if (!resolvedPath || mountPath.isEqualToMountPath(resolvedPath)) {
    return { path: clientPath, message: 'Invalid path.' };
  }
  if (!AUDIO_EXTENSIONS.has(extname(resolvedPath).toLowerCase())) {
    return { path: clientPath, message: 'Only audio files can be deleted.' };
  }
  try {
    await fs.rm(resolvedPath);
    return { clientPath };
  } catch (error: any) {
    if (error?.code === 'ENOENT') {
      return { path: clientPath, message: 'File not found.' };
    }
    return {
      path: clientPath,
      message:
        error instanceof Error ? error.message : 'Unable to delete file.',
    };
  }
}

export async function updateIndexAfterTrackDeletion(
  mountPath: MountPath,
  deletedClientPaths: string[],
): Promise<IndexUpdateResult> {
  if (deletedClientPaths.length === 0) {
    return { status: 'skipped', message: 'No tracks were deleted.' };
  }
  return updateMusicIndex(mountPath, 'deleting tracks', (index) => {
    const deletedSet = new Set(deletedClientPaths);
    const tracks = index.tracks.filter((track) => !deletedSet.has(track.path));
    return tracks.length === index.tracks.length
      ? { skip: 'Index had no entries for the deleted tracks.' }
      : { tracks };
  });
}

export async function updateIndexAfterTracksAdded(
  mountPath: MountPath,
  addedTracks: T.TrackMetadata[],
): Promise<IndexUpdateResult> {
  if (addedTracks.length === 0) {
    return { status: 'skipped', message: 'No tracks were added.' };
  }
  return updateMusicIndex(mountPath, 'adding tracks', (index) => {
    const existingPaths = new Set(index.tracks.map((track) => track.path));
    const newTracks = addedTracks.filter(
      (track) => !existingPaths.has(track.path),
    );
    if (newTracks.length === 0) {
      return { skip: 'Index already had entries for the added tracks.' };
    }
    return {
      tracks: [...index.tracks, ...newTracks].sort(compareTracksDefault),
    };
  });
}

function isHiddenClientPath(clientPath: string): boolean {
  return clientPath.split('/').some((segment) => segment.startsWith('.'));
}

export function isUnderClientPath(clientPath: string, root: string): boolean {
  return clientPath === root || clientPath.startsWith(root + '/');
}

function isAudioClientPath(clientPath: string): boolean {
  return AUDIO_EXTENSIONS.has(extname(clientPath).toLowerCase());
}

function normalizeClientPath(
  mountPath: MountPath,
  clientPath: string,
): string | null {
  const resolvedPath = mountPath.resolve(clientPath);
  return resolvedPath ? mountPath.toClientPath(resolvedPath) : null;
}

async function reprobeFolderArtwork(
  mountPath: MountPath,
  tracks: T.TrackMetadata[],
  dirs: Set<string>,
): Promise<{ tracks: T.TrackMetadata[]; changed: boolean }> {
  const cache = new Map<string, T.FolderArtworkFile | null>();
  let changed = false;
  const next: T.TrackMetadata[] = [];
  for (const track of tracks) {
    const dir = dirname(track.path);
    const dirFullPath = dirs.has(dir) ? mountPath.resolve(dir) : null;
    if (!dirFullPath) {
      next.push(track);
      continue;
    }
    const folderArtwork = await probeFolderArtworkForDir(
      mountPath,
      dir,
      dirFullPath,
      cache,
    );
    const { folderArtworkPath, folderArtworkFingerprint } =
      folderArtworkFields(folderArtwork);
    if (
      folderArtworkPath === track.folderArtworkPath &&
      folderArtworkFingerprint === track.folderArtworkFingerprint
    ) {
      next.push(track);
    } else {
      changed = true;
      next.push({ ...track, ...folderArtworkFields(folderArtwork) });
    }
  }
  return { tracks: next, changed };
}

/**
 * Keeps the index aligned after a file or folder is deleted through the generic
 * file store, rather than through the music routes.
 */
export async function updateIndexAfterPathDeleted(
  mountPath: MountPath,
  deletedPath: string,
): Promise<IndexUpdateResult> {
  const target = normalizeClientPath(mountPath, deletedPath);
  if (!target || isHiddenClientPath(target)) {
    return { status: 'skipped', message: 'Path is not part of the index.' };
  }
  return updateMusicIndex(mountPath, 'deleting files', (index) => {
    let changed = false;
    const tracks: T.TrackMetadata[] = [];
    for (const track of index.tracks) {
      if (isUnderClientPath(track.path, target)) {
        changed = true;
      } else if (
        track.folderArtworkPath &&
        isUnderClientPath(track.folderArtworkPath, target)
      ) {
        changed = true;
        tracks.push({ ...track, ...folderArtworkFields(null) });
      } else {
        tracks.push(track);
      }
    }
    return changed
      ? { tracks }
      : { skip: 'Index had no entries for the deleted path.' };
  });
}

/**
 * Keeps the index aligned after a file or folder is moved or renamed through
 * the generic file store. Moves out of hidden folders such as the staging pool
 * are left to the caller, which already knows the metadata it is adding.
 */
export async function updateIndexAfterPathMoved(
  mountPath: MountPath,
  fromPath: string,
  toPath: string,
): Promise<IndexUpdateResult> {
  const from = normalizeClientPath(mountPath, fromPath);
  const to = normalizeClientPath(mountPath, toPath);
  if (!from || !to || isHiddenClientPath(from)) {
    return { status: 'skipped', message: 'Path is not part of the index.' };
  }
  return updateMusicIndex(mountPath, 'moving files', async (index) => {
    let changed = false;
    const dirsToProbe = new Set<string>();
    const toIsIndexable = !isHiddenClientPath(to);
    const tracks: T.TrackMetadata[] = [];
    let movedToDestination = false;

    for (const track of index.tracks) {
      if (isUnderClientPath(track.path, to)) {
        changed = true;
        continue;
      }
      if (!isUnderClientPath(track.path, from)) {
        tracks.push(track);
        continue;
      }
      changed = true;
      const newPath: string = to + track.path.slice(from.length);
      if (
        !toIsIndexable ||
        (track.path === from && !isAudioClientPath(newPath))
      ) {
        continue;
      }
      if (dirname(newPath) !== dirname(track.path)) {
        dirsToProbe.add(dirname(newPath));
      }
      movedToDestination ||= newPath === to;
      tracks.push({ ...track, path: newPath });
    }

    if (toIsIndexable && !movedToDestination && isAudioClientPath(to)) {
      const [scanned] = await scanTrackFiles(mountPath, [to]);
      const toFullPath = mountPath.resolve(to);
      if (scanned.track && toFullPath && (await fs.stat(toFullPath)).isFile()) {
        changed = true;
        tracks.push(scanned.track);
      }
    }

    for (const path of [from, to]) {
      if (isFolderArtworkFilename(basename(path))) {
        dirsToProbe.add(dirname(path));
      }
    }
    const reprobed = await reprobeFolderArtwork(mountPath, tracks, dirsToProbe);
    if (!changed && !reprobed.changed) {
      return { skip: 'Index had no entries for the moved path.' };
    }
    return { tracks: reprobed.tracks.sort(compareTracksDefault) };
  });
}

/**
 * Keeps the index aligned after a file is written through the generic file
 * store: new or replaced audio files are rescanned, and folder artwork images
 * refresh the artwork of the tracks next to them.
 */
export async function updateIndexAfterFileSaved(
  mountPath: MountPath,
  savedPath: string,
): Promise<IndexUpdateResult> {
  const target = normalizeClientPath(mountPath, savedPath);
  if (!target || isHiddenClientPath(target)) {
    return { status: 'skipped', message: 'Path is not part of the index.' };
  }
  const isAudio = isAudioClientPath(target);
  const isArtwork = isFolderArtworkFilename(basename(target));
  if (!isAudio && !isArtwork) {
    return { status: 'skipped', message: 'File is not part of the index.' };
  }
  return updateMusicIndex(mountPath, 'saving files', async (index) => {
    let tracks = index.tracks;
    if (isAudio) {
      const [scanned] = await scanTrackFiles(mountPath, [target]);
      if (!scanned.track) {
        return { skip: 'Saved file could not be scanned.' };
      }
      tracks = [
        ...tracks.filter((track) => track.path !== target),
        scanned.track,
      ].sort(compareTracksDefault);
    }
    const reprobed = await reprobeFolderArtwork(
      mountPath,
      tracks,
      new Set([dirname(target)]),
    );
    return { tracks: reprobed.tracks };
  });
}

function isBinary(value: unknown): value is Buffer | Uint8Array {
  return Buffer.isBuffer(value) || ArrayBuffer.isView(value);
}

function toBinaryBase64(value: Buffer | Uint8Array): string {
  return Buffer.isBuffer(value)
    ? value.toString('base64')
    : Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString(
        'base64',
      );
}

/**
 * Builds a human-readable label from the non-binary fields of a tag value
 * (e.g. APIC: "image/jpeg — Cover (front)").
 */
function describeBinaryObject(obj: Record<string, unknown>): string {
  const { data: _data, ...rest } = obj;
  const parts = Object.entries(rest)
    .filter(([, v]) => v !== '' && v !== null && v !== undefined)
    .map(([, v]) => String(v));
  return parts.length > 0 ? parts.join(' — ') : '[binary]';
}

function serializeTag(value: unknown): { value: string; binary?: string } {
  if (value === null || value === undefined) {
    return { value: '' };
  }
  if (typeof value === 'string') {
    return { value };
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return { value: String(value) };
  }
  if (isBinary(value)) {
    return { value: '[binary]', binary: toBinaryBase64(value) };
  }
  if (Array.isArray(value)) {
    return { value: value.map((v) => serializeTag(v).value).join(', ') };
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if ('data' in obj && isBinary(obj.data)) {
      return {
        value: describeBinaryObject(obj),
        binary: toBinaryBase64(obj.data),
      };
    }
    try {
      return { value: JSON.stringify(value) };
    } catch {
      return { value: '[object]' };
    }
  }
  return { value: String(value) };
}

type RawNativeTags = Record<string, Array<{ id: string; value: unknown }>>;

const PICTURE_FRAME_IDS = new Set(['APIC', 'covr']);

interface EmbeddedPicture {
  value: Record<string, unknown>;
  data: Uint8Array;
}

function asEmbeddedPicture(frame: {
  id: string;
  value: unknown;
}): EmbeddedPicture | null {
  const { value } = frame;
  if (
    !PICTURE_FRAME_IDS.has(frame.id) ||
    typeof value !== 'object' ||
    value === null ||
    !('data' in value) ||
    !isBinary(value.data)
  ) {
    return null;
  }
  return { value: value as Record<string, unknown>, data: value.data };
}

function listEmbeddedPictures(rawTags: RawNativeTags): EmbeddedPicture[] {
  return Object.values(rawTags)
    .flat()
    .flatMap((frame) => asEmbeddedPicture(frame) ?? []);
}

/**
 * Groups a file's native tags into text blocks for the tag editor and field
 * resolution. Embedded pictures are left out unless `fileFingerprint` is given,
 * in which case each appears as a reference to fetch separately.
 *
 * `fileFingerprint` must change whenever the audio file is modified, so a cached
 * image is never reused after its file has changed.
 */
export function serializeTagBlocks(
  rawTags: RawNativeTags,
  fileFingerprint?: string,
): T.TrackTagsResponse['blocks'] {
  let pictureIndex = 0;
  return Object.entries(rawTags).map(([format, frames]) => ({
    format,
    tags: frames.flatMap((frame): T.RawTagEntry[] => {
      const picture = asEmbeddedPicture(frame);
      if (picture) {
        if (fileFingerprint === undefined) {
          return [];
        }
        return [
          {
            id: frame.id,
            value: describeBinaryObject(picture.value),
            picture: {
              index: pictureIndex++,
              size: picture.data.byteLength,
              fingerprint: fileFingerprint,
            },
          },
        ];
      }
      const { value, binary } = serializeTag(frame.value);
      return [
        binary !== undefined
          ? { id: frame.id, value, binary }
          : { id: frame.id, value },
      ];
    }),
  }));
}

/**
 * Finds the embedded picture that `picture.index` refers to in the output of
 * `serializeTagBlocks`.
 */
export function findEmbeddedPicture(
  rawTags: RawNativeTags,
  pictureIndex: number,
): { contentType: string; data: Buffer } | null {
  const picture = listEmbeddedPictures(rawTags).at(pictureIndex);
  if (!picture) {
    return null;
  }
  const data = Buffer.from(
    picture.data.buffer,
    picture.data.byteOffset,
    picture.data.byteLength,
  );
  const declared = picture.value.format;
  const contentType =
    typeof declared === 'string' && declared.startsWith('image/')
      ? declared
      : (sniffImageMimeType(data) ?? 'image/jpeg');
  return { contentType, data };
}

async function findAudioFiles(
  mountPath: MountPath,
): Promise<Array<{ clientPath: string; fullPath: string }>> {
  const results: Array<{ clientPath: string; fullPath: string }> = [];
  const nextDirs: Array<Promise<Dirent[]>> = [mountPath.mountReaddir()];

  let nextDir: Promise<Dirent[]> | undefined;
  while ((nextDir = nextDirs.pop())) {
    for (const entry of await nextDir) {
      // Skip hidden files and directories (including .music-index.json itself).
      if (entry.name.startsWith('.')) {
        continue;
      }

      const fullPath = mountPath.joinWithinMount(entry.parentPath, entry.name);
      if (!fullPath) {
        continue;
      }

      if (entry.isDirectory()) {
        nextDirs.push(mountPath.readdir(fullPath));
      } else if (entry.isFile()) {
        if (AUDIO_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
          const clientPath = mountPath.toClientPath(fullPath);
          if (clientPath !== null) {
            results.push({ clientPath, fullPath });
          }
        }
      }
    }
  }

  return results;
}

export function sniffImageMimeType(data: Buffer) {
  if (
    data.length >= 3 &&
    data[0] === 0xff &&
    data[1] === 0xd8 &&
    data[2] === 0xff
  ) {
    return 'image/jpeg' as const;
  }
  if (
    data.length >= 8 &&
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47 &&
    data[4] === 0x0d &&
    data[5] === 0x0a &&
    data[6] === 0x1a &&
    data[7] === 0x0a
  ) {
    return 'image/png' as const;
  }
  return null;
}

export interface EmbedArtworkSuccess {
  clientPath: string;
  resolvedPath: string;
  mimeType: 'image/jpeg' | 'image/png';
}

export interface EmbedArtworkFailure {
  path: string;
  message: string;
}

export interface RemoveEmbeddedArtworkSuccess {
  clientPath: string;
  resolvedPath: string;
  /** Count of pictures stripped, APIC frames in MP3, covr images in M4A, or PICTURE blocks in FLAC. */
  removed: number;
}

export async function embedArtworkIntoTrack(
  mountPath: MountPath,
  clientPath: string,
  imageBuffer: Buffer,
): Promise<EmbedArtworkSuccess | EmbedArtworkFailure> {
  const pathForError = clientPath;
  let errorPath = pathForError;
  try {
    const resolvedPath = mountPath.resolve(clientPath);
    if (!resolvedPath) {
      return { path: clientPath, message: 'Invalid path.' };
    }
    const normalizedClientPath = mountPath.toClientPath(resolvedPath);
    if (normalizedClientPath === null) {
      return { path: clientPath, message: 'Invalid path.' };
    }
    errorPath = normalizedClientPath;

    const capabilities = getTrackCapabilities(resolvedPath);
    if (!capabilities.embedsArtwork) {
      return {
        path: normalizedClientPath,
        message:
          'Only MP3, M4A, and FLAC files are supported for artwork embedding.',
      };
    }

    if (!Buffer.isBuffer(imageBuffer) || imageBuffer.length === 0) {
      return {
        path: normalizedClientPath,
        message: 'Artwork image data is empty.',
      };
    }
    const mimeType = sniffImageMimeType(imageBuffer);
    if (!mimeType) {
      return {
        path: normalizedClientPath,
        message: 'Artwork must be a JPEG or PNG image.',
      };
    }

    try {
      await fs.stat(resolvedPath);
    } catch (err: any) {
      if (err?.code === 'ENOENT') {
        return { path: normalizedClientPath, message: 'File not found.' };
      }
      return {
        path: normalizedClientPath,
        message: err instanceof Error ? err.message : 'Unable to read file.',
      };
    }

    const embedExtension = extname(resolvedPath).toLowerCase();
    if (embedExtension === '.m4a') {
      await writeM4aArtwork(resolvedPath, { mimeType, data: imageBuffer });
      return { clientPath: normalizedClientPath, resolvedPath, mimeType };
    }
    if (embedExtension === '.flac') {
      await writeFlacArtwork(resolvedPath, { mimeType, data: imageBuffer });
      return { clientPath: normalizedClientPath, resolvedPath, mimeType };
    }

    await writeId3Artwork(resolvedPath, { mimeType, data: imageBuffer });
    return { clientPath: normalizedClientPath, resolvedPath, mimeType };
  } catch (error) {
    return {
      path: errorPath,
      message:
        error instanceof Error ? error.message : 'Unable to embed artwork.',
    };
  }
}

/**
 * Strips every APIC frame from an MP3's leading ID3 tag.
 */
export async function removeEmbeddedArtworkFromTrack(
  mountPath: MountPath,
  clientPath: string,
): Promise<RemoveEmbeddedArtworkSuccess | EmbedArtworkFailure> {
  let errorPath = clientPath;
  try {
    const resolvedPath = mountPath.resolve(clientPath);
    if (!resolvedPath) {
      return { path: clientPath, message: 'Invalid path.' };
    }
    const normalizedClientPath = mountPath.toClientPath(resolvedPath);
    if (normalizedClientPath === null) {
      return { path: clientPath, message: 'Invalid path.' };
    }
    errorPath = normalizedClientPath;

    const extension = extname(resolvedPath).toLowerCase();
    if (extension !== '.mp3' && extension !== '.m4a' && extension !== '.flac') {
      return {
        path: normalizedClientPath,
        message:
          'Only MP3, M4A, and FLAC files are supported for artwork removal.',
      };
    }

    try {
      await fs.stat(resolvedPath);
    } catch (err: any) {
      if (err?.code === 'ENOENT') {
        return { path: normalizedClientPath, message: 'File not found.' };
      }
      return {
        path: normalizedClientPath,
        message: err instanceof Error ? err.message : 'Unable to read file.',
      };
    }

    if (extension === '.m4a') {
      const removed = await removeM4aArtwork(resolvedPath);
      return { clientPath: normalizedClientPath, resolvedPath, removed };
    }
    if (extension === '.flac') {
      const removed = await removeFlacArtwork(resolvedPath);
      return { clientPath: normalizedClientPath, resolvedPath, removed };
    }

    const removed = await removeId3Artwork(resolvedPath);
    return { clientPath: normalizedClientPath, resolvedPath, removed };
  } catch (error) {
    return {
      path: errorPath,
      message:
        error instanceof Error ? error.message : 'Unable to remove artwork.',
    };
  }
}

export async function updateMusicIndexAfterEmbeddedArtworkRemoval(
  mountPath: MountPath,
  track: { clientPath: string; resolvedPath: string },
): Promise<IndexUpdateResult> {
  return updateMusicIndex(
    mountPath,
    'removing embedded artwork',
    async (index) => {
      let stats: Awaited<ReturnType<typeof fs.stat>> | null = null;
      try {
        stats = await fs.stat(track.resolvedPath);
      } catch {
        // Fall through: the flag is still worth clearing even without fresh stats.
      }

      let changed = false;
      const tracks = index.tracks.map((entry) => {
        if (entry.path !== track.clientPath) {
          return entry;
        }
        let next = entry;
        if (next.hasEmbeddedArtwork) {
          next = { ...next, hasEmbeddedArtwork: false };
          changed = true;
        }
        if (stats) {
          const mtime = stats.mtime.toISOString();
          if (next.size !== stats.size || next.mtime !== mtime) {
            next = { ...next, size: stats.size, mtime };
            changed = true;
          }
        }
        return next;
      });
      return changed ? { tracks } : { skip: 'Index already matched the file.' };
    },
  );
}
