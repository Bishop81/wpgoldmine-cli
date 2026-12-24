import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { keyDecision, listPresets } from '../src/api.js';

const KEY = 'wpg_test_key';
const cliPath = fileURLToPath(new URL('../src/cli.js', import.meta.url));

for (const [url, allowed, send] of [
  ['https://wpgoldmine.io/api/v1/presets', '', true],
  ['https://wpgoldmine.io:443/api/v1/presets', '', true],
  ['http://wpgoldmine.io/api/v1/presets', '', false],
  ['http://wpgoldmine.io/api/v1/presets', 'wpgoldmine.io', false],
  ['https://other.example/api/v1/presets', '', false],
  ['https://wpgoldmine.io@other.example/api/v1/presets', '', false],
  ['https://wpgoldmine.io.other.example/api/v1/presets', '', false],
  ['https://wpgoldmine.io:8443/api/v1/presets', '', false],
  ['https://staging.example/api/v1/presets', 'other.example, STAGING.example', true],
  ['https://sub.staging.example/api/v1/presets', 'staging.example', false],
  ['http://staging.example/api/v1/presets', 'staging.example', false],
  ['http://localhost:8000/api/v1/presets', '', false],
  ['http://localhost:8000/api/v1/presets', 'localhost:8000', true],
  ['http://127.0.0.1:8000/api/v1/presets', '127.0.0.1:8000', true],
  ['http://[::1]:8000/api/v1/presets', '[::1]:8000', true],
  ['http://localhost.other.example/api/v1/presets', 'localhost.other.example', false],
]) {
  test(`${send ? 'sends' : 'keeps'} the key: ${url} with "${allowed}" allowed`, () => {
    assert.equal(keyDecision(url, allowed).send, send);
  });
}

test('by default the key goes to wpgoldmine.io', async (t) => {
  const calls = [];
  // Assigned directly: in some Node 20 releases `fetch` is a getter, which t.mock.method refuses.
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push([url, init.headers.Authorization]); return Response.json({ data: [] }); };
  process.env.WPGOLDMINE_API_KEY = KEY;
  t.after(() => { globalThis.fetch = realFetch; delete process.env.WPGOLDMINE_API_KEY; });
  await listPresets({ base: 'https://wpgoldmine.io' });
  assert.deepEqual(calls, [['https://wpgoldmine.io/api/v1/presets', `Bearer ${KEY}`]]);
});

async function serve(handler) {
  const server = createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { host: `127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } };
}

const cli = (args, env) => new Promise((resolve) => {
  const child = spawn(process.execPath, [cliPath, ...args], { env: { PATH: process.env.PATH, ...env } });
  let stdout = '', stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  child.on('close', (code) => resolve({ code, stdout, stderr }));
});

test('the CLI keeps the key from an unknown --base, warns, and still works', async (t) => {
  let seen = 'no request';
  const api = await serve((req, res) => { seen = req.headers.authorization; res.end('{"data":[]}'); });
  t.after(api.close);
  const r = await cli(['presets', '--json', '--base', `http://${api.host}`], { WPGOLDMINE_API_KEY: KEY });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(seen, undefined);
  assert.match(r.stderr, /was not sent/);
  assert.ok(!r.stderr.includes(KEY));
  assert.deepEqual(JSON.parse(r.stdout), { data: [] });
});

test('WPGOLDMINE_API_BASE alone does not allow the key either', async (t) => {
  let seen = 'no request';
  const api = await serve((req, res) => { seen = req.headers.authorization; res.end('{"data":[]}'); });
  t.after(api.close);
  await cli(['presets'], { WPGOLDMINE_API_KEY: KEY, WPGOLDMINE_API_BASE: `http://${api.host}` });
  assert.equal(seen, undefined);
});

test('an allowed host gets the key, but a redirect to another host does not', async (t) => {
  const seen = {};
  const other = await serve((req, res) => { seen.other = req.headers.authorization ?? 'no key'; res.end('{"data":[]}'); });
  const api = await serve((req, res) => {
    seen.api = req.headers.authorization;
    res.writeHead(302, { location: `http://${other.host}/` }).end();
  });
  t.after(() => { api.close(); other.close(); });
  const r = await cli(['presets', '--base', `http://${api.host}`], { WPGOLDMINE_API_KEY: KEY, WPGOLDMINE_KEY_HOSTS: api.host });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(seen, { api: `Bearer ${KEY}`, other: 'no key' });
});
