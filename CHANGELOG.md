# Changelog

All notable changes to this project are documented in this file. Each pull request adds a fragment in `.changelog/`; a release folds them in here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## 0.0.5 - 2026-12-23

### Added

- The package ships an agent skill that teaches coding agents to set up `handover`, write a deploy script and diagnose a failed reload ([#10])

[#10]: https://github.com/weareikko/handover/pull/10

## 0.0.4 - 2026-12-23

### Added

- `--node <path>` chooses the Node.js binary of the app, and each reload reads it again: a release can change the version of Node.js with no lost request ([#7])

### Fixed

- A process that the system cannot run is detected at once, instead of at the end of `--start-timeout` ([#7])

[#7]: https://github.com/weareikko/handover/pull/7

## 0.0.3 - 2026-12-23

### Fixed

- Reloads work after a deploy deletes the release directory that contained `handover` at its start ([#6])

[#6]: https://github.com/weareikko/handover/pull/6

## 0.0.2 - 2026-12-23

### Fixed

- Publish the command to npm: version 0.0.1 is an empty placeholder there ([#5])

[#5]: https://github.com/weareikko/handover/pull/5

## 0.0.1 - 2026-12-23

### Added

- `handover <file>` runs a Node.js server and reloads it on `SIGHUP` with no lost request; a new version that does not start leaves the previous one in service ([#1])
- `handover reload` reloads a running app and fails when the new version does not start ([#1])

[#1]: https://github.com/weareikko/handover/pull/1
