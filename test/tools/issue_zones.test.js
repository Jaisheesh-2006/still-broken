import { test } from 'node:test';
import assert from 'node:assert/strict';
import { issueZones, runZones, MAX_ISSUE_ZONES } from '../../src/tools/issue_zones.js';

const SUPPORTED = ['America/New_York', 'Asia/Tokyo', 'Europe/London', 'Australia/Sydney', 'Asia/Kolkata'];

test('MAX_ISSUE_ZONES is 3', () => {
  assert.equal(MAX_ISSUE_ZONES, 3);
});

test('issueZones finds an IANA name inside code', () => {
  const text = "dayjs(d).tz('America/New_York').daysInMonth() // returns 1";
  assert.deepEqual(issueZones({ text, supported: SUPPORTED }), ['America/New_York']);
});

test('issueZones is case-insensitive, returns the list spelling, and de-duplicates in first-seen order', () => {
  const text = 'asia/tokyo then Europe/London then Asia/Tokyo';
  assert.deepEqual(issueZones({ text, supported: SUPPORTED }), ['Asia/Tokyo', 'Europe/London']);
});

test('issueZones ignores zones described in words', () => {
  const text = "require('dayjs/plugin/utc'); I'm in London (BST), EST, UTC+5";
  assert.deepEqual(issueZones({ text, supported: SUPPORTED }), []);
});

test('issueZones leaves out names not in supported', () => {
  assert.deepEqual(issueZones({ text: 'Asia/Tokyo and Europe/Paris', supported: ['Asia/Tokyo'] }), ['Asia/Tokyo']);
});

test('issueZones honours exclude ignoring case', () => {
  assert.deepEqual(issueZones({ text: 'Europe/London', supported: SUPPORTED, exclude: 'europe/london' }), []);
});

test('issueZones exclude removes only that zone', () => {
  const text = 'Europe/London Asia/Tokyo';
  assert.deepEqual(issueZones({ text, supported: SUPPORTED, exclude: 'Europe/London' }), ['Asia/Tokyo']);
});

test('issueZones caps the result at the default maximum', () => {
  const text = SUPPORTED.join(' ');
  const result = issueZones({ text, supported: SUPPORTED });
  assert.equal(result.length, MAX_ISSUE_ZONES);
  assert.deepEqual(result, SUPPORTED.slice(0, 3));
});

test('issueZones caps the result at a given max', () => {
  const text = SUPPORTED.join(' ');
  assert.deepEqual(issueZones({ text, supported: SUPPORTED, max: 1 }), [SUPPORTED[0]]);
});

test('issueZones returns [] for empty text', () => {
  assert.deepEqual(issueZones({ text: '', supported: SUPPORTED }), []);
});

test('issueZones with the default list finds America/New_York', () => {
  const result = issueZones({ text: "dayjs.tz('2020-01-01', 'America/New_York')" });
  assert.deepEqual(result, ['America/New_York']);
});

test('issueZones throws TypeError for non-string text', () => {
  assert.throws(() => issueZones({ text: 42, supported: SUPPORTED }), TypeError);
  assert.throws(() => issueZones({ supported: SUPPORTED }), TypeError);
});

test('issueZones throws TypeError for a bad supported list', () => {
  assert.throws(() => issueZones({ text: 'x', supported: 'Asia/Tokyo' }), TypeError);
  assert.throws(() => issueZones({ text: 'x', supported: ['Asia/Tokyo', 5] }), TypeError);
});

test('issueZones throws TypeError for a bad exclude', () => {
  assert.throws(() => issueZones({ text: 'x', supported: SUPPORTED, exclude: 5 }), TypeError);
});

test('issueZones throws TypeError for a bad max', () => {
  for (const max of [0, -1, 1.5, '2', NaN]) {
    assert.throws(() => issueZones({ text: 'x', supported: SUPPORTED, max }), TypeError, `max=${String(max)}`);
  }
});

test('runZones puts the issue zones first, then the base last', () => {
  const result = runZones({ base: 'UTC', text: "tz('America/New_York')", supported: SUPPORTED });
  assert.deepEqual(result, ['America/New_York', 'UTC']);
});

test('runZones keeps several issue zones in order, base last', () => {
  const result = runZones({ base: 'UTC', text: 'Asia/Tokyo and Europe/London', supported: SUPPORTED });
  assert.deepEqual(result, ['Asia/Tokyo', 'Europe/London', 'UTC']);
});

test('runZones returns only the base when no zone is named', () => {
  assert.deepEqual(runZones({ base: 'UTC', text: 'no zone here', supported: SUPPORTED }), ['UTC']);
});

test('runZones does not repeat the base zone', () => {
  const result = runZones({ base: 'Europe/London', text: 'europe/london Asia/Tokyo', supported: SUPPORTED });
  assert.deepEqual(result, ['Asia/Tokyo', 'Europe/London']);
});

test('runZones returns at most 4 names', () => {
  const result = runZones({ base: 'UTC', text: SUPPORTED.join(' '), supported: SUPPORTED });
  assert.equal(result.length, 4);
  assert.equal(result[result.length - 1], 'UTC');
});

test('runZones throws TypeError for an empty or non-string base', () => {
  assert.throws(() => runZones({ base: '', text: 'x', supported: SUPPORTED }), TypeError);
  assert.throws(() => runZones({ base: 5, text: 'x', supported: SUPPORTED }), TypeError);
  assert.throws(() => runZones({ text: 'x', supported: SUPPORTED }), TypeError);
});

test('runZones throws TypeError for non-string text', () => {
  assert.throws(() => runZones({ base: 'UTC', text: null, supported: SUPPORTED }), TypeError);
});
