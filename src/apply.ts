import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { hashFileContent, normalizeHash, sha256 } from './hash.js';
import type {
  ApplyHooks,
  ApplyResult,
  Conflict,
  Plan,
  PlannedChange,
} from './types.js';

export const JOURNAL_DIR = '.workspace-edit';

interface JournalEntry {
  path: string;
  backup: string | null;
  hadOriginal: boolean;
  oldHash: string | null;
  newHash: string | null;
}

interface Journal {
  id: string;
  root: string;
  createdAt: number;
  entries: JournalEntry[];
}

function journalDir(root: string): string {
  return path.join(root, JOURNAL_DIR);
}

function journalPath(root: string, id: string): string {
  return path.join(journalDir(root), `journal-${id}.json`);
}

function backupDir(root: string, id: string): string {
  return path.join(journalDir(root), 'backups', id);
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

async function preflight(plan: Plan): Promise<Conflict[]> {
  const conflicts: Conflict[] = [];
  for (const change of plan.changes) {
    const actual = await hashIfExists(change.absPath);
    if (change.expectedHash === null) {
      if (actual !== null) {
        conflicts.push({
          path: change.path,
          reason: 'exists',
          expected: null,
          actual,
        });
      }
    } else {
      const expected = normalizeHash(change.expectedHash);
      if (actual === null) {
        conflicts.push({ path: change.path, reason: 'missing', expected, actual: null });
      } else if (actual !== expected) {
        conflicts.push({ path: change.path, reason: 'hash-mismatch', expected, actual });
      }
    }
  }
  return conflicts;
}

async function writeAtomic(absPath: string, content: string | Uint8Array): Promise<void> {
  await mkdir(path.dirname(absPath), { recursive: true });
  const tmp = `${absPath}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmp, content);
  // Preserve the original file's mode — writeFile uses the process default,
  // so replacing an executable script or a 0600 config silently drops its
  // permissions otherwise (0.1.x bug).
  try {
    const s = await stat(absPath);
    if (s.isFile()) await chmod(tmp, s.mode);
  } catch { /* new file — default mode is correct */ }
  await rename(tmp, absPath);
}

/**
 * Apply a plan to the workspace.
 *
 * Contract:
 * - Preflight is all-or-nothing: any conflict aborts before a single
 *   byte is written.
 * - Each file is replaced atomically (temp file + rename).
 * - Originals are backed up to a journal inside the workspace before
 *   mutation; call recover(root) after a crash to restore or finalize.
 * - This is NOT a multi-file transaction: files become visible one at
 *   a time. The journal is what makes interruption recoverable.
 */
export async function apply(
  plan: Plan,
  opts: { hooks?: ApplyHooks } = {},
): Promise<ApplyResult> {
  const conflicts = await preflight(plan);
  if (conflicts.length > 0) {
    return { ok: false, applied: [], skipped: [], conflicts };
  }

  const jDir = journalDir(plan.root);
  const bDir = backupDir(plan.root, plan.id);
  await mkdir(bDir, { recursive: true });

  const entries: JournalEntry[] = [];
  const applied: string[] = [];
  const skipped: string[] = [];

  // Phase 1: back up originals. Re-verify hashes as we go — preflight ran
  // earlier and the workspace may have drifted since (TOCTOU narrowing;
  // full race-freedom needs locking, which is documented out of scope).
  const drifted: Conflict[] = [];
  for (let i = 0; i < plan.changes.length; i++) {
    const change = plan.changes[i];
    const oldHash = await hashIfExists(change.absPath);
    const preflightExpected = change.expectedHash === null ? null : normalizeHash(change.expectedHash);
    if (oldHash !== preflightExpected) {
      drifted.push({ path: change.path, reason: 'hash-mismatch', expected: preflightExpected, actual: oldHash });
      continue;
    }
    const existed = oldHash !== null;
    let backup: string | null = null;
    if (existed) {
      backup = path.join(bDir, String(i));
      await writeFile(backup, await readFile(change.absPath));
    }
    entries.push({
      path: change.path,
      backup,
      hadOriginal: existed,
      oldHash,
      newHash: change.newHash,
    });
  }

  if (drifted.length > 0) {
    return { ok: false, applied: [], skipped: [], conflicts: drifted };
  }

  // Phase 2: write the journal, then mutate.
  const journal: Journal = {
    id: plan.id,
    root: plan.root,
    createdAt: Date.now(),
    entries,
  };
  await writeFile(journalPath(plan.root, plan.id), JSON.stringify(journal, null, 2));

  for (let i = 0; i < plan.changes.length; i++) {
    const change = plan.changes[i];
    await opts.hooks?.beforeWrite?.(i, change);

    if (change.action === 'delete') {
      const exists = (await hashIfExists(change.absPath)) !== null;
      if (exists) {
        await rm(change.absPath);
        applied.push(change.path);
      } else {
        skipped.push(change.path);
      }
      continue;
    }

    const current = await hashIfExists(change.absPath);
    if (current === change.newHash) {
      skipped.push(change.path); // already in desired state
      continue;
    }
    await writeAtomic(change.absPath, change.content as string | Uint8Array);
    applied.push(change.path);
  }

  // Phase 3: finalize — remove journal and backups.
  await rm(journalPath(plan.root, plan.id), { force: true });
  await rm(bDir, { recursive: true, force: true });

  const manifestHash = sha256(
    JSON.stringify({
      id: plan.id,
      applied: applied.slice().sort(),
      changes: plan.changes.map((c) => ({
        path: c.path,
        action: c.action,
        newHash: c.newHash,
      })),
    }),
  );

  return { ok: true, applied, skipped, conflicts: [], manifestHash };
}
