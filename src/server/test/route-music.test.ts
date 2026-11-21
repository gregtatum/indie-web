import { describe as nodeDescribe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, mkdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { MUSIC_INDEX_VERSION } from '../../shared/music.ts';
import { musicRoute } from '../music/route.ts';
import {
  createTestServer,
  buildMp3WithTags,
  withLogs,
  MINIMAL_JPEG,
} from './helpers.ts';
import type { TestServer } from './helpers.ts';
import type { T } from '../index.ts';

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

let describe: (name: string, fn: () => void) => void = nodeDescribe;
if (process.env.INDIE_WEB_SKIP_LOCALHOST_TESTS === '1') {
  // The check runner enables this in sandboxes that cannot bind localhost.
  describe = (name) => {
    console.error(`LOCALHOST_BIND_SKIPPED_TEST ${name}`);
  };
}

describe('GET /music', () => {
  let server: TestServer;

  before(async () => {
    server = await createTestServer((app, mountPath) => {
      app.use('/music', musicRoute(mountPath));
    });
  });

  after(() => server.close());

  it('reports the max MusicIndex version this server supports', async () => {
    const res = await fetch(`${server.baseUrl}/music`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.maxMusicIndexVersion, MUSIC_INDEX_VERSION);
  });
});

describe('GET /music/music-index', () => {
  let server: TestServer;

  before(async () => {
    server = await createTestServer((app, mountPath) => {
      app.use('/music', musicRoute(mountPath));
    });
  });

  after(() => server.close());

  it(
    'returns 404 before any scan has been run',
    withLogs(['[400err ]'], async () => {
      const res = await fetch(`${server.baseUrl}/music/music-index`);
      assert.equal(res.status, 404);
    }),
  );
});

describe('POST /music/music-index/scan', () => {
  let server: TestServer;

  before(async () => {
    server = await createTestServer((app, mountPath) => {
      app.use('/music', musicRoute(mountPath));
    });
  });

  after(() => server.close());

  it(
    'returns an empty index when the mount has no audio files',
    withLogs([], async () => {
      const res = await fetch(`${server.baseUrl}/music/music-index/scan`, {
        method: 'POST',
      });
      assert.equal(res.status, 200);
      const index = await res.json();
      assert.ok(typeof index.scannedAt === 'string');
      assert.deepEqual(index.tracks, []);
    }),
  );

  it(
    'finds mp3 files and includes them in the index',
    withLogs([], async () => {
      await writeFile(join(server.mountDir, 'song.mp3'), buildMp3WithTags({}));

      const res = await fetch(`${server.baseUrl}/music/music-index/scan`, {
        method: 'POST',
      });
      const index = await res.json();
      const paths = index.tracks.map((t: { path: string }) => t.path);
      assert.ok(paths.includes('/song.mp3'));
    }),
  );

  it(
    'extracts ID3 tags (title, artist, album artist, album) from mp3 files',
    withLogs([], async () => {
      await writeFile(
        join(server.mountDir, 'tagged.mp3'),
        buildMp3WithTags({
          title: 'My Song',
          artist: 'My Artist',
          albumArtist: 'My Album Artist',
          composer: 'My Composer',
          album: 'My Album',
        }),
      );

      const res = await fetch(`${server.baseUrl}/music/music-index/scan`, {
        method: 'POST',
      });
      const index = await res.json();
      const track = index.tracks.find(
        (t: { path: string }) => t.path === '/tagged.mp3',
      );
      assert.ok(track, 'tagged.mp3 should appear in the index');
      assert.equal(track.title, 'My Song');
      assert.equal(track.artist, 'My Artist');
      assert.equal(track.albumArtist, 'My Album Artist');
      assert.equal(track.composer, 'My Composer');
      assert.equal(track.album, 'My Album');
    }),
  );

  it(
    'extracts the prefer composer grouping private tag',
    withLogs([], async () => {
      await writeFile(
        join(server.mountDir, 'prefer-composer.mp3'),
        buildMp3WithTags({
          title: 'Prefer Composer',
          preferComposerGrouping: 'true',
        }),
      );

      const res = await fetch(`${server.baseUrl}/music/music-index/scan`, {
        method: 'POST',
      });
      const index = await res.json();
      const track = index.tracks.find(
        (t: { path: string }) => t.path === '/prefer-composer.mp3',
      );
      assert.ok(track, 'prefer-composer.mp3 should appear in the index');
      assert.equal(track.preferComposerGrouping, true);
    }),
  );

  it(
    'extracts an explicit false prefer composer grouping private tag',
    withLogs([], async () => {
      await writeFile(
        join(server.mountDir, 'do-not-prefer-composer.mp3'),
        buildMp3WithTags({
          title: 'Do Not Prefer Composer',
          preferComposerGrouping: 'false',
        }),
      );

      const res = await fetch(`${server.baseUrl}/music/music-index/scan`, {
        method: 'POST',
      });
      const index = await res.json();
      const track = index.tracks.find(
        (t: { path: string }) => t.path === '/do-not-prefer-composer.mp3',
      );
      assert.ok(track, 'do-not-prefer-composer.mp3 should appear in the index');
      assert.equal(track.preferComposerGrouping, false);
    }),
  );

  it(
    'extracts genre from the ID3 TCON tag',
    withLogs([], async () => {
      await writeFile(
        join(server.mountDir, 'genre.mp3'),
        buildMp3WithTags({ title: 'Genre Track', genre: 'Rock' }),
      );

      const res = await fetch(`${server.baseUrl}/music/music-index/scan`, {
        method: 'POST',
      });
      const index = await res.json();
      const track = index.tracks.find(
        (t: { path: string }) => t.path === '/genre.mp3',
      );
      assert.ok(track, 'genre.mp3 should appear in the index');
      assert.equal(track.genre, 'Rock');
    }),
  );

  it(
    'sets genre to null when the TCON tag is absent',
    withLogs([], async () => {
      await writeFile(
        join(server.mountDir, 'no-genre.mp3'),
        buildMp3WithTags({ title: 'No Genre Track' }),
      );

      const res = await fetch(`${server.baseUrl}/music/music-index/scan`, {
        method: 'POST',
      });
      const index = await res.json();
      const track = index.tracks.find(
        (t: { path: string }) => t.path === '/no-genre.mp3',
      );
      assert.ok(track, 'no-genre.mp3 should appear in the index');
      assert.equal(track.genre, null);
    }),
  );

  it(
    'discovers audio files in subdirectories',
    withLogs([], async () => {
      await mkdir(join(server.mountDir, 'Artist', 'Album'), {
        recursive: true,
      });
      await writeFile(
        join(server.mountDir, 'Artist', 'Album', 'track.mp3'),
        buildMp3WithTags({}),
      );

      const res = await fetch(`${server.baseUrl}/music/music-index/scan`, {
        method: 'POST',
      });
      const index = await res.json();
      const paths = index.tracks.map((t: { path: string }) => t.path);
      assert.ok(paths.includes('/Artist/Album/track.mp3'));
    }),
  );

  it(
    'does not index non-audio files',
    withLogs([], async () => {
      await writeFile(join(server.mountDir, 'readme.txt'), 'hello');

      const res = await fetch(`${server.baseUrl}/music/music-index/scan`, {
        method: 'POST',
      });
      const index = await res.json();
      const paths = index.tracks.map((t: { path: string }) => t.path);
      assert.ok(!paths.includes('/readme.txt'));
    }),
  );

  it(
    'does not index hidden files (dot-prefixed)',
    withLogs([], async () => {
      await writeFile(
        join(server.mountDir, '.hidden.mp3'),
        buildMp3WithTags({}),
      );

      const res = await fetch(`${server.baseUrl}/music/music-index/scan`, {
        method: 'POST',
      });
      const index = await res.json();
      const paths = index.tracks.map((t: { path: string }) => t.path);
      assert.ok(
        !paths.some((p: string) => p.includes('.hidden')),
        'hidden files should not appear in the index',
      );
    }),
  );

  it(
    'returns 409 when a scan is already in progress',
    withLogs(['[400err ]'], async () => {
      // Fire two scans simultaneously. The first sets scanInProgress = true
      // before its first await, so the second will see it and return 409.
      const [res1, res2] = await Promise.all([
        fetch(`${server.baseUrl}/music/music-index/scan`, { method: 'POST' }),
        fetch(`${server.baseUrl}/music/music-index/scan`, { method: 'POST' }),
      ]);
      const statuses = [res1.status, res2.status].sort();
      assert.deepEqual(statuses, [200, 409]);
    }),
  );
});

describe('POST /music/music-index/scan incremental behavior', () => {
  let server: TestServer;

  before(async () => {
    server = await createTestServer((app, mountPath) => {
      app.use('/music', musicRoute(mountPath));
    });
  });

  after(() => server.close());

  it(
    're-scans a file when its content changes (mtime differs)',
    withLogs([], async () => {
      const filePath = join(server.mountDir, 'evolving.mp3');

      await writeFile(filePath, buildMp3WithTags({ title: 'First' }));
      await fetch(`${server.baseUrl}/music/music-index/scan`, {
        method: 'POST',
      });

      // Overwrite with different tags — mtime will be updated by the OS
      await writeFile(filePath, buildMp3WithTags({ title: 'Second' }));
      const res = await fetch(`${server.baseUrl}/music/music-index/scan`, {
        method: 'POST',
      });
      const index = await res.json();
      const track = index.tracks.find(
        (t: { path: string }) => t.path === '/evolving.mp3',
      );
      assert.equal(track.title, 'Second');
    }),
  );

  it(
    'removes deleted files from the index on subsequent scans',
    withLogs([], async () => {
      const filePath = join(server.mountDir, 'to-delete.mp3');
      await writeFile(filePath, buildMp3WithTags({}));

      await fetch(`${server.baseUrl}/music/music-index/scan`, {
        method: 'POST',
      });

      await rm(filePath);

      const res = await fetch(`${server.baseUrl}/music/music-index/scan`, {
        method: 'POST',
      });
      const index = await res.json();
      const paths = index.tracks.map((t: { path: string }) => t.path);
      assert.ok(!paths.includes('/to-delete.mp3'));
    }),
  );

  it(
    'updates the durable index after writing indexed track tags',
    withLogs([], async () => {
      const filePath = join(server.mountDir, 'edited-title.mp3');
      await writeFile(filePath, buildMp3WithTags({ title: 'Original Title' }));

      await fetch(`${server.baseUrl}/music/music-index/scan`, {
        method: 'POST',
      });

      const writeRes = await fetch(`${server.baseUrl}/music/write-track-tags`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          paths: ['/edited-title.mp3'],
          changes: [{ frameId: 'TIT2', value: 'Updated Title' }],
        }),
      });
      assert.equal(writeRes.status, 200);

      const tagsRes = await fetch(
        `${server.baseUrl}/music/track-tags?path=${encodeURIComponent(
          '/edited-title.mp3',
        )}`,
      );
      assert.equal(tagsRes.status, 200);
      const tagsData = await tagsRes.json();
      const allTags = tagsData.blocks.flatMap(
        (block: { tags: Array<{ id: string; value: string }> }) => block.tags,
      );
      assert.equal(
        allTags.find((tag: { id: string }) => tag.id === 'TIT2')?.value,
        'Updated Title',
      );

      const indexRes = await fetch(`${server.baseUrl}/music/music-index`);
      assert.equal(indexRes.status, 200);
      const index = await indexRes.json();
      const track = index.tracks.find(
        (track: { path: string }) => track.path === '/edited-title.mp3',
      );
      assert.equal(track.title, 'Updated Title');
    }),
  );

  it(
    'updates the durable index once for successful bulk tag writes',
    withLogs([], async () => {
      await writeFile(
        join(server.mountDir, 'bulk-index-a.mp3'),
        buildMp3WithTags({ genre: 'Old Genre' }),
      );
      await writeFile(
        join(server.mountDir, 'bulk-index-b.mp3'),
        buildMp3WithTags({ genre: 'Old Genre' }),
      );
      await writeFile(
        join(server.mountDir, 'bulk-index-note.txt'),
        'not audio',
      );

      await fetch(`${server.baseUrl}/music/music-index/scan`, {
        method: 'POST',
      });

      const writeRes = await fetch(`${server.baseUrl}/music/write-track-tags`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          paths: [
            '/bulk-index-a.mp3',
            '/missing-bulk-index.mp3',
            '/bulk-index-note.txt',
            '/bulk-index-b.mp3',
          ],
          changes: [{ frameId: 'TCON', value: 'New Genre' }],
        }),
      });
      assert.equal(writeRes.status, 200);
      const writeData = await writeRes.json();
      assert.deepEqual(writeData, {
        updated: ['/bulk-index-a.mp3', '/bulk-index-b.mp3'],
        errors: [
          {
            path: '/missing-bulk-index.mp3',
            message: 'File not found.',
            code: 'not-found',
          },
          {
            path: '/bulk-index-note.txt',
            message:
              'Only MP3, M4A, and FLAC files are supported for tag writing.',
            code: 'unsupported-format',
          },
        ],
        index: { status: 'updated', message: null },
      });

      const indexRes = await fetch(`${server.baseUrl}/music/music-index`);
      assert.equal(indexRes.status, 200);
      const index = await indexRes.json();
      const tracks = new Map<string, { genre: string | null }>(
        index.tracks.map((track: { path: string; genre: string | null }) => [
          track.path,
          { genre: track.genre },
        ]),
      );
      assert.equal(tracks.get('/bulk-index-a.mp3')?.genre, 'New Genre');
      assert.equal(tracks.get('/bulk-index-b.mp3')?.genre, 'New Genre');
    }),
  );

  it(
    'rejects numeric genres, which players read as ID3v1 genre codes',
    withLogs(Array(4).fill('[400err ]'), async () => {
      await writeFile(
        join(server.mountDir, 'numeric-genre.mp3'),
        buildMp3WithTags({ genre: '80s' }),
      );

      for (const value of ['80', ' 80 ', '(80)', '(80)Folk']) {
        const res = await fetch(`${server.baseUrl}/music/write-track-tags`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            paths: ['/numeric-genre.mp3'],
            changes: [{ frameId: 'TCON', value }],
          }),
        });
        assert.equal(res.status, 400, value);
        assert.match(await res.text(), /can't be just a number/);
      }

      const okRes = await fetch(`${server.baseUrl}/music/write-track-tags`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          paths: ['/numeric-genre.mp3'],
          changes: [{ frameId: 'TCON', value: '80s' }],
        }),
      });
      assert.equal(okRes.status, 200);
    }),
  );
});

describe('GET /music/music-index/scan (SSE)', () => {
  let server: TestServer;

  before(async () => {
    server = await createTestServer((app, mountPath) => {
      app.use('/music', musicRoute(mountPath));
    });
  });

  after(() => server.close());

  async function collectSseEvents(
    url: string,
  ): Promise<Array<Record<string, unknown>>> {
    const res = await fetch(url);
    const text = await res.text();
    return text
      .split('\n\n')
      .filter((chunk) => chunk.startsWith('data: '))
      .map((chunk) => JSON.parse(chunk.slice(6)));
  }

  it(
    'emits total=0 and done with empty tracks for an empty mount',
    withLogs([], async () => {
      const events = await collectSseEvents(
        `${server.baseUrl}/music/music-index/scan`,
      );
      assert.deepEqual(events[0], { type: 'total', count: 0 });
      const done = events[events.length - 1];
      assert.equal(done.type, 'done');
      assert.deepEqual((done as any).tracks, []);
    }),
  );

  it(
    'emits total=1, one progress event, and done with 1 track for one mp3',
    withLogs([], async () => {
      await writeFile(
        join(server.mountDir, 'sse-song.mp3'),
        buildMp3WithTags({}),
      );

      const events = await collectSseEvents(
        `${server.baseUrl}/music/music-index/scan`,
      );

      const total = events.find((e) => e.type === 'total') as any;
      assert.ok(total.count >= 1);

      const progress = events.filter((e) => e.type === 'progress');
      assert.ok(progress.length >= 1);

      const done = events[events.length - 1] as any;
      assert.equal(done.type, 'done');
      assert.ok(
        done.tracks.some((t: { path: string }) => t.path === '/sse-song.mp3'),
      );
    }),
  );

  it(
    'total event comes before any progress event and done event is last',
    withLogs([], async () => {
      await writeFile(join(server.mountDir, 'order.mp3'), buildMp3WithTags({}));

      const events = await collectSseEvents(
        `${server.baseUrl}/music/music-index/scan`,
      );

      const types = events.map((e) => e.type);
      const totalIdx = types.indexOf('total');
      const firstProgressIdx = types.indexOf('progress');
      const lastType = types[types.length - 1];

      assert.ok(totalIdx !== -1, 'total event must exist');
      assert.ok(
        firstProgressIdx === -1 || firstProgressIdx > totalIdx,
        'total must precede progress',
      );
      assert.equal(lastType, 'done', 'done must be last event');
    }),
  );
});

describe('POST /music/music-index/scan stale-cache bypass', () => {
  let server: TestServer;

  before(async () => {
    server = await createTestServer((app, mountPath) => {
      app.use('/music', musicRoute(mountPath));
    });
  });

  after(() => server.close());

  it(
    'ignores cached v1 tracks and populates genre on upgrade scan',
    withLogs([], async () => {
      const filePath = join(server.mountDir, 'cached.mp3');
      await writeFile(
        filePath,
        buildMp3WithTags({ title: 'Cached', genre: 'Jazz' }),
      );

      // Simulate a prior v1 scan by writing a v1 index directly to disk.
      // The cached entry has no genre field, mimicking real v1 data.
      const stats = await (await import('node:fs/promises')).stat(filePath);
      const v1Index = {
        version: 1,
        scannedAt: new Date().toISOString(),
        tracks: [
          {
            path: '/cached.mp3',
            title: 'Cached',
            artist: null,
            album: null,
            duration: null,
            size: stats.size,
            mtime: stats.mtime.toISOString(),
          },
        ],
      };
      await writeFile(
        join(server.mountDir, '.music-index.json'),
        JSON.stringify(v1Index),
      );

      const res = await fetch(`${server.baseUrl}/music/music-index/scan`, {
        method: 'POST',
      });
      assert.equal(res.status, 200);
      const index = await res.json();
      assert.equal(index.version, MUSIC_INDEX_VERSION);

      const track = index.tracks.find(
        (t: { path: string }) => t.path === '/cached.mp3',
      );
      assert.ok(track, 'cached.mp3 should appear in upgraded index');
      // Genre must be populated — confirms the v1 cache was not reused.
      assert.equal(track.genre, 'Jazz');
    }),
  );
});

describe('POST /music/music-index/scan APIC backfill', () => {
  let server: TestServer;

  before(async () => {
    server = await createTestServer((app, mountPath) => {
      app.use('/music', musicRoute(mountPath));
    });
  });

  after(() => server.close());

  it(
    'sets hasEmbeddedArtwork: false for a track with no embedded picture',
    withLogs([], async () => {
      await writeFile(
        join(server.mountDir, 'no-art.mp3'),
        buildMp3WithTags({ title: 'No Art' }),
      );

      const res = await fetch(`${server.baseUrl}/music/music-index/scan`, {
        method: 'POST',
      });
      const index = await res.json();
      const track = index.tracks.find(
        (t: { path: string }) => t.path === '/no-art.mp3',
      );
      assert.ok(track, 'no-art.mp3 should appear in the index');
      assert.equal(track.hasEmbeddedArtwork, false);
    }),
  );

  it(
    'sets hasEmbeddedArtwork: true for a track with an embedded APIC frame',
    withLogs([], async () => {
      await writeFile(
        join(server.mountDir, 'has-art.mp3'),
        buildMp3WithTags({ title: 'Has Art', apic: MINIMAL_JPEG }),
      );

      const res = await fetch(`${server.baseUrl}/music/music-index/scan`, {
        method: 'POST',
      });
      const index = await res.json();
      const track = index.tracks.find(
        (t: { path: string }) => t.path === '/has-art.mp3',
      );
      assert.ok(track, 'has-art.mp3 should appear in the index');
      assert.equal(track.hasEmbeddedArtwork, true);
    }),
  );

  it(
    'writes Folder.jpg from APIC when no folder artwork exists, and sets folderArtworkPath',
    withLogs([], async () => {
      await mkdir(join(server.mountDir, 'ApicArtist', 'ApicAlbum'), {
        recursive: true,
      });
      await writeFile(
        join(server.mountDir, 'ApicArtist', 'ApicAlbum', 'track.mp3'),
        buildMp3WithTags({ title: 'APIC Track', apic: MINIMAL_JPEG }),
      );

      const res = await fetch(`${server.baseUrl}/music/music-index/scan`, {
        method: 'POST',
      });
      const index = await res.json();
      const track = index.tracks.find(
        (t: { path: string }) => t.path === '/ApicArtist/ApicAlbum/track.mp3',
      );
      assert.ok(track, 'track should appear in the index');
      assert.equal(track.folderArtworkPath, '/ApicArtist/ApicAlbum/Folder.jpg');
      assert.equal(track.folderArtworkSize, MINIMAL_JPEG.length);
      assert.match(track.folderArtworkFingerprint, /^\d+-\d+$/);

      // Verify the file was actually written with the correct bytes
      const { readFile } = await import('node:fs/promises');
      const written = await readFile(
        join(server.mountDir, 'ApicArtist', 'ApicAlbum', 'Folder.jpg'),
      );
      assert.deepEqual(written, MINIMAL_JPEG);
    }),
  );

  it(
    'does not overwrite an existing Folder.jpg when APIC is also present',
    withLogs([], async () => {
      await mkdir(join(server.mountDir, 'ExistingArt', 'Album'), {
        recursive: true,
      });
      const existingArt = Buffer.from('existing-art-bytes');
      await writeFile(
        join(server.mountDir, 'ExistingArt', 'Album', 'Folder.jpg'),
        existingArt,
      );
      await writeFile(
        join(server.mountDir, 'ExistingArt', 'Album', 'track.mp3'),
        buildMp3WithTags({ title: 'Has Both', apic: MINIMAL_JPEG }),
      );

      await fetch(`${server.baseUrl}/music/music-index/scan`, {
        method: 'POST',
      });

      const { readFile } = await import('node:fs/promises');
      const afterScan = await readFile(
        join(server.mountDir, 'ExistingArt', 'Album', 'Folder.jpg'),
      );
      assert.deepEqual(
        afterScan,
        existingArt,
        'existing Folder.jpg must not be overwritten',
      );
    }),
  );
});

describe('GET /music/music-index after scan', () => {
  let server: TestServer;

  before(async () => {
    server = await createTestServer((app, mountPath) => {
      app.use('/music', musicRoute(mountPath));
    });
  });

  after(() => server.close());

  it(
    'returns the index written by the most recent scan',
    withLogs([], async () => {
      await writeFile(
        join(server.mountDir, 'persisted.mp3'),
        buildMp3WithTags({ title: 'Persisted' }),
      );

      await fetch(`${server.baseUrl}/music/music-index/scan`, {
        method: 'POST',
      });

      const res = await fetch(`${server.baseUrl}/music/music-index`);
      assert.equal(res.status, 200);
      const index = await res.json();
      const track = index.tracks.find(
        (t: { path: string }) => t.path === '/persisted.mp3',
      );
      assert.ok(track);
      assert.equal(track.title, 'Persisted');
    }),
  );
});

describe('POST /music/delete-tracks directory cleanup', () => {
  let server: TestServer;

  before(async () => {
    server = await createTestServer((app, mountPath) => {
      app.use('/music', musicRoute(mountPath));
    });
  });

  after(() => server.close());

  it('walks empty folders up to the mount root, skipping past macOS/Windows junk files', async () => {
    const albumDir = join(server.mountDir, 'Kiasmos', '2014 - Kiasmos');
    await mkdir(albumDir, { recursive: true });
    await writeFile(
      join(albumDir, '01 - Lit.mp3'),
      buildMp3WithTags({ title: 'Lit', artist: 'Kiasmos', album: 'Kiasmos' }),
    );
    await writeFile(join(albumDir, '.DS_Store'), 'junk');
    await writeFile(join(server.mountDir, 'Kiasmos', 'Thumbs.db'), 'junk');

    await fetch(`${server.baseUrl}/music/music-index/scan`, {
      method: 'POST',
    });

    const res = await fetch(`${server.baseUrl}/music/delete-tracks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths: ['/Kiasmos/2014 - Kiasmos/01 - Lit.mp3'] }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as T.DeleteTracksResponse;
    assert.deepEqual(body.deleted, ['/Kiasmos/2014 - Kiasmos/01 - Lit.mp3']);

    assert.equal(await exists(albumDir), false);
    assert.equal(await exists(join(server.mountDir, 'Kiasmos')), false);
    assert.equal(await exists(server.mountDir), true);
  });

  it('stops at a folder that still has other content', async () => {
    const keepDir = join(server.mountDir, 'Boards of Canada', 'Geogaddi');
    const deleteDir = join(
      server.mountDir,
      'Boards of Canada',
      'Tomorrows Harvest',
    );
    await mkdir(keepDir, { recursive: true });
    await mkdir(deleteDir, { recursive: true });
    await writeFile(
      join(keepDir, '01 - Ready Lets Go.mp3'),
      buildMp3WithTags({ title: 'Ready Lets Go' }),
    );
    await writeFile(
      join(deleteDir, '01 - Reach for the Dead.mp3'),
      buildMp3WithTags({ title: 'Reach for the Dead' }),
    );

    await fetch(`${server.baseUrl}/music/music-index/scan`, {
      method: 'POST',
    });

    const res = await fetch(`${server.baseUrl}/music/delete-tracks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        paths: [
          '/Boards of Canada/Tomorrows Harvest/01 - Reach for the Dead.mp3',
        ],
      }),
    });
    assert.equal(res.status, 200);

    assert.equal(await exists(deleteDir), false);
    assert.equal(await exists(join(server.mountDir, 'Boards of Canada')), true);
    assert.equal(await exists(keepDir), true);
  });

  it('deletes several tracks in one request, reports the ones it could not, and patches the index', async () => {
    const albumDir = join(server.mountDir, 'Aphex Twin', 'Drukqs');
    await mkdir(albumDir, { recursive: true });
    for (const name of ['01 - Jynweythek.mp3', '02 - Vordhosbn.mp3']) {
      await writeFile(join(albumDir, name), buildMp3WithTags({ title: name }));
    }
    await writeFile(
      join(albumDir, '03 - Kesson Dalef.mp3'),
      buildMp3WithTags({ title: 'Kesson Dalef' }),
    );
    await fetch(`${server.baseUrl}/music/music-index/scan`, {
      method: 'POST',
    });

    const res = await fetch(`${server.baseUrl}/music/delete-tracks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        paths: [
          '/Aphex Twin/Drukqs/01 - Jynweythek.mp3',
          '/Aphex Twin/Drukqs/nope.mp3',
          '/Aphex Twin/Drukqs/02 - Vordhosbn.mp3',
        ],
      }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as T.DeleteTracksResponse;
    assert.deepEqual(body.deleted, [
      '/Aphex Twin/Drukqs/01 - Jynweythek.mp3',
      '/Aphex Twin/Drukqs/02 - Vordhosbn.mp3',
    ]);
    assert.deepEqual(
      body.errors.map((error) => error.path),
      ['/Aphex Twin/Drukqs/nope.mp3'],
    );
    assert.equal(body.index.status, 'updated');

    const index = (await (
      await fetch(`${server.baseUrl}/music/music-index`)
    ).json()) as T.MusicIndex;
    assert.deepEqual(
      index.tracks
        .map((track) => track.path)
        .filter((path) => path.startsWith('/Aphex Twin/')),
      ['/Aphex Twin/Drukqs/03 - Kesson Dalef.mp3'],
    );
    assert.equal(await exists(join(albumDir, '03 - Kesson Dalef.mp3')), true);
  });
});
