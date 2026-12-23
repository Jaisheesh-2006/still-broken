const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dayjs source survives String.replace, no "$&&" (should be "$ &&")', () => {
  const proto = Object.getPrototypeOf(dayjs('2021-01-01T00:00:00Z'));
  const source = Object.getOwnPropertyNames(proto)
    .filter((name) => typeof proto[name] === 'function')
    .map((name) => proto[name].toString())
    .join('\n');
  assert.ok(source.length > 0);

  // A framework that inlines the code through String.replace expands "$&" to the match.
  const inlined = 'MATCH'.replace('MATCH', source);
  assert.equal(inlined, source, 'the "$&" in "else $&& this.$d[$](l)" was expanded');
  assert.equal(source.includes('$&&'), false, 'found "$&&", expected "$ &&"');
});
