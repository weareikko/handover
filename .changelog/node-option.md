### Added

- `--node <path>` chooses the Node.js binary of the app, and each reload reads it again: a release can change the version of Node.js with no lost request

### Fixed

- A process that the system cannot run is detected at once, instead of at the end of `--start-timeout`
