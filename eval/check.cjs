// Re-runs every answer-key repro and checks the recorded verdict still holds.
// Usage: node check.cjs   (installs each dayjs version once into .versions/)
const { execFileSync } = require('child_process')
const fs = require('fs'), path = require('path')
const key = require('./key.json')
const cache = path.join(__dirname, '.versions')

function install(v) {
  const d = path.join(cache, v)
  if (!fs.existsSync(path.join(d, 'node_modules', 'dayjs'))) {
    fs.mkdirSync(d, { recursive: true })
    fs.writeFileSync(path.join(d, 'package.json'), '{}')
    execFileSync('npm', ['install', `dayjs@${v}`, '--no-save', '--silent'], { cwd: d, stdio: 'ignore', shell: true })
  }
  return path.join(d, 'node_modules')
}

// TZ must be set inside node: Git Bash and some shells drop it before node.exe starts.
function run(issue, v, tz) {
  const boot = 'if(process.argv[1])process.env.TZ=process.argv[1];require(process.argv[2])'
  let out
  try {
    out = execFileSync(process.execPath, ['-e', boot, tz || '', path.join(__dirname, 'repros', `repro-${issue}.cjs`)],
      { env: { ...process.env, NODE_PATH: install(v) }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (e) { out = String(e.stdout || '') + ' THROW' }
  return { pass: /PASS/.test(out) && !/FAIL/.test(out), out: out.replace(/\s+/g, ' ').trim() }
}

const want = { // [tested version passes, latest passes]
  still_broken: [false, false], already_fixed: [false, true], duplicate: [null, false], could_not_reproduce: [true, true],
}
let bad = 0
for (const k of key) {
  const t = run(k.issue, k.tested_version, k.tz), l = run(k.issue, '1.11.23', k.tz)
  const [wt, wl] = want[k.verdict]
  let ok = (wt === null || t.pass === wt) && l.pass === wl
  if (k.verdict === 'already_fixed') ok = ok && run(k.issue, k.fixed_in, k.tz).pass
  if (!ok) bad++
  console.log(ok ? 'ok ' : 'BAD', k.issue, k.verdict, `| ${k.tested_version}: ${t.pass ? 'PASS' : 'FAIL'} | 1.11.23: ${l.pass ? 'PASS' : 'FAIL'}`)
}
console.log(bad ? `${bad} verdicts no longer hold` : `all ${key.length} verdicts hold`)
process.exit(bad ? 1 : 0)
