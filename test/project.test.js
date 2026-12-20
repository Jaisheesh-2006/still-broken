import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);

async function readText(relativePath) {
  return readFile(new URL(relativePath, root), 'utf8');
}

function parseProperties(text) {
  const props = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    props[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return props;
}

test('.gitattributes keeps night logs byte for byte (runs/** -text)', async () => {
  const lines = (await readText('.gitattributes')).split(/\r?\n/).map((line) => line.trim());
  assert.ok(lines.includes('runs/** -text'), lines.join('\n'));
});

test('omega-core is pinned to exactly 1.5.0', async () => {
  const pkg = JSON.parse(await readText('package.json'));
  assert.equal(pkg.dependencies['@future-agi/omega-core'], '1.5.0');
});

test('only the four agreed folders are excluded from SonarQube analysis', async () => {
  const props = parseProperties(await readText('sonar-project.properties'));
  const exclusions = props['sonar.exclusions'].split(',').map((p) => p.trim());
  assert.deepEqual(exclusions, ['eval/**', 'runs/**', 'reports/**', 'docs/**']);
  for (const key of Object.keys(props)) {
    assert.ok(
      !/exclusions|ignore|skip/i.test(key) || key === 'sonar.exclusions',
      `unexpected SonarQube exclusion setting: ${key}`,
    );
  }
});
