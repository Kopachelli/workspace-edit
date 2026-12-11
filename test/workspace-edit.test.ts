import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { apply, hashFileContent, plan, recover } from '../dist/esm/index.js';

async function tmp(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), 'wse-'));
}

test('apply creates, modifies, and deletes files', async () => {
  const root = await tmp();
  try {
    await writeFile(path.join(root, 'old.txt'), 'old');
    await mkdir(path.join(root, 'sub'), { recursive: true });

    const p = await plan(root, [
      { path: 'new.txt', content: 'hello' },
      { path: 'old.txt', content: 'updated' },
      { path: 'sub/old.txt', content: null },
    ]);
    // sub/old.txt does not exist; delete of absent file is a no-op skip.
    const res = await apply(p);
    assert.equal(res.ok, true);
    assert.deepEqual((await readFile(path.join(root, 'new.txt'), 'utf8')), 'hello');
    assert.deepEqual((await readFile(path.join(root, 'old.txt'), 'utf8')), 'updated');
    assert.ok(res.manifestHash);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('conflict aborts before any write', async () => {
  const root = await tmp();
  try {
    await writeFile(path.join(root, 'a.txt'), 'original-a');
    await writeFile(path.join(root, 'b.txt'), 'original-b');

    const p = await plan(root, [
      { path: 'a.txt', content: 'new-a' },
      { path: 'b.txt', content: 'new-b' },
    ]);
    // Simulate another writer touching b.txt after planning.
    await writeFile(path.join(root, 'b.txt'), 'changed-by-someone-else');

    const res = await apply(p);
    assert.equal(res.ok, false);
    assert.equal(res.conflicts.length, 1);
    assert.equal(res.conflicts[0].reason, 'hash-mismatch');
    // Nothing was written.
    assert.equal(await readFile(path.join(root, 'a.txt'), 'utf8'), 'original-a');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('delete removes the file', async () => {
  const root = await tmp();
  try {
    await writeFile(path.join(root, 'doomed.txt'), 'bye');
    const p = await plan(root, [{ path: 'doomed.txt', content: null }]);
    const res = await apply(p);
    assert.equal(res.ok, true);
    await assert.rejects(stat(path.join(root, 'doomed.txt')));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('crash mid-apply is recoverable', async () => {
  const root = await tmp();
  try {
    await writeFile(path.join(root, 'one.txt'), 'one-original');
    await writeFile(path.join(root, 'two.txt'), 'two-original');
    await writeFile(path.join(root, 'three.txt'), 'three-original');

    const p = await plan(root, [
      { path: 'one.txt', content: 'one-new' },
      { path: 'two.txt', content: 'two-new' },
      { path: 'three.txt', content: 'three-new' },
    ]);

    // Crash after the second write.
    await assert.rejects(
      apply(p, {
        hooks: {
          beforeWrite(i) {
            if (i === 2) throw new Error('simulated crash');
          },
        },
      }),
    );

    // Journal exists; one.txt and two.txt reached post-state, three.txt did not.
    const report = await recover(root);
    assert.equal(report.journalsFound, 1);
    // finalize mode: completed files keep new content, interrupted file restored.
    assert.equal(await readFile(path.join(root, 'one.txt'), 'utf8'), 'one-new');
    assert.equal(await readFile(path.join(root, 'two.txt'), 'utf8'), 'two-new');
    assert.equal(await readFile(path.join(root, 'three.txt'), 'utf8'), 'three-original');

    // Journal cleaned up; recover is idempotent.
    const again = await recover(root);
    assert.equal(again.journalsFound, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('recover with rollback mode restores everything', async () => {
  const root = await tmp();
  try {
    await writeFile(path.join(root, 'a.txt'), 'a-original');
    await writeFile(path.join(root, 'b.txt'), 'b-original');
    const p = await plan(root, [
      { path: 'a.txt', content: 'a-new' },
      { path: 'b.txt', content: 'b-new' },
    ]);
    await assert.rejects(
      apply(p, {
        hooks: {
          beforeWrite(i) {
            if (i === 1) throw new Error('crash');
          },
        },
      }),
    );
    await recover(root, { mode: 'rollback' });
    assert.equal(await readFile(path.join(root, 'a.txt'), 'utf8'), 'a-original');
    assert.equal(await readFile(path.join(root, 'b.txt'), 'utf8'), 'b-original');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('recover finalizes changes that already match post-state', async () => {
  const root = await tmp();
  try {
    await writeFile(path.join(root, 'x.txt'), 'x-original');
    const p = await plan(root, [{ path: 'x.txt', content: 'x-new' }]);
    // Apply fully, then verify no journal remains.
    const res = await apply(p);
    assert.equal(res.ok, true);
    assert.equal(await readFile(path.join(root, 'x.txt'), 'utf8'), 'x-new');
    const report = await recover(root);
    assert.equal(report.journalsFound, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('path escaping root is rejected', async () => {
  const root = await tmp();
  try {
    await assert.rejects(plan(root, [{ path: '../escape.txt', content: 'x' }]), /escapes/);
    await assert.rejects(plan(root, [{ path: 'sub/../../escape.txt', content: 'x' }]), /escapes/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('binary content round-trips', async () => {
  const root = await tmp();
  try {
    const bytes = new Uint8Array([0, 1, 2, 255, 254, 10]);
    const p = await plan(root, [{ path: 'bin.dat', content: bytes }]);
    const res = await apply(p);
    assert.equal(res.ok, true);
    const back = await readFile(path.join(root, 'bin.dat'));
    assert.deepEqual(new Uint8Array(back), bytes);
    assert.equal(hashFileContent(bytes), p.changes[0].newHash);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('CRLF content is preserved byte-for-byte', async () => {
  const root = await tmp();
  try {
    const content = 'line1\r\nline2\r\n';
    const p = await plan(root, [{ path: 'crlf.txt', content }]);
    await apply(p);
    const back = await readFile(path.join(root, 'crlf.txt'), 'utf8');
    assert.equal(back, content);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('apply preserves executable file mode on replace', { skip: process.platform === 'win32' }, async () => {
  const root = await tmp();
  try {
    const f = path.join(root, 'run.sh');
    await writeFile(f, 'old');
    const { chmod } = await import('node:fs/promises');
    await chmod(f, 0o755);
    const p = await plan(root, [{ path: 'run.sh', content: 'new' }]);
    const res = await apply(p);
    assert.equal(res.ok, true);
    assert.equal((await stat(f)).mode & 0o777, 0o755);
    assert.equal(await readFile(f, 'utf8'), 'new');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
