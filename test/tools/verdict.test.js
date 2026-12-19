import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideVerdict, DECISIONS } from '../../src/tools/verdict.js';

const P = { outcome: 'passed' };
const F = { outcome: 'failed_assertion' };
const C = { outcome: 'crashed' };

function run(outcome) {
  return { outcome };
}

// ---------------------------------------------------------------- DECISIONS

test('DECISIONS lists the five verdict values and is frozen', () => {
  assert.deepEqual(DECISIONS, [
    'still_broken',
    'already_fixed',
    'duplicate',
    'could_not_reproduce',
    'retry',
  ]);
  assert.ok(Object.isFrozen(DECISIONS));
});

// ---------------------------------------------------------------- contract examples

test('example: fails on both versions is still_broken', () => {
  assert.deepEqual(decideVerdict({ reported: F, latest: F }), {
    verdict: 'still_broken',
    reason: 'fails_today',
    final: true,
  });
});

test('example: fails on reported, passes on latest with a fix version is already_fixed', () => {
  assert.deepEqual(decideVerdict({ reported: F, latest: P, fixVersion: '1.10.5' }), {
    verdict: 'already_fixed',
    reason: 'fixed_by_version',
    final: true,
  });
});

test('example: crash on latest, first attempt, is a retry', () => {
  assert.deepEqual(decideVerdict({ reported: P, latest: C }), {
    verdict: 'retry',
    reason: 'crashed_latest',
    final: false,
  });
});

test('example: passes on both on the last attempt is could_not_reproduce', () => {
  assert.deepEqual(decideVerdict({ reported: P, latest: P, attempt: 2 }), {
    verdict: 'could_not_reproduce',
    reason: 'passes_on_both',
    final: true,
  });
});

// ---------------------------------------------------------------- rules, one by one

test('rule 1: duplicateOf set gives duplicate, whatever the runs say', () => {
  const runs = [null, P, F, C];
  for (const reported of runs) {
    for (const latest of runs) {
      assert.deepEqual(
        decideVerdict({ reported, latest, duplicateOf: 12 }),
        { verdict: 'duplicate', reason: 'duplicate', final: true },
        `reported ${JSON.stringify(reported)} latest ${JSON.stringify(latest)}`,
      );
    }
  }
});

test('rule 1 beats the veto and works on any attempt', () => {
  assert.deepEqual(decideVerdict({ reported: F, latest: F, duplicateOf: 1, vetoed: true }), {
    verdict: 'duplicate',
    reason: 'duplicate',
    final: true,
  });
  assert.deepEqual(
    decideVerdict({ reported: null, latest: null, duplicateOf: 99, attempt: 1, maxAttempts: 5 }),
    { verdict: 'duplicate', reason: 'duplicate', final: true },
  );
});

test('rule 1: duplicateOf null is not a duplicate', () => {
  assert.deepEqual(decideVerdict({ reported: F, latest: F, duplicateOf: null }), {
    verdict: 'still_broken',
    reason: 'fails_today',
    final: true,
  });
});

test('rule 2: a veto is unsettled, even when the runs show still_broken or already_fixed', () => {
  assert.deepEqual(decideVerdict({ reported: F, latest: F, vetoed: true }), {
    verdict: 'retry',
    reason: 'sceptic_veto',
    final: false,
  });
  assert.deepEqual(decideVerdict({ reported: F, latest: P, fixVersion: '1.0.0', vetoed: true }), {
    verdict: 'retry',
    reason: 'sceptic_veto',
    final: false,
  });
  assert.deepEqual(decideVerdict({ reported: null, latest: null, vetoed: true }), {
    verdict: 'retry',
    reason: 'sceptic_veto',
    final: false,
  });
});

test('rule 2: a veto on the last attempt is could_not_reproduce', () => {
  assert.deepEqual(decideVerdict({ reported: F, latest: F, vetoed: true, attempt: 2 }), {
    verdict: 'could_not_reproduce',
    reason: 'sceptic_veto',
    final: true,
  });
});

test('rule 3: latest not run is unsettled', () => {
  for (const reported of [null, P, F, C]) {
    assert.deepEqual(decideVerdict({ reported, latest: null }), {
      verdict: 'retry',
      reason: 'latest_not_run',
      final: false,
    });
    assert.deepEqual(decideVerdict({ reported, latest: null, attempt: 2 }), {
      verdict: 'could_not_reproduce',
      reason: 'latest_not_run',
      final: true,
    });
  }
});

test('rule 4: latest crashed is unsettled, whatever reported did', () => {
  for (const reported of [null, P, F, C]) {
    assert.deepEqual(decideVerdict({ reported, latest: C }), {
      verdict: 'retry',
      reason: 'crashed_latest',
      final: false,
    });
    assert.deepEqual(decideVerdict({ reported, latest: C, attempt: 2 }), {
      verdict: 'could_not_reproduce',
      reason: 'crashed_latest',
      final: true,
    });
  }
});

test('example: reported passed and latest failed is unsettled, passes_on_reported', () => {
  assert.deepEqual(decideVerdict({ reported: P, latest: F }), {
    verdict: 'retry',
    reason: 'passes_on_reported',
    final: false,
  });
  assert.deepEqual(decideVerdict({ reported: P, latest: F, attempt: 2 }), {
    verdict: 'could_not_reproduce',
    reason: 'passes_on_reported',
    final: true,
  });
});

test('example: reported crashed and latest failed is still_broken', () => {
  assert.deepEqual(decideVerdict({ reported: C, latest: F }), {
    verdict: 'still_broken',
    reason: 'fails_today',
    final: true,
  });
});

test('rule 5: latest failed_assertion and reported passed is unsettled, never still_broken', () => {
  for (const maxAttempts of [1, 2, 3, 5]) {
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const result = decideVerdict({ reported: P, latest: F, attempt, maxAttempts });
      if (attempt < maxAttempts) {
        assert.deepEqual(result, { verdict: 'retry', reason: 'passes_on_reported', final: false });
      } else {
        assert.deepEqual(result, {
          verdict: 'could_not_reproduce',
          reason: 'passes_on_reported',
          final: true,
        });
      }
    }
  }
});

test('rule 5: a fixVersion does not rescue a test that passes on the reported version', () => {
  assert.deepEqual(decideVerdict({ reported: P, latest: F, fixVersion: '1.2.3' }), {
    verdict: 'retry',
    reason: 'passes_on_reported',
    final: false,
  });
  assert.deepEqual(decideVerdict({ reported: P, latest: F, fixVersion: '1.2.3', attempt: 2 }), {
    verdict: 'could_not_reproduce',
    reason: 'passes_on_reported',
    final: true,
  });
});

test('rule 5 comes after duplicate, veto, latest_not_run and crashed_latest', () => {
  assert.deepEqual(decideVerdict({ reported: P, latest: F, duplicateOf: 7 }), {
    verdict: 'duplicate',
    reason: 'duplicate',
    final: true,
  });
  assert.deepEqual(decideVerdict({ reported: P, latest: F, vetoed: true }), {
    verdict: 'retry',
    reason: 'sceptic_veto',
    final: false,
  });
  assert.deepEqual(decideVerdict({ reported: P, latest: null }), {
    verdict: 'retry',
    reason: 'latest_not_run',
    final: false,
  });
  assert.deepEqual(decideVerdict({ reported: P, latest: C }), {
    verdict: 'retry',
    reason: 'crashed_latest',
    final: false,
  });
});

test('rule 6: latest failed_assertion is still_broken when reported failed, crashed or was not run', () => {
  for (const reported of [null, F, C]) {
    assert.deepEqual(decideVerdict({ reported, latest: F }), {
      verdict: 'still_broken',
      reason: 'fails_today',
      final: true,
    });
  }
});

test('rule 6: a fixVersion does not change a failing latest', () => {
  assert.deepEqual(decideVerdict({ reported: F, latest: F, fixVersion: '1.2.3' }), {
    verdict: 'still_broken',
    reason: 'fails_today',
    final: true,
  });
});

test('rule 6: still_broken is final even on the first attempt of many', () => {
  assert.deepEqual(decideVerdict({ reported: F, latest: F, attempt: 1, maxAttempts: 10 }), {
    verdict: 'still_broken',
    reason: 'fails_today',
    final: true,
  });
});

test('rule 7: latest passed and reported not run is unsettled', () => {
  assert.deepEqual(decideVerdict({ reported: null, latest: P }), {
    verdict: 'retry',
    reason: 'reported_not_run',
    final: false,
  });
  assert.deepEqual(decideVerdict({ reported: null, latest: P, attempt: 2 }), {
    verdict: 'could_not_reproduce',
    reason: 'reported_not_run',
    final: true,
  });
});

test('rule 8: latest passed and reported crashed is unsettled', () => {
  assert.deepEqual(decideVerdict({ reported: C, latest: P }), {
    verdict: 'retry',
    reason: 'crashed_reported',
    final: false,
  });
  assert.deepEqual(decideVerdict({ reported: C, latest: P, attempt: 2 }), {
    verdict: 'could_not_reproduce',
    reason: 'crashed_reported',
    final: true,
  });
});

test('rule 9: latest passed and reported passed is unsettled', () => {
  assert.deepEqual(decideVerdict({ reported: P, latest: P }), {
    verdict: 'retry',
    reason: 'passes_on_both',
    final: false,
  });
  assert.deepEqual(decideVerdict({ reported: P, latest: P, attempt: 2 }), {
    verdict: 'could_not_reproduce',
    reason: 'passes_on_both',
    final: true,
  });
});

test('rule 9: a fixVersion does not rescue a test that passes on both', () => {
  assert.deepEqual(decideVerdict({ reported: P, latest: P, fixVersion: '1.0.0' }), {
    verdict: 'retry',
    reason: 'passes_on_both',
    final: false,
  });
});

test('rule 10: reported failed, latest passed, with fixVersion is already_fixed', () => {
  for (const fixVersion of ['0.0.1', '1.10.5', '2.0.0', '10.20.30']) {
    assert.deepEqual(decideVerdict({ reported: F, latest: P, fixVersion }), {
      verdict: 'already_fixed',
      reason: 'fixed_by_version',
      final: true,
    });
  }
});

test('rule 10: already_fixed is final on the first attempt even with many attempts left', () => {
  assert.deepEqual(
    decideVerdict({ reported: F, latest: P, fixVersion: '1.0.0', attempt: 1, maxAttempts: 9 }),
    { verdict: 'already_fixed', reason: 'fixed_by_version', final: true },
  );
});

test('rule 11: reported failed, latest passed, no fixVersion is unsettled', () => {
  for (const input of [
    { reported: F, latest: P },
    { reported: F, latest: P, fixVersion: null },
  ]) {
    assert.deepEqual(decideVerdict(input), {
      verdict: 'retry',
      reason: 'no_fix_version',
      final: false,
    });
    assert.deepEqual(decideVerdict({ ...input, attempt: 2 }), {
      verdict: 'could_not_reproduce',
      reason: 'no_fix_version',
      final: true,
    });
  }
});

// ---------------------------------------------------------------- unsettled handling

test('unsettled: retry while attempt < maxAttempts, could_not_reproduce when attempt == maxAttempts', () => {
  for (const maxAttempts of [1, 2, 3, 5]) {
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const result = decideVerdict({ reported: P, latest: P, attempt, maxAttempts });
      if (attempt < maxAttempts) {
        assert.deepEqual(result, { verdict: 'retry', reason: 'passes_on_both', final: false });
      } else {
        assert.deepEqual(result, {
          verdict: 'could_not_reproduce',
          reason: 'passes_on_both',
          final: true,
        });
      }
    }
  }
});

test('defaults are attempt 1 and maxAttempts 2', () => {
  assert.equal(decideVerdict({ reported: P, latest: P }).verdict, 'retry');
  assert.equal(decideVerdict({ reported: P, latest: P, attempt: 1 }).verdict, 'retry');
  assert.equal(decideVerdict({ reported: P, latest: P, attempt: 2 }).verdict, 'could_not_reproduce');
  assert.equal(decideVerdict({ reported: P, latest: P, maxAttempts: 1 }).verdict, 'could_not_reproduce');
});

test('maxAttempts 1 makes the first attempt final', () => {
  assert.deepEqual(decideVerdict({ reported: P, latest: C, attempt: 1, maxAttempts: 1 }), {
    verdict: 'could_not_reproduce',
    reason: 'crashed_latest',
    final: true,
  });
});

test('final is true exactly when the verdict is not retry; verdict is always one of DECISIONS', () => {
  const runs = [null, P, F, C];
  for (const reported of runs) {
    for (const latest of runs) {
      for (const fixVersion of [null, '1.2.3']) {
        for (const vetoed of [false, true]) {
          for (const duplicateOf of [null, 3]) {
            for (const attempt of [1, 2]) {
              const result = decideVerdict({ reported, latest, fixVersion, vetoed, duplicateOf, attempt });
              assert.ok(DECISIONS.includes(result.verdict), JSON.stringify(result));
              assert.equal(typeof result.reason, 'string');
              assert.equal(result.final, result.verdict !== 'retry');
            }
          }
        }
      }
    }
  }
});

// ---------------------------------------------------------------- input handling

test('extra fields on a run are ignored', () => {
  assert.deepEqual(
    decideVerdict({
      reported: { outcome: 'failed_assertion', version: '1.0.0', stdout: 'x', durationMs: 5 },
      latest: { outcome: 'failed_assertion', version: '1.11.0', extra: { a: 1 } },
    }),
    { verdict: 'still_broken', reason: 'fails_today', final: true },
  );
});

test('omitted optional fields behave as their defaults', () => {
  assert.deepEqual(decideVerdict({ reported: F, latest: F }), decideVerdict({
    reported: F,
    latest: F,
    fixVersion: null,
    duplicateOf: null,
    vetoed: false,
    attempt: 1,
    maxAttempts: 2,
  }));
});

test('does not mutate its input', () => {
  const input = Object.freeze({
    reported: Object.freeze({ outcome: 'failed_assertion' }),
    latest: Object.freeze({ outcome: 'passed' }),
    fixVersion: '1.0.0',
  });
  assert.equal(decideVerdict(input).verdict, 'already_fixed');
});

test('returns a fresh plain object with exactly verdict, reason and final', () => {
  const result = decideVerdict({ reported: F, latest: F });
  assert.deepEqual(Object.keys(result).sort(), ['final', 'reason', 'verdict']);
});

// ---------------------------------------------------------------- errors

const BASE = { reported: F, latest: F };

function throwsType(overrides, label) {
  assert.throws(() => decideVerdict({ ...BASE, ...overrides }), TypeError, label);
}

test('throws TypeError when attempt is not a positive integer', () => {
  for (const attempt of [0, -1, 1.5, NaN, Infinity, '1', null, true, {}, []]) {
    throwsType({ attempt }, `attempt ${String(attempt)}`);
  }
});

test('throws TypeError when maxAttempts is not a positive integer', () => {
  for (const maxAttempts of [0, -2, 2.5, NaN, Infinity, '2', null, false, {}, []]) {
    throwsType({ maxAttempts }, `maxAttempts ${String(maxAttempts)}`);
  }
});

test('throws TypeError when attempt is greater than maxAttempts', () => {
  throwsType({ attempt: 3, maxAttempts: 2 }, '3 > 2');
  throwsType({ attempt: 2, maxAttempts: 1 }, '2 > 1');
  throwsType({ attempt: 2, maxAttempts: 1, vetoed: true }, '2 > 1 with veto');
  assert.throws(
    () => decideVerdict({ reported: P, latest: P, attempt: 3 }),
    TypeError,
    'attempt 3 with default maxAttempts 2',
  );
});

test('attempt equal to maxAttempts is accepted', () => {
  assert.doesNotThrow(() => decideVerdict({ ...BASE, attempt: 4, maxAttempts: 4 }));
});

test('throws TypeError for an unknown outcome on a non-null run', () => {
  for (const outcome of ['pass', 'PASSED', 'failed', 'error', '', undefined, null, 1, true]) {
    throwsType({ reported: run(outcome) }, `reported outcome ${String(outcome)}`);
    throwsType({ latest: run(outcome) }, `latest outcome ${String(outcome)}`);
  }
});

test('throws TypeError when a non-null run is not an object', () => {
  for (const bad of ['passed', 42, true, undefined]) {
    throwsType({ reported: bad }, `reported ${String(bad)}`);
    throwsType({ latest: bad }, `latest ${String(bad)}`);
  }
  throwsType({ reported: {} }, 'reported empty object');
  throwsType({ latest: {} }, 'latest empty object');
});

test('throws TypeError for a bad run even when a duplicate would settle it', () => {
  throwsType({ duplicateOf: 5, reported: run('nope') }, 'duplicate with bad reported');
  throwsType({ duplicateOf: 5, latest: run('nope') }, 'duplicate with bad latest');
});

test('throws TypeError when fixVersion is neither null nor an x.y.z string', () => {
  for (const fixVersion of ['1.2', '1', '1.2.3.4', 'v1.2.3', '1.2.x', 'abc', '', ' 1.2.3', '1.2.3 ', '1.2.3-beta', 123, 1.2, {}, [], true]) {
    throwsType({ fixVersion }, `fixVersion ${JSON.stringify(fixVersion)}`);
  }
});

test('accepts an x.y.z fixVersion string and null', () => {
  for (const fixVersion of ['0.0.0', '1.10.5', '12.34.56', null]) {
    assert.doesNotThrow(() => decideVerdict({ reported: F, latest: P, fixVersion }));
  }
});

test('throws TypeError when duplicateOf is neither null nor a positive integer', () => {
  for (const duplicateOf of [0, -1, 1.5, NaN, Infinity, '12', true, {}, []]) {
    throwsType({ duplicateOf }, `duplicateOf ${String(duplicateOf)}`);
  }
});

test('accepts a positive integer duplicateOf', () => {
  for (const duplicateOf of [1, 2, 100000]) {
    assert.equal(decideVerdict({ ...BASE, duplicateOf }).verdict, 'duplicate');
  }
});

test('throws TypeError when vetoed is not a boolean', () => {
  for (const vetoed of [0, 1, 'true', 'false', null, {}, []]) {
    throwsType({ vetoed }, `vetoed ${JSON.stringify(vetoed)}`);
  }
});

test('validation does not depend on which rule would apply', () => {
  assert.throws(
    () => decideVerdict({ reported: null, latest: null, vetoed: 'yes' }),
    TypeError,
  );
  assert.throws(
    () => decideVerdict({ reported: F, latest: F, fixVersion: 'bad' }),
    TypeError,
  );
});
