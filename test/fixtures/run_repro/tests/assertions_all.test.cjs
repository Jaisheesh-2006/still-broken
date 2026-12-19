const { test } = require('node:test');
const assert = require('node:assert');
const strict = require('node:assert/strict');
const { equal, deepEqual: deepEq } = require('node:assert/strict');

require('dayjs');

test('records every method', () => {
  const answer = 42;
  assert.equal(1, 1);
  assert.strictEqual('a', 'a');
  assert.deepEqual({ a: 1, b: [1, 2] }, { a: 1, b: [1, 2] });
  assert.deepStrictEqual([1, 2], [1, 2]);
  assert.notEqual(1, 2);
  assert.notStrictEqual('a', 'b');
  assert.notDeepEqual({ a: 1 }, { a: 2 });
  assert.notDeepStrictEqual([1], [2]);
  assert.match('abc', /ab+c/i);
  assert.doesNotMatch('xyz', /ab/);
  assert.ok('yes');
  assert.ok(answer === 42, 'with a message');
  assert.deepStrictEqual(new Date('2018-04-01T00:01:00.000Z'), new Date('2018-04-01T00:01:00.000Z'));
  assert.equal(undefined, undefined);
  assert.strictEqual(10n, 10n);
  // Not on the recorded list: must not show up.
  assert.throws(() => {
    throw new Error('x');
  });
  assert.ifError(null);
  equal(2, 2);
  deepEq({ z: 1 }, { z: 1 });
  strict.strictEqual('s', 's');
});
