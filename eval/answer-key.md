# dayjs answer key (30 hand-checked issues)

> **Holdout warning (19 Dec):** this file and `key.json` hold all 30 verdicts, including the 15 holdout issues. Build sessions must not read them. Build and tune with `dev.json` (15 issues); `holdout.json` (15 issues) is read only by the accuracy scorer, after a finished night.

Checked 18 Dec 2026 against dayjs **1.11.23** (latest). Every verdict comes from a real run of the script in `repros/`, on the version the reporter used and on 1.11.23. Re-check any time with `node check.cjs`.

**Mix:** 11 still broken, 6 could not reproduce, 4 duplicate, 9 already fixed.

**How it is used:** after a night run, compare each agent verdict with this table; the morning report prints the score (for example "26 of 30 match").

| Issue | Verdict | Reporter version → 1.11.23 | Fixed in / duplicate of | TZ | Confidence | Note |
|---|---|---|---|---|---|---|
| [#929](https://github.com/iamkun/dayjs/issues/929) | still broken | 1.8.28: FAIL → FAIL | — | Europe/London | high | Strict mode compares against format() in local offset (+0100 in BST); same call is valid when TZ=UTC. |
| [#933](https://github.com/iamkun/dayjs/issues/933) | could not reproduce | 1.8.27: PASS → PASS | — | America/Sao_Paulo | medium | Correct with customParseFormat on both versions; without the plugin the format is ignored (31/07/203), likely what the reporter hit. |
| [#1001](https://github.com/iamkun/dayjs/issues/1001) | still broken | 1.8.33: FAIL → FAIL | — | America/Vancouver | high | Symptom changed: 1.8.33 gave the wrong day (03-07), 1.11.23 gives right day but keeps pre-DST offset -08:00. |
| [#1137](https://github.com/iamkun/dayjs/issues/1137) | still broken | 1.9.3: FAIL → FAIL | — | — | high | Partly fixed: 37/38 now correct, but 9999 months still prints 9992 months (1.9.3 printed 9855). |
| [#1237](https://github.com/iamkun/dayjs/issues/1237) | duplicate | 1.9.6: FAIL → FAIL | #596 | — | high | Same bug as #596 (dayjs("0001-01-01") -> 1901, Date-constructor 2-digit-year mapping); repro-596 also fails on 1.8.13 and 1.11.23. Both still broken. |
| [#1241](https://github.com/iamkun/dayjs/issues/1241) | could not reproduce | 1.9.6: PASS → PASS | — | Europe/Paris | medium | Detailed report, correct on 1.8.36/1.9.0/1.9.5/1.9.6/1.11.23 in Node CJS; maintainer wrote "Bug confirmed" in 2020 and later comments say fixed, so maybe browser-build only. |
| [#1258](https://github.com/iamkun/dayjs/issues/1258) | already fixed | 1.9.7: FAIL → PASS | 1.11.9 | — | high | Throws TypeError on 1.9.7 and 1.11.8, passes from 1.11.9. |
| [#1272](https://github.com/iamkun/dayjs/issues/1272) | already fixed | 1.9.7: FAIL → PASS | 1.10.5 | America/New_York | high | Returns 1 on 1.9.7..1.10.4, 30 from 1.10.5; local TZ must be New York for April to be the month in that zone. |
| [#1274](https://github.com/iamkun/dayjs/issues/1274) | already fixed | 1.9.7: FAIL → PASS | 1.11.8 | — | high | Version in issue is the template placeholder; used 1.9.7, latest on 2020-12-15. valueOf returned the object until 1.11.7. |
| [#1285](https://github.com/iamkun/dayjs/issues/1285) | still broken | 1.9.7: FAIL → FAIL | — | Europe/Berlin | medium | Object form ignores the global de locale (works with en); input built from the installed de locale because its monthsShort changed (Dez -> Dez.). |
| [#1515](https://github.com/iamkun/dayjs/issues/1515) | already fixed | 1.10.5: FAIL → PASS | 1.11.9 | Asia/Tokyo | high | Binary search: fails 1.10.5..1.11.8 (checked 1.10.8,1.11.0,1.11.3-1.11.8), passes 1.11.9, 1.11.10, 1.11.14, 1.11.19, 1.11.23. |
| [#1530](https://github.com/iamkun/dayjs/issues/1530) | already fixed | 1.10.5: FAIL → PASS | 1.11.6 | Europe/Berlin | high | Binary search: fails 1.10.5,1.10.8,1.11.0,1.11.3,1.11.4,1.11.5; passes 1.11.6 onward. reported_version = latest at created date. |
| [#1534](https://github.com/iamkun/dayjs/issues/1534) | still broken | 1.10.5: FAIL → FAIL | — | America/New_York | high | Single utcOffset(-4) gives 12:00 PM on 1.11.23; second identical call shifts by local-offset difference (also fails under system TZ Asia/Calcutta: 9:30 PM). reported_version = latest at created date. |
| [#1563](https://github.com/iamkun/dayjs/issues/1563) | could not reproduce | 1.10.5: PASS → PASS | — | Australia/Sydney | medium | Report is concrete (date, tz, version); simulated dayjs().tz() at every hour of the reporter's day plus today; never got the 1st of the month. |
| [#1623](https://github.com/iamkun/dayjs/issues/1623) | could not reproduce | 1.10.6: PASS → PASS | — | Europe/Berlin | medium | Exact reporter code on reporter's version and tz in Node; the Invalid Date likely came from their browser bundle/plugin setup, not visible in the report. |
| [#1653](https://github.com/iamkun/dayjs/issues/1653) | still broken | 1.10.7: FAIL → FAIL | — | — | high | isoWeek plugin returns `$W // 7`, so NaN becomes 7 for invalid dates. |
| [#2136](https://github.com/iamkun/dayjs/issues/2136) | still broken | 1.11.6: FAIL → FAIL | — | — | high | Core dayjs() still treats an array 2nd arg as the cfg object and writes date/args onto it (no plugin needed). |
| [#2249](https://github.com/iamkun/dayjs/issues/2249) | duplicate | 1.11.7: FAIL → FAIL | #1656 | — | high | Same root cause as #1656 (ru genitive 'декабря' matches index 23, month=24 rolls to next year). repro-1656 ('11 декабря 2019' -> '11 декабря 2020') fails on 1.10.7, 1.11.7, 1.11.23; repro-2249 fails on 1.10.7, 1.11.7, 1.11.23 the same way. #1656 is the earlier report (2021-10-04). |
| [#2266](https://github.com/iamkun/dayjs/issues/2266) | already fixed | 1.11.7: FAIL → PASS | 1.11.12 | Europe/Moscow | high | Fixed instant 2023-03-23T10:23:09Z used instead of dayjs(). Fails 1.10.8..1.11.11, passes 1.11.12, 1.11.13, 1.11.14, 1.11.19, 1.11.23. |
| [#2298](https://github.com/iamkun/dayjs/issues/2298) | still broken | 1.11.7: FAIL → FAIL | — | America/Toronto | high | Still wrong on 1.11.23, and the wrong value changed (now off by ~29 years instead of 15m28s LMT seconds). |
| [#2358](https://github.com/iamkun/dayjs/issues/2358) | already fixed | 1.11.8: FAIL → PASS | 1.11.13 | — | high | Fails on 1.11.8 through 1.11.12, passes from 1.11.13. #2402 reports the same YYYY-ww case. Ran in host TZ Asia/Calcutta |
| [#2382](https://github.com/iamkun/dayjs/issues/2382) | could not reproduce | 1.11.7: PASS → PASS | — | Asia/Seoul | high | Correct with customParseFormat loaded. The reporter's '2307-01-01' output appears only when the plugin is not extended (checked on 1.11.7), so this is a setup problem, not a bug |
| [#2436](https://github.com/iamkun/dayjs/issues/2436) | could not reproduce | 1.11.9: PASS → PASS | — | Etc/GMT-2 | medium | Both values are correct with advancedFormat, which the docs say 'x' needs. Without the plugin, core prints a literal 'x', which matches the reporter's output. The report never says whether the plugin was loaded |
| [#2459](https://github.com/iamkun/dayjs/issues/2459) | duplicate | 1.11.10: FAIL → FAIL | #1923 | Europe/Berlin | high | Reporter tested on the website, so used the latest release on the created date (1.11.10). #1923 (2022-06, open) is the same bug: with no Z, fractional seconds under 3 digits are read as ms ('.5' gives 5). Same script fails for both on 1.11.2, 1.11.10 and 1.11.23 |
| [#2531](https://github.com/iamkun/dayjs/issues/2531) | still broken | 1.11.10: FAIL → FAIL | — | — | high | Regression: passes on 1.11.8, NaN on 1.11.9, -500 from 1.11.10 on. Related to #2605 (a 1000 ms duration adds 0) but the symptom differs and #2531 is older. Ran in host TZ Asia/Calcutta (not TZ-sensitive) |
| [#2546](https://github.com/iamkun/dayjs/issues/2546) | still broken | 1.11.10: FAIL → FAIL | — | Asia/Shanghai | high | Exact wrong value the reporter saw. valueOf() is right; only format('x') after tz() is off by the zone difference |
| [#2564](https://github.com/iamkun/dayjs/issues/2564) | already fixed | 1.11.10: FAIL → PASS | 1.11.12 | America/Sao_Paulo | high | Fails on 1.11.10 and 1.11.11, passes from 1.11.12. Only shows with a non-UTC host TZ (reporter was on GMT-3) |
| [#2901](https://github.com/iamkun/dayjs/issues/2901) | duplicate | 1.11.13: FAIL → FAIL | #2714 | America/New_York | high | Same bug as #2714 (2024-08, open): a one-digit H followed by mm with no separator is misparsed. Both cases fail the same way on 1.11.12, 1.11.13 and 1.11.23 |
| [#3123](https://github.com/iamkun/dayjs/issues/3123) | already fixed | 1.11.21: FAIL → PASS | 1.11.22 | America/Los_Angeles | high | No version in the report, so used the latest release on the created date (1.11.21). Fails on 1.11.19 through 1.11.21, passes from 1.11.22 |
| [#3396](https://github.com/iamkun/dayjs/issues/3396) | still broken | 1.11.23: FAIL → FAIL | — | UTC | high | Reporter tested 1.11.20 and 1.11.23. Output matches theirs exactly |

## Known weak spots

- **Date-dependent:** #1530, #1623 and #2249 use today's date or year, so their printed values change over time; the verdicts did not.
- **Medium confidence:** most could-not-reproduce verdicts. The reporters may have hit a browser-only problem or forgotten a plugin (#933, #2382, #2436), which Node cannot test.
- **Assumed timezones:** #1534 and #1272 give no zone; the one used is in the TZ column.
- **Windows trap:** `TZ=... node` does not reach node.exe from Git Bash; `check.cjs` sets `process.env.TZ` inside node instead. The real tools must do the same.
- **Duplicate search was not exhaustive**, so a few still-broken issues may also have older duplicates.
