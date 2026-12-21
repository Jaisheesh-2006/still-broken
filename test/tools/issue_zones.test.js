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
  assert.deepEqual(issueZones({ text, supported: SUPPORTED }), ['Etc/GMT-5'], 'only the written offset counts');
  assert.deepEqual(issueZones({ text: "require('dayjs/plugin/utc'); I'm in London (BST)" }), []);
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

// ---------- offsets written after UTC or GMT ----------

const zonesOf = (text, extra = {}) => issueZones({ text, supported: SUPPORTED, ...extra });

test('issueZones: the contract examples with an offset (#2266, #2564)', () => {
  assert.deepEqual(
    issueZones({ text: "Time zone: UTC +3. tz('Europe/Dublin') gives 2023-03-23T10:23:09+00:00" }),
    ['Europe/Dublin', 'Etc/GMT-3'],
  );
  assert.deepEqual(issueZones({ text: 'Time zone: GMT-03:00, but should use UTC' }), ['Etc/GMT+3']);
  assert.deepEqual(issueZones({ text: 'UTC+00:00, UTC+5:30, GMT+0530, UTC+15' }), []);
});

for (const [text, zone] of [
  ['UTC +3', 'Etc/GMT-3'],
  ['UTC+3', 'Etc/GMT-3'],
  ['UTC+03', 'Etc/GMT-3'],
  ['UTC+3:00', 'Etc/GMT-3'],
  ['GMT+03:00', 'Etc/GMT-3'],
  ['GMT+0300', 'Etc/GMT-3'],
  ['GMT-03:00', 'Etc/GMT+3'],
  ['GMT -3', 'Etc/GMT+3'],
  ['utc+3', 'Etc/GMT-3'],
  ['gmt-0300', 'Etc/GMT+3'],
  ['Utc +10', 'Etc/GMT-10'],
  ['UTC-12', 'Etc/GMT+12'],
  ['UTC-12:00', 'Etc/GMT+12'],
  ['UTC+14', 'Etc/GMT-14'],
  ['GMT+1400', 'Etc/GMT-14'],
]) {
  test(`issueZones reads ${JSON.stringify(text)} as ${zone}, alone and inside a sentence`, () => {
    assert.deepEqual(zonesOf(text), [zone]);
    assert.deepEqual(zonesOf(`Time zone: ${text}, on Windows`), [zone]);
    assert.deepEqual(zonesOf(`My zone (${text}) is wrong`), [zone]);
    assert.deepEqual(zonesOf(`I am in ${text}. It fails.`), [zone]);
  });
}

for (const [name, texts] of [
  ['one past each limit', ['UTC-13', 'UTC+15', 'GMT-13:00', 'GMT+1500', 'UTC+99']],
  ['offset 0', ['UTC+0', 'UTC-0', 'UTC+00:00', 'GMT-00:00', 'GMT+0000', 'UTC +00']],
  ['an offset with other minutes', ['UTC+5:30', 'UTC+05:30', 'GMT+0530', 'UTC+5.5', 'UTC -3:30', 'GMT-0930', 'UTC+5:45']],
  ['an ISO date with an offset and no UTC or GMT', ['2023-03-23T10:23:09+00:00', '2023-03-23T10:23:09+03:00', '2023-03-23T10:23:09+0300', '2023-03-23 10:23 -3']],
  ['the zone name Etc/GMT+3 itself', ['Etc/GMT+3', "dayjs.tz('2020-01-01', 'Etc/GMT+3')", 'etc/gmt-3']],
  ['UTC or GMT inside a longer word', ['NUTC+3', 'xGMT+3', 'UTCs+3', 'GMTime+3']],
  ['more than one space, or a space after the sign', ['UTC  +3', 'UTC + 3']],
  ['UTC with no offset', ['UTC', 'GMT', 'UTC 3', 'UTC+', "dayjs.utc('2020-01-01')"]],
]) {
  test(`issueZones does not find ${name}`, () => {
    for (const text of texts) assert.deepEqual(zonesOf(text), [], text);
  });
}

test('issueZones does not find Etc/GMT+3 with the default list either', () => {
  assert.deepEqual(issueZones({ text: "dayjs.tz('2020-01-01', 'Etc/GMT+3')" }), []);
});

test('issueZones: an offset does not need to be in supported', () => {
  assert.deepEqual(issueZones({ text: 'UTC+3', supported: [] }), ['Etc/GMT-3']);
});

test('issueZones: the same offset written several ways counts once, in first-seen order', () => {
  assert.deepEqual(zonesOf('UTC+3, GMT-5, GMT+03:00, utc +3, UTC-05:00'), ['Etc/GMT-3', 'Etc/GMT+5']);
});

test('issueZones: exclude leaves out an offset zone, ignoring case', () => {
  assert.deepEqual(zonesOf('UTC+3 and UTC-5', { exclude: 'Etc/GMT-3' }), ['Etc/GMT+5']);
  assert.deepEqual(zonesOf('UTC+3', { exclude: 'etc/gmt-3' }), []);
  assert.deepEqual(zonesOf('UTC+3', { exclude: 'UTC' }), ['Etc/GMT-3']);
});

test('issueZones: names come before offsets, even when the offset is written first', () => {
  assert.deepEqual(zonesOf('GMT-3, then Asia/Tokyo, then UTC+2, then Europe/London'), ['Asia/Tokyo', 'Europe/London', 'Etc/GMT+3']);
  assert.deepEqual(zonesOf('UTC +3 Asia/Tokyo'), ['Asia/Tokyo', 'Etc/GMT-3']);
});

test('issueZones: max counts names and offsets together, and names win', () => {
  assert.deepEqual(zonesOf(`UTC+3 ${SUPPORTED.slice(0, 3).join(' ')}`), SUPPORTED.slice(0, 3));
  assert.deepEqual(zonesOf('UTC+3 UTC+4 Asia/Tokyo', { max: 1 }), ['Asia/Tokyo']);
  assert.deepEqual(zonesOf('UTC+3 UTC+4 Asia/Tokyo', { max: 2 }), ['Asia/Tokyo', 'Etc/GMT-3']);
  assert.deepEqual(zonesOf('UTC+1 UTC+2 UTC+3 UTC+4'), ['Etc/GMT-1', 'Etc/GMT-2', 'Etc/GMT-3']);
  assert.deepEqual(zonesOf('UTC+1 UTC+2 UTC+3 UTC+4', { max: 4 }), ['Etc/GMT-1', 'Etc/GMT-2', 'Etc/GMT-3', 'Etc/GMT-4']);
});

test('issueZones: a very long text finishes quickly', () => {
  for (const part of ['UTC+', 'UTC ', 'GMT+0', '+03:00', '1', 'a/', 'UTC+5:30 ']) {
    const text = `${part.repeat(200_000)} UTC+3`;
    const started = performance.now();
    assert.deepEqual(zonesOf(text), ['Etc/GMT-3'], part);
    const ms = performance.now() - started;
    assert.ok(ms < 3000, `${JSON.stringify(part)} took ${Math.round(ms)} ms`);
  }
});

test('runZones: an offset zone runs after the named ones and before the base', () => {
  assert.deepEqual(runZones({ base: 'UTC', text: 'Europe/Dublin, Time zone: UTC +3' }), ['Europe/Dublin', 'Etc/GMT-3', 'UTC']);
  assert.deepEqual(runZones({ base: 'UTC', text: 'GMT-03:00', supported: SUPPORTED }), ['Etc/GMT+3', 'UTC']);
  assert.deepEqual(runZones({ base: 'Etc/GMT-3', text: 'UTC+3', supported: SUPPORTED }), ['Etc/GMT-3'], 'the base is not repeated');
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
