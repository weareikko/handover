### Fixed

- An old process gets `SIGTERM` once: a stop of the service during its last requests sent it again, and some apps then exit at once
