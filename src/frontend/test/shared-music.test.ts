import type { TrackMetadata } from 'shared/@types/shared';
import {
  defaultPreferComposerGroupingForGenre,
  getTrackFilterArtist,
  nativePrivateTextTagValue,
  parsePreferComposerGroupingTag,
  getImportedExtension,
  resolveOrganizationPath,
  sanitizeFilenameSegment,
  serializePreferComposerGroupingTag,
  type OrganizationTrackFields,
} from 'shared/music';

const BASE_TRACK: TrackMetadata = {
  path: '/track.mp3',
  title: 'Track',
  artist: 'Artist',
  albumArtist: 'Album Artist',
  composer: 'Composer',
  album: 'Album',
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
};

describe('shared music helpers', () => {
  it('uses composer first when the private tag explicitly enables it', () => {
    expect(
      getTrackFilterArtist({
        ...BASE_TRACK,
        preferComposerGrouping: true,
      }),
    ).toBe('Composer');
  });

  it('ignores composer when the private tag explicitly disables it', () => {
    expect(
      getTrackFilterArtist({
        ...BASE_TRACK,
        genre: 'Classical',
        preferComposerGrouping: false,
      }),
    ).toBe('Album Artist');
  });

  it('uses composer first for Classical tracks with no explicit private tag', () => {
    expect(
      getTrackFilterArtist({
        ...BASE_TRACK,
        genre: 'Classical',
        preferComposerGrouping: null,
      }),
    ).toBe('Composer');
  });

  it('uses Classical as the genre default for composer grouping', () => {
    expect(defaultPreferComposerGroupingForGenre('Classical')).toBe(true);
    expect(defaultPreferComposerGroupingForGenre('Electronic')).toBe(false);
  });

  it('falls back through album artist and artist', () => {
    expect(
      getTrackFilterArtist({
        ...BASE_TRACK,
        composer: null,
        albumArtist: null,
        genre: 'Classical',
      }),
    ).toBe('Artist');
  });

  it('parses and serializes the prefer composer grouping tag', () => {
    expect(
      parsePreferComposerGroupingTag([
        serializePreferComposerGroupingTag('true'),
      ]),
    ).toBe(true);
    expect(
      parsePreferComposerGroupingTag([
        serializePreferComposerGroupingTag('false'),
      ]),
    ).toBe(false);
  });

  it('normalizes native TXXX value shapes', () => {
    expect(
      nativePrivateTextTagValue({
        description: 'indie-web:prefer-composer-grouping',
        text: ['true'],
      }),
    ).toEqual({
      description: 'indie-web:prefer-composer-grouping',
      value: 'true',
    });
  });
});

const ORGANIZATION_TRACK: OrganizationTrackFields = {
  genre: 'Rock',
  artist: 'Pink Floyd',
  albumArtist: 'Pink Floyd',
  album: 'The Dark Side of the Moon',
  year: '1973',
  title: 'Time',
  track: 4,
  disc: 2,
  composer: null,
};

describe('resolveOrganizationPath', () => {
  it('substitutes every token and zero-pads the track number', () => {
    expect(
      resolveOrganizationPath(
        '{Genre}/{Artist}/{Year} - {AlbumArtist}/{Track} - {Title}',
        ORGANIZATION_TRACK,
        '.mp3',
      ),
    ).toBe('/Rock/Pink Floyd/1973 - Pink Floyd/04 - Time.mp3');
  });

  it('uses only the year from a full date', () => {
    expect(
      resolveOrganizationPath(
        '{Year} - {Album}/{Title}',
        { ...ORGANIZATION_TRACK, year: '2012-08-18' },
        '.flac',
      ),
    ).toBe('/2012 - The Dark Side of the Moon/Time.flac');
  });

  it('drops a missing field but collapses the dangling separator around it', () => {
    expect(
      resolveOrganizationPath(
        '{Genre}/{Artist}/{Year} - {AlbumArtist}/{Track} - {Title}',
        { ...ORGANIZATION_TRACK, year: null },
        '.mp3',
      ),
    ).toBe('/Rock/Pink Floyd/Pink Floyd/04 - Time.mp3');
  });

  it('sanitizes a slash inside a resolved field value instead of nesting a folder', () => {
    expect(
      resolveOrganizationPath(
        '{Artist}/{Title}',
        {
          ...ORGANIZATION_TRACK,
          artist: 'AC/DC',
        },
        '.mp3',
      ),
    ).toBe('/AC-DC/Time.mp3');
  });

  it('substitutes the disc number and drops it when missing', () => {
    expect(
      resolveOrganizationPath(
        'Disc {Disc}/{Track} - {Title}',
        ORGANIZATION_TRACK,
        '.mp3',
      ),
    ).toBe('/Disc 2/04 - Time.mp3');
    expect(
      resolveOrganizationPath(
        '{Disc}/{Track} - {Title}',
        { ...ORGANIZATION_TRACK, disc: null },
        '.mp3',
      ),
    ).toBe('/04 - Time.mp3');
  });

  it('renders a null track number as an empty segment token', () => {
    expect(
      resolveOrganizationPath(
        '{Track} - {Title}',
        {
          ...ORGANIZATION_TRACK,
          track: null,
        },
        '.mp3',
      ),
    ).toBe('/Time.mp3');
  });
});

describe('getImportedExtension', () => {
  const standardMp3 = {
    maximumQuality: 'standard',
    lossyFormat: 'mp3',
  } as const;

  it('swaps flac for the chosen lossy format when converting to lossy', () => {
    expect(getImportedExtension('.flac', standardMp3)).toBe('.mp3');
    expect(
      getImportedExtension('.flac', { ...standardMp3, lossyFormat: 'm4a' }),
    ).toBe('.m4a');
  });

  it('keeps flac for original and lossless, and leaves other formats alone', () => {
    expect(
      getImportedExtension('.flac', {
        ...standardMp3,
        maximumQuality: 'original',
      }),
    ).toBe('.flac');
    expect(
      getImportedExtension('.flac', {
        ...standardMp3,
        maximumQuality: 'lossless',
      }),
    ).toBe('.flac');
    expect(getImportedExtension('.m4a', standardMp3)).toBe('.m4a');
  });
});

describe('sanitizeFilenameSegment', () => {
  it('replaces filesystem-illegal characters with a dash', () => {
    expect(sanitizeFilenameSegment('Rock & Roll: Vol. 2?')).toBe(
      'Rock & Roll- Vol. 2-',
    );
  });

  it('leaves an already-safe value untouched', () => {
    expect(sanitizeFilenameSegment('Pink Floyd')).toBe('Pink Floyd');
  });
});
