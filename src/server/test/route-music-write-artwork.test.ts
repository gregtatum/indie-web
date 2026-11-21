import { describe as nodeDescribe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  writeFile,
  readFile,
  mkdir,
  readdir,
  rm,
  stat,
  utimes,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseFile } from 'music-metadata';
import { runFfmpeg } from '../music/ffmpeg.ts';
import { musicRoute } from '../music/route.ts';
import type { T } from '../index.ts';
import {
  createTestServer,
  buildMp3WithTags,
  copyM4aFixture,
  copyFlacFixture,
  withLogs,
  getBytesAfterId3,
  MINIMAL_JPEG,
} from './helpers.ts';
import type { TestServer } from './helpers.ts';
import {
  assertDecodesCleanly,
  assertOnlyTheseAtomsChanged,
  snapshotM4a,
} from './m4a-oracle.ts';
import {
  assertAudioAndStructureUntouched,
  assertFlacVerifies,
  snapshotFlac,
} from './flac-oracle.ts';
import {
  assertOnlyTheseFramesChanged,
  makeBareMp3,
  makeTaggedMp3,
  snapshotMp3,
} from './mp3-oracle.ts';

async function makeImage(path: string) {
  await runFfmpeg(
    [
      '-f',
      'lavfi',
      '-i',
      'testsrc=s=640x640',
      '-frames:v',
      '1',
      '-update',
      '1',
      path,
    ],
    'quick',
  );
  return readFile(path);
}

let describe: (name: string, fn: () => void) => void = nodeDescribe;
if (process.env.INDIE_WEB_SKIP_LOCALHOST_TESTS === '1') {
  describe = (name) => {
    console.error(`LOCALHOST_BIND_SKIPPED_TEST ${name}`);
  };
}

// Payloads the size of a real cover.
const LARGE_JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  randomBytes(300_000),
]);
const LARGE_PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  randomBytes(300_000),
]);

interface FolderArtworkRequest {
  path: string;
  embedInTracks?: string[];
  body?: Buffer;
  contentType?: 'image/jpeg' | 'image/png';
}

async function postFolderArtwork(
  server: TestServer,
  { path, embedInTracks, body, contentType }: FolderArtworkRequest,
) {
  const params = new URLSearchParams({ path });
  if (embedInTracks) {
    // URLSearchParams handles percent-encoding; join the raw paths with a
    // comma the handler splits on.
    params.set('embedInTracks', embedInTracks.join(','));
  }
  const headers: Record<string, string> = {};
  if (body) {
    headers['Content-Type'] = contentType ?? 'image/jpeg';
  }
  return fetch(`${server.baseUrl}/music/artwork?${params}`, {
    method: 'POST',
    headers,
    body: body ? new Uint8Array(body) : undefined,
  });
}

async function scan(server: TestServer) {
  const res = await fetch(`${server.baseUrl}/music/music-index/scan`, {
    method: 'POST',
  });
  return (await res.json()) as {
    tracks: Array<
      Pick<
        T.TrackMetadata,
        | 'path'
        | 'folderArtworkPath'
        | 'folderArtworkFingerprint'
        | 'folderArtworkSize'
      >
    >;
  };
}

describe('POST /music/artwork — extract from embedded APIC (no body)', () => {
  let server: TestServer;
  before(async () => {
    server = await createTestServer((app, mountPath) => {
      app.use('/music', musicRoute(mountPath));
    });
  });
  after(() => server.close());

  it(
    'writes Folder.jpg from the first embedded picture',
    withLogs([], async () => {
      await mkdir(join(server.mountDir, 'A', 'JpgAlbum'), { recursive: true });
      await writeFile(
        join(server.mountDir, 'A', 'JpgAlbum', '01.mp3'),
        buildMp3WithTags({ title: 'One', apic: MINIMAL_JPEG }),
      );

      const res = await postFolderArtwork(server, {
        path: '/A/JpgAlbum/01.mp3',
      });
      assert.equal(res.status, 200);
      const json = (await res.json()) as T.WriteFolderArtworkResponse;
      assert.equal(json.folderArtwork.path, '/A/JpgAlbum/Folder.jpg');
      assert.equal(json.folderArtwork.size, MINIMAL_JPEG.length);
      assert.match(json.folderArtwork.fingerprint, /^\d+-\d+$/);
      assert.equal(json.tracksEmbedded, undefined);

      const written = await readFile(
        join(server.mountDir, 'A', 'JpgAlbum', 'Folder.jpg'),
      );
      assert.equal(Buffer.compare(written, MINIMAL_JPEG), 0);
    }),
  );

  it(
    'returns 400 when the file has no embedded picture',
    withLogs(['No embedded picture found in this file.'], async () => {
      await writeFile(
        join(server.mountDir, 'bare.mp3'),
        buildMp3WithTags({ title: 'Bare' }),
      );
      const res = await postFolderArtwork(server, { path: '/bare.mp3' });
      assert.equal(res.status, 400);
    }),
  );

  it(
    'returns 400 when the path query parameter is missing',
    withLogs(['Missing path query parameter.'], async () => {
      const res = await fetch(`${server.baseUrl}/music/artwork`, {
        method: 'POST',
      });
      assert.equal(res.status, 400);
    }),
  );

  it(
    'returns 400 for a path that escapes the mount',
    withLogs(['Invalid path.'], async () => {
      const res = await postFolderArtwork(server, { path: '/../escape.mp3' });
      assert.equal(res.status, 400);
    }),
  );
});

describe('POST /music/artwork — upload an image body', () => {
  let server: TestServer;
  before(async () => {
    server = await createTestServer((app, mountPath) => {
      app.use('/music', musicRoute(mountPath));
    });
  });
  after(() => server.close());

  it(
    'writes the uploaded JPEG verbatim as Folder.jpg',
    withLogs([], async () => {
      await mkdir(join(server.mountDir, 'Up', 'Jpg'), { recursive: true });
      await writeFile(
        join(server.mountDir, 'Up', 'Jpg', '01.mp3'),
        buildMp3WithTags({ title: 'One' }),
      );

      const res = await postFolderArtwork(server, {
        path: '/Up/Jpg/01.mp3',
        body: LARGE_JPEG,
      });
      assert.equal(res.status, 200);
      const json = (await res.json()) as T.WriteFolderArtworkResponse;
      assert.equal(json.folderArtwork.path, '/Up/Jpg/Folder.jpg');
      assert.equal(json.folderArtwork.size, LARGE_JPEG.length);
      assert.equal(json.tracksEmbedded, undefined);

      const written = await readFile(
        join(server.mountDir, 'Up', 'Jpg', 'Folder.jpg'),
      );
      assert.equal(
        Buffer.compare(written, LARGE_JPEG),
        0,
        'a full-size cover must round-trip byte for byte',
      );
    }),
  );

  it(
    'writes an uploaded PNG as Folder.png that a later scan resolves',
    withLogs([], async () => {
      await mkdir(join(server.mountDir, 'Up', 'Png'), { recursive: true });
      await writeFile(
        join(server.mountDir, 'Up', 'Png', '01.mp3'),
        buildMp3WithTags({ title: 'One' }),
      );

      const res = await postFolderArtwork(server, {
        path: '/Up/Png/01.mp3',
        body: LARGE_PNG,
        contentType: 'image/png',
      });
      assert.equal(res.status, 200);
      const json = (await res.json()) as T.WriteFolderArtworkResponse;
      assert.equal(json.folderArtwork.path, '/Up/Png/Folder.png');

      const written = await readFile(
        join(server.mountDir, 'Up', 'Png', 'Folder.png'),
      );
      assert.equal(Buffer.compare(written, LARGE_PNG), 0);

      const index = await scan(server);
      const track = index.tracks.find((t) => t.path === '/Up/Png/01.mp3');
      assert.equal(track?.folderArtworkPath, '/Up/Png/Folder.png');
    }),
  );

  it(
    'returns 400 for a body that is neither JPEG nor PNG, writing nothing',
    withLogs(['Uploaded artwork must be a JPEG or PNG image.'], async () => {
      await mkdir(join(server.mountDir, 'Up', 'Bad'), { recursive: true });
      await writeFile(
        join(server.mountDir, 'Up', 'Bad', '01.mp3'),
        buildMp3WithTags({ title: 'One' }),
      );

      const res = await postFolderArtwork(server, {
        path: '/Up/Bad/01.mp3',
        body: Buffer.from('GIF89a not really though'),
        contentType: 'image/png',
      });
      assert.equal(res.status, 400);
      assert.deepEqual(await readdir(join(server.mountDir, 'Up', 'Bad')), [
        '01.mp3',
      ]);
    }),
  );

  it(
    'removes other recognized cover files so the upload is unambiguous',
    withLogs([], async () => {
      const dir = join(server.mountDir, 'Up', 'Variants');
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, '01.mp3'), buildMp3WithTags({ title: 'One' }));
      await writeFile(join(dir, 'cover.jpg'), Buffer.from('OLD cover.jpg'));
      await writeFile(join(dir, 'front.png'), Buffer.from('OLD front.png'));
      await writeFile(join(dir, 'liner-notes.txt'), Buffer.from('keep me'));

      const res = await postFolderArtwork(server, {
        path: '/Up/Variants/01.mp3',
        body: MINIMAL_JPEG,
      });
      assert.equal(res.status, 200);

      // cover.jpg and front.png are gone; the non-artwork file is kept.
      assert.deepEqual((await readdir(dir)).sort(), [
        '01.mp3',
        'Folder.jpg',
        'liner-notes.txt',
      ]);
    }),
  );
});

describe('GET /music/artwork — cache the image by its fingerprint', () => {
  let server: TestServer;
  before(async () => {
    server = await createTestServer((app, mountPath) => {
      app.use('/music', musicRoute(mountPath));
    });
  });
  after(() => server.close());

  const url = (path: string, fingerprint?: string) =>
    `${server.baseUrl}/music/artwork?path=${encodeURIComponent(path)}${
      fingerprint ? `&fingerprint=${fingerprint}` : ''
    }`;

  async function uploadArtwork(path: string, body: Buffer) {
    await mkdir(join(server.mountDir, dirname(path)), { recursive: true });
    const res = await fetch(url(path), {
      method: 'POST',
      headers: { 'Content-Type': 'image/jpeg' },
      body: new Uint8Array(body),
    });
    assert.equal(res.status, 200);
    return ((await res.json()) as T.WriteFolderArtworkResponse).folderArtwork;
  }

  it(
    'caches the image forever when the request carries the current fingerprint',
    withLogs([], async () => {
      const { path, fingerprint } = await uploadArtwork(
        '/Cached/Album/01.mp3',
        LARGE_JPEG,
      );

      const plain = await fetch(url(path));
      assert.equal(plain.status, 200);
      assert.equal(plain.headers.get('content-type'), 'image/jpeg');
      assert.equal(plain.headers.get('cache-control'), 'no-cache');
      await plain.arrayBuffer();

      const res = await fetch(url(path, fingerprint));
      assert.equal(res.status, 200);
      assert.equal(
        res.headers.get('cache-control'),
        'private, max-age=31536000, immutable',
      );
      assert.equal(
        Buffer.compare(Buffer.from(await res.arrayBuffer()), LARGE_JPEG),
        0,
      );

      const revalidated = await fetch(url(path, fingerprint), {
        headers: { 'If-None-Match': res.headers.get('etag')! },
      });
      assert.equal(revalidated.status, 304);
      assert.equal(
        revalidated.headers.get('cache-control'),
        'private, max-age=31536000, immutable',
      );
    }),
  );

  it(
    'serves the new image without long-term caching to a stale fingerprint',
    withLogs([], async () => {
      const before = await uploadArtwork('/Stale/Album/01.mp3', LARGE_JPEG);
      const after = await uploadArtwork('/Stale/Album/01.mp3', MINIMAL_JPEG);
      assert.equal(after.path, before.path);
      assert.notEqual(after.fingerprint, before.fingerprint);
      assert.equal(after.size, MINIMAL_JPEG.length);

      const res = await fetch(url(before.path, before.fingerprint));
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('cache-control'), 'no-cache');
      assert.equal(
        Buffer.compare(Buffer.from(await res.arrayBuffer()), MINIMAL_JPEG),
        0,
      );
    }),
  );

  it(
    'returns 404 when the artwork file does not exist',
    withLogs([], async () => {
      const res = await fetch(url('/Missing/Album/Folder.jpg'));
      assert.equal(res.status, 404);
    }),
  );
});

describe('GET /music/embedded-artwork — serve embedded pictures as images', () => {
  let server: TestServer;
  before(async () => {
    server = await createTestServer((app, mountPath) => {
      app.use('/music', musicRoute(mountPath));
    });
  });
  after(() => server.close());

  const url = (path: string, index: number) =>
    `${server.baseUrl}/music/embedded-artwork?path=${encodeURIComponent(
      path,
    )}&index=${index}`;

  it(
    'serves the picture that /track-tags describes, and revalidates cheaply',
    withLogs([], async () => {
      await writeFile(
        join(server.mountDir, 'covered.mp3'),
        buildMp3WithTags({ title: 'Covered', apic: MINIMAL_JPEG }),
      );

      const tagsRes = await fetch(
        `${server.baseUrl}/music/track-tags?path=${encodeURIComponent('/covered.mp3')}`,
      );
      const tags = (await tagsRes.json()) as T.TrackTagsResponse;
      const picture = tags.blocks
        .flatMap((block) => block.tags)
        .find((tag) => tag.picture)?.picture;
      assert.deepEqual(picture, {
        index: 0,
        size: MINIMAL_JPEG.length,
        fingerprint: picture?.fingerprint,
      });
      assert.match(picture!.fingerprint, /^\d+-\d+$/);
      assert.ok(!JSON.stringify(tags).includes('"binary"'));

      const res = await fetch(url('/covered.mp3', 0));
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('cache-control'), 'no-cache');
      assert.equal(res.headers.get('content-type'), 'image/jpeg');
      assert.equal(
        Buffer.compare(Buffer.from(await res.arrayBuffer()), MINIMAL_JPEG),
        0,
      );

      const etag = res.headers.get('etag')!;
      const revalidated = await fetch(url('/covered.mp3', 0), {
        headers: { 'If-None-Match': etag },
      });
      assert.equal(revalidated.status, 304);

      const versioned = await fetch(
        `${url('/covered.mp3', 0)}&fingerprint=${picture!.fingerprint}`,
        { headers: { 'If-None-Match': etag } },
      );
      assert.equal(versioned.status, 304);
      assert.equal(
        versioned.headers.get('cache-control'),
        'private, max-age=31536000, immutable',
      );
    }),
  );

  it(
    'answers a matching If-None-Match without parsing the file',
    withLogs([], async () => {
      const filePath = join(server.mountDir, 'unparsed.mp3');
      const mtime = new Date('2024-01-01T00:00:00Z');
      await writeFile(
        filePath,
        buildMp3WithTags({ title: 'Unparsed', apic: MINIMAL_JPEG }),
      );
      await utimes(filePath, mtime, mtime);
      const first = await fetch(url('/unparsed.mp3', 0));
      const etag = first.headers.get('etag')!;
      await first.arrayBuffer();

      const { size } = await stat(filePath);
      await writeFile(filePath, Buffer.alloc(size, 0));
      await utimes(filePath, mtime, mtime);

      const revalidated = await fetch(url('/unparsed.mp3', 0), {
        headers: { 'If-None-Match': etag },
      });
      assert.equal(revalidated.status, 304);
    }),
  );

  it(
    'returns 404 when the file has no picture at that index',
    withLogs([], async () => {
      await writeFile(
        join(server.mountDir, 'bare.mp3'),
        buildMp3WithTags({ title: 'Bare' }),
      );
      const res = await fetch(url('/bare.mp3', 0));
      assert.equal(res.status, 404);
    }),
  );

  it(
    'returns 400 for a missing or invalid index',
    withLogs(['Invalid index query parameter.'], async () => {
      const res = await fetch(
        `${server.baseUrl}/music/embedded-artwork?path=${encodeURIComponent('/bare.mp3')}`,
      );
      assert.equal(res.status, 400);
    }),
  );
});

describe('POST /music/artwork — embed into tracks', () => {
  let server: TestServer;
  before(async () => {
    server = await createTestServer((app, mountPath) => {
      app.use('/music', musicRoute(mountPath));
    });
  });
  after(() => server.close());

  it(
    'embeds the uploaded image into every listed track, preserving tags and audio',
    withLogs([], async () => {
      const dir = join(server.mountDir, 'Embed', 'Album');
      await mkdir(dir, { recursive: true });
      const seeded = buildMp3WithTags({
        title: 'Song',
        artist: 'Band',
        album: 'Album',
      });
      await writeFile(join(dir, '01.mp3'), seeded);
      await writeFile(join(dir, '02.mp3'), seeded);
      const audioBefore = getBytesAfterId3(seeded);

      const res = await postFolderArtwork(server, {
        path: '/Embed/Album/01.mp3',
        embedInTracks: ['/Embed/Album/01.mp3', '/Embed/Album/02.mp3'],
        body: LARGE_JPEG,
      });
      assert.equal(res.status, 200);
      const json = (await res.json()) as T.WriteFolderArtworkResponse;
      assert.deepEqual(json.tracksEmbedded, {
        updatedTracks: ['/Embed/Album/01.mp3', '/Embed/Album/02.mp3'],
        errors: [],
      });

      for (const name of ['01.mp3', '02.mp3']) {
        const bytes = await readFile(join(dir, name));
        const meta = await parseFile(join(dir, name));
        assert.equal(meta.common.picture?.length, 1, `${name} has one picture`);
        assert.equal(
          Buffer.compare(
            Buffer.from(meta.common.picture?.[0].data ?? []),
            LARGE_JPEG,
          ),
          0,
          `${name} embedded bytes match the upload`,
        );
        assert.equal(meta.common.title, 'Song', `${name} kept its title`);
        assert.equal(meta.common.artist, 'Band', `${name} kept its artist`);
        assert.equal(meta.common.album, 'Album', `${name} kept its album`);
        assert.equal(
          Buffer.compare(getBytesAfterId3(bytes), audioBefore),
          0,
          `${name} audio payload is untouched`,
        );
      }
    }),
  );

  it(
    'embeds into m4a tracks when uploading, changing only the cover',
    withLogs([], async () => {
      const dir = join(server.mountDir, 'Embed', 'M4a');
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'ok.mp3'), buildMp3WithTags({ title: 'OK' }));
      await copyM4aFixture('itunes-padded', join(dir, 'song.m4a'));
      const before = await snapshotM4a(join(dir, 'song.m4a'));

      const res = await postFolderArtwork(server, {
        path: '/Embed/M4a/ok.mp3',
        embedInTracks: ['/Embed/M4a/ok.mp3', '/Embed/M4a/song.m4a'],
        body: MINIMAL_JPEG,
      });
      assert.equal(res.status, 200);
      const json = (await res.json()) as T.WriteFolderArtworkResponse;
      assert.deepEqual(json.tracksEmbedded, {
        updatedTracks: ['/Embed/M4a/ok.mp3', '/Embed/M4a/song.m4a'],
        errors: [],
      });

      const after = await snapshotM4a(join(dir, 'song.m4a'));
      assertOnlyTheseAtomsChanged(before, after, ['covr']);
      const meta = await parseFile(join(dir, 'song.m4a'));
      assert.equal(meta.common.picture?.length, 1);
      assert.equal(meta.common.picture?.[0].format, 'image/jpeg');
      assert.deepEqual(Buffer.from(meta.common.picture![0].data), MINIMAL_JPEG);
      await assertDecodesCleanly(join(dir, 'song.m4a'));
    }),
  );

  it(
    'embeds into flac tracks, replacing the front cover and keeping the rest',
    withLogs([], async () => {
      const dir = join(server.mountDir, 'Embed', 'Flac');
      await mkdir(dir, { recursive: true });
      const path = join(dir, 'song.flac');
      await copyFlacFixture('flac-rich', path);
      const before = await snapshotFlac(path);

      const res = await postFolderArtwork(server, {
        path: '/Embed/Flac/song.flac',
        embedInTracks: ['/Embed/Flac/song.flac'],
        body: MINIMAL_JPEG,
      });
      assert.equal(res.status, 200);
      const json = (await res.json()) as T.WriteFolderArtworkResponse;
      assert.deepEqual(json.tracksEmbedded, {
        updatedTracks: ['/Embed/Flac/song.flac'],
        errors: [],
      });

      const after = await snapshotFlac(path);
      assertAudioAndStructureUntouched(before, after);
      assert.deepEqual(after.comments, before.comments);
      assert.deepEqual(after.pictureTypes, [3]);
      const meta = await parseFile(path);
      assert.equal(meta.common.picture?.length, 1);
      assert.equal(meta.common.picture?.[0].format, 'image/jpeg');
      assert.deepEqual(Buffer.from(meta.common.picture![0].data), MINIMAL_JPEG);
      await assertDecodesCleanly(path);
      await assertFlacVerifies(path);
    }),
  );

  it(
    'reports per-track failures without skipping the good tracks',
    withLogs([], async () => {
      const dir = join(server.mountDir, 'Embed', 'Partial');
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'ok.mp3'), buildMp3WithTags({ title: 'OK' }));
      await writeFile(join(dir, 'note.txt'), Buffer.from('not an mp3'));

      const res = await postFolderArtwork(server, {
        path: '/Embed/Partial/ok.mp3',
        embedInTracks: [
          '/Embed/Partial/ok.mp3',
          '/Embed/Partial/note.txt',
          '/Embed/Partial/missing.mp3',
        ],
        body: MINIMAL_JPEG,
      });
      assert.equal(res.status, 200);
      const json = (await res.json()) as T.WriteFolderArtworkResponse;
      assert.deepEqual(json.tracksEmbedded?.updatedTracks, [
        '/Embed/Partial/ok.mp3',
      ]);
      assert.equal(json.tracksEmbedded?.errors.length, 2);
      const byPath = Object.fromEntries(
        (json.tracksEmbedded?.errors ?? []).map((e) => [e.path, e.message]),
      );
      assert.match(
        byPath['/Embed/Partial/note.txt'],
        /Only MP3, M4A, and FLAC files/,
      );
      assert.match(byPath['/Embed/Partial/missing.mp3'], /File not found/);

      const meta = await parseFile(join(dir, 'ok.mp3'));
      assert.equal(meta.common.picture?.length, 1);
    }),
  );

  it(
    'ignores an embed list when no image body is supplied',
    withLogs([], async () => {
      const dir = join(server.mountDir, 'Embed', 'NoBody');
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, '01.mp3'),
        buildMp3WithTags({ title: 'One', apic: MINIMAL_JPEG }),
      );

      const res = await postFolderArtwork(server, {
        path: '/Embed/NoBody/01.mp3',
        embedInTracks: ['/Embed/NoBody/01.mp3'],
      });
      assert.equal(res.status, 200);
      const json = (await res.json()) as T.WriteFolderArtworkResponse;
      assert.equal(json.folderArtwork.path, '/Embed/NoBody/Folder.jpg');
      assert.equal(json.tracksEmbedded, undefined);
    }),
  );
});

describe('POST /music/artwork/embed — embed an existing folder image', () => {
  let server: TestServer;
  before(async () => {
    server = await createTestServer((app, mountPath) => {
      app.use('/music', musicRoute(mountPath));
    });
  });
  after(() => server.close());

  async function embed(body: unknown) {
    return fetch(`${server.baseUrl}/music/artwork/embed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  it(
    'writes the folder image into every listed track',
    withLogs([], async () => {
      const dir = join(server.mountDir, 'Sync', 'Album');
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'Folder.jpg'), LARGE_JPEG);
      const seeded = buildMp3WithTags({ title: 'Song', album: 'Album' });
      await writeFile(join(dir, '01.mp3'), seeded);
      await writeFile(join(dir, '02.mp3'), seeded);
      const audioBefore = getBytesAfterId3(seeded);

      const res = await embed({
        folderArtworkPath: '/Sync/Album/Folder.jpg',
        trackPaths: ['/Sync/Album/01.mp3', '/Sync/Album/02.mp3'],
      });
      assert.equal(res.status, 200);
      const json = (await res.json()) as T.EmbedFolderArtworkResponse;
      assert.deepEqual(json.updated, [
        '/Sync/Album/01.mp3',
        '/Sync/Album/02.mp3',
      ]);
      assert.deepEqual(json.errors, []);

      for (const name of ['01.mp3', '02.mp3']) {
        const bytes = await readFile(join(dir, name));
        const meta = await parseFile(join(dir, name));
        assert.equal(
          Buffer.compare(
            Buffer.from(meta.common.picture?.[0].data ?? []),
            LARGE_JPEG,
          ),
          0,
          `${name} embedded bytes match the folder image`,
        );
        assert.equal(meta.common.title, 'Song', `${name} kept its title`);
        assert.equal(
          Buffer.compare(getBytesAfterId3(bytes), audioBefore),
          0,
          `${name} audio payload is untouched`,
        );
      }
    }),
  );

  it(
    'embeds the folder image into m4a tracks, replacing an existing cover',
    withLogs([], async () => {
      const dir = join(server.mountDir, 'Sync', 'Mixed');
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'Folder.jpg'), LARGE_JPEG);
      await writeFile(join(dir, '01.mp3'), buildMp3WithTags({ title: 'Song' }));
      await copyM4aFixture('itunes-tight', join(dir, '02.m4a'));
      const m4aPath = join(dir, '02.m4a');

      const bigImage = await makeImage(join(dir, 'big.jpg'));
      for (const image of [MINIMAL_JPEG, bigImage]) {
        await writeFile(join(dir, 'Folder.jpg'), image);
        const before = await snapshotM4a(m4aPath);
        const res = await embed({
          folderArtworkPath: '/Sync/Mixed/Folder.jpg',
          trackPaths: ['/Sync/Mixed/01.mp3', '/Sync/Mixed/02.m4a'],
        });
        assert.equal(res.status, 200);
        const json = (await res.json()) as T.EmbedFolderArtworkResponse;
        assert.deepEqual(json.updated, [
          '/Sync/Mixed/01.mp3',
          '/Sync/Mixed/02.m4a',
        ]);
        assert.deepEqual(json.errors, []);

        assertOnlyTheseAtomsChanged(before, await snapshotM4a(m4aPath), [
          'covr',
        ]);
        const meta = await parseFile(m4aPath);
        assert.equal(meta.common.picture?.length, 1);
        assert.deepEqual(Buffer.from(meta.common.picture![0].data), image);
        await assertDecodesCleanly(m4aPath);
      }
      const meta = await parseFile(join(dir, '01.mp3'));
      assert.equal(meta.common.picture?.length, 1);
    }),
  );

  it(
    'reports per-track failures without skipping the good tracks',
    withLogs([], async () => {
      const dir = join(server.mountDir, 'Sync', 'Partial');
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'Folder.jpg'), MINIMAL_JPEG);
      await writeFile(join(dir, 'ok.mp3'), buildMp3WithTags({ title: 'OK' }));
      await writeFile(join(dir, 'notes.txt'), Buffer.from('not audio'));

      const res = await embed({
        folderArtworkPath: '/Sync/Partial/Folder.jpg',
        trackPaths: [
          '/Sync/Partial/ok.mp3',
          '/Sync/Partial/notes.txt',
          '/Sync/Partial/missing.mp3',
        ],
      });
      assert.equal(res.status, 200);
      const json = (await res.json()) as T.EmbedFolderArtworkResponse;
      assert.deepEqual(json.updated, ['/Sync/Partial/ok.mp3']);
      assert.equal(json.errors.length, 2);
      assert.deepEqual(json.errors.map((e) => e.path).sort(), [
        '/Sync/Partial/missing.mp3',
        '/Sync/Partial/notes.txt',
      ]);

      const meta = await parseFile(join(dir, 'ok.mp3'));
      assert.equal(meta.common.picture?.length, 1);
    }),
  );

  it(
    'marks embedded tracks in the durable index without a rescan',
    withLogs([], async () => {
      const dir = join(server.mountDir, 'Sync', 'Indexed');
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'Folder.jpg'), MINIMAL_JPEG);
      await writeFile(join(dir, '01.mp3'), buildMp3WithTags({ title: 'One' }));
      await scan(server);

      const res = await embed({
        folderArtworkPath: '/Sync/Indexed/Folder.jpg',
        trackPaths: ['/Sync/Indexed/01.mp3'],
      });
      assert.equal(res.status, 200);

      const index = JSON.parse(
        await readFile(join(server.mountDir, '.music-index.json'), 'utf-8'),
      ) as { tracks: Array<Record<string, unknown>> };
      const track = index.tracks.find((t) => t.path === '/Sync/Indexed/01.mp3');
      assert.equal(track?.hasEmbeddedArtwork, true);
    }),
  );

  it(
    'returns 404 when the folder artwork file is missing',
    withLogs(['Folder artwork file not found.'], async () => {
      const res = await embed({
        folderArtworkPath: '/Sync/Nope/Folder.jpg',
        trackPaths: ['/Sync/Nope/01.mp3'],
      });
      assert.equal(res.status, 404);
    }),
  );

  it(
    'returns 400 for an empty trackPaths array',
    withLogs(['Missing or empty trackPaths array.'], async () => {
      const dir = join(server.mountDir, 'Sync', 'Empty');
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'Folder.jpg'), MINIMAL_JPEG);

      const res = await embed({
        folderArtworkPath: '/Sync/Empty/Folder.jpg',
        trackPaths: [],
      });
      assert.equal(res.status, 400);
    }),
  );
});

describe('POST /music/artwork/embedded/remove — strip embedded pictures', () => {
  let server: TestServer;
  before(async () => {
    server = await createTestServer((app, mountPath) => {
      app.use('/music', musicRoute(mountPath));
    });
  });
  after(() => server.close());

  async function removeEmbedded(path: string) {
    return fetch(
      `${server.baseUrl}/music/artwork/embedded/remove?path=${encodeURIComponent(
        path,
      )}`,
      { method: 'POST' },
    );
  }

  it(
    'removes the APIC frame while keeping other tags and audio intact',
    withLogs([], async () => {
      const dir = join(server.mountDir, 'Strip', 'Album');
      await mkdir(dir, { recursive: true });
      const seeded = buildMp3WithTags({
        title: 'Song',
        artist: 'Band',
        album: 'Album',
        apic: LARGE_JPEG,
      });
      await writeFile(join(dir, '01.mp3'), seeded);
      const audioBefore = getBytesAfterId3(seeded);

      const before = await parseFile(join(dir, '01.mp3'));
      assert.equal(before.common.picture?.length, 1);

      const res = await removeEmbedded('/Strip/Album/01.mp3');
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ok: true });

      const bytes = await readFile(join(dir, '01.mp3'));
      const meta = await parseFile(join(dir, '01.mp3'));
      assert.equal(meta.common.picture?.length ?? 0, 0, 'picture is gone');
      assert.equal(meta.common.title, 'Song', 'kept its title');
      assert.equal(meta.common.artist, 'Band', 'kept its artist');
      assert.equal(meta.common.album, 'Album', 'kept its album');
      assert.equal(
        Buffer.compare(getBytesAfterId3(bytes), audioBefore),
        0,
        'audio payload is untouched',
      );
    }),
  );

  it(
    'clears hasEmbeddedArtwork in the durable index without a rescan',
    withLogs([], async () => {
      const dir = join(server.mountDir, 'Strip', 'Indexed');
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, '01.mp3'),
        buildMp3WithTags({ title: 'One', apic: MINIMAL_JPEG }),
      );
      await scan(server);

      const res = await removeEmbedded('/Strip/Indexed/01.mp3');
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ok: true });

      const index = JSON.parse(
        await readFile(join(server.mountDir, '.music-index.json'), 'utf-8'),
      ) as { tracks: Array<Record<string, unknown>> };
      const track = index.tracks.find(
        (t) => t.path === '/Strip/Indexed/01.mp3',
      );
      assert.equal(track?.hasEmbeddedArtwork, false);
    }),
  );

  it(
    'succeeds as a no-op when the track carries no embedded picture',
    withLogs([], async () => {
      const dir = join(server.mountDir, 'Strip', 'Bare');
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, '01.mp3'), buildMp3WithTags({ title: 'Bare' }));

      const res = await removeEmbedded('/Strip/Bare/01.mp3');
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ok: true });

      const meta = await parseFile(join(dir, '01.mp3'));
      assert.equal(meta.common.picture?.length ?? 0, 0);
      assert.equal(meta.common.title, 'Bare', 'kept its title');
    }),
  );

  it(
    'embeds and removes an mp3 cover, changing only the picture',
    withLogs([], async () => {
      const dir = join(server.mountDir, 'Strip', 'Mp3');
      await mkdir(dir, { recursive: true });
      const bare = join(dir, 'bare.tmp');
      const path = join(dir, '01.mp3');
      await makeBareMp3(bare);
      await makeTaggedMp3(bare, path, { version: 3, id3v1: true });
      await rm(bare);
      const original = await snapshotMp3(path);
      const pngImage = await makeImage(join(dir, 'Folder.png'));

      const embedRes = await fetch(`${server.baseUrl}/music/artwork/embed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          folderArtworkPath: '/Strip/Mp3/Folder.png',
          trackPaths: ['/Strip/Mp3/01.mp3'],
        }),
      });
      assert.deepEqual((await embedRes.json()).updated, ['/Strip/Mp3/01.mp3']);
      const embedded = await snapshotMp3(path);
      assertOnlyTheseFramesChanged(original, embedded, ['APIC']);
      const meta = await parseFile(path);
      assert.equal(meta.common.picture?.[0].format, 'image/png');
      assert.deepEqual(Buffer.from(meta.common.picture![0].data), pngImage);
      await assertDecodesCleanly(path);

      const res = await removeEmbedded('/Strip/Mp3/01.mp3');
      assert.equal(res.status, 200);
      const stripped = await snapshotMp3(path);
      assertOnlyTheseFramesChanged(original, stripped, []);
      assert.deepEqual(stripped.frames, original.frames);
      assert.equal((await parseFile(path)).common.picture?.length ?? 0, 0);
      await assertDecodesCleanly(path);
    }),
  );

  it(
    'removes every flac picture and keeps the tags and audio',
    withLogs([], async () => {
      const dir = join(server.mountDir, 'Strip', 'Flac');
      await mkdir(dir, { recursive: true });
      const path = join(dir, '01.flac');
      await copyFlacFixture('flac-rich', path);
      const original = await snapshotFlac(path);
      assert.deepEqual(original.pictureTypes, [3]);

      const res = await removeEmbedded('/Strip/Flac/01.flac');
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ok: true });

      const after = await snapshotFlac(path);
      assertAudioAndStructureUntouched(original, after);
      assert.deepEqual(after.comments, original.comments);
      assert.deepEqual(after.pictureTypes, []);
      assert.equal((await parseFile(path)).common.picture?.length ?? 0, 0);
      await assertDecodesCleanly(path);
      await assertFlacVerifies(path);
    }),
  );

  it(
    'leaves a flac without pictures byte for byte unchanged',
    withLogs([], async () => {
      const dir = join(server.mountDir, 'Strip', 'FlacBare');
      await mkdir(dir, { recursive: true });
      const path = join(dir, '01.flac');
      await copyFlacFixture('tagged', path);
      const bytes = await readFile(path);

      const res = await removeEmbedded('/Strip/FlacBare/01.flac');

      assert.equal(res.status, 200);
      assert.deepEqual(await readFile(path), bytes);
      assert.deepEqual(await readdir(dir), ['01.flac']);
    }),
  );

  it(
    'removes an m4a cover and restores the original tags exactly',
    withLogs([], async () => {
      const dir = join(server.mountDir, 'Strip', 'M4a');
      await mkdir(dir, { recursive: true });
      const path = join(dir, '01.m4a');
      await copyM4aFixture('itunes-padded', path);
      const original = await snapshotM4a(path);
      const pngImage = await makeImage(join(dir, 'Folder.png'));
      const embedRes = await fetch(`${server.baseUrl}/music/artwork/embed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          folderArtworkPath: '/Strip/M4a/Folder.png',
          trackPaths: ['/Strip/M4a/01.m4a'],
        }),
      });
      assert.deepEqual((await embedRes.json()).updated, ['/Strip/M4a/01.m4a']);
      const embedded = await parseFile(path);
      assert.equal(embedded.common.picture?.[0].format, 'image/png');
      assert.deepEqual(Buffer.from(embedded.common.picture![0].data), pngImage);

      const res = await removeEmbedded('/Strip/M4a/01.m4a');
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ok: true });

      const after = await snapshotM4a(path);
      assertOnlyTheseAtomsChanged(original, after, []);
      assert.deepEqual([...after.ilst], [...original.ilst]);
      assert.equal((await parseFile(path)).common.picture?.length ?? 0, 0);
      await assertDecodesCleanly(path);
    }),
  );

  it(
    'leaves an m4a without a cover byte for byte unchanged',
    withLogs([], async () => {
      const dir = join(server.mountDir, 'Strip', 'M4aBare');
      await mkdir(dir, { recursive: true });
      const path = join(dir, '01.m4a');
      await copyM4aFixture('tagged', path);
      const bytes = await readFile(path);

      const res = await removeEmbedded('/Strip/M4aBare/01.m4a');

      assert.equal(res.status, 200);
      assert.deepEqual(await readFile(path), bytes);
      assert.deepEqual(await readdir(dir), ['01.m4a']);
    }),
  );

  it(
    'returns 400 when the path query parameter is missing',
    withLogs(['Missing path query parameter.'], async () => {
      const res = await fetch(
        `${server.baseUrl}/music/artwork/embedded/remove`,
        { method: 'POST' },
      );
      assert.equal(res.status, 400);
    }),
  );

  it(
    'returns 400 for a non-MP3 path',
    withLogs(
      ['Only MP3, M4A, and FLAC files are supported for artwork removal.'],
      async () => {
        const dir = join(server.mountDir, 'Strip', 'NotAudio');
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, 'notes.txt'), Buffer.from('not audio'));

        const res = await removeEmbedded('/Strip/NotAudio/notes.txt');
        assert.equal(res.status, 400);
      },
    ),
  );
});

describe('POST /music/artwork/remove — delete the folder image', () => {
  let server: TestServer;
  before(async () => {
    server = await createTestServer((app, mountPath) => {
      app.use('/music', musicRoute(mountPath));
    });
  });
  after(() => server.close());

  async function removeFolderArtwork(path: string) {
    return fetch(
      `${server.baseUrl}/music/artwork/remove?path=${encodeURIComponent(path)}`,
      { method: 'POST' },
    );
  }

  it(
    'unlinks every recognized folder-artwork variant and clears the index',
    withLogs([], async () => {
      const dir = join(server.mountDir, 'Del', 'Album');
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, '01.mp3'),
        buildMp3WithTags({ title: 'One', album: 'Album' }),
      );
      await writeFile(join(dir, 'Folder.jpg'), LARGE_JPEG);
      await writeFile(join(dir, 'cover.png'), LARGE_PNG);
      await scan(server);

      const res = await removeFolderArtwork('/Del/Album/01.mp3');
      assert.equal(res.status, 200);
      const json = (await res.json()) as { removed: string[] };
      assert.deepEqual(json.removed.sort(), [
        '/Del/Album/Folder.jpg',
        '/Del/Album/cover.png',
      ]);

      assert.deepEqual(await readdir(dir), ['01.mp3']);

      const index = JSON.parse(
        await readFile(join(server.mountDir, '.music-index.json'), 'utf-8'),
      ) as {
        tracks: Array<
          Pick<
            T.TrackMetadata,
            | 'path'
            | 'folderArtworkPath'
            | 'folderArtworkFingerprint'
            | 'folderArtworkSize'
          >
        >;
      };
      const track = index.tracks.find((t) => t.path === '/Del/Album/01.mp3');
      assert.equal(track?.folderArtworkPath, null);
      assert.equal(track?.folderArtworkFingerprint, null);
      assert.equal(track?.folderArtworkSize, null);
    }),
  );

  it(
    'is idempotent when there is nothing to remove',
    withLogs([], async () => {
      const dir = join(server.mountDir, 'Del', 'Bare');
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, '01.mp3'), buildMp3WithTags({ title: 'One' }));

      const res = await removeFolderArtwork('/Del/Bare/01.mp3');
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { removed: [] });
    }),
  );

  it(
    'returns 400 when the path query parameter is missing',
    withLogs(['Missing path query parameter.'], async () => {
      const res = await fetch(`${server.baseUrl}/music/artwork/remove`, {
        method: 'POST',
      });
      assert.equal(res.status, 400);
    }),
  );
});

describe('POST /music/artwork — end to end with a library scan', () => {
  let server: TestServer;
  before(async () => {
    server = await createTestServer((app, mountPath) => {
      app.use('/music', musicRoute(mountPath));
    });
  });
  after(() => server.close());

  it(
    'a fresh scan resolves folderArtworkPath to the upload and serves its exact bytes',
    withLogs([], async () => {
      const dir = join(server.mountDir, 'Scan', 'Album');
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, '01.mp3'), buildMp3WithTags({ title: 'One' }));
      await writeFile(join(dir, '02.mp3'), buildMp3WithTags({ title: 'Two' }));
      // Stale art the scanner would otherwise prefer over Folder.jpg.
      await writeFile(join(dir, 'cover.jpg'), Buffer.from('STALE ART'));

      const post = await postFolderArtwork(server, {
        path: '/Scan/Album/01.mp3',
        embedInTracks: ['/Scan/Album/01.mp3', '/Scan/Album/02.mp3'],
        body: LARGE_JPEG,
      });
      assert.equal(post.status, 200);
      const { folderArtwork } =
        (await post.json()) as T.WriteFolderArtworkResponse;

      const index = await scan(server);
      const albumTracks = index.tracks.filter((t) =>
        t.path.startsWith('/Scan/Album/'),
      );
      assert.equal(albumTracks.length, 2);
      for (const track of albumTracks) {
        assert.equal(track.folderArtworkPath, '/Scan/Album/Folder.jpg');
        assert.equal(track.folderArtworkFingerprint, folderArtwork.fingerprint);
        assert.equal(track.folderArtworkSize, LARGE_JPEG.length);
      }

      const artRes = await fetch(
        `${server.baseUrl}/music/artwork?path=${encodeURIComponent(
          '/Scan/Album/Folder.jpg',
        )}`,
      );
      assert.equal(artRes.status, 200);
      const servedBytes = Buffer.from(await artRes.arrayBuffer());
      assert.equal(Buffer.compare(servedBytes, LARGE_JPEG), 0);
    }),
  );

  it(
    'patches the durable index so the artwork survives without a rescan',
    withLogs([], async () => {
      const dir = join(server.mountDir, 'Persist', 'Album');
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, '01.mp3'), buildMp3WithTags({ title: 'One' }));
      await writeFile(join(dir, '02.mp3'), buildMp3WithTags({ title: 'Two' }));

      await scan(server);

      const post = await postFolderArtwork(server, {
        path: '/Persist/Album/01.mp3',
        embedInTracks: ['/Persist/Album/01.mp3'],
        body: LARGE_JPEG,
      });
      assert.equal(post.status, 200);
      const { folderArtwork } =
        (await post.json()) as T.WriteFolderArtworkResponse;

      // Read the on-disk index directly — no rescan.
      const index = JSON.parse(
        await readFile(join(server.mountDir, '.music-index.json'), 'utf-8'),
      ) as { tracks: Array<Record<string, unknown>> };
      const persisted = index.tracks.filter((t) =>
        String(t.path).startsWith('/Persist/Album/'),
      );
      assert.equal(persisted.length, 2);
      for (const track of persisted) {
        assert.equal(track.folderArtworkPath, '/Persist/Album/Folder.jpg');
        assert.equal(track.folderArtworkFingerprint, folderArtwork.fingerprint);
        assert.equal(track.folderArtworkSize, LARGE_JPEG.length);
      }
      assert.equal(
        persisted.find((t) => t.path === '/Persist/Album/01.mp3')
          ?.hasEmbeddedArtwork,
        true,
      );
    }),
  );

  it(
    'restamps the durable index when the artwork is replaced at the same path',
    withLogs([], async () => {
      const dir = join(server.mountDir, 'Replace', 'Album');
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, '01.mp3'), buildMp3WithTags({ title: 'One' }));
      await scan(server);

      const first = await postFolderArtwork(server, {
        path: '/Replace/Album/01.mp3',
        body: LARGE_JPEG,
      });
      const second = await postFolderArtwork(server, {
        path: '/Replace/Album/01.mp3',
        body: MINIMAL_JPEG,
      });
      const before = ((await first.json()) as T.WriteFolderArtworkResponse)
        .folderArtwork;
      const after = ((await second.json()) as T.WriteFolderArtworkResponse)
        .folderArtwork;
      assert.equal(after.path, before.path);
      assert.notEqual(after.fingerprint, before.fingerprint);

      const index = JSON.parse(
        await readFile(join(server.mountDir, '.music-index.json'), 'utf-8'),
      ) as { tracks: T.TrackMetadata[] };
      const track = index.tracks.find(
        (t) => t.path === '/Replace/Album/01.mp3',
      );
      assert.equal(track?.folderArtworkFingerprint, after.fingerprint);
      assert.equal(track?.folderArtworkSize, MINIMAL_JPEG.length);
    }),
  );
});
