import { randomUUID } from 'node:crypto';
import { mkdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { hashFileContent, normalizeHash } from './hash.js';
import type { FileChange, Plan, PlannedChange } from './types.js';

export class UnsafePathError extends Error {
  constructor(file: string) {
    super(`Change path escapes the workspace root: ${file}`);
    this.name = 'UnsafePathError';
  }
}

function resolveInside(root: string, rel: string): string {
  const abs = path.resolve(root, rel);
  const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep;
  if (abs !== root && !abs.startsWith(rootWithSep)) {
    throw new UnsafePathError(rel);
  }
  return abs;
}

async function hashIfExists(abs: string): Promise<string | null> {
  try {
    const s = await stat(abs);
    if (!s.isFile()) return null;
    return hashFileContent(await readFile(abs));
  } catch {
    return null;
  }
}

/**
 * Compute a plan: for every change, record the action, the expected
 * current hash (precondition), and the hash of the new content.
 * Reads the workspace but writes nothing.
 */
export async function plan(root: string, changes: FileChange[]): Promise<Plan> {
  const absRoot = path.resolve(root);
  await mkdir(absRoot, { recursive: true });
  const planned: PlannedChange[] = [];

  for (const change of changes) {
    const absPath = resolveInside(absRoot, change.path);
    const currentHash = await hashIfExists(absPath);
    const content = change.content;
    const isDelete = content === null;
    const newHash = isDelete ? null : hashFileContent(content);

    let action: PlannedChange['action'];
    let expectedHash: string | null;
    if (isDelete) {
      action = 'delete';
      expectedHash =
        change.expectedHash !== undefined
          ? normalizeHash(change.expectedHash)
          : currentHash;
    } else if (currentHash === null) {
      action = 'create';
      expectedHash =
        change.expectedHash !== undefined ? normalizeHash(change.expectedHash) : null;
    } else {
      action = 'modify';
      expectedHash =
        change.expectedHash !== undefined
          ? normalizeHash(change.expectedHash)
          : currentHash;
    }
    planned.push({
      path: change.path,
      absPath,
      action,
      content: change.content,
      expectedHash,
      newHash,
    });
  }

  return { id: randomUUID(), root: absRoot, createdAt: Date.now(), changes: planned };
}
