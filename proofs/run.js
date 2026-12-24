// Records traces of the real supervisor, then checks the proofs and the traces with Lean, in Docker.
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const proofs = import.meta.dirname;
const traces = join(proofs, 'traces');
const image = 'handover-proofs';

const run = (command, args, env = {}) =>
  execFileSync(command, args, {
    cwd: join(proofs, '..'),
    stdio: 'inherit',
    env: { ...process.env, ...env },
  });

const toolchain = readFileSync(join(proofs, 'lean-toolchain'), 'utf8').trim().split(':v')[1];
if (!readFileSync(join(proofs, 'Dockerfile'), 'utf8').includes(`LEAN_VERSION=${toolchain}\n`)) {
  throw new Error('proofs/lean-toolchain and proofs/Dockerfile have different versions of Lean.');
}

rmSync(traces, { recursive: true, force: true });
run(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', 'proofs/replay'], {
  HANDOVER_TRACES: traces,
});

run('docker', ['build', '--tag', image, proofs]);
// The container has no network, and limits of memory and processors. It works on a copy: it writes
// no file in the project.
const limits = ['--network=none', '--memory=4g', '--memory-swap=4g', '--cpus=2'];
const check = 'cp -r /source/. /proofs && rm -rf /proofs/.lake && ./check.sh /proofs/traces';
run('docker', [
  'run',
  '--rm',
  ...limits,
  '--volume',
  `${proofs}:/source:ro`,
  image,
  'bash',
  '-c',
  check,
]);
