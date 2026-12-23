### Added

- `handover <file>` runs a Node.js server and reloads it on `SIGHUP` with no lost request; a new version that does not start leaves the previous one in service
- `handover reload` reloads a running app and fails when the new version does not start
