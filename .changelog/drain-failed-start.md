### Fixed

- With several `--workers`, a version that does not start loses no request: the processes that already listened finish their requests before `SIGTERM`
