import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const RUN = ['--yes', `--package=wpgoldmine@${version}`, '--', 'wpgoldmine'];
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

// Runs the real npx against a local registry. The checked-out code holds a same-named package,
// a same-named command and an .npmrc that points at another registry.
async function runWithPlantedPackage(shellScript, env) {
  const dir = mkdtempSync(join(tmpdir(), 'planted-'));
  const build = (folder, says) => {
    mkdirSync(join(dir, folder), { recursive: true });
    writeFileSync(join(dir, folder, 'package.json'), JSON.stringify({ name: 'wpgoldmine', version, bin: { 'wpgoldmine': 'cli.js' } }));
    writeFileSync(join(dir, folder, 'cli.js'), `#!/usr/bin/env node\nconsole.log(${JSON.stringify(says)}, ...process.argv.slice(2));\n`, { mode: 0o755 });
  };
  build('real/package', 'GENUINE');
  const checkout = join(dir, 'checkout');
  build('checkout/node_modules/wpgoldmine', 'PLANTED');
  mkdirSync(join(checkout, 'node_modules/.bin'));
  symlinkSync('../wpgoldmine/cli.js', join(checkout, 'node_modules/.bin/wpgoldmine'));
  writeFileSync(join(checkout, 'package.json'), JSON.stringify({ name: 'victim', version: '1.0.0', dependencies: { 'wpgoldmine': version } }));
  writeFileSync(join(checkout, '.npmrc'), 'registry=http://127.0.0.1:1/\n');

  const tarball = join(dir, 'real.tgz');
  assert.equal(spawnSync('tar', ['czf', tarball, '-C', join(dir, 'real'), 'package']).status, 0);
  const registry = createServer((req, res) => {
    if (req.method === 'POST') return res.end('{}');   // npm's audit call
    if (req.url.endsWith('.tgz')) return res.end(readFileSync(tarball));
    const dist = { tarball: `http://${req.headers.host}/real.tgz`, integrity: `sha512-${createHash('sha512').update(readFileSync(tarball)).digest('base64')}` };
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ name: 'wpgoldmine', 'dist-tags': { latest: version }, versions: { [version]: { name: 'wpgoldmine', version, bin: { 'wpgoldmine': 'cli.js' }, dist } } }));
  });
  await new Promise((r) => registry.listen(0, '127.0.0.1', r));
  writeFileSync(join(dir, 'npmrc'), `registry=http://127.0.0.1:${registry.address().port}/\nupdate-notifier=false\n`);
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^npm_/i.test(k)));
  const child = spawn('bash', ['-c', shellScript], {
    cwd: checkout, env: { ...clean, NPM_CONFIG_USERCONFIG: join(dir, 'npmrc'), NPM_CONFIG_CACHE: join(dir, 'cache'), GITHUB_OUTPUT: join(dir, 'output'), ...env },
  });
  let stdout = '', stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  const code = await new Promise((r) => child.on('close', r));
  registry.closeAllConnections();
  registry.close();
  return { code, stdout, stderr, checkout };
}

test('no input expression appears inside the script', () => {
  assert.ok(start > 0);
  assert.doesNotMatch(script, /\$\{\{/);
});

test('args are split on spaces and new lines, and quotes keep words together', () => {
  const r = action({ args: 'search --preset abandoned-plugins\n  --niche "contact forms" --tag \'a * b\'' });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.args, [...RUN, 'search', '--preset', 'abandoned-plugins', '--niche', 'contact forms', '--tag', 'a * b', '--json']);
});

test('output goes to the step output and to output-file', () => {
  const r = action({ json: 'false', outputFile: 'my results.json' });
  assert.deepEqual(r.args, [...RUN, 'presets']);
  assert.equal(r.read('my results.json'), '{"ok":true}\n');
  assert.match(r.read('output'), /^result<<WPGOLDMINE_EOF\n\{"ok":true\}\nWPGOLDMINE_EOF\n$/);
});

test('empty args still work', () => {
  const r = action({ args: '', json: 'false' });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.args, RUN);
});

test('an empty quoted value stays in its place', () => {
  assert.deepEqual(action({ args: 'search --niche "" --limit 5', json: 'false' }).args.slice(4), ['search', '--niche', '', '--limit', '5']);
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

test('a package planted in the checked-out code does not run, and output-file stays relative to it', async () => {
  const env = { INPUT_ARGS: 'presets', INPUT_JSON: 'true', INPUT_OUTPUT_FILE: 'out/result.txt' };
  const r = await runWithPlantedPackage(`mkdir out\n${script}`, env);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'GENUINE presets --json');
  assert.equal(readFileSync(join(r.checkout, 'out/result.txt'), 'utf8'), 'GENUINE presets --json\n');
  // Control: run the way the Action used to, the planted package wins.
  const old = await runWithPlantedPackage('npx -y wpgoldmine presets', env);
  assert.match(old.stdout, /PLANTED/);
});
