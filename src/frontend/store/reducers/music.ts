import * as T from 'frontend/@types';
import { combineReducers } from 'redux';
import { persistedState } from 'frontend/logic/persisted-state';

export type MusicPlaybackStatus =
  'idle' | 'loading' | 'playing' | 'paused' | 'error';

export type FolderArtworkSaveStatus = 'idle' | 'saving' | 'saved' | 'error';

export interface MusicPlaybackQueue {
  tracks: T.TrackMetadata[];
  panelSelections: Partial<Record<T.MusicPanelType, string[]>>;
  shuffledPaths: string[];
}

/**
 * The panel ordering is not yet wired into the UI to be configurable.
 */
function panelOrder(
  state: T.MusicPanelType[] = ['genre', 'artist', 'album'],
): T.MusicPanelType[] {
  return state;
}

function folderArtworkSaveStatus(
  state: FolderArtworkSaveStatus = 'idle',
  action: T.Action,
): FolderArtworkSaveStatus {
  switch (action.type) {
    case 'music-folder-artwork-save-start':
      return 'saving';
    case 'music-folder-artwork-save-success':
      return 'saved';
    case 'music-folder-artwork-save-error':
      return 'error';
    case 'set-music-selected-tracks':
    case 'view-music':
      return 'idle';
    default:
      return state;
  }
}

function folderArtworkEmbedStatus(
  state: FolderArtworkSaveStatus = 'idle',
  action: T.Action,
): FolderArtworkSaveStatus {
  switch (action.type) {
    case 'music-folder-artwork-embed-start':
      return 'saving';
    case 'music-folder-artwork-embed-success':
      return 'saved';
    case 'music-folder-artwork-embed-error':
      return 'error';
    case 'set-music-selected-tracks':
    case 'view-music':
      return 'idle';
    default:
      return state;
  }
}

function embeddedArtworkRemoveStatus(
  state: FolderArtworkSaveStatus = 'idle',
  action: T.Action,
): FolderArtworkSaveStatus {
  switch (action.type) {
    case 'music-embedded-artwork-remove-start':
      return 'saving';
    case 'music-embedded-artwork-remove-success':
      return 'saved';
    case 'music-embedded-artwork-remove-error':
      return 'error';
    case 'set-music-selected-tracks':
    case 'view-music':
      return 'idle';
    default:
      return state;
  }
}

function folderArtworkRemoveStatus(
  state: FolderArtworkSaveStatus = 'idle',
  action: T.Action,
): FolderArtworkSaveStatus {
  switch (action.type) {
    case 'music-folder-artwork-remove-start':
      return 'saving';
    case 'music-folder-artwork-remove-success':
      return 'saved';
    case 'music-folder-artwork-remove-error':
      return 'error';
    case 'set-music-selected-tracks':
    case 'view-music':
      return 'idle';
    default:
      return state;
  }
}

function playingTrackPath(
  state: string | null = null,
  action: T.Action,
): string | null {
  switch (action.type) {
    case 'music-playback-load':
    case 'music-playback-start':
      return action.path;
    case 'music-playback-stop':
      return null;
    default:
      return state;
  }
}

/**
 * Monotonically increases on every load action so the audio hook can re-run
 * its src-loading effect even when the same track path is requested again
 * (double-clicking the currently playing track to restart it).
 */
function playbackLoadId(state = 0, action: T.Action): number {
  switch (action.type) {
    case 'music-playback-load':
    case 'music-playback-start':
      return state + 1;
    default:
      return state;
  }
}

function playbackStatus(
  state: MusicPlaybackStatus = 'idle',
  action: T.Action,
): MusicPlaybackStatus {
  switch (action.type) {
    case 'music-playback-load':
    case 'music-playback-start':
      return 'loading';
    case 'music-playback-ready':
    case 'music-playback-play':
      return 'playing';
    case 'music-playback-pause':
      return 'paused';
    case 'music-playback-error':
      return 'error';
    case 'music-playback-stop':
      return 'idle';
    default:
      return state;
  }
}

/**
 * The panels are the top filter section for the music view. This structure controls
 * what is currently selected inside of that panel.
 */
function panelSelections(
  state: Partial<Record<T.MusicPanelType, string[]>> = {},
  action: T.Action,
): Partial<Record<T.MusicPanelType, string[]>> {
  switch (action.type) {
    case 'set-music-panel-selection': {
      const next = { ...state, [action.panel]: action.values };
      if (!action.values || action.values.length === 0) {
        delete next[action.panel];
      }
      return next;
    }
    case 'set-music-tracks':
      return action.panelSelections;
    case 'view-music':
      return {};
    default:
      return state;
  }
}

function tracks(
  state: T.TrackMetadata[] = [],
  action: T.Action,
): T.TrackMetadata[] {
  switch (action.type) {
    case 'set-music-tracks':
      return action.tracks;
    case 'move-file-done':
    case 'delete-file-done':
    case 'save-file-done':
      return [];
    default:
      return state;
  }
}

function selectedTrackPaths(state: string[] = [], action: T.Action): string[] {
  switch (action.type) {
    case 'music-playback-load':
    case 'music-playback-start':
      return action.selectedTrackPath ? [action.selectedTrackPath] : state;
    case 'set-music-selected-tracks':
      return action.paths;
    case 'set-music-staging-view':
      return action.view === null ? [] : state;
    case 'view-music':
      return [];
    default:
      return state;
  }
}

function editTrackPath(
  state: string | null = null,
  action: T.Action,
): string | null {
  switch (action.type) {
    case 'set-music-edit-track-path':
      return action.path;
    case 'view-music':
      return null;
    default:
      return state;
  }
}

function batchEditTrackPaths(
  state: string[] | null = null,
  action: T.Action,
): string[] | null {
  switch (action.type) {
    case 'set-music-batch-edit-track-paths':
      return action.paths;
    case 'view-music':
      return null;
    default:
      return state;
  }
}

export const TRACK_TAGS_CACHE_LIMIT = 5000;

type TrackTagsCache = ReadonlyMap<string, T.CachedTrackTags>;

/**
 * An LRU keyed by track path. Map iteration order is insertion order, so the
 * first key is always the least recently used.
 */
function trackTagsCache(
  state: TrackTagsCache = new Map(),
  action: T.Action,
): TrackTagsCache {
  switch (action.type) {
    case 'add-music-track-tags-cache': {
      const next = new Map(state);
      for (const [path, entry] of Object.entries(action.entries)) {
        const existing = next.get(path);
        next.delete(path);
        next.set(path, existing?.full && !entry.full ? existing : entry);
      }
      for (const path of next.keys()) {
        if (next.size <= TRACK_TAGS_CACHE_LIMIT) {
          break;
        }
        next.delete(path);
      }
      return next;
    }
    case 'touch-music-track-tags-cache': {
      const next = new Map(state);
      for (const path of action.paths) {
        const entry = next.get(path);
        if (entry) {
          next.delete(path);
          next.set(path, entry);
        }
      }
      return next;
    }
    case 'invalidate-music-track-tags-cache': {
      const next = new Map(state);
      for (const path of action.paths) {
        next.delete(path);
      }
      return next;
    }
    case 'set-music-batch-edit-track-paths':
      return action.paths === null ? new Map() : state;
    case 'view-music':
      return new Map();
    default:
      return state;
  }
}

function stagingPool(
  state: T.TrackMetadata[] = [],
  action: T.Action,
): T.TrackMetadata[] {
  switch (action.type) {
    case 'set-music-staging-pool':
      return action.tracks;
    case 'view-music':
      return [];
    default:
      return state;
  }
}

function stagingView(
  state: T.MusicStagingView | null = null,
  action: T.Action,
): T.MusicStagingView | null {
  switch (action.type) {
    case 'set-music-staging-view':
      return action.view;
    case 'view-music':
      return null;
    default:
      return state;
  }
}

function editTab(
  state: T.MusicEditTab = 'details',
  action: T.Action,
): T.MusicEditTab {
  switch (action.type) {
    case 'set-music-edit-tab':
      return action.tab;
    case 'set-music-edit-track-path':
      return 'details';
    case 'view-music':
      return 'details';
    default:
      return state;
  }
}

function needsRescan(state = false, action: T.Action): boolean {
  switch (action.type) {
    case 'set-music-tracks':
      return action.needsRescan;
    default:
      return state;
  }
}

function servedIndexVersion(
  state: number | null = null,
  action: T.Action,
): number | null {
  switch (action.type) {
    case 'set-music-tracks':
      return action.servedVersion;
    default:
      return state;
  }
}

function serverMaxIndexVersion(
  state: number | null = null,
  action: T.Action,
): number | null {
  switch (action.type) {
    case 'set-music-server-max-index-version':
      return action.version;
    case 'view-music':
      return null;
    default:
      return state;
  }
}

function fileManagerRevealLabel(
  state: string | null = null,
  action: T.Action,
): string | null {
  switch (action.type) {
    case 'set-file-manager-reveal-label':
      return action.label;
    case 'view-music':
      return null;
    default:
      return state;
  }
}

/**
 * The Docker service name, reported by the server. A string value implies the
 * server is running in Docker. It's empty when DOCKER_SERVICE_NAME isn't set.
 */
function fileStoreServiceName(
  state: string | null = null,
  action: T.Action,
): string | null {
  switch (action.type) {
    case 'set-file-store-service-name':
      return action.serviceName;
    case 'view-music':
      return null;
    default:
      return state;
  }
}

const emptyPlaybackQueue: MusicPlaybackQueue = {
  tracks: [],
  panelSelections: {},
  shuffledPaths: [],
};

function playbackQueue(
  state: MusicPlaybackQueue = emptyPlaybackQueue,
  action: T.Action,
): MusicPlaybackQueue {
  switch (action.type) {
    case 'music-playback-start':
      return {
        tracks: action.tracks,
        panelSelections: action.panelSelections,
        shuffledPaths: action.shuffledPaths,
      };
    case 'music-playback-load':
      return action.shuffledPaths
        ? { ...state, shuffledPaths: action.shuffledPaths }
        : state;
    case 'set-music-playback-shuffle':
      return action.shuffledPaths
        ? { ...state, shuffledPaths: action.shuffledPaths }
        : state;
    default:
      return state;
  }
}

function playbackShuffle(
  state: boolean = persistedState.musicPlaybackShuffle.read() ?? false,
  action: T.Action,
): boolean {
  switch (action.type) {
    case 'set-music-playback-shuffle':
      persistedState.musicPlaybackShuffle.write(action.shuffle);
      return action.shuffle;
    case 'music-playback-start':
      if (action.shuffle === null) {
        return state;
      }
      persistedState.musicPlaybackShuffle.write(action.shuffle);
      return action.shuffle;
    default:
      return state;
  }
}

function readPersistedRepeat(): T.MusicRepeatMode {
  const value = persistedState.musicPlaybackRepeat.read();
  return value === 'all' || value === 'one' ? value : 'off';
}

function playbackRepeat(
  state: T.MusicRepeatMode = readPersistedRepeat(),
  action: T.Action,
): T.MusicRepeatMode {
  switch (action.type) {
    case 'set-music-playback-repeat':
      persistedState.musicPlaybackRepeat.write(action.repeat);
      return action.repeat;
    default:
      return state;
  }
}

function musicServerId(
  state: string | null = null,
  action: T.Action,
): string | null {
  switch (action.type) {
    case 'view-music':
      return action.fileStoreServer.id;
    case 'remove-all-storage':
      return null;
    case 'remove-server':
      return action.server.id === state ? null : state;
    default:
      return state;
  }
}

const combinedMusicReducer = combineReducers({
  editTrackPath,
  batchEditTrackPaths,
  trackTagsCache,
  stagingPool,
  stagingView,
  editTab,
  panelOrder,
  panelSelections,
  tracks,
  selectedTrackPaths,
  needsRescan,
  servedIndexVersion,
  serverMaxIndexVersion,
  fileManagerRevealLabel,
  fileStoreServiceName,
  playingTrackPath,
  playbackLoadId,
  playbackStatus,
  playbackQueue,
  playbackShuffle,
  playbackRepeat,
  musicServerId,
  folderArtworkSaveStatus,
  folderArtworkEmbedStatus,
  embeddedArtworkRemoveStatus,
  folderArtworkRemoveStatus,
});

type MusicState = ReturnType<typeof combinedMusicReducer>;

export function musicReducer(
  state: MusicState | undefined,
  action: T.Action,
): MusicState {
  const next = combinedMusicReducer(state, action);
  if (
    state &&
    state.musicServerId !== null &&
    next.musicServerId !== state.musicServerId
  ) {
    // Invalidate the loaded index and playback when the server changes.
    return {
      ...next,
      tracks: [],
      needsRescan: false,
      servedIndexVersion: null,
      playingTrackPath: null,
      playbackLoadId: 0,
      playbackStatus: 'idle',
      playbackQueue: emptyPlaybackQueue,
    };
  }
  return next;
}
