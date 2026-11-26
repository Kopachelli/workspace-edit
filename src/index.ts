export { plan, UnsafePathError } from './plan.js';
export { apply, JOURNAL_DIR } from './apply.js';
export { recover } from './recover.js';
export type { RecoverOptions } from './recover.js';
export { sha256, hashFileContent, normalizeHash } from './hash.js';
export type {
  ApplyHooks,
  ApplyResult,
  ChangeAction,
  Conflict,
  FileChange,
  Plan,
  PlannedChange,
  RecoveryReport,
} from './types.js';
