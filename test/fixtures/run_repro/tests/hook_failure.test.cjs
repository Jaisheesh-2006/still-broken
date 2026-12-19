const { describe, it, beforeEach } = require('node:test');

require('dayjs');

describe('suite with a broken hook', () => {
  beforeEach(() => {
    throw new Error('hook broke');
  });

  it('inner', () => {});
});
