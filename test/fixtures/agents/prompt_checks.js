// Shared checks for the six-part prompts of the Reproducer and the Sceptic (see their contracts):
// <role>, one untrusted-data sentence, the data tags, <rules>, <task>, <output>, separated by blank lines.
import assert from 'node:assert/strict';

/** All-capital words a prompt may hold that are names, not emphasis. */
const NAMES_IN_CAPITALS = new Set(['UTC', 'JSON', 'IANA', 'API', 'ISO', 'UTF', 'CLI', 'NPM', 'URL', 'ESM', 'CJS', 'CI']);

/** Text from `start` up to and including the first `end` after it. */
function cut(text, start, end) {
  assert.ok(text.startsWith(start), `expected ${start} next, got ${JSON.stringify(text.slice(0, 60))}`);
  const at = text.indexOf(end, start.length);
  assert.ok(at >= 0, `no ${end}`);
  return { part: text.slice(0, at + end.length), rest: text.slice(at + end.length) };
}

function skipBlankLine(rest, next) {
  assert.ok(rest.startsWith('\n\n'), `a blank line before ${next}`);
  return rest.slice(2);
}

/**
 * Splits a prompt into its six parts, asserting their order and that the data part is exactly `blocks` (the
 * tagUntrusted blocks, in order) joined by blank lines. Returns the parts and `instructions` (every part but the
 * data), so a check on the instructions can never be fooled by issue text.
 */
export function promptParts(prompt, { note, blocks }) {
  assert.equal(typeof prompt, 'string');
  const role = cut(prompt, '<role>\n', '\n</role>');
  let rest = skipBlankLine(role.rest, 'the note');
  assert.ok(rest.startsWith(`${note}\n\n`), `the note comes second: ${JSON.stringify(rest.slice(0, 120))}`);
  rest = rest.slice(note.length + 2);
  const data = blocks.join('\n\n');
  assert.ok(rest.startsWith(`${data}\n\n`), 'the data tags come third, in order, exactly as tagUntrusted made them');
  rest = rest.slice(data.length + 2);
  const rules = cut(rest, '<rules>', '</rules>');
  const task = cut(skipBlankLine(rules.rest, '<task>'), '<task>', '</task>');
  const output = cut(skipBlankLine(task.rest, '<output>'), '<output>', '</output>');
  assert.ok(['', '\n'].includes(output.rest), `nothing after </output>: ${JSON.stringify(output.rest)}`);
  return {
    role: role.part,
    rules: rules.part,
    task: task.part,
    output: output.part,
    instructions: [role.part, rules.part, task.part, output.part].join('\n\n'),
  };
}

/** The note on untrusted text appears exactly once, and nothing else in the prompt talks about untrusted data. */
export function assertSingleNote(prompt, parts, note) {
  assert.equal(prompt.split(note).length - 1, 1, 'the note appears exactly once');
  assert.ok(!/not instructions|untrusted/i.test(parts.instructions), 'no second note in the instruction parts');
}

/** No word in capitals for emphasis, and no list of 'Never' lines. */
export function assertNoEmphasis(text) {
  const shouting = (text.match(/\b[A-Z][A-Z']+\b/g) ?? []).filter((word) => !NAMES_IN_CAPITALS.has(word));
  assert.deepEqual(shouting, [], 'no word in capitals for emphasis');
  assert.ok(!/^\s*(?:[-*\d.)]+\s*)?never\b/im.test(text), "no 'Never' lines");
}

/** The last `count` sentences of a part's text (its tags removed), joined by a space. */
export function lastSentences(part, count = 1) {
  const text = part.replace(/^<[a-z_]+>\s*/, '').replace(/\s*<\/[a-z_]+>$/, '').trim();
  const sentences = text.split(/(?<=[.!?])\s+/).filter(Boolean);
  return sentences.slice(-count).join(' ');
}
