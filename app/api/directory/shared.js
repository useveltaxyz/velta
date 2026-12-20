// Shared pieces for the /api/directory routes.
import { httpErr } from '@/lib/core';
import { DIRECTORY_NOTE, directoryConfig } from '@/lib/directory';

export function requireDirectory() {
  if (!directoryConfig(process.env).enabled) {
    throw httpErr(503, 'directory_disabled', 'The Velta tool directory is switched off right now. See /status.');
  }
}

export { DIRECTORY_NOTE };
