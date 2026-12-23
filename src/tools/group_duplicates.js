const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const FAILING_LINE = /^.+:[1-9]\d*$/;

function commitKey(record) {
  const value = record.fixCommit === undefined || record.fixCommit === null ? record.commit : record.fixCommit;
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new TypeError(`record ${record.issue}: fixCommit/commit must be a string or null`);
  const key = value.trim().toLowerCase();
  return key === '' ? null : key;
}

function lineKey(record) {
  const value = record.failingLine;
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new TypeError(`record ${record.issue}: failingLine must be a string or null`);
  const key = value.trim().replaceAll('\\', '/');
  if (key === '') return null;
  if (!FAILING_LINE.test(key)) throw new TypeError(`record ${record.issue}: failingLine must be 'file:line', got ${value}`);
  return key;
}

function addTo(map, key, issue) {
  if (key === null) return;
  if (!map.has(key)) map.set(key, []);
  map.get(key).push(issue);
}

/**
 * Groups ledger records that share a fixing commit or a failing line, and names the oldest issue of each group. Sharing one
 * never changes a verdict: the bisect pass writes it as sameFixAs ('same fix as #<older>'), and only the duplicate check may
 * call an issue a duplicate. Pure: the input is not modified.
 *
 * Keys read from each record (other fields are ignored, so full ledger records may be passed):
 *   - commit key: `record.fixCommit` when it is neither undefined nor null, else `record.commit` (the ledger's
 *     fixing-commit field). Trimmed and lower-cased; '' (after trimming), null or undefined means "no commit".
 *     Commits are compared exactly (no short-SHA prefix matching).
 *   - line key: `record.failingLine`, 'file:line' with line a positive integer (e.g. 'src/plugin/utc/index.js:42').
 *     Trimmed and backslashes turned into '/', so 'src\\index.js:7' and 'src/index.js:7' are the same line;
 *     '' (after trimming), null or undefined means "no line".
 *
 * groups: one per key shared by 2 or more records (a key held by one record makes no group). kind 'commit' or 'line';
 *   key = the normalised key; issues = the issue numbers, ascending. Ordered by their lowest issue ascending, then
 *   'commit' before 'line', then key ascending (string order). An issue can be in a commit group and a line group.
 * sameAs: groups that share an issue are joined (transitively: 1 and 2 share a commit, 2 and 3 share a line →
 *   1, 2, 3 are one set). In each joined set the lowest issue is NOT a key; every other issue
 *   maps to it. Issues in no group are not keys. Keys are issue numbers (as object keys, so strings), values numbers.
 *
 * @param {Array<{ issue: number, fixCommit?: string|null, commit?: string|null, failingLine?: string|null }>} records
 * @returns {{ groups: Array<{ key: string, kind: 'commit'|'line', issues: number[] }>, sameAs: Record<string, number> }}
 *   Plain JSON. { groups: [], sameAs: {} } for [] or when nothing is shared.
 * @throws {TypeError} when records is not an array; an entry is not an object; an issue is not a positive integer;
 *   two records have the same issue; fixCommit/commit (whichever is read) is present and not a string;
 *   failingLine is present and not a string, or not 'file:line'.
 * @example groupDuplicates([{ issue: 929, commit: 'ABC123' }, { issue: 1001, fixCommit: 'abc123' }, { issue: 1200, commit: null }])
 *   // → { groups: [{ key: 'abc123', kind: 'commit', issues: [929, 1001] }], sameAs: { 1001: 929 } }
 * @example groupDuplicates([{ issue: 5, failingLine: 'src/index.js:10' }, { issue: 3, failingLine: 'src\\index.js:10', commit: 'f00' }, { issue: 9, commit: 'f00' }])
 *   // → { groups: [{ key: 'f00', kind: 'commit', issues: [3, 9] }, { key: 'src/index.js:10', kind: 'line', issues: [3, 5] }],
 *   //     sameAs: { 5: 3, 9: 3 } }
 * @example groupDuplicates([{ issue: 1, failingLine: 'a.js:1' }, { issue: 2, failingLine: 'a.js:2' }])  // → { groups: [], sameAs: {} }
 */
export function groupDuplicates(records) {
  if (!Array.isArray(records)) throw new TypeError('records must be an array');
  const seen = new Set();
  const byCommit = new Map();
  const byLine = new Map();
  for (const record of records) {
    if (!isPlainObject(record)) throw new TypeError('every record must be an object');
    const { issue } = record;
    if (!Number.isInteger(issue) || issue <= 0) throw new TypeError(`issue must be a positive integer, got ${issue}`);
    if (seen.has(issue)) throw new TypeError(`issue ${issue} appears twice`);
    seen.add(issue);
    addTo(byCommit, commitKey(record), issue);
    addTo(byLine, lineKey(record), issue);
  }

  const groups = [];
  for (const [kind, map] of [['commit', byCommit], ['line', byLine]]) {
    for (const [key, issues] of map) {
      if (issues.length >= 2) groups.push({ key, kind, issues: [...issues].sort((a, b) => a - b) });
    }
  }
  groups.sort((a, b) => {
    if (a.issues[0] !== b.issues[0]) return a.issues[0] - b.issues[0];
    if (a.kind !== b.kind) return a.kind === 'commit' ? -1 : 1;
    if (a.key === b.key) return 0;
    return a.key < b.key ? -1 : 1;
  });

  // Union-find over issues; each set's root is its lowest issue.
  const parent = new Map();
  const find = (x) => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root);
    parent.set(x, root);
    return root;
  };
  for (const group of groups) {
    for (const issue of group.issues) if (!parent.has(issue)) parent.set(issue, issue);
    for (const issue of group.issues.slice(1)) {
      const a = find(group.issues[0]);
      const b = find(issue);
      if (a !== b) parent.set(Math.max(a, b), Math.min(a, b));
    }
  }
  const sameAs = {};
  for (const issue of [...parent.keys()].sort((a, b) => a - b)) {
    const root = find(issue);
    if (root !== issue) sameAs[issue] = root;
  }
  return { groups, sameAs };
}
