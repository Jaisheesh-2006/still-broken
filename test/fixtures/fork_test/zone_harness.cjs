'use strict';
// Runs a converted fork test the way Jest would, without Jest: defines the globals it, describe, beforeAll and afterAll,
// requires the file (argv[2]), runs its beforeAll hooks, its tests and its afterAll hooks, and prints the zone seen
// before, during and after as one JSON line.
const path = require('node:path');

const hooks = { before: [], after: [], tests: [] };
globalThis.beforeAll = (fn) => hooks.before.push(fn);
globalThis.afterAll = (fn) => hooks.after.push(fn);
globalThis.it = (name, fn) => hooks.tests.push({ name, fn });
globalThis.describe = (name, fn) => fn();

const zone = () => ({
  tz: process.env.TZ ?? null,
  zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  janOffset: new Date(Date.UTC(2020, 0, 15)).getTimezoneOffset(),
});

const seen = { before: zone() };
require(path.resolve(process.argv[2]));
for (const fn of hooks.before) fn();
seen.during = zone();
seen.tests = hooks.tests.map((t) => {
  t.fn();
  return t.name;
});
for (const fn of hooks.after) fn();
seen.after = zone();
process.stdout.write(`${JSON.stringify(seen)}\n`);
