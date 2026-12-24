### Added

- `--health <[:port]path>`: a new process goes in service only when it answers this path with a status 2xx. The check runs in the new process, so the old version cannot answer for it, and no client reaches the new version before
- `handover activate <release>` puts a release in service: it changes the link, reloads or starts the app, goes back to the previous release after a failure, and deletes the old releases with `--keep`

- A second `handover start` with the same PID file waits until the first one stops, then starts at once: a process manager can replace the command of the service with a very short outage

### Fixed

- `handover reload` sends no signal when the ID of an old PID file belongs to another process
- An app that closes its server on `SIGTERM` but does not call `process.exit()`, such as SvelteKit, stops at once and not after `--stop-timeout`
