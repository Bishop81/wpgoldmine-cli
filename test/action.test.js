import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const lines = readFileSync(new URL('../action.yml', import.meta.url), 'utf8').split('\n');
const start = lines.indexOf('      run: |');
const script = lines.slice(start + 1).map((l) => l.slice(8)).join('\n');

function action({ args = 'presets', json = 'true', outputFile = '' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'wpg-action-'));
  writeFileSync(join(dir, 'npx'), `#!/bin/sh\nprintf '%s\\n' "$@" > '${dir}/args'\necho '{"ok":true}'\n`, { mode: 0o755 });
  const r = spawnSync('bash', ['-c', script], {
    cwd: dir, encoding: 'utf8',
    env: { PATH: `${dir}:${process.env.PATH}`, OUT_DIR: dir, GITHUB_OUTPUT: join(dir, 'output'), INPUT_ARGS: args, INPUT_JSON: json, INPUT_OUTPUT_FILE: outputFile },
  });
  const read = (f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : null);
  return { code: r.status, stderr: r.stderr, args: read('args')?.trimEnd().split('\n') ?? null, read, pwned: existsSync(join(dir, 'pwned')) };
}

test('no input expression appears inside the script', () => {
  assert.ok(start > 0);
  assert.doesNotMatch(script, /\$\{\{/);
});

test('args are split on spaces and new lines, and quotes keep words together', () => {
  const r = action({ args: 'search --preset abandoned-plugins\n  --niche "contact forms" --tag \'a * b\'' });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.args, ['-y', 'wpgoldmine', 'search', '--preset', 'abandoned-plugins', '--niche', 'contact forms', '--tag', 'a * b', '--json']);
});

test('output goes to the step output and to output-file', () => {
  const r = action({ json: 'false', outputFile: 'my results.json' });
  assert.deepEqual(r.args, ['-y', 'wpgoldmine', 'presets']);
  assert.equal(r.read('my results.json'), '{"ok":true}\n');
  assert.match(r.read('output'), /^result<<WPGOLDMINE_EOF\n\{"ok":true\}\nWPGOLDMINE_EOF\n$/);
});

test('empty args still work', () => {
  const r = action({ args: '', json: 'false' });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.args, ['-y', 'wpgoldmine']);
});

test('an empty quoted value stays in its place', () => {
  assert.deepEqual(action({ args: 'search --niche "" --limit 5', json: 'false' }).args.slice(2), ['search', '--niche', '', '--limit', '5']);
});

for (const attack of ['search --niche $(touch${IFS}$OUT_DIR/pwned)', 'presets; touch $OUT_DIR/pwned', 'presets `touch $OUT_DIR/pwned`', 'presets && touch $OUT_DIR/pwned']) {
  test(`shell text in args does not run: ${attack}`, () => {
    const r = action({ args: attack });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.pwned, false);
  });
}

test('shell text in json and output-file does not run', () => {
  const r = action({ json: 'true" ]; touch $OUT_DIR/pwned; [ "', outputFile: '$(touch pwned)' });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.pwned, false);
});

test('an unclosed quote in args stops the step before the CLI runs', () => {
  const r = action({ args: 'search --niche "forms' });
  assert.notEqual(r.code, 0);
  assert.equal(r.args, null);
});
