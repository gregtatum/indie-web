import { type T } from 'frontend';
import { FileStore, type BlobCacheOptions } from 'frontend/logic/file-store';
import { openIDBFS } from 'frontend/logic/file-store/indexeddb-fs';
import type { WorkerClient } from 'frontend/worker/client';

function log(key: string, ...args: any[]) {
  const style = 'color: #006DFF; font-weight: bold';
  if (process.env.NODE_ENV !== 'test') {
    console.log(`[server-fs] %c"${key}"`, style, ...args);
  }
}

function uploadWithProgress(
  url: string,
  contents: Blob,
  onProgress: (uploadedBytes: number) => void,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (event) => onProgress(event.loaded);
    xhr.onload = () =>
      resolve(new Response(xhr.responseText, { status: xhr.status }));
    xhr.onerror = () => reject(new Error('Upload failed'));
    xhr.send(contents);
  });
}

export function getServerCacheName(serverId: string) {
  return `server-fs-cache(${serverId})`;
}

export class ServerFS extends FileStore {
  apiBaseUrl: string;
  cachePromise?: Promise<void>;

  constructor(
    server: T.FileStoreServer,
    cacheEnabled: boolean,
    workerClient: WorkerClient | null,
  ) {
    super(workerClient);
    let apiBaseUrl = server.url;
    if (!apiBaseUrl.endsWith('/')) {
      apiBaseUrl += '/';
    }
    this.apiBaseUrl = apiBaseUrl + 'file-store';

    if (cacheEnabled) {
      this.cachePromise = openIDBFS(
        getServerCacheName(server.id),
        workerClient,
      ).then((IDBFS) => {
        this.cache = IDBFS;
      });
    } else {
      this.cachePromise = Promise.resolve();
    }
  }

  async fetchJSON<T>(endpoint: string, body: Record<string, any>): Promise<T> {
    const response = await fetch(`${this.apiBaseUrl}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw new Error(await response.text());
    }
    const json = await response.json();
    return json;
  }

  async saveBlob(
    pathOrMetadata: string | T.FileMetadata,
    mode: T.SaveMode,
    contents: Blob,
    onProgress?: (uploadedBytes: number) => void,
    options?: BlobCacheOptions,
  ): Promise<T.FileMetadata> {
    const path =
      typeof pathOrMetadata === 'string' ? pathOrMetadata : pathOrMetadata.path;

    log('saveBlob request', { path, mode });
    const query = new URLSearchParams({ path, mode }).toString();
    const url = `${this.apiBaseUrl}/save-blob?${query}`;
    const response = onProgress
      ? await uploadWithProgress(url, contents, onProgress)
      : await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          // Ensure the content doesn't get stringified by node-fetch.
          body: await contents.arrayBuffer(),
        });

    if (!response.ok) {
      const text = await response.text();
      log('saveBlob error', text);
      throw new Error(text);
    }

    const metadata = await response.json();
    log('saveBlob completed', metadata);
    this.cacheBlob(metadata, mode, contents, options);

    return metadata;
  }

  async loadBlob(
    path: string,
    options?: BlobCacheOptions,
  ): Promise<T.BlobFile> {
    log('loadBlob requested', path);
    const response = await fetch(`${this.apiBaseUrl}/load-blob`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path }),
    });

    if (!response.ok) {
      throw new Error(await response.text());
    }

    const headerResponse = response.headers.get('File-Store-Response');
    if (!headerResponse) {
      throw new Error('Missing File-Store-Response header');
    }

    // Header values are ByteString, so a raw path/filename outside Latin1
    // (CJK, curly quotes, emoji, …) throws when the browser tries to read
    // it — the server percent-encodes the JSON to dodge that, so decode it
    // back here.
    const metadata = JSON.parse(
      decodeURIComponent(headerResponse),
    ) as T.FileMetadata;
    const blob = await response.blob();

    const blobFile = { metadata, blob };
    log('loadBlob completed', metadata);
    this.cacheBlob(metadata, 'overwrite', blob, options);

    return blobFile;
  }

  async listFiles(path: string): Promise<T.FolderListing> {
    log('listFiles requested', path);
    const listing = await this.fetchJSON<T.FolderListing>('/list-files', {
      path,
    });
    log('listFiles completed', listing);
    this.cache?.syncFolderListing(path, listing).catch(console.error);
    return listing;
  }

  async move(
    fromPath: string,
    toPath: string,
  ): Promise<T.FileMetadata | T.FolderMetadata> {
    log('move requested', fromPath, toPath);
    const metadata = await this.fetchJSON('/move', { fromPath, toPath });
    log('move completed', metadata);
    this.cache?.move(fromPath, toPath).catch(console.error);
    return metadata as T.FileMetadata | T.FolderMetadata;
  }

  async createFolder(folderPath: string): Promise<T.FolderMetadata> {
    log('createFolder requested', folderPath);
    const metadata = await this.fetchJSON<T.FolderMetadata>('/create-folder', {
      folderPath,
    });
    log('createFolder completed', metadata);
    this.cache?.addFolderListing(folderPath, []).catch(console.error);
    return metadata;
  }

  async delete(targetPath: string): Promise<void> {
    log('delete requested', targetPath);
    await this.fetchJSON('/delete', { targetPath });
    log('delete completed', targetPath);
    this.cache?.delete(targetPath).catch(console.error);
  }

  async reveal(path: string): Promise<void> {
    log('reveal requested', path);
    await this.fetchJSON('/reveal', { path });
    log('reveal completed', path);
  }

  async compressFolder(path: string): Promise<Blob> {
    log('compressFolder requested', path);
    const response = await fetch(`${this.apiBaseUrl}/compress-folder`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path }),
    });
    if (!response.ok) {
      const text = await response.text();
      log('compressFolder error', text);
      throw new Error(text);
    }
    log('compressFolder received', path);
    return response.blob();
  }
}
