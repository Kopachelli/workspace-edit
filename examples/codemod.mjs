// Apply a multi-file change set with hash preconditions, then recover
// safely if the process dies mid-apply.
//
// Run:  npm install && npm run build && node examples/codemod.mjs
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { apply, plan, recover } from 'workspace-edit';

const root = await mkdtemp(path.join(tmpdir(), 'wse-demo-'));

// A tiny "codemod": rename a function across two files.
await mkdir(path.join(root, 'src'), { recursive: true });
await writeFile(path.join(root, 'src/util.ts'), 'export function oldName() { return 1; }\n');
await writeFile(path.join(root, 'src/main.ts'), 'import { oldName } from "./util.js";\noldName();\n');

// 1. Plan: expectedHash defaults to "unchanged since plan()".
const p = await plan(root, [
  { path: 'src/util.ts', content: 'export function newName() { return 1; }\n' },
  { path: 'src/main.ts', content: 'import { newName } from "./util.js";\nnewName();\n' },
]);

// 2. Apply. If someone edited either file after planning, preflight
//    fails and NOTHING is written — conflicts are reported per file.
const result = await apply(p);
console.log('applied:', result.applied, 'manifest:', result.manifestHash?.slice(0, 12));

// 3. Crash recovery: if apply() was interrupted, call recover(root).
//    mode 'finalize' keeps finished files; 'rollback' undoes everything.
// const report = await recover(root);

await rm(root, { recursive: true, force: true });
console.log('demo workspace cleaned up');
