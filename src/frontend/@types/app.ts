import type * as idb from 'idb';
import * as Dropbox from 'dropbox';
import {
  FileMetadata,
  FolderMetadata,
  DownloadedTextFile,
  DownloadedBlob,
  TrackTagsBatchEntry,
  TrackTagsResponse,
} from 'shared';

// prettier-ignore
export type Note =
  | 'A' | 'Ab' | 'A#'
  | 'B' | 'Bb' | 'B#'
  | 'C' | 'Cb' | 'C#'
  | 'D' | 'Db' | 'D#'
  | 'E' | 'Eb' | 'E#'
  | 'F' | 'Fb' | 'F#'
  | 'G' | 'Gb' | 'G#';

export type ChordType =
  'major' | 'minor' | 'power' | 'augmented' | 'sus2' | 'sus4';

export interface Chord {
  text: string;
  baseNote?: Note;
  type?: ChordType;
  embellishment?: string;
  slash?: Note;
  add?: string;
  // The text of the chord, e.g. [C (strum)] would be "C".
  chordText?: string;
  // Extra text, e.g. [C (strum)] would be " (strum)".
  extras?: string;
}

export type LineContent = 'mixed' | 'chords' | 'text';

export type TextOrChord =
  { type: 'text'; text: string } | { type: 'chord'; chord: Chord };

export type LineType =
  | { type: 'section'; lineIndex: number; text: string }
  | { type: 'comment'; lineIndex: number; text: string; italic: boolean }
  | { type: 'image'; lineIndex: number; src: string }
  | { type: 'audio'; lineIndex: number; src: string; mimetype: string }
  | { type: 'video'; lineIndex: number; src: string; mimetype: string }
  | { type: 'space'; lineIndex: number }
  | { type: 'link'; lineIndex: number; href: string }
  | {
      type: 'line';
      lineIndex: number;
      spans: TextOrChord[];
      content: LineContent;
    };

export interface ParsedChordPro {
  directives: Directives;
  lines: LineType[];
}

export type TextOrCloze =
  | { type: 'text'; text: string }
  | { type: 'cloze'; num: number; answer: string; hint: string | null };

export interface AnkiHeaders {
  separator: string;
  html: boolean;
  tags: string[];
  columns: string[] | null;
  notetype: string | null;
  deck: string | null;
  notetypeColumn: number | null;
  deckColumn: number | null;
  tagsColumn: number | null;
  guidColumn: number | null;
}

export interface AnkiNote {
  fields: string[];
  clozeSpans: TextOrCloze[] | null;
  tags: string[];
  notetype: string | null;
  deck: string | null;
  guid: string | null;
}

export interface ParsedAnkiFile {
  headers: AnkiHeaders;
  notes: AnkiNote[];
}

export interface AnkiRunUpdate {
  deck: string | null;
  run: { first: number; of: number; answers: number; seconds: number };
  retry: boolean;
  missed: string[];
  clean: string[];
  current: string[];
}

export interface AnkiDeckStats {
  runs: number;
  weak: string[];
}

export interface ParsedMarkdown {
  htmlText: string;
  ankiBlocks: ParsedAnkiFile[];
}

export type View =
  | 'view-file'
  | 'view-pdf'
  | 'view-image'
  | 'view-markdown'
  | 'list-files'
  | 'connect-folder'
  | 'settings'
  | 'connect'
  | 'language-coach'
  | 'music';

export interface MessageProgress {
  loaded: number;
  total: number;
  detail?: string;
}

export type Message = {
  message: React.ReactNode;
  generation: number;
  progress?: MessageProgress;
};

export interface DropboxOauth {
  accessToken: string;
  refreshToken: string;
  // Timestamp in milliseconds
  expires: number;
}

export interface FileStoreServer {
  url: string;
  name: string;
  // Unique kebab case name.
  id: string;
  storeType: 'files' | 'music';
}

export interface FolderListingRow {
  storedAt: Date;
  path: string;
  files: Array<FolderMetadata | FileMetadata>;
}

export type FileRow = StoredTextFile | StoredBlobFile;

export type FileCategory = 'audio' | 'text' | 'images' | 'pdf' | 'other';

export type CacheCategoryUsage = Record<
  FileCategory,
  { bytes: number; files: number }
>;

export type StoredTextFile = {
  metadata: FileMetadata;
  storedAt: Date;
  accessedAt: Date;
  evictionOrder?: number;
  type: 'text';
  text: string;
};

export type StoredBlobFile = {
  metadata: FileMetadata;
  storedAt: Date;
  accessedAt: Date;
  evictionOrder?: number;
  blob: Blob;
};

export interface IDBFSSchema extends idb.DBSchema {
  files: {
    value: StoredBlobFile;
    key: string;
    indexes: {
      // Find a cached file by its content hash.
      'by-hash': string;
      // Find a cached file by its file store id.
      'by-id': string;
      // Lists the files that can be evicted, with the least recently used first.
      'by-eviction-order': number;
    };
  };
  folderListings: {
    value: FolderListingRow;
    key: string;
  };
}

export type ListFilesCache = Map<
  string,
  {
    files: Array<FileMetadata | FolderMetadata>;
    isCache: boolean;
  }
>;
export type DownloadFileCache = Map<string, DownloadedTextFile>;
export type DownloadBlobCache = Map<string, DownloadedBlob>;

export interface ClickedFileMenu {
  file: FileMetadata | FolderMetadata;
  element: HTMLElement;
  openedByKeyboard: boolean;
}

export interface ClickedSongKeyMenu {
  element: HTMLElement;
  openedByKeyboard: boolean;
}

export interface ClickedFileStoreMenu {
  element: HTMLElement;
  openedByKeyboard: boolean;
}

export interface CopyFileState {
  paths: string[];
  isCut: boolean;
}

export type RenameFileState =
  | { phase: 'none'; path: null }
  | { phase: 'editing'; path: string }
  | { phase: 'sending'; path: string };

export interface KnownDirectives {
  key: string;
  artist: string;
}

/**
 * The directives in chordpro files are stored in the file index.
 */
export type Directives = Partial<KnownDirectives> & {
  [key: string]: string;
};

export interface IndexedFile {
  metadata: FileMetadata;
  lastRevRead: string | null;
  directives: Directives;
}

export interface IndexJSON {
  version: 1;
  // The files should be sorted by FileMetadata["id"].
  files: IndexedFile[];
}

/**
 * dropbox.filesDownload does not know about fileBlob on the type. Use this to coerce
 * the type.
 */
export type FilesDownloadResponse = Dropbox.DropboxResponse<BlobFileMetadata>;

/**
 * The built-in types don't realize that FileMetadata can contain blobs. This type
 * exists to coerce the types and avoid an `any` transformation.
 */
export type BlobFileMetadata = {
  fileBlob: Blob;
} & Dropbox.files.FileMetadata;

/**
 * The built-in types don't realize that FileMetadata can contain blobs. This type
 * exists to coerce the types and avoid an `any` transformation.
 */
export type BlobZipFileMetadata = {
  fileBlob: Blob;
} & Dropbox.files.DownloadZipResult;

export type SongKeyLetters =
  | 'A'
  | 'A#'
  | 'Bb'
  | 'B'
  | 'C'
  | 'C#'
  | 'Db'
  | 'D'
  | 'D#'
  | 'Eb'
  | 'E'
  | 'F'
  | 'F#'
  | 'Gb'
  | 'G'
  | 'G#'
  | 'Ab'
  | 'Cb';

export type FileStoreName = 'dropbox' | 'browser' | 'server';

/**
 * Controls whether the UI is optimized for touch or mouse interaction. "auto" resolves
 * to the mode detected from the browser's first real pointer interaction.
 */
export type InputMode = 'auto' | 'touch' | 'mouse';

/**
 * The concrete input mode once "auto" has been resolved against the detected or
 * user-overridden value.
 */
export type ResolvedInputMode = 'touch' | 'mouse';

export interface LanguageDataV1 {
  description: string;
  lastSaved: number;
  language: Language;
  version: 1;
  learnedStems: string[];
  ignoredStems: string[];
}

export interface Stem {
  stem: string;
  frequency: number;
  tokens: string[];
  sentences: string[];
}

export type Language = {
  code: string;
  long: string;
  short: string;
};

export type LanguageCoachSection =
  'home' | 'study-list' | 'learned' | 'reading';

export type MusicPanelType = 'genre' | 'artist' | 'album';

export type MusicRepeatMode = 'off' | 'all' | 'one';
export type MusicEditTab = 'details' | 'artwork' | 'id3';
export type CachedTrackTags =
  | { full: false; data: TrackTagsBatchEntry }
  | { full: true; data: TrackTagsResponse };
export type MusicStagingView = 'staging' | 'organize';
