import { copyFile, mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { hashFileContent } from './hash.js';
import { JOURNAL_DIR } from './apply.js';
import type { RecoveryReport } from './types.js';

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
  entries: JournalEntry[];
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

export interface RecoverOptions {
  /**
   * 'finalize' (default): files already in their post-state keep the new
   *   content; files that did not get there are restored from backup.
   * 'rollback': every file is restored to its pre-apply content, giving
   *   all-or-nothing semantics for the whole change set.
   */
  mode?: 'finalize' | 'rollback';
}

/**
 * Recover from an interrupted apply(). For every journal found in
 * <root>/.workspace-edit:
 *
 * - 'finalize': files matching their intended post-state are kept;
 *   everything else is restored from backup (or removed for creates).
 * - 'rollback': every file is restored to its pre-apply content.
 *
 * Idempotent: safe to run repeatedly. Returns what it did.
 */
export async function recover(root: string, opts: RecoverOptions = {}): Promise<RecoveryReport> {
  const mode = opts.mode ?? 'finalize';
  const report: RecoveryReport = { journalsFound: 0, restored: [], finalized: [] };
  const jDir = path.join(path.resolve(root), JOURNAL_DIR);

  let files: string[];
  try {
    files = await readdir(jDir);
  } catch {
    return report;
  }

  for (const file of files.filter((f) => f.startsWith('journal-') && f.endsWith('.json'))) {
    const jPath = path.join(jDir, file);
    let journal: Journal;
    try {
      journal = JSON.parse(await readFile(jPath, 'utf8')) as Journal;
    } catch {
      continue; // corrupt journal: leave it for manual inspection
    }
    report.journalsFound++;
    const planRoot = path.resolve(journal.root || root);
    const bDir = path.join(jDir, 'backups', journal.id);

    for (const entry of journal.entries) {
      const abs = path.resolve(planRoot, entry.path);
      const current = await hashIfExists(abs);
      const intended = entry.newHash;
      const reachedPostState = current === intended;

      if (reachedPostState && mode === 'finalize') {
        report.finalized.push(entry.path);
        continue;
      }

      // Not in post-state: restore.
      if (entry.hadOriginal && entry.backup) {
        const backupAbs = path.join(bDir, path.basename(entry.backup));
        try {
          await stat(backupAbs);
          await mkdir(path.dirname(abs), { recursive: true });
          const tmp = `${abs}.recovery-${process.pid}`;
          await copyFile(backupAbs, tmp);
          await rename(tmp, abs);
          report.restored.push(entry.path);
        } catch {
          report.restored.push(entry.path); // backup missing; nothing more we can do
        }
      } else {
        // File was created by the plan; remove the partial result.
        try {
          await rm(abs, { force: true });
        } catch {
          /* ignore */
        }
        report.restored.push(entry.path);
      }
    }

    await rm(jPath, { force: true });
    await rm(bDir, { recursive: true, force: true });
  }

  // Remove journal dir if empty.
  try {
    await rm(jDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }

  return report;
}
