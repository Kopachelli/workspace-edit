# workspace-edit

[![npm](https://img.shields.io/npm/v/workspace-edit)](https://www.npmjs.com/package/workspace-edit) [![minzip](https://img.shields.io/bundlephobia/minzip/workspace-edit)](https://bundlephobia.com/package/workspace-edit) [![zero dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)](https://www.npmjs.com/package/workspace-edit?activeTab=dependencies)

Conflict-aware workspace editing for coding agents, codemods, generators, and migration tools.

> *"Can I apply these changes without silently overwriting newer work — and can I recover correctly if the operation is interrupted?"*

## Usage

```ts
import { plan, apply, recover } from 'workspace-edit';

const p = await plan(root, [
  { path: 'src/a.ts', content: newContent },          // expectedHash defaults to "unchanged since plan()"
  { path: 'src/old.ts', content: null },              // delete
  { path: 'src/b.ts', content: patched, expectedHash: 'sha256:…' },
]);

const result = await apply(p);
if (!result.ok) {
  console.log(result.conflicts); // structured per-file conflicts; nothing was written
}
// After a crash:
await recover(root);                    // finalize mode (default)
await recover(root, { mode: 'rollback' }); // all-or-nothing
```

## Contract

- **Preflight is all-or-nothing.** Every change's expected hash is checked before a single byte is written. Any conflict aborts the whole apply and returns a structured `Conflict[]`.
- **Each file is replaced atomically** (temp file + rename in the same directory).
- **Interrupted applies are recoverable.** Originals are backed up to `<root>/.workspace-edit/` and a journal records intent. `recover()` finishes or undoes the interrupted change set.
- **This is not a multi-file transaction.** Files become visible one at a time; the journal — not the filesystem — provides recoverability.

## Recover modes

- `finalize` (default): files that reached their post-state keep the new content; files that did not are restored. Per-file consistent.
- `rollback`: every file returns to pre-apply content. Use when the change set must be all-or-nothing.

## Guarantees and limits

- Hashes are SHA-256 over exact bytes — line endings, BOM, and encoding are preserved byte-for-byte.
- Paths are confined to the workspace root; escapes are rejected.
- Other writers can still modify a file *between* preflight and write (the check-then-act window is small but real). For strict guarantees, run applies in a quiet workspace or re-plan on conflict.
- Recovery trusts the journal inside the workspace. Do not delete `.workspace-edit/` after a crash.
- Replacing a file preserves its permissions — executable scripts stay executable (POSIX).

## Development

```sh
npm install
npm test
```

Requires Node ≥ 18 (uses `node:fs/promises`, `node:crypto`).

## Related packages

- [verifiable-log](https://github.com/Kopachelli/verifiable-log) — tamper-evident audit logs
- [time-budget](https://github.com/Kopachelli/time-budget) — deadline propagation

All by the same author; zero dependencies, MIT.
