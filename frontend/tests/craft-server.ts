import assert from 'node:assert/strict';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const backend = fileURLToPath(new URL('../../backend/', import.meta.url));
const dist = fileURLToPath(new URL('../dist/', import.meta.url));

export async function buildCraftServer() {
  const directory = await mkdtemp(join(tmpdir(), 'havanagila-craft-'));
  const binary = join(directory, process.platform === 'win32' ? 'havanagila.exe' : 'havanagila');
  const save = join(directory, 'craft');
  const world = join(save, 'world.bin');
  const players = join(save, 'players');
  let running: ChildProcess | undefined;
  try {
    await exec('go', ['build', '-o', binary, './cmd/havanagila'], { cwd: backend, timeout: 120_000 });
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }

  async function stop(): Promise<void> {
    const child = running;
    running = undefined;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exit = once(child, 'exit');
    child.kill('SIGTERM');
    const timer = setTimeout(() => { child.kill('SIGKILL'); }, 9_000);
    try {
      const [code, signal] = await exit;
      if (process.platform !== 'win32') assert.equal(code, 0, `Backend failed graceful shutdown: ${code ?? signal}`);
    } finally { clearTimeout(timer); }
  }

  function start(): Promise<string> {
    assert.equal(running, undefined);
    const child = spawn(binary, ['-addr', '127.0.0.1:0', '-static', dist, '-data', directory], { cwd: backend });
    running = child;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    return new Promise((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => reject(new Error(`Backend did not start: ${stderr}`)), 10_000);
      child.once('error', err => { clearTimeout(timer); reject(err); });
      child.once('exit', (code, signal) => { clearTimeout(timer); reject(new Error(`Backend exited (${code ?? signal}): ${stderr}`)); });
      child.stderr.on('data', (data: string) => { stderr = (stderr + data).slice(-2000); });
      child.stdout.on('data', (data: string) => {
        stdout += data;
        const address = /^LISTEN (http:\/\/127\.0\.0\.1:\d+)\r?\n/m.exec(stdout)?.[1];
        if (address) { clearTimeout(timer); resolve(address); }
      });
    });
  }

  return {
    world, players, start, stop,
    async dispose(): Promise<void> {
      try { await stop(); } finally { await rm(directory, { recursive: true, force: true }); }
    },
  };
}
