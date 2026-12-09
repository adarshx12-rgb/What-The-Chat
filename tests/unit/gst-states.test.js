const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');

test('browser GST state list matches the server list', () => {
  const js = fs.readFileSync(path.join(root, 'assets', 'gst-states.js'), 'utf8');
  const browser = JSON.parse(js.match(/=\s*(\{[\s\S]*?\});/)[1]);
  const ts = fs.readFileSync(path.join(root, 'supabase', 'functions', '_shared', 'gst.ts'), 'utf8');
  const block = ts.match(/GST_STATES[^=]*=\s*\{([\s\S]*?)\};/)[1];
  const server = Object.fromEntries([...block.matchAll(/'(\d{2})':\s*'([^']+)'/g)].map((m) => [m[1], m[2]]));
  assert.equal(Object.keys(server).length, 37);
  assert.deepEqual(browser, server);
});
