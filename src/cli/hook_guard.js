import { readFileSync } from 'node:fs';
import { runHookGuard } from '../tools/hook_guard.js';
import { isEntryPoint } from './common.js';

/** Reads the hook payload from stdin; '' when stdin is missing or unreadable (the guard then denies). */
function readStdin() {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

if (isEntryPoint(import.meta.url)) {
  const { exitCode, stderr } = await runHookGuard({ argv: process.argv.slice(2), stdinText: readStdin() });
  if (stderr) process.stderr.write(`${stderr}\n`);
  process.exitCode = exitCode;
}
