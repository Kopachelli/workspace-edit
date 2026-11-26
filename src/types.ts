export interface FileChange {
  /** Path relative to the workspace root. */
  path: string;
  /** New content, or null to delete the file. */
  content: string | Uint8Array | null;
  /**
   * Expected current hash ('sha256:<hex>' or bare hex). Defaults to the
   * hash observed at plan() time, i.e. "must be unchanged since planning".
   * For new files, defaults to "must not exist".
   */
  expectedHash?: string;
}

export type ChangeAction = 'create' | 'modify' | 'delete';

export interface PlannedChange {
  path: string;
  absPath: string;
  action: ChangeAction;
  content: string | Uint8Array | null;
  /** Hash the file must have at apply time; null means "must not exist". */
  expectedHash: string | null;
  /** Hash of the content that will be written; null for delete. */
  newHash: string | null;
}

export interface Plan {
  id: string;
  root: string;
  createdAt: number;
  changes: PlannedChange[];
}

export interface Conflict {
  path: string;
  reason: 'hash-mismatch' | 'missing' | 'exists' | 'unsafe-path';
  expected: string | null;
  actual: string | null;
}

export interface ApplyResult {
  ok: boolean;
  applied: string[];
  skipped: string[];
  conflicts: Conflict[];
  /** SHA-256 over the applied manifest, for audit trails. */
  manifestHash?: string;
}

export interface ApplyHooks {
  /** Called before each file mutation; throw to simulate a crash. */
  beforeWrite?(index: number, change: PlannedChange): void | Promise<void>;
}

export interface RecoveryReport {
  journalsFound: number;
  restored: string[];
  finalized: string[];
}
