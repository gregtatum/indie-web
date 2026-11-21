# Changelog

All notable changes to the Indie Web Server are documented here. The npm
package (`@tatumcreative/indie-web`) and its Docker image share one version number
and are published together — see
[Publishing The Docker Image](./README.md#publishing-the-docker-image).

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [3.10.2] - 2026-11-21

### Changed

- Embedded cover art is no longer sent inside the `/music/track-tags` JSON. It
  is served as a cacheable image from `/music/embedded-artwork`, which makes
  switching tracks in the editor much lighter on slow connections.
- Album artwork images are cached by the browser until the artwork file
  changes. The music index now records each artwork file's fingerprint and
  size, so the first scan after upgrading rebuilds the index.
- `POST /music/artwork` responds with `folderArtwork: { path, fingerprint, size }`
  in place of `folderArtworkPath`.

### Removed

- `HEAD /music/artwork`. The artwork's size is part of the music index instead.

## [3.10.1] - 2026-11-15

### Fixed

- Update some missing information in the docker docs.

## [3.10.0] - 2026-11-14

### Added

- Set `DOCKER_SERVICE_NAME` in your `docker-compose.yml` to the service's name
  and the app's update instructions fill it in. It replaces the earlier use of
  the container's `hostname`, which defaults to a container ID. Without it the
  instructions show a placeholder.

### Changed

- The file-store API root reports `serviceName` instead of `containerName`.

## [3.9.0] - 2026-10-20

### Added

- You can edit tags and artwork on FLAC files. The audio is never touched.
- Music imports can convert files to a smaller size. Choose a maximum quality
  and FLAC files are converted to AAC or MP3, or hi-res FLAC is reduced to CD
  quality, with tags and artwork kept. A file that can't be converted is
  imported as it was.
- The Edit Track dialog shows each file's audio format: container, codec,
  sample rate, channels, duration, size, and bitrate.

## [3.8.0] - 2026-10-12

### Fixed

- Deleting, renaming, moving, or uploading files through the file store now
  patches the music index, so tracks no longer linger or go missing until the
  next scan. Changes made outside the app still need a scan.
- Concurrent music index updates are serialized, so simultaneous uploads or
  edits can no longer overwrite each other's changes.

## [3.7.0] - 2026-09-20

### Added

- A staged-import pipeline for adding new music: files (or whole folders)
  dropped for import are hashed into a `.music-staging` area with automatic
  duplicate detection, and the staged pool can be listed to resume an
  in-progress import after a page reload.
- `POST /delete-tracks` and `POST /add-tracks` on the music API, so deleting
  or adding tracks patches the durable music index directly instead of
  requiring a rescan. Deleting a track's last file from a folder now also
  removes the folder.
- `POST /artwork/remove`, `POST /artwork/embed`, and
  `POST /artwork/embedded/remove`, for deleting a folder's artwork image,
  pushing a folder's artwork into a set of tracks' embedded art, and
  stripping a track's embedded artwork without touching the folder image.
- `HEAD /artwork` reports a folder image's size and type without downloading
  it.
- `POST /delete` on the file-store API deletes a file or folder
  (recursively) within the mount.
- A `force` query parameter on `/music-index/scan` bypasses the cached
  mtime/size check for a full rescan.
- The file-store API root now reports a `containerName` when running in
  Docker, so the client can surface Docker-specific update instructions.

### Changed

- `POST /save-blob` now takes its target path from the query string, and
  `POST /load-blob` from the request body, instead of both requiring a
  `File-Store-Request` header.
- Writing or removing a folder's artwork now patches the durable music index
  directly instead of leaving it stale until the next scan.

### Fixed

- Dropped files with non-Latin1 characters in their names are now handled
  correctly.

## [3.6.0] - 2026-08-20

### Added

- A "Show in Finder" option on tracks that reveals the file in the server's
  native file manager (Finder, Explorer, ...) when running locally.
- The music and file-store API roots now report a `maxMusicIndexVersion` and
  `revealLabel` respectively, so the client can detect what the connected
  server supports.

### Changed

- Track listings are now sorted after a scan instead of left in scan order.
- Tag values are resolved across a file's embedded tag blocks instead of
  only the primary one, so a value present in one block but missing from
  another is no longer treated as absent.
- Legacy tag fields are migrated into ID3v2.3 on write.
- The trailing ID3v1 tag is regenerated from the file's post-write ID3v2.3
  fields on every track-tag write, instead of going stale and later
  resurrecting a cleared ID3v2.3 field via the format-priority fallback.
- Renamed `TrackTagsResponse.native` to `blocks` to describe what the field
  holds without leaning on `music-metadata`'s internal naming.

### Fixed

- Non-numeric track/disc/year/BPM values are now rejected instead of being
  silently written into the tag.

## [3.5.0] - 2026-08-10

### Added

- `task docker-image-size` to build the production Docker image and report
  its size, for measuring the impact of image-size changes.

### Changed

- Shrunk the production Docker image (~1.7GB to ~255MB) by switching to a
  multi-stage `node:24-alpine` build that installs only production
  dependencies (`npm ci --omit=dev`), instead of the full `node:24` image
  with its build toolchain.
- Added a root `.dockerignore` so local build artifacts like `node_modules`
  no longer leak into the image alongside the ones installed by `npm ci`.

### Fixed

- A throttled `/music-index/scan` progress stream could still write an event
  to the response after the scan had already finished and the response
  ended; the stream now stops sending once the scan is done.

## [3.4.0] - 2026-08-09

### Fixed

- A music library scan no longer crashes the whole server when it hits a
  corrupt or malformed audio file. `music-metadata`/`strtok3` can throw from
  a detached background read that escapes the per-file error handling; a
  crash guard installed only for the duration of a scan now catches this
  instead of taking down every connected client.

## [3.0.0] - 2026-08-09

### Added

- Multi-platform Docker builds (`linux/amd64`, `linux/arm64`) via `docker buildx`.
- Support for publishing through [colima](https://github.com/abiosoft/colima)
  as a lighter-weight alternative to Docker Desktop. `task docker-publish`
  detects it and prints setup steps when Docker isn't available.
- A resumable publish flow: a failed release can be safely rerun and picks up
  where it left off instead of bumping the version again.
- Colored, easier-to-read `--dry-run` output.

## [2.0.0] - 2026-06-12

### Fixed

- Re-published as v2.0.0 after v1.0.0's Docker image failed to push.

## [1.0.0] - 2026-06-12

### Added

- First tagged release of the server, including a `docker-publish` command
  for building and pushing the Docker image.

## [0.0.1] - 2025-06-09

### Added

- Initial Docker support for running the server in a container.

[unreleased]: https://github.com/gregtatum/indie-web/compare/v3.10.2...HEAD
[3.10.2]: https://github.com/gregtatum/indie-web/compare/v3.10.1...v3.10.2
[3.10.1]: https://github.com/gregtatum/indie-web/compare/v3.10.0...v3.10.1
[3.10.0]: https://github.com/gregtatum/indie-web/compare/v3.9.0...v3.10.0
[3.9.0]: https://github.com/gregtatum/indie-web/compare/v3.8.0...v3.9.0
[3.8.0]: https://github.com/gregtatum/indie-web/compare/v3.7.0...v3.8.0
[3.7.0]: https://github.com/gregtatum/indie-web/compare/v3.6.0...v3.7.0
[3.6.0]: https://github.com/gregtatum/indie-web/compare/v3.5.0...v3.6.0
[3.5.0]: https://github.com/gregtatum/indie-web/compare/v3.4.0...v3.5.0
[3.5.0]: https://github.com/gregtatum/indie-web/compare/v3.4.0...v3.5.0
[3.4.0]: https://github.com/gregtatum/indie-web/compare/v3.0.0...v3.4.0
[3.0.0]: https://github.com/gregtatum/indie-web/compare/v2.0.0...v3.0.0
[2.0.0]: https://github.com/gregtatum/indie-web/compare/v1.0.0...v2.0.0
[1.0.0]: https://github.com/gregtatum/indie-web/compare/v0.0.1...v1.0.0
[0.0.1]: https://github.com/gregtatum/indie-web/releases/tag/v0.0.1
