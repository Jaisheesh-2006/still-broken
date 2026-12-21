const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));

// Safari's Date parser rejects an ISO8601 string whose offset has no colon ("-0400").
// Node accepts it, so emulate Safari's parser for that one form.
const RealDate = Date;
class SafariDate extends RealDate {
  constructor(...args) {
    if (typeof args[0] === 'string' && /[+-]\d{4}$/.test(args[0])) {
      super(NaN);
    } else {
      super(...args);
    }
  }
}

test('ISO8601 date with explicit -0400 offset formats instead of Invalid Date (issue 917)', () => {
  let d;
  let formatted;
  Date = SafariDate;
  try {
    d = dayjs('2020-05-25T11:53:47-0400');
    formatted = d.isValid() ? d.utcOffset(-240).format('dddd, MMMM D, YYYY - HH:mm') : 'Invalid Date';
  } finally {
    Date = RealDate;
  }
  assert.equal(formatted, 'Monday, May 25, 2020 - 11:53');
});
