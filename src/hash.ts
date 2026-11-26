import { createHash } from 'node:crypto';

export function sha256(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

export function hashFileContent(data: string | Uint8Array): string {
  return 'sha256:' + sha256(typeof data === 'string' ? Buffer.from(data, 'utf8') : data);
}

/** Normalize 'sha256:abc' or 'abc' to 'sha256:abc'. */
export function normalizeHash(hash: string): string {
  return hash.startsWith('sha256:') ? hash : `sha256:${hash}`;
}
