import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { act } from 'react';
import * as React from 'react';
import { MemoryRouter } from 'react-router-dom';
import { Provider } from 'react-redux';
import { createStore } from 'frontend/store/create-store';
import { A, T, $ } from 'frontend';
import { AppRoutes } from 'frontend/components/App';
import fetchMock from '@fetch-mock/jest';
import { MUSIC_INDEX_VERSION } from 'shared/music';

const FAKE_SERVER: T.FileStoreServer = {
  id: 'test-music',
  url: 'http://fake-music',
  name: 'Test Music',
  storeType: 'music',
};

const TRACKS: T.TrackMetadata[] = [
  {
    path: '/music/a.mp3',
    title: 'Song A',
    artist: 'Artist A',
    albumArtist: null,
    composer: null,
    album: 'Album A',
    genre: 'Rock',
    year: null,
    preferComposerGrouping: null,
    track: 1,
    disc: null,
    duration: 180,
    size: 1024,
    mtime: '2024-01-01T00:00:00Z',
    folderArtworkPath: null,
    folderArtworkFingerprint: null,
    folderArtworkSize: null,
    hasEmbeddedArtwork: false,
  },
  {
    path: '/music/b.mp3',
    title: 'Song B',
    artist: 'Artist B',
    albumArtist: null,
    composer: null,
    album: 'Album A',
    genre: 'Rock',
    year: null,
    preferComposerGrouping: null,
    track: 2,
    disc: null,
    duration: 200,
    size: 2048,
    mtime: '2024-01-01T00:00:00Z',
    folderArtworkPath: null,
    folderArtworkFingerprint: null,
    folderArtworkSize: null,
    hasEmbeddedArtwork: false,
  },
  {
    path: '/music/c.mp3',
    title: 'Song C',
    artist: 'Artist A',
    albumArtist: null,
    composer: null,
    album: 'Album B',
    genre: 'Jazz',
    year: null,
    preferComposerGrouping: null,
    track: 1,
    disc: null,
    duration: 240,
    size: 3072,
    mtime: '2024-01-01T00:00:00Z',
    folderArtworkPath: null,
    folderArtworkFingerprint: null,
    folderArtworkSize: null,
    hasEmbeddedArtwork: false,
  },
];

beforeEach(() => {
  jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600);
  jest.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(800);
});

function mockPlatform(platform: string) {
  jest.spyOn(window.navigator, 'platform', 'get').mockReturnValue(platform);
}

function setup(tracks = TRACKS, revealLabel: string | null = 'Show in Finder') {
  const store = createStore();
  store.dispatch(A.addFileStoreServer(FAKE_SERVER));

  fetchMock.get(`${FAKE_SERVER.url}/music/music-index`, {
    body: JSON.stringify({
      version: MUSIC_INDEX_VERSION,
      scannedAt: '2024-01-01T00:00:00Z',
      tracks,
    }),
    status: 200,
  });
  fetchMock.get(new RegExp(`${FAKE_SERVER.url}/music/track-tags`), {
    body: JSON.stringify({ blocks: [], resolved: {} }),
    status: 200,
  });
  fetchMock.get(`${FAKE_SERVER.url}/file-store/`, {
    body: JSON.stringify({ routes: [], revealLabel }),
    status: 200,
  });

  render(
    <MemoryRouter initialEntries={[`/${FAKE_SERVER.id}/music`]}>
      <Provider store={store as any}>
        <AppRoutes />
      </Provider>
    </MemoryRouter>,
  );

  return { store };
}

describe('track right-click context menu', () => {
  it('shows "Play" when no tracks are selected', async () => {
    setup();
    const trackA = await screen.findByText('Song A');
    await act(async () => {
      fireEvent.contextMenu(trackA);
    });
    await screen.findByRole('button', { name: 'Play' });
  });

  it('shows "Play" when only one track is selected', async () => {
    const { store } = setup();
    await act(async () => {
      store.dispatch(A.setMusicSelectedTracks(['/music/a.mp3']));
    });
    const trackA = await screen.findByText('Song A');
    await act(async () => {
      fireEvent.contextMenu(trackA);
    });
    await screen.findByRole('button', { name: 'Play' });
  });

  it('shows "Play" when multiple tracks are selected', async () => {
    const { store } = setup();
    await act(async () => {
      store.dispatch(
        A.setMusicSelectedTracks(['/music/a.mp3', '/music/b.mp3']),
      );
    });
    const trackA = await screen.findByText('Song A');
    await act(async () => {
      fireEvent.contextMenu(trackA);
    });
    await screen.findByRole('button', { name: 'Play' });
  });

  it('clicking "Play" loads the right-clicked track and queues all tracks', async () => {
    const { store } = setup();
    const trackB = await screen.findByText('Song B');
    await act(async () => {
      fireEvent.contextMenu(trackB);
    });
    const playButton = await screen.findByRole('button', {
      name: 'Play',
    });
    await act(async () => {
      fireEvent.click(playButton);
    });
    const state = store.getState();
    expect($.getMusicPlaybackTrackPath(state)).toBe('/music/b.mp3');
    expect($.getMusicPlaybackQueue(state).map((t) => t.path)).toEqual([
      '/music/a.mp3',
      '/music/b.mp3',
      '/music/c.mp3',
    ]);
  });

  it('clicking "Play" loads the first selected track and queues only selected tracks', async () => {
    const { store } = setup();
    await act(async () => {
      store.dispatch(
        A.setMusicSelectedTracks(['/music/b.mp3', '/music/c.mp3']),
      );
    });
    const trackA = await screen.findByText('Song A');
    await act(async () => {
      fireEvent.contextMenu(trackA);
    });
    const playButton = await screen.findByRole('button', {
      name: 'Play',
    });
    await act(async () => {
      fireEvent.click(playButton);
    });
    const state = store.getState();
    expect($.getMusicPlaybackTrackPath(state)).toBe('/music/b.mp3');
    expect($.getMusicPlaybackQueue(state).map((t) => t.path)).toEqual([
      '/music/b.mp3',
      '/music/c.mp3',
    ]);
  });

  it('"Show in Files" is shown for single-track selection and focuses the file', async () => {
    const { store } = setup();
    const trackB = await screen.findByText('Song B');
    await act(async () => {
      fireEvent.contextMenu(trackB);
    });
    const showButton = await screen.findByRole('button', {
      name: 'Show in Files',
    });
    await act(async () => {
      fireEvent.click(showButton);
    });
    const state = store.getState();
    expect($.getFileFocusByPath(state)).toMatchObject({
      '/music': 'b.mp3',
    });
  });

  it('shows the server-provided reveal label and reveals the file when clicked', async () => {
    const requests: Array<{ path: string }> = [];
    fetchMock.post(
      `${FAKE_SERVER.url}/file-store/reveal`,
      ({ options }: any) => {
        requests.push(JSON.parse(options.body));
        return { body: JSON.stringify({ ok: true }), status: 200 };
      },
    );
    setup(TRACKS, 'Show in Finder');
    const trackB = await screen.findByText('Song B');
    await act(async () => {
      fireEvent.contextMenu(trackB);
    });
    const showButton = await screen.findByRole('button', {
      name: 'Show in Finder',
    });
    await act(async () => {
      fireEvent.click(showButton);
    });
    expect(requests).toEqual([{ path: '/music/b.mp3' }]);
  });

  it('does not show a reveal item when the server reports no file manager launcher', async () => {
    setup(TRACKS, null);
    const trackB = await screen.findByText('Song B');
    await act(async () => {
      fireEvent.contextMenu(trackB);
    });
    await screen.findByRole('button', { name: 'Show in Files' });
    expect(screen.queryByRole('button', { name: 'Show in Finder' })).toBeNull();
  });

  it('"Show in Files" is not shown for multi-track selection', async () => {
    const { store } = setup();
    await act(async () => {
      store.dispatch(
        A.setMusicSelectedTracks(['/music/a.mp3', '/music/b.mp3']),
      );
    });
    const trackA = await screen.findByText('Song A');
    await act(async () => {
      fireEvent.contextMenu(trackA);
    });
    await screen.findByRole('button', { name: 'Play' });
    expect(screen.queryByRole('button', { name: 'Show in Files' })).toBeNull();
  });

  it('shows "Edit" for multi-track selection', async () => {
    const { store } = setup();
    await act(async () => {
      store.dispatch(
        A.setMusicSelectedTracks(['/music/a.mp3', '/music/b.mp3']),
      );
    });
    const trackA = await screen.findByText('Song A');
    await act(async () => {
      fireEvent.contextMenu(trackA);
    });
    await screen.findByRole('button', { name: 'Edit' });
  });

  it('shows shortcut hints without changing menu item names', async () => {
    mockPlatform('Win32');
    setup();
    const trackA = await screen.findByText('Song A');
    await act(async () => {
      fireEvent.contextMenu(trackA);
    });

    await screen.findByRole('button', { name: 'Edit' });
    await screen.findByRole('button', { name: 'Show in Files' });
    await screen.findByRole('button', { name: 'Show in Finder' });
    screen.getByText('Enter');
    screen.getByText('Ctrl E');
    screen.getByText('Ctrl Enter');
    screen.getByText('Ctrl Shift Enter');
    expect(screen.queryByText('⌘ E')).toBeNull();
  });

  it('shows the edit shortcut hint for multi-track selection', async () => {
    mockPlatform('MacIntel');
    const { store } = setup();
    await act(async () => {
      store.dispatch(
        A.setMusicSelectedTracks(['/music/a.mp3', '/music/b.mp3']),
      );
    });
    const trackA = await screen.findByText('Song A');
    await act(async () => {
      fireEvent.contextMenu(trackA);
    });

    await screen.findByRole('button', { name: 'Edit' });
    screen.getByText('⌘ E');
    expect(screen.queryByText('Ctrl E')).toBeNull();
  });

  it('shows "Delete" for a single track and deletes it after confirming', async () => {
    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(true);
    try {
      fetchMock.post(`${FAKE_SERVER.url}/music/delete-tracks`, {
        body: JSON.stringify({
          deleted: ['/music/b.mp3'],
          errors: [],
          index: { status: 'updated', message: null },
        }),
        status: 200,
      });
      const { store } = setup();
      const trackB = await screen.findByText('Song B');
      await act(async () => {
        fireEvent.contextMenu(trackB);
      });
      const deleteButton = await screen.findByRole('button', {
        name: 'Delete',
      });
      await act(async () => {
        fireEvent.click(deleteButton);
      });

      expect(confirmSpy).toHaveBeenCalledWith(
        'Are you sure you want to delete Song B?',
      );
      await waitFor(() => {
        expect($.getMusicTracks(store.getState()).map((t) => t.path)).toEqual([
          '/music/a.mp3',
          '/music/c.mp3',
        ]);
      });
      await screen.findByText('b.mp3', { selector: 'code' });
    } finally {
      confirmSpy.mockRestore();
    }
  });

  it('shows "Delete" for a multi-track selection and deletes them after confirming', async () => {
    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(true);
    try {
      fetchMock.post(`${FAKE_SERVER.url}/music/delete-tracks`, {
        body: JSON.stringify({
          deleted: ['/music/a.mp3', '/music/b.mp3'],
          errors: [],
          index: { status: 'updated', message: null },
        }),
        status: 200,
      });
      const { store } = setup();
      await act(async () => {
        store.dispatch(
          A.setMusicSelectedTracks(['/music/a.mp3', '/music/b.mp3']),
        );
      });
      const trackA = await screen.findByText('Song A');
      await act(async () => {
        fireEvent.contextMenu(trackA);
      });
      const deleteButton = await screen.findByRole('button', {
        name: 'Delete',
      });
      await act(async () => {
        fireEvent.click(deleteButton);
      });

      expect(confirmSpy).toHaveBeenCalledWith(
        'Are you sure you want to delete these 2 tracks?',
      );
      await screen.findByText('Deleted 2 tracks.');
      expect($.getMusicTracks(store.getState()).map((t) => t.path)).toEqual([
        '/music/c.mp3',
      ]);
    } finally {
      confirmSpy.mockRestore();
    }
  });

  it('does not delete when the confirm prompt is dismissed', async () => {
    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(false);
    try {
      const { store } = setup();
      const trackB = await screen.findByText('Song B');
      await act(async () => {
        fireEvent.contextMenu(trackB);
      });
      const deleteButton = await screen.findByRole('button', {
        name: 'Delete',
      });
      await act(async () => {
        fireEvent.click(deleteButton);
      });

      expect(confirmSpy).toHaveBeenCalled();
      expect($.getMusicTracks(store.getState()).map((t) => t.path)).toEqual([
        '/music/a.mp3',
        '/music/b.mp3',
        '/music/c.mp3',
      ]);
    } finally {
      confirmSpy.mockRestore();
    }
  });
});

describe('filter panel context menu and shortcuts', () => {
  async function filterToRock() {
    await screen.findByText('Song A');
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: 'Rock' }));
    });
  }

  it('right-clicking a filter panel offers the actions for the filtered tracks', async () => {
    const { store } = setup();
    await filterToRock();

    await act(async () => {
      fireEvent.contextMenu(screen.getByRole('listbox', { name: 'genre' }));
    });
    await screen.findByRole('button', { name: 'Batch Edit' });
    expect($.getMusicSelectedTrackPaths(store.getState())).toEqual([
      '/music/a.mp3',
      '/music/b.mp3',
    ]);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    });
    const state = store.getState();
    expect($.getMusicPlaybackTrackPath(state)).toBe('/music/a.mp3');
    expect($.getMusicPlaybackQueue(state).map((t) => t.path)).toEqual([
      '/music/a.mp3',
      '/music/b.mp3',
    ]);
  });

  it('escape only dismisses the open context menu, not the filter', async () => {
    const { store } = setup();
    await filterToRock();
    await act(async () => {
      screen.getByRole('listbox', { name: 'genre' }).focus();
      fireEvent.contextMenu(screen.getByRole('listbox', { name: 'genre' }));
    });
    await screen.findByRole('button', { name: 'Play' });

    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'Escape' });
    });

    expect(screen.queryByRole('button', { name: 'Play' })).toBeNull();
    expect($.getMusicPanelSelections(store.getState()).genre).toEqual(['Rock']);

    await act(async () => {
      screen.getByRole('listbox', { name: 'genre' }).focus();
      fireEvent.keyDown(document.body, { key: 'Escape' });
    });
    expect($.getMusicPanelSelections(store.getState()).genre).toBeUndefined();
  });

  it('dismissing the panel menu restores the track selection it replaced', async () => {
    const { store } = setup();
    const trackC = await screen.findByText('Song C');
    await act(async () => {
      fireEvent.click(trackC);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: 'Rock' }));
    });
    await act(async () => {
      fireEvent.contextMenu(screen.getByRole('listbox', { name: 'genre' }));
    });
    await screen.findByRole('button', { name: 'Play' });
    expect($.getMusicSelectedTrackPaths(store.getState())).toEqual([
      '/music/a.mp3',
      '/music/b.mp3',
    ]);

    await act(async () => {
      fireEvent.keyDown(document.body, { key: 'Escape' });
    });

    expect($.getMusicSelectedTrackPaths(store.getState())).toEqual([
      '/music/c.mp3',
    ]);
  });

  it('clicking outside the panel menu restores the track selection it replaced', async () => {
    const { store } = setup();
    const trackC = await screen.findByText('Song C');
    await act(async () => {
      fireEvent.click(trackC);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: 'Rock' }));
    });
    await act(async () => {
      fireEvent.contextMenu(screen.getByRole('listbox', { name: 'genre' }));
    });
    await screen.findByRole('button', { name: 'Play' });

    await act(async () => {
      fireEvent.click(document.body);
    });

    expect($.getMusicSelectedTrackPaths(store.getState())).toEqual([
      '/music/c.mp3',
    ]);
  });

  async function renamePanelItem(panel: string, item: string, value: string) {
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: item }));
    });
    await act(async () => {
      screen.getByRole('listbox', { name: panel }).focus();
      fireEvent.keyDown(document.body, { key: 'F2' });
    });
    const input = await screen.findByDisplayValue(item);
    await act(async () => {
      fireEvent.change(input, { target: { value } });
      fireEvent.keyDown(input, { key: 'Enter' });
    });
  }

  it('f2 renames a genre across every track that has it', async () => {
    fetchMock.post(`${FAKE_SERVER.url}/music/write-track-tags`, {
      body: JSON.stringify({
        updated: ['/music/a.mp3', '/music/b.mp3'],
        errors: [],
        index: { status: 'updated', message: null },
      }),
      status: 200,
    });
    const { store } = setup();
    await screen.findByText('Song A');

    await renamePanelItem('genre', 'Rock', 'Classic Rock');

    await screen.findByRole('option', { name: 'Classic Rock' });
    expect(
      JSON.parse(fetchMock.callHistory.lastCall()?.options.body as string),
    ).toEqual({
      paths: ['/music/a.mp3', '/music/b.mp3'],
      changes: [{ frameId: 'TCON', value: 'Classic Rock' }],
    });
    expect($.getMusicPanelSelections(store.getState()).genre).toEqual([
      'Classic Rock',
    ]);
    expect(screen.queryByRole('option', { name: 'Rock' })).toBeNull();
  });

  async function renameManyTracks(firstResponseDelayMs: number) {
    const manyTracks = Array.from({ length: 25 }, (_, i) => ({
      ...TRACKS[0],
      path: `/music/many-${i}.mp3`,
      title: `Many ${i}`,
    }));
    const progressSeen: Array<T.MessageProgress | undefined> = [];
    const { store } = setup(manyTracks);
    fetchMock.post(
      `${FAKE_SERVER.url}/music/write-track-tags`,
      async ({ options }) => {
        progressSeen.push($.getMessages(store.getState())[0]?.progress);
        if (progressSeen.length === 1) {
          await new Promise((resolve) =>
            setTimeout(resolve, firstResponseDelayMs),
          );
        }
        const { paths } = JSON.parse(options.body as string);
        return {
          body: JSON.stringify({
            updated: paths,
            errors: [],
            index: { status: 'updated', message: null },
          }),
          status: 200,
        };
      },
    );
    await screen.findByText('Many 0');

    await renamePanelItem('genre', 'Rock', 'Classic Rock');

    await screen.findByRole('option', { name: 'Classic Rock' });
    expect($.getMessages(store.getState())).toEqual([]);
    return progressSeen;
  }

  it('shows rename progress once a write is slow, then dismisses it', async () => {
    expect(await renameManyTracks(600)).toEqual([
      undefined,
      { loaded: 10, total: 25 },
      { loaded: 20, total: 25 },
    ]);
  });

  it('never shows rename progress for fast writes', async () => {
    expect(await renameManyTracks(0)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it('keeps concurrent progress messages in place as each one updates', async () => {
    const { store } = setup();
    await screen.findByText('Song A');
    const addProgress = (generation: number, loaded: number) =>
      act(async () => {
        store.dispatch(
          A.addMessage({
            message: `Renaming ${loaded}`,
            progress: { loaded, total: 25 },
            generation,
          }),
        );
      });

    await addProgress(101, 0);
    await addProgress(102, 0);
    await addProgress(101, 10);
    await addProgress(102, 10);

    expect($.getMessages(store.getState()).map((m) => m.generation)).toEqual([
      101, 102,
    ]);
  });

  it('f2 renames every selected panel item to one value and dims the others while editing', async () => {
    fetchMock.post(`${FAKE_SERVER.url}/music/write-track-tags`, {
      body: JSON.stringify({
        updated: ['/music/a.mp3', '/music/b.mp3', '/music/c.mp3'],
        errors: [],
        index: { status: 'updated', message: null },
      }),
      status: 200,
    });
    const { store } = setup();
    await screen.findByText('Song A');
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: 'Rock' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: 'Jazz' }), {
        metaKey: true,
      });
    });
    await act(async () => {
      screen.getByRole('listbox', { name: 'genre' }).focus();
      fireEvent.keyDown(document.body, { key: 'F2' });
    });

    const input = await screen.findByDisplayValue('Jazz');
    expect(
      screen
        .getByRole('option', { name: 'Rock' })
        .classList.contains('renameTarget'),
    ).toBe(true);
    await act(async () => {
      fireEvent.change(input, { target: { value: 'Jazz Rock' } });
      fireEvent.keyDown(input, { key: 'Enter' });
    });

    await screen.findByRole('option', { name: 'Jazz Rock' });
    expect(
      JSON.parse(fetchMock.callHistory.lastCall()?.options.body as string),
    ).toEqual({
      paths: ['/music/a.mp3', '/music/b.mp3', '/music/c.mp3'],
      changes: [{ frameId: 'TCON', value: 'Jazz Rock' }],
    });
    expect($.getMusicPanelSelections(store.getState()).genre).toEqual([
      'Jazz Rock',
    ]);
  });

  it('f2 renames an artist by writing the tag it was derived from', async () => {
    fetchMock.post(`${FAKE_SERVER.url}/music/write-track-tags`, {
      body: JSON.stringify({
        updated: ['/music/a.mp3', '/music/c.mp3'],
        errors: [],
        index: { status: 'updated', message: null },
      }),
      status: 200,
    });
    setup();
    await screen.findByText('Song A');

    await renamePanelItem('artist', 'Artist A', 'Artist Z');

    await screen.findByRole('option', { name: 'Artist Z' });
    expect(
      JSON.parse(fetchMock.callHistory.lastCall()?.options.body as string),
    ).toEqual({
      paths: ['/music/a.mp3', '/music/c.mp3'],
      changes: [{ frameId: 'TPE1', value: 'Artist Z' }],
    });
  });

  it('enter plays the filtered tracks when a filter panel has focus', async () => {
    const { store } = setup();
    await filterToRock();

    await act(async () => {
      screen.getByRole('listbox', { name: 'genre' }).focus();
      fireEvent.keyDown(document.body, { key: 'Enter' });
    });
    const state = store.getState();
    expect($.getMusicPlaybackTrackPath(state)).toBe('/music/a.mp3');
    expect($.getMusicPlaybackQueue(state).map((t) => t.path)).toEqual([
      '/music/a.mp3',
      '/music/b.mp3',
    ]);
  });

  it('cmd+delete deletes the filtered tracks after confirming', async () => {
    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(true);
    try {
      fetchMock.post(`${FAKE_SERVER.url}/music/delete-tracks`, {
        body: JSON.stringify({
          deleted: ['/music/c.mp3'],
          errors: [],
          index: { status: 'updated', message: null },
        }),
        status: 200,
      });
      const { store } = setup();
      await screen.findByText('Song A');
      await act(async () => {
        fireEvent.click(screen.getByRole('option', { name: 'Jazz' }));
      });
      await act(async () => {
        screen.getByRole('listbox', { name: 'genre' }).focus();
        fireEvent.keyDown(document.body, { key: 'Delete', metaKey: true });
      });

      expect(confirmSpy).toHaveBeenCalledWith(
        'Are you sure you want to delete Song C?',
      );
      await waitFor(() => {
        expect($.getMusicTracks(store.getState()).map((t) => t.path)).toEqual([
          '/music/a.mp3',
          '/music/b.mp3',
        ]);
      });
    } finally {
      confirmSpy.mockRestore();
    }
  });
});

describe('track list keyboard shortcuts', () => {
  function focusTrackList() {
    screen.getByRole('listbox', { name: 'Tracks' }).focus();
  }

  it('cmd+a selects all filtered tracks when the track list has focus', async () => {
    const { store } = setup();
    await screen.findByText('Song A');

    await act(async () => {
      focusTrackList();
      fireEvent.keyDown(document.body, { key: 'a', metaKey: true });
    });

    expect($.getMusicSelectedTrackPaths(store.getState())).toEqual([
      '/music/a.mp3',
      '/music/b.mp3',
      '/music/c.mp3',
    ]);
  });

  it('ctrl+a selects all filtered tracks when the track list has focus', async () => {
    const { store } = setup();
    await screen.findByText('Song A');

    await act(async () => {
      focusTrackList();
      fireEvent.keyDown(document.body, { key: 'a', ctrlKey: true });
    });

    expect($.getMusicSelectedTrackPaths(store.getState())).toEqual([
      '/music/a.mp3',
      '/music/b.mp3',
      '/music/c.mp3',
    ]);
  });

  it('cmd+a preserves the focused track to avoid scrolling the list', async () => {
    const { store } = setup();
    const trackC = await screen.findByText('Song C');
    const trackList = screen.getByRole('listbox', { name: 'Tracks' });

    await act(async () => {
      fireEvent.click(trackC);
      trackList.focus();
      fireEvent.keyDown(document.body, { key: 'a', metaKey: true });
    });

    expect($.getMusicSelectedTrackPaths(store.getState())).toEqual([
      '/music/a.mp3',
      '/music/b.mp3',
      '/music/c.mp3',
    ]);
    expect(trackList.getAttribute('aria-activedescendant')).toBe(
      'music-track-2',
    );
  });

  it('cmd+e opens the details edit modal for one selected track', async () => {
    const { store } = setup();
    const trackA = await screen.findByText('Song A');
    await act(async () => {
      fireEvent.click(trackA);
      focusTrackList();
      fireEvent.keyDown(document.body, { key: 'e', metaKey: true });
    });

    await screen.findByRole('dialog');
    expect($.getMusicEditTrackPath(store.getState())).toBe('/music/a.mp3');
    expect($.getMusicEditTab(store.getState())).toBe('details');
  });

  it('cmd+e edits the filtered tracks when a filter panel has focus', async () => {
    const { store } = setup();
    await screen.findByText('Song A');

    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: 'Jazz' }));
    });
    await act(async () => {
      screen.getByRole('listbox', { name: 'genre' }).focus();
      fireEvent.keyDown(document.body, { key: 'e', metaKey: true });
    });

    await screen.findByRole('dialog');
    expect($.getMusicEditTrackPath(store.getState())).toBe('/music/c.mp3');
  });

  it('cmd+e bulk edits every track matching the filter, ignoring the track selection', async () => {
    const { store } = setup();
    const trackC = await screen.findByText('Song C');

    await act(async () => {
      fireEvent.click(trackC);
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: 'Rock' }));
    });
    await act(async () => {
      screen.getByRole('listbox', { name: 'genre' }).focus();
      fireEvent.keyDown(document.body, { key: 'e', metaKey: true });
    });

    await screen.findByRole('dialog', { name: 'Album A' });
    expect($.getMusicSelectedTrackPaths(store.getState())).toEqual([
      '/music/a.mp3',
      '/music/b.mp3',
    ]);
  });

  it('ctrl+e opens the details edit modal for one selected track', async () => {
    const { store } = setup();
    const trackA = await screen.findByText('Song A');
    await act(async () => {
      fireEvent.click(trackA);
      focusTrackList();
      fireEvent.keyDown(document.body, { key: 'e', ctrlKey: true });
    });

    await screen.findByRole('dialog');
    expect($.getMusicEditTrackPath(store.getState())).toBe('/music/a.mp3');
    expect($.getMusicEditTab(store.getState())).toBe('details');
  });

  it('cmd+i opens the edit modal on the File tab for one selected track', async () => {
    const { store } = setup();
    const trackA = await screen.findByText('Song A');
    await act(async () => {
      fireEvent.click(trackA);
      focusTrackList();
      fireEvent.keyDown(document.body, { key: 'i', metaKey: true });
    });

    await screen.findByRole('dialog');
    expect($.getMusicEditTrackPath(store.getState())).toBe('/music/a.mp3');
    expect($.getMusicEditTab(store.getState())).toBe('id3');
  });

  it('cmd+e opens bulk edit when multiple tracks are selected', async () => {
    const { store } = setup();
    await screen.findByText('Song A');
    await act(async () => {
      store.dispatch(
        A.setMusicSelectedTracks(['/music/a.mp3', '/music/b.mp3']),
      );
      focusTrackList();
      fireEvent.keyDown(document.body, { key: 'e', metaKey: true });
    });

    await screen.findByRole('dialog', { name: 'Album A' });
    expect($.getMusicEditTrackPath(store.getState())).toBe('/music/a.mp3');
  });

  it('cmd+shift+e opens batch edit for the selection', async () => {
    const { store } = setup();
    await screen.findByText('Song A');
    await act(async () => {
      store.dispatch(
        A.setMusicSelectedTracks(['/music/a.mp3', '/music/b.mp3']),
      );
      focusTrackList();
      fireEvent.keyDown(document.body, {
        key: 'e',
        metaKey: true,
        shiftKey: true,
      });
    });

    expect($.getMusicBatchEditTrackPaths(store.getState())).toEqual([
      '/music/a.mp3',
      '/music/b.mp3',
    ]);
    expect($.getMusicSelectedTrackPaths(store.getState())).toEqual([
      '/music/a.mp3',
    ]);
  });

  it('cmd+enter shows one selected track in files', async () => {
    const { store } = setup();
    const trackB = await screen.findByText('Song B');
    await act(async () => {
      fireEvent.click(trackB);
      focusTrackList();
      fireEvent.keyDown(document.body, { key: 'Enter', metaKey: true });
    });

    expect($.getFileFocusByPath(store.getState())).toMatchObject({
      '/music': 'b.mp3',
    });
  });

  it('cmd+enter does nothing for multi-track selection', async () => {
    const { store } = setup();
    await screen.findByText('Song A');
    await act(async () => {
      store.dispatch(
        A.setMusicSelectedTracks(['/music/a.mp3', '/music/b.mp3']),
      );
      focusTrackList();
      fireEvent.keyDown(document.body, { key: 'Enter', metaKey: true });
    });

    expect($.getFileFocusByPath(store.getState())).toEqual({});
  });

  it('cmd+shift+enter reveals one selected track in the file manager', async () => {
    const requests: Array<{ path: string }> = [];
    fetchMock.post(
      `${FAKE_SERVER.url}/file-store/reveal`,
      ({ options }: any) => {
        requests.push(JSON.parse(options.body));
        return { body: JSON.stringify({ ok: true }), status: 200 };
      },
    );
    setup(TRACKS, 'Show in Finder');
    const trackB = await screen.findByText('Song B');
    await act(async () => {
      fireEvent.click(trackB);
      focusTrackList();
      fireEvent.keyDown(document.body, {
        key: 'Enter',
        metaKey: true,
        shiftKey: true,
      });
    });

    expect(requests).toEqual([{ path: '/music/b.mp3' }]);
  });

  it('cmd+shift+enter does nothing for multi-track selection', async () => {
    const requests: Array<{ path: string }> = [];
    fetchMock.post(
      `${FAKE_SERVER.url}/file-store/reveal`,
      ({ options }: any) => {
        requests.push(JSON.parse(options.body));
        return { body: JSON.stringify({ ok: true }), status: 200 };
      },
    );
    const { store } = setup(TRACKS, 'Show in Finder');
    await screen.findByText('Song A');
    await act(async () => {
      store.dispatch(
        A.setMusicSelectedTracks(['/music/a.mp3', '/music/b.mp3']),
      );
      focusTrackList();
      fireEvent.keyDown(document.body, {
        key: 'Enter',
        metaKey: true,
        shiftKey: true,
      });
    });

    expect(requests).toEqual([]);
  });

  it('cmd+shift+enter does nothing when the server reports no file manager launcher', async () => {
    const requests: Array<{ path: string }> = [];
    fetchMock.post(
      `${FAKE_SERVER.url}/file-store/reveal`,
      ({ options }: any) => {
        requests.push(JSON.parse(options.body));
        return { body: JSON.stringify({ ok: true }), status: 200 };
      },
    );
    setup(TRACKS, null);
    const trackB = await screen.findByText('Song B');
    await act(async () => {
      fireEvent.click(trackB);
      focusTrackList();
      fireEvent.keyDown(document.body, {
        key: 'Enter',
        metaKey: true,
        shiftKey: true,
      });
    });

    expect(requests).toEqual([]);
  });

  it('cmd+delete deletes the focused track after confirming', async () => {
    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(true);
    try {
      fetchMock.post(`${FAKE_SERVER.url}/music/delete-tracks`, {
        body: JSON.stringify({
          deleted: ['/music/b.mp3'],
          errors: [],
          index: { status: 'updated', message: null },
        }),
        status: 200,
      });
      const { store } = setup();
      const trackB = await screen.findByText('Song B');
      await act(async () => {
        fireEvent.click(trackB);
        focusTrackList();
        fireEvent.keyDown(document.body, { key: 'Backspace', metaKey: true });
      });

      expect(confirmSpy).toHaveBeenCalledWith(
        'Are you sure you want to delete Song B?',
      );
      await waitFor(() => {
        expect($.getMusicTracks(store.getState()).map((t) => t.path)).toEqual([
          '/music/a.mp3',
          '/music/c.mp3',
        ]);
      });
    } finally {
      confirmSpy.mockRestore();
    }
  });

  it('ctrl+delete deletes the focused track after confirming', async () => {
    const confirmSpy = jest.spyOn(window, 'confirm').mockReturnValue(true);
    try {
      fetchMock.post(`${FAKE_SERVER.url}/music/delete-tracks`, {
        body: JSON.stringify({
          deleted: ['/music/b.mp3'],
          errors: [],
          index: { status: 'updated', message: null },
        }),
        status: 200,
      });
      const { store } = setup();
      const trackB = await screen.findByText('Song B');
      await act(async () => {
        fireEvent.click(trackB);
        focusTrackList();
        fireEvent.keyDown(document.body, { key: 'Delete', ctrlKey: true });
      });

      expect(confirmSpy).toHaveBeenCalledWith(
        'Are you sure you want to delete Song B?',
      );
      await waitFor(() => {
        expect($.getMusicTracks(store.getState()).map((t) => t.path)).toEqual([
          '/music/a.mp3',
          '/music/c.mp3',
        ]);
      });
    } finally {
      confirmSpy.mockRestore();
    }
  });

  it('does not run track shortcuts when another panel has focus', async () => {
    const { store } = setup();
    await screen.findByText('Song A');
    await act(async () => {
      screen.getByRole('listbox', { name: 'genre' }).focus();
      fireEvent.keyDown(document.body, { key: 'a', metaKey: true });
    });

    expect($.getMusicSelectedTrackPaths(store.getState())).toEqual([]);
  });

  it('f2 renames the selected track title inline', async () => {
    fetchMock.post(`${FAKE_SERVER.url}/music/write-track-tags`, {
      body: JSON.stringify({
        updated: ['/music/a.mp3'],
        errors: [],
        index: { status: 'updated', message: null },
      }),
      status: 200,
    });
    const { store } = setup();
    const trackA = await screen.findByText('Song A');
    await act(async () => {
      fireEvent.click(trackA);
      focusTrackList();
      fireEvent.keyDown(document.body, { key: 'F2' });
    });

    const input = await screen.findByDisplayValue('Song A');
    await act(async () => {
      fireEvent.change(input, { target: { value: 'Renamed Song' } });
      fireEvent.keyDown(input, { key: 'Enter' });
    });

    await screen.findByText('Renamed Song');
    expect(
      JSON.parse(fetchMock.callHistory.lastCall()?.options.body as string),
    ).toEqual({
      paths: ['/music/a.mp3'],
      changes: [{ frameId: 'TIT2', value: 'Renamed Song' }],
    });
    expect(
      $.getMusicTracks(store.getState()).find((t) => t.path === '/music/a.mp3')
        ?.title,
    ).toBe('Renamed Song');
    expect(
      fetchMock.callHistory.calls('end:/music/write-track-tags'),
    ).toHaveLength(1);
  });

  it('f2 shows Mixed for different titles and escape cancels the rename', async () => {
    const { store } = setup();
    await screen.findByText('Song A');
    await act(async () => {
      store.dispatch(
        A.setMusicSelectedTracks(['/music/a.mp3', '/music/b.mp3']),
      );
      focusTrackList();
      fireEvent.keyDown(document.body, { key: 'F2' });
    });

    const input = await screen.findByPlaceholderText('Mixed');
    await act(async () => {
      fireEvent.change(input, { target: { value: 'Nope' } });
      fireEvent.keyDown(input, { key: 'Escape' });
    });

    expect(screen.queryByPlaceholderText('Mixed')).toBeNull();
    expect(screen.queryByText('Nope')).toBeNull();
    expect(
      fetchMock.callHistory.calls('end:/music/write-track-tags'),
    ).toHaveLength(0);
  });

  it('ignores shifted and alt-modified shortcut keys', async () => {
    const { store } = setup();
    await screen.findByText('Song A');

    await act(async () => {
      focusTrackList();
      fireEvent.keyDown(document.body, {
        key: 'a',
        metaKey: true,
        shiftKey: true,
      });
      fireEvent.keyDown(document.body, {
        key: 'e',
        metaKey: true,
        altKey: true,
      });
    });

    expect($.getMusicSelectedTrackPaths(store.getState())).toEqual([]);
    expect($.getMusicEditTrackPath(store.getState())).toBeNull();
  });
});
