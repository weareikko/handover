# Lean without elan: the archive of one release, checked by its digest.
# The image keeps no C compiler and no library for metaprograms: the proofs do not need them.
# Keep LEAN_VERSION equal to the version in `lean-toolchain`: `run.js` compares them.
FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979

ARG LEAN_VERSION=4.37.1
ARG TARGETARCH

RUN set -eu; \
  case "$TARGETARCH" in \
    amd64) name=linux; digest=dd354d8f12414de3ca9c53290c70c38f4272bd6d6c9b659da24fd3438873bea1 ;; \
    arm64) name=linux_aarch64; digest=58a922df91f3ffb084639f0cacc2cf370716c520a41d26c2a4da7e22fc31078f ;; \
    *) echo "No Lean archive for $TARGETARCH" >&2; exit 1 ;; \
  esac; \
  apt-get update; \
  apt-get install -y --no-install-recommends ca-certificates curl zstd; \
  rm -rf /var/lib/apt/lists/*; \
  curl -fsSL -o /tmp/lean.tar.zst "https://github.com/leanprover/lean4/releases/download/v${LEAN_VERSION}/lean-${LEAN_VERSION}-$name.tar.zst"; \
  echo "$digest  /tmp/lean.tar.zst" | sha256sum -c -; \
  mkdir /lean; \
  tar --zstd -xf /tmp/lean.tar.zst -C /lean --strip-components=1 \
    --exclude='*.a' --exclude='*.ilean' --exclude='*/bin/clang' --exclude='*/bin/*lld' --exclude='*/bin/llvm-ar' \
    --exclude='*/lib/libclang*' --exclude='*/lib/lean/Lake' --exclude='*/lib/lean/Lean' --exclude='*/src'; \
  rm /tmp/lean.tar.zst

ENV PATH=/lean/bin:$PATH
WORKDIR /proofs
