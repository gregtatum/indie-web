import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { act } from 'react';
import { A, T, $ } from 'frontend';
import { persistedState } from 'frontend/logic/persisted-state';
import {
  isNetworkIdle,
  removeMusicIndex,
  renderMusicApp,
  useMusicTestServer,
  writeMusicIndex,
} from './utils/music';

// When a new music index upgrader is written (bumping CURRENT_MUSIC_INDEX_VERSION),
// add a representative track here with the new field populated.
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

const MUSIC_PLAYBACK_RESUME_KEY = persistedState.musicPlaybackResume.key;

const jestDescribe = globalThis.describe;
let describe: (name: string, fn: () => void) => void = jestDescribe;
if (process.env.INDIE_WEB_SKIP_LOCALHOST_TESTS === '1') {
  // The check runner enables this in sandboxes that cannot bind localhost.
  describe = (name) => {
    process.stderr.write(`LOCALHOST_BIND_SKIPPED_TEST ${name}\n`);
  };
  it.skip('localhost-dependent tests skipped by check runner', () => {});
}

async function setup(tracks: T.TrackMetadata[] = TRACKS) {
  const server = getServer();
  writeMusicIndex(server, tracks);
  const result = await renderMusicApp({ server });

  await act(async () => {
    result.store.dispatch(A.setMusicTracks(tracks, false));
  });
  await waitFor(() => {
    expect(isNetworkIdle()).toBe(true);
  });

  return result;
}

const { getServer } = useMusicTestServer();

// Provide offset values so that tests render somewhat realistically.
beforeEach(() => {
  persistedState.musicPlaybackResume.remove();
  persistedState.musicPlaybackShuffle.remove();
  persistedState.musicPlaybackRepeat.remove();
  jest.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600);
  jest.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(800);
});

afterEach(async () => {
  persistedState.musicPlaybackResume.remove();
  await removeMusicIndex(getServer());
});

describe('track interactions', () => {
  it('double-clicking a track loads it for playback', async () => {
    const { store } = await setup();
    const trackA = await screen.findByText('Song A');
    await act(async () => {
      await userEvent.dblClick(trackA);
    });
    const state = store.getState();
    expect($.getMusicPlaybackTrackPath(state)).toBe('/music/a.mp3');
    expect($.getMusicPlaybackStatus(state)).toBe('loading');
  });

  it('double-clicking a filter panel item plays the first filtered track', async () => {
    const { store } = await setup();
    const artistList = await screen.findByRole('listbox', { name: 'artist' });
    await act(async () => {
      await userEvent.dblClick(within(artistList).getByText('Artist A'));
    });
    const state = store.getState();
    expect($.getMusicPlaybackTrackPath(state)).toBe('/music/a.mp3');
    expect($.getMusicPlaybackStatus(state)).toBe('loading');
  });

  it('pressing Enter on a selected track loads it', async () => {
    const { store } = await setup();
    // Click to select Song A first
    await act(async () => {
      await userEvent.click(await screen.findByText('Song A'));
    });
    // Focus the track list and press Enter
    const list = screen.getByRole('listbox', { name: 'Tracks' });
    await act(async () => {
      list.focus();
      await userEvent.keyboard('{Enter}');
    });
    const state = store.getState();
    expect($.getMusicPlaybackTrackPath(state)).toBe('/music/a.mp3');
    expect($.getMusicPlaybackStatus(state)).toBe('loading');
  });

  it('pressing Enter with multiple tracks selected queues only those tracks', async () => {
    const { store } = await setup();
    await act(async () => {
      await userEvent.click(await screen.findByText('Song A'));
    });
    await act(async () => {
      fireEvent.click(screen.getByText('Song B'), { shiftKey: true });
    });
    const list = screen.getByRole('listbox', { name: 'Tracks' });
    await act(async () => {
      list.focus();
      await userEvent.keyboard('{Enter}');
    });
    const state = store.getState();
    expect($.getMusicPlaybackQueue(state).map((t) => t.path)).toEqual([
      '/music/a.mp3',
      '/music/b.mp3',
    ]);
  });

  it('pressing Space with an idle status loads the selected track', async () => {
    const { store } = await setup();
    await act(async () => {
      await userEvent.click(await screen.findByText('Song B'));
    });
    const list = screen.getByRole('listbox', { name: 'Tracks' });
    await act(async () => {
      list.focus();
      await userEvent.keyboard(' ');
    });
    const state = store.getState();
    expect($.getMusicPlaybackTrackPath(state)).toBe('/music/b.mp3');
    expect($.getMusicPlaybackStatus(state)).toBe('loading');
  });

  it('pressing Space while playing pauses', async () => {
    const { store } = await setup();
    await act(async () => {
      store.dispatch(A.musicPlaybackLoad('/music/a.mp3'));
      store.dispatch(A.musicPlaybackReady());
    });
    const list = screen.getByRole('listbox', { name: 'Tracks' });
    await act(async () => {
      list.focus();
      await userEvent.keyboard(' ');
    });
    expect($.getMusicPlaybackStatus(store.getState())).toBe('paused');
  });

  it('pressing Space while paused resumes', async () => {
    const { store } = await setup();
    await act(async () => {
      store.dispatch(A.musicPlaybackLoad('/music/a.mp3'));
      store.dispatch(A.musicPlaybackReady());
      store.dispatch(A.musicPlaybackPause());
    });
    const list = screen.getByRole('listbox', { name: 'Tracks' });
    await act(async () => {
      list.focus();
      await userEvent.keyboard(' ');
    });
    expect($.getMusicPlaybackStatus(store.getState())).toBe('playing');
  });

  it('clicking a track selects it', async () => {
    const { store } = await setup();
    await act(async () => {
      await userEvent.click(await screen.findByText('Song A'));
    });
    expect($.getMusicSelectedTrackPaths(store.getState())).toEqual([
      '/music/a.mp3',
    ]);
  });

  it('clicking the sole selected track keeps it selected', async () => {
    const { store } = await setup();
    await act(async () => {
      await userEvent.click(await screen.findByText('Song A'));
    });
    await act(async () => {
      await userEvent.click(await screen.findByText('Song A'));
    });
    expect($.getMusicSelectedTrackPaths(store.getState())).toEqual([
      '/music/a.mp3',
    ]);
  });

  it('cmd+click adds a track to the selection', async () => {
    const { store } = await setup();
    await act(async () => {
      await userEvent.click(await screen.findByText('Song A'));
    });
    await act(async () => {
      fireEvent.click(screen.getByText('Song B'), { metaKey: true });
    });
    expect($.getMusicSelectedTrackPaths(store.getState())).toEqual([
      '/music/a.mp3',
      '/music/b.mp3',
    ]);
  });

  it('cmd+click removes an already-selected track', async () => {
    const { store } = await setup();
    await act(async () => {
      await userEvent.click(await screen.findByText('Song A'));
    });
    await act(async () => {
      fireEvent.click(screen.getByText('Song B'), { metaKey: true });
    });
    await act(async () => {
      fireEvent.click(screen.getByText('Song A'), { metaKey: true });
    });
    expect($.getMusicSelectedTrackPaths(store.getState())).toEqual([
      '/music/b.mp3',
    ]);
  });

  it('shift+click selects a range of tracks', async () => {
    const { store } = await setup();
    await act(async () => {
      await userEvent.click(await screen.findByText('Song A'));
    });
    await act(async () => {
      fireEvent.click(screen.getByText('Song C'), { shiftKey: true });
    });
    expect($.getMusicSelectedTrackPaths(store.getState())).toEqual([
      '/music/a.mp3',
      '/music/b.mp3',
      '/music/c.mp3',
    ]);
  });

  it('Shift+ArrowDown extends the selection downward', async () => {
    const { store } = await setup();
    await act(async () => {
      await userEvent.click(await screen.findByText('Song A'));
    });
    const list = screen.getByRole('listbox', { name: 'Tracks' });
    await act(async () => {
      list.focus();
      await userEvent.keyboard('{Shift>}{ArrowDown}{/Shift}');
    });
    expect($.getMusicSelectedTrackPaths(store.getState())).toEqual([
      '/music/a.mp3',
      '/music/b.mp3',
    ]);
  });

  it('Shift+ArrowUp extends the selection upward', async () => {
    const { store } = await setup();
    await act(async () => {
      await userEvent.click(await screen.findByText('Song C'));
    });
    const list = screen.getByRole('listbox', { name: 'Tracks' });
    await act(async () => {
      list.focus();
      await userEvent.keyboard('{Shift>}{ArrowUp}{/Shift}');
    });
    expect($.getMusicSelectedTrackPaths(store.getState())).toEqual([
      '/music/b.mp3',
      '/music/c.mp3',
    ]);
  });

  it('Shift+ArrowDown then Shift+ArrowUp shrinks the selection back', async () => {
    const { store } = await setup();
    await act(async () => {
      await userEvent.click(await screen.findByText('Song A'));
    });
    const list = screen.getByRole('listbox', { name: 'Tracks' });
    await act(async () => {
      list.focus();
      await userEvent.keyboard(
        '{Shift>}{ArrowDown}{ArrowDown}{ArrowUp}{/Shift}',
      );
    });
    expect($.getMusicSelectedTrackPaths(store.getState())).toEqual([
      '/music/a.mp3',
      '/music/b.mp3',
    ]);
  });

  it('plain click after multi-select narrows to a single track', async () => {
    const { store } = await setup();
    await act(async () => {
      await userEvent.click(await screen.findByText('Song A'));
    });
    await act(async () => {
      fireEvent.click(screen.getByText('Song C'), { shiftKey: true });
    });
    await act(async () => {
      await userEvent.click(screen.getByText('Song B'));
    });
    expect($.getMusicSelectedTrackPaths(store.getState())).toEqual([
      '/music/b.mp3',
    ]);
  });
});

describe('PlaybackBar', () => {
  it('is not rendered when status is idle', async () => {
    await setup();
    expect(
      screen.queryByRole('region', { name: 'Playback controls' }),
    ).toBeNull();
  });

  async function setupPlaying() {
    const result = await setup();
    await act(async () => {
      result.store.dispatch(A.musicPlaybackLoad('/music/a.mp3'));
      result.store.dispatch(A.musicPlaybackReady());
    });
    return result;
  }

  it('renders track title and artist when a track is loaded', async () => {
    await setupPlaying();
    const bar = screen.getByRole('region', { name: 'Playback controls' });
    expect(within(bar).getByText('Song A')).toBeTruthy();
    expect(within(bar).getByText('Artist A')).toBeTruthy();
  });

  it('captures panel filters when queueing playback', async () => {
    const { store } = await setup();
    act(() => {
      store.dispatch(A.setMusicPanelSelection('genre', ['Rock']));
      store.dispatch(A.setMusicPanelSelection('artist', ['Artist A']));
      store.dispatch(A.setMusicPanelSelection('album', ['Album A']));
      store.dispatch(
        A.startMusicPlayback($.getFilteredMusicTracks(store.getState())),
      );
    });

    expect($.getMusicPlaybackQueuePanelSelections(store.getState())).toEqual({
      genre: ['Rock'],
      artist: ['Artist A'],
      album: ['Album A'],
    });
  });

  it('clicking the playback title restores queued filters and selects the track', async () => {
    const { store } = await setup();
    act(() => {
      store.dispatch(A.setMusicPanelSelection('genre', ['Rock']));
      store.dispatch(A.setMusicPanelSelection('artist', ['Artist A']));
      store.dispatch(A.setMusicPanelSelection('album', ['Album A']));
      store.dispatch(
        A.startMusicPlayback(
          $.getFilteredMusicTracks(store.getState()),
          '/music/a.mp3',
        ),
      );
      store.dispatch(A.musicPlaybackReady());
      store.dispatch(A.setMusicPanelSelection('genre', ['Jazz']));
      store.dispatch(A.setMusicPanelSelection('album', ['Album B']));
    });

    const trackList = screen.getByRole('listbox', { name: 'Tracks' });
    expect(within(trackList).queryByText('Song A')).toBeNull();

    const bar = screen.getByRole('region', { name: 'Playback controls' });
    await act(async () => {
      await userEvent.click(
        within(bar).getByRole('button', { name: 'Show playing track' }),
      );
    });

    expect($.getMusicPanelSelections(store.getState())).toEqual({
      genre: ['Rock'],
      artist: ['Artist A'],
      album: ['Album A'],
    });
    expect($.getMusicSelectedTrackPaths(store.getState())).toEqual([
      '/music/a.mp3',
    ]);
    expect(within(trackList).getByText('Song A')).toBeTruthy();
  });

  it('clicking the album art filters to the album only and selects the track', async () => {
    const { store } = await setup();
    act(() => {
      store.dispatch(A.setMusicPanelSelection('genre', ['Rock']));
      store.dispatch(A.setMusicPanelSelection('artist', ['Artist A']));
      store.dispatch(A.setMusicPanelSelection('album', ['Album A']));
      store.dispatch(
        A.startMusicPlayback(
          $.getFilteredMusicTracks(store.getState()),
          '/music/a.mp3',
        ),
      );
      store.dispatch(A.musicPlaybackReady());
      store.dispatch(A.setMusicPanelSelection('genre', ['Jazz']));
      store.dispatch(A.setMusicPanelSelection('artist', ['Artist A']));
      store.dispatch(A.setMusicPanelSelection('album', ['Album B']));
    });

    const bar = screen.getByRole('region', { name: 'Playback controls' });
    await act(async () => {
      await userEvent.click(
        within(bar).getByRole('button', { name: 'Show album' }),
      );
    });

    expect($.getMusicPanelSelections(store.getState())).toEqual({
      album: ['Album A'],
    });
    expect($.getMusicSelectedTrackPaths(store.getState())).toEqual([
      '/music/a.mp3',
    ]);
    const trackList = screen.getByRole('listbox', { name: 'Tracks' });
    expect(within(trackList).getByText('Song A')).toBeTruthy();
    expect(within(trackList).getByText('Song B')).toBeTruthy();
    expect(within(trackList).queryByText('Song C')).toBeNull();
  });

  it('clicking the playback artist filters to the artist only and selects the track', async () => {
    const { store } = await setup();
    act(() => {
      store.dispatch(A.setMusicPanelSelection('genre', ['Rock']));
      store.dispatch(A.setMusicPanelSelection('artist', ['Artist A']));
      store.dispatch(A.setMusicPanelSelection('album', ['Album A']));
      store.dispatch(
        A.startMusicPlayback(
          $.getFilteredMusicTracks(store.getState()),
          '/music/a.mp3',
        ),
      );
      store.dispatch(A.musicPlaybackReady());
      store.dispatch(A.setMusicPanelSelection('genre', ['Jazz']));
      store.dispatch(A.setMusicPanelSelection('album', ['Album B']));
    });

    const bar = screen.getByRole('region', { name: 'Playback controls' });
    await act(async () => {
      await userEvent.click(
        within(bar).getByRole('button', { name: 'Show Artist A' }),
      );
    });

    expect($.getMusicPanelSelections(store.getState())).toEqual({
      artist: ['Artist A'],
    });
    expect($.getMusicSelectedTrackPaths(store.getState())).toEqual([
      '/music/a.mp3',
    ]);
    const trackList = screen.getByRole('listbox', { name: 'Tracks' });
    expect(within(trackList).getByText('Song A')).toBeTruthy();
    expect(within(trackList).getByText('Song C')).toBeTruthy();
    expect(within(trackList).queryByText('Song B')).toBeNull();
  });

  it('shows Pause button when playing', async () => {
    await setupPlaying();
    screen.getByRole('button', { name: 'Pause' });
  });

  it('clicking Next track advances through the queued tracks', async () => {
    const { store } = await setup();
    act(() => {
      store.dispatch(A.startMusicPlayback(TRACKS, '/music/a.mp3'));
      store.dispatch(A.musicPlaybackReady());
    });

    await act(async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Next track' }));
    });

    expect($.getMusicPlaybackTrackPath(store.getState())).toBe('/music/b.mp3');
  });

  it('cycles repeat through all, track, and off and persists it', async () => {
    const { store } = await setup();
    act(() => {
      store.dispatch(A.startMusicPlayback(TRACKS, '/music/a.mp3'));
      store.dispatch(A.musicPlaybackReady());
    });
    await act(async () => {
      await userEvent.click(
        screen.getByRole('button', { name: 'Repeat: off' }),
      );
    });
    expect(persistedState.musicPlaybackRepeat.read()).toBe('all');
    await act(async () => {
      await userEvent.click(
        screen.getByRole('button', { name: 'Repeat: all tracks' }),
      );
    });
    expect(persistedState.musicPlaybackRepeat.read()).toBe('one');
    await act(async () => {
      await userEvent.click(
        screen.getByRole('button', { name: 'Repeat: this track' }),
      );
    });
    expect(persistedState.musicPlaybackRepeat.read()).toBe('off');
  });

  it('Next track wraps to the first track when repeating all', async () => {
    const { store } = await setup();
    act(() => {
      store.dispatch(A.startMusicPlayback(TRACKS, '/music/c.mp3'));
      store.dispatch(A.musicPlaybackReady());
    });
    expect(
      (screen.getByRole('button', { name: 'Next track' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    await act(async () => {
      await userEvent.click(
        screen.getByRole('button', { name: 'Repeat: off' }),
      );
    });
    await act(async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Next track' }));
    });

    expect($.getMusicPlaybackTrackPath(store.getState())).toBe('/music/a.mp3');
  });

  it('shuffle plays every track once, starting with the chosen track', async () => {
    const { store } = await setup();
    act(() => {
      store.dispatch(A.startMusicPlayback(TRACKS, '/music/b.mp3'));
      store.dispatch(A.musicPlaybackReady());
    });
    await act(async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Shuffle' }));
    });
    expect(
      screen
        .getByRole('button', { name: 'Shuffle' })
        .getAttribute('aria-pressed'),
    ).toBe('true');

    const played = [$.getMusicPlaybackTrackPath(store.getState())];
    for (let i = 0; i < TRACKS.length - 1; i++) {
      await act(async () => {
        await userEvent.click(
          screen.getByRole('button', { name: 'Next track' }),
        );
      });
      played.push($.getMusicPlaybackTrackPath(store.getState()));
    }

    expect(played[0]).toBe('/music/b.mp3');
    expect([...played].sort()).toEqual(TRACKS.map((t) => t.path).sort());
    expect(
      (screen.getByRole('button', { name: 'Next track' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it('shows Play button when paused', async () => {
    const { store } = await setup();
    await act(async () => {
      store.dispatch(A.musicPlaybackLoad('/music/a.mp3'));
      store.dispatch(A.musicPlaybackReady());
      store.dispatch(A.musicPlaybackPause());
    });
    screen.getByRole('button', { name: 'Play' });
  });

  it('clicking the Pause button dispatches pause', async () => {
    const { store } = await setupPlaying();
    await act(async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Pause' }));
    });
    expect($.getMusicPlaybackStatus(store.getState())).toBe('paused');
  });

  it('clicking the Play button dispatches play', async () => {
    const { store } = await setup();
    await act(async () => {
      store.dispatch(A.musicPlaybackLoad('/music/a.mp3'));
      store.dispatch(A.musicPlaybackReady());
      store.dispatch(A.musicPlaybackPause());
    });
    await act(async () => {
      await userEvent.click(screen.getByRole('button', { name: 'Play' }));
    });
    expect($.getMusicPlaybackStatus(store.getState())).toBe('playing');
  });

  it('seek slider is present and accepts input', async () => {
    await setupPlaying();
    const seekInput = screen.getByRole('slider', { name: 'Seek' });
    // Just verify the slider is interactive (no assertion on hook internals)
    fireEvent.change(seekInput, { target: { value: '60' } });
  });

  it('volume slider is present and accepts input', async () => {
    await setupPlaying();
    const volInput = screen.getByRole('slider', { name: 'Volume' });
    fireEvent.change(volInput, { target: { value: '0.5' } });
  });

  it('displays time and duration formatted as M:SS', async () => {
    // The real hook starts at currentTime=0 and duration=0 before any audio loads.
    // Verify the time display elements exist with their initial "0:00" values.
    await setupPlaying();
    const bar = screen.getByRole('region', { name: 'Playback controls' });
    const times = within(bar).getAllByText('0:00');
    expect(times.length).toBe(2); // current time + duration both start at 0:00
  });

  it('resumes recent playback from localStorage', async () => {
    let audio: HTMLAudioElement | null = null;
    jest.spyOn(window, 'Audio').mockImplementation(() => {
      audio = document.createElement('audio');
      audio.load = jest.fn();
      audio.pause = jest.fn();
      audio.play = jest.fn(() => Promise.resolve());
      return audio;
    });
    const server = getServer();
    persistedState.musicPlaybackResume.write({
      serverId: 'test-music',
      serverUrl: server.baseUrl,
      trackPath: '/music/b.mp3',
      currentTime: 42,
      updatedAt: Date.now(),
    });

    const { store } = await setup();

    await waitFor(() => {
      expect($.getMusicPlaybackTrackPath(store.getState())).toBe(
        '/music/b.mp3',
      );
    });

    const resumedAudio = audio as unknown as HTMLAudioElement;
    act(() => {
      if (!resumedAudio) {
        throw new Error('Expected an audio element to be created.');
      }
      resumedAudio.dispatchEvent(new Event('loadedmetadata'));
      resumedAudio.dispatchEvent(new Event('canplay'));
    });

    await waitFor(() => {
      expect($.getMusicPlaybackStatus(store.getState())).toBe('paused');
    });
    expect(resumedAudio.currentTime).toBe(42);
    const playButton = screen.getByRole('button', { name: 'Play' });
    expect((playButton as HTMLButtonElement).disabled).toBe(false);

    await act(async () => {
      await userEvent.click(playButton);
    });
    expect($.getMusicPlaybackStatus(store.getState())).toBe('playing');
  });

  it('does not resume expired playback from localStorage', async () => {
    const server = getServer();
    persistedState.musicPlaybackResume.write({
      serverId: 'test-music',
      serverUrl: server.baseUrl,
      trackPath: '/music/b.mp3',
      currentTime: 42,
      updatedAt: Date.now() - 10_001,
    });

    const { store } = await setup();

    await waitFor(() => {
      expect(persistedState.musicPlaybackResume.read()).toBeNull();
    });
    expect($.getMusicPlaybackTrackPath(store.getState())).toBeNull();
    expect($.getMusicPlaybackStatus(store.getState())).toBe('idle');
  });

  it('does not write localStorage snapshots on time updates', async () => {
    let audio: HTMLAudioElement | null = null;
    jest.spyOn(window, 'Audio').mockImplementation(() => {
      audio = document.createElement('audio');
      audio.load = jest.fn();
      audio.pause = jest.fn();
      audio.play = jest.fn(() => Promise.resolve());
      return audio;
    });
    const setItemSpy = jest.spyOn(Storage.prototype, 'setItem');
    await setupPlaying();

    await waitFor(() => {
      expect(audio).not.toBeNull();
    });

    setItemSpy.mockClear();
    act(() => {
      if (!audio) {
        throw new Error('Expected an audio element to be created.');
      }
      audio.currentTime = 12;
      audio.dispatchEvent(new Event('timeupdate'));
    });

    expect(setItemSpy).not.toHaveBeenCalledWith(
      MUSIC_PLAYBACK_RESUME_KEY,
      expect.any(String),
    );
  });

  it('does not reload or replay the track when returning from the Files view', async () => {
    const { store } = await setupPlaying();
    const loadIdBefore = $.getMusicPlaybackLoadId(store.getState());

    await act(async () => {
      await userEvent.click(screen.getByRole('link', { name: 'Files' }));
    });
    await act(async () => {
      await userEvent.click(screen.getByRole('link', { name: 'Library' }));
    });

    // Returning to the Library used to remount the audio player, which
    // re-dispatched musicPlaybackLoad from the persisted resume snapshot —
    // bumping the load id and knocking playback back to 'loading' (the
    // "randomly plays a file" symptom). It should be a no-op now.
    expect($.getMusicPlaybackLoadId(store.getState())).toBe(loadIdBefore);
    expect($.getMusicPlaybackStatus(store.getState())).toBe('playing');
    expect($.getMusicPlaybackTrackPath(store.getState())).toBe('/music/a.mp3');
  });

  it('keeps playing across navigating out to the file tree and back to the music root', async () => {
    const { store } = await setupPlaying();
    const loadIdBefore = $.getMusicPlaybackLoadId(store.getState());
    const server = $.getCurrentServerOrNull(store.getState());

    // Opening a folder from the Files view leaves the music route for the
    // generic file browser, unmounting <Music> entirely.
    await act(async () => {
      store.dispatch(A.viewListFiles('server', server, '/some/folder'));
    });

    expect($.getView(store.getState())).toBe('list-files');
    // The music view (and its toolbar) is gone...
    expect(screen.queryByRole('link', { name: 'Files' })).toBeNull();
    // ...but the app-level playback bar carries on untouched.
    screen.getByRole('region', { name: 'Playback controls' });
    expect($.getMusicPlaybackStatus(store.getState())).toBe('playing');

    // Do not reset music playback.
    await act(async () => {
      if (!server) {
        throw new Error('Expected a current server.');
      }
      store.dispatch(A.viewMusic(server, '/'));
    });

    expect($.getView(store.getState())).toBe('music');
    screen.getByRole('region', { name: 'Playback controls' });
    expect($.getMusicPlaybackStatus(store.getState())).toBe('playing');
    expect($.getMusicPlaybackTrackPath(store.getState())).toBe('/music/a.mp3');
    expect($.getMusicPlaybackLoadId(store.getState())).toBe(loadIdBefore);
  });
});

describe('filter panels', () => {
  it('lists items derived from track metadata', async () => {
    await setup();
    const genreList = screen.getByRole('listbox', { name: 'genre' });
    expect(
      within(genreList).getByRole('option', { name: 'Jazz' }),
    ).toBeTruthy();
    expect(
      within(genreList).getByRole('option', { name: 'Rock' }),
    ).toBeTruthy();
  });

  it('clicking an item selects it', async () => {
    const { store } = await setup();
    const genreList = screen.getByRole('listbox', { name: 'genre' });
    await act(async () => {
      await userEvent.click(
        within(genreList).getByRole('option', { name: 'Rock' }),
      );
    });
    expect($.getMusicPanelSelections(store.getState()).genre).toEqual(['Rock']);
  });

  it('clicking the All option clears a selection', async () => {
    const { store } = await setup();
    await act(async () => {
      store.dispatch(A.setMusicPanelSelection('genre', ['Rock']));
    });
    const genreList = screen.getByRole('listbox', { name: 'genre' });
    await act(async () => {
      await userEvent.click(
        within(genreList).getByRole('option', { name: '« All Genres »' }),
      );
    });
    expect($.getMusicPanelSelections(store.getState()).genre).toBeUndefined();
  });

  it('cmd+click adds an item to the filter panel selection', async () => {
    const { store } = await setup();
    const genreList = screen.getByRole('listbox', { name: 'genre' });
    await act(async () => {
      await userEvent.click(
        within(genreList).getByRole('option', { name: 'Jazz' }),
      );
    });
    await act(async () => {
      fireEvent.click(within(genreList).getByRole('option', { name: 'Rock' }), {
        metaKey: true,
      });
    });
    expect($.getMusicPanelSelections(store.getState()).genre).toEqual([
      'Jazz',
      'Rock',
    ]);
  });

  it('cmd+click removes an already-selected filter panel item', async () => {
    const { store } = await setup();
    const genreList = screen.getByRole('listbox', { name: 'genre' });
    await act(async () => {
      await userEvent.click(
        within(genreList).getByRole('option', { name: 'Jazz' }),
      );
    });
    await act(async () => {
      fireEvent.click(within(genreList).getByRole('option', { name: 'Rock' }), {
        metaKey: true,
      });
    });
    await act(async () => {
      fireEvent.click(within(genreList).getByRole('option', { name: 'Jazz' }), {
        metaKey: true,
      });
    });
    expect($.getMusicPanelSelections(store.getState()).genre).toEqual(['Rock']);
  });

  it('shift+click selects a range in the filter panel', async () => {
    const { store } = await setup();
    const genreList = screen.getByRole('listbox', { name: 'genre' });
    await act(async () => {
      await userEvent.click(
        within(genreList).getByRole('option', { name: 'Jazz' }),
      );
    });
    await act(async () => {
      fireEvent.click(within(genreList).getByRole('option', { name: 'Rock' }), {
        shiftKey: true,
      });
    });
    expect($.getMusicPanelSelections(store.getState()).genre).toEqual([
      'Jazz',
      'Rock',
    ]);
  });

  it('a multi-selection in a filter panel shows tracks matching any selection', async () => {
    await setup();
    const genreList = screen.getByRole('listbox', { name: 'genre' });
    await act(async () => {
      await userEvent.click(
        within(genreList).getByRole('option', { name: 'Jazz' }),
      );
    });
    await act(async () => {
      fireEvent.click(within(genreList).getByRole('option', { name: 'Rock' }), {
        metaKey: true,
      });
    });
    // All three tracks should be visible (Rock: A, B — Jazz: C)
    expect(await screen.findByText('Song A')).toBeTruthy();
    expect(screen.getByText('Song B')).toBeTruthy();
    expect(screen.getByText('Song C')).toBeTruthy();
  });

  it('ignores a stored album selection when changing to an artist without that album', async () => {
    const tracks: T.TrackMetadata[] = [
      {
        ...TRACKS[0],
        path: '/music/foo.mp3',
        title: 'Everlong',
        artist: 'Foo Fighters',
        album: 'Greatest Hits',
      },
      {
        ...TRACKS[0],
        path: '/music/daft.mp3',
        title: 'Get Lucky',
        artist: 'Daft Punk',
        album: 'Random Access Memories',
      },
    ];
    const { store } = await setup(tracks);

    const artistList = screen.getByRole('listbox', { name: 'artist' });
    await act(async () => {
      await userEvent.click(
        within(artistList).getByRole('option', { name: 'Foo Fighters' }),
      );
    });

    const albumList = screen.getByRole('listbox', { name: 'album' });
    await act(async () => {
      await userEvent.click(
        within(albumList).getByRole('option', { name: 'Greatest Hits' }),
      );
    });
    expect(await screen.findByText('Everlong')).toBeTruthy();

    await act(async () => {
      await userEvent.click(
        within(artistList).getByRole('option', { name: 'Daft Punk' }),
      );
    });

    expect($.getMusicPanelSelections(store.getState())).toEqual({
      artist: ['Daft Punk'],
      album: ['Greatest Hits'],
    });
    expect(await screen.findByText('Get Lucky')).toBeTruthy();
    expect(screen.queryByText('Everlong')).toBeNull();
    expect(
      within(albumList)
        .getByRole('option', { name: '« All Albums »' })
        .getAttribute('aria-selected'),
    ).toBe('true');

    await act(async () => {
      await userEvent.click(
        within(artistList).getByRole('option', { name: 'Foo Fighters' }),
      );
    });

    expect($.getMusicPanelSelections(store.getState())).toEqual({
      artist: ['Foo Fighters'],
      album: ['Greatest Hits'],
    });
    expect(await screen.findByText('Everlong')).toBeTruthy();
    expect(screen.queryByText('Get Lucky')).toBeNull();
  });

  it('Shift+ArrowDown extends the filter panel selection downward', async () => {
    const { store } = await setup();
    await act(async () => {
      store.dispatch(A.setMusicPanelSelection('genre', ['Jazz']));
    });
    await act(async () => {
      screen.getByRole('listbox', { name: 'genre' }).focus();
      await userEvent.keyboard('{Shift>}{ArrowDown}{/Shift}');
    });
    expect($.getMusicPanelSelections(store.getState()).genre).toEqual([
      'Jazz',
      'Rock',
    ]);
  });

  it('Shift+ArrowUp extends the filter panel selection upward', async () => {
    const { store } = await setup();
    await act(async () => {
      store.dispatch(A.setMusicPanelSelection('genre', ['Rock']));
    });
    await act(async () => {
      screen.getByRole('listbox', { name: 'genre' }).focus();
      await userEvent.keyboard('{Shift>}{ArrowUp}{/Shift}');
    });
    expect($.getMusicPanelSelections(store.getState()).genre).toEqual([
      'Jazz',
      'Rock',
    ]);
  });

  it('Shift+ArrowDown then Shift+ArrowUp shrinks the filter panel selection', async () => {
    const { store } = await setup();
    await act(async () => {
      store.dispatch(A.setMusicPanelSelection('genre', ['Jazz']));
    });
    await act(async () => {
      screen.getByRole('listbox', { name: 'genre' }).focus();
      await userEvent.keyboard('{Shift>}{ArrowDown}{ArrowUp}{/Shift}');
    });
    expect($.getMusicPanelSelections(store.getState()).genre).toEqual(['Jazz']);
  });

  it('Shift+ArrowUp on the first item does nothing', async () => {
    const { store } = await setup();
    await act(async () => {
      store.dispatch(A.setMusicPanelSelection('genre', ['Jazz']));
    });
    await act(async () => {
      screen.getByRole('listbox', { name: 'genre' }).focus();
      await userEvent.keyboard('{Shift>}{ArrowUp}{/Shift}');
    });
    expect($.getMusicPanelSelections(store.getState()).genre).toEqual(['Jazz']);
  });

  it('ArrowDown selects the first item when none is selected', async () => {
    const { store } = await setup();
    await act(async () => {
      screen.getByRole('listbox', { name: 'genre' }).focus();
      await userEvent.keyboard('{ArrowDown}');
    });
    expect($.getMusicPanelSelections(store.getState()).genre).toEqual(['Jazz']);
  });

  it('ArrowDown advances the selection', async () => {
    const { store } = await setup();
    await act(async () => {
      store.dispatch(A.setMusicPanelSelection('genre', ['Jazz']));
    });
    await act(async () => {
      screen.getByRole('listbox', { name: 'genre' }).focus();
      await userEvent.keyboard('{ArrowDown}');
    });
    expect($.getMusicPanelSelections(store.getState()).genre).toEqual(['Rock']);
  });

  it('ArrowDown stays on the last item', async () => {
    const { store } = await setup();
    await act(async () => {
      store.dispatch(A.setMusicPanelSelection('genre', ['Rock']));
    });
    await act(async () => {
      screen.getByRole('listbox', { name: 'genre' }).focus();
      await userEvent.keyboard('{ArrowDown}');
    });
    expect($.getMusicPanelSelections(store.getState()).genre).toEqual(['Rock']);
  });

  it('ArrowUp from the first item clears to All', async () => {
    const { store } = await setup();
    await act(async () => {
      store.dispatch(A.setMusicPanelSelection('genre', ['Jazz']));
    });
    await act(async () => {
      screen.getByRole('listbox', { name: 'genre' }).focus();
      await userEvent.keyboard('{ArrowUp}');
    });
    expect($.getMusicPanelSelections(store.getState()).genre).toBeUndefined();
  });

  it('ArrowUp does nothing when All is active', async () => {
    const { store } = await setup();
    await act(async () => {
      screen.getByRole('listbox', { name: 'genre' }).focus();
      await userEvent.keyboard('{ArrowUp}');
    });
    expect($.getMusicPanelSelections(store.getState()).genre).toBeUndefined();
  });

  it('Escape clears the selection', async () => {
    const { store } = await setup();
    await act(async () => {
      store.dispatch(A.setMusicPanelSelection('genre', ['Rock']));
    });
    await act(async () => {
      screen.getByRole('listbox', { name: 'genre' }).focus();
      await userEvent.keyboard('{Escape}');
    });
    expect($.getMusicPanelSelections(store.getState()).genre).toBeUndefined();
  });

  it('ArrowRight moves focus to the next panel', async () => {
    await setup();
    await act(async () => {
      screen.getByRole('listbox', { name: 'genre' }).focus();
      await userEvent.keyboard('{ArrowRight}');
    });
    expect(document.activeElement).toBe(
      screen.getByRole('listbox', { name: 'artist' }),
    );
  });

  it('ArrowLeft moves focus to the previous panel', async () => {
    await setup();
    await act(async () => {
      screen.getByRole('listbox', { name: 'artist' }).focus();
      await userEvent.keyboard('{ArrowLeft}');
    });
    expect(document.activeElement).toBe(
      screen.getByRole('listbox', { name: 'genre' }),
    );
  });

  it('ArrowLeft does nothing on the first panel', async () => {
    await setup();
    const genreList = screen.getByRole('listbox', { name: 'genre' });
    await act(async () => {
      genreList.focus();
      await userEvent.keyboard('{ArrowLeft}');
    });
    expect(document.activeElement).toBe(genreList);
  });

  it('ArrowRight does nothing on the last panel', async () => {
    await setup();
    const albumList = screen.getByRole('listbox', { name: 'album' });
    await act(async () => {
      albumList.focus();
      await userEvent.keyboard('{ArrowRight}');
    });
    expect(document.activeElement).toBe(albumList);
  });

  it('a genre selection cascades to narrow the artist panel', async () => {
    await setup();
    const genreList = screen.getByRole('listbox', { name: 'genre' });
    await act(async () => {
      await userEvent.click(
        within(genreList).getByRole('option', { name: 'Jazz' }),
      );
    });
    const artistList = screen.getByRole('listbox', { name: 'artist' });
    expect(
      within(artistList).getByRole('option', { name: 'Artist A' }),
    ).toBeTruthy();
    expect(
      within(artistList).queryByRole('option', { name: 'Artist B' }),
    ).toBeNull();
  });
});
