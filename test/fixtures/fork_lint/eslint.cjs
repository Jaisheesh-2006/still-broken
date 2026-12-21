'use strict';
// Stand-in for the fork's eslint 4 command-line entry, copied by the fork_lint tests to
// <temp fork>/node_modules/eslint/bin/eslint.js. It lints nothing: it reads the text on stdin and prints an ESLint
// JSON report the way `--stdin --fix-dry-run --format json` does.
//   - text holding 'FAKE_EXIT_2'   → exit 2 with stderr 'Oops! Something went wrong.' (ESLint crashed)
//   - text holding 'FAKE_NOT_JSON' → exit 0, stdout that is not JSON, stderr 'fake: no report'
//   - otherwise: a trailing ';' on every line is "fixed" (report.output, only when something changed); a line holding
//     'unused' gives one no-unused-vars error (severity 2) on that line; a line holding 'console' gives one warning
//     (severity 1). Exit 1 when an error is left, else 0.
const chunks = [];
process.stdin.on('data', (chunk) => chunks.push(chunk));
process.stdin.on('end', () => {
  const text = Buffer.concat(chunks).toString('utf8');
  if (text.includes('FAKE_EXIT_2')) {
    process.stderr.write('Oops! Something went wrong.\nsecond line\n');
    process.exitCode = 2;
    return;
  }
  if (text.includes('FAKE_NOT_JSON')) {
    process.stdout.write('this is not a report');
    process.stderr.write('fake: no report\n');
    return;
  }
  const fixed = text.replace(/;$/gm, '');
  const messages = [];
  fixed.split('\n').forEach((line, i) => {
    const unused = line.indexOf('unused');
    if (unused >= 0) {
      messages.push({ ruleId: 'no-unused-vars', severity: 2, line: i + 1, column: unused + 1, message: "'unused' is assigned a value but never used." });
    }
    const consoleAt = line.indexOf('console');
    if (consoleAt >= 0) {
      messages.push({ ruleId: 'no-console', severity: 1, line: i + 1, column: consoleAt + 1, message: 'Unexpected console statement.' });
    }
  });
  const errorCount = messages.filter((m) => m.severity === 2).length;
  const result = { filePath: process.argv[process.argv.indexOf('--stdin-filename') + 1], messages, errorCount, warningCount: messages.length - errorCount };
  if (fixed !== text) result.output = fixed;
  process.stdout.write(JSON.stringify([result]));
  process.exitCode = errorCount > 0 ? 1 : 0;
});
