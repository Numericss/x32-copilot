// The safety limits, checked against the simulated console. These protect a
// live show, so they run on every push. Run them with `npm test`.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { startMockX32 } from '../src/mock-x32.js';
import { X32Client } from '../src/x32client.js';
import { createToolRunner, MeterTracker } from '../src/tools.js';
import { dbToFader, faderToDb } from '../shared/x32map.js';

const PORT = 10723; // not the console's port, so this runs next to an open app
const VOX = '/ch/06/mix/fader';
let sim, x32, claude, local;

before(async () => {
  sim = await startMockX32({ port: PORT, quiet: true });
  x32 = new X32Client();
  await x32.connect('127.0.0.1', PORT);
  const deps = { x32, meters: new MeterTracker(x32), snapshots: new Map(), analyze: async () => null };
  claude = createToolRunner(deps);
  local = createToolRunner({ ...deps, allowLargeChanges: false });
});
after(() => {
  x32.disconnect();
  sim.close();
});
beforeEach(() => x32.set(VOX, dbToFader(-9), 'f'));

const voxDb = async () => Math.round(faderToDb(await x32.get(VOX)) * 10) / 10;
const refused = async (run, name, input, pattern) => {
  const r = await run(name, input);
  assert.equal(r.ok, false, `${name} ${JSON.stringify(input)} should be refused, got: ${r.text}`);
  assert.match(r.text, pattern);
};

test('a normal change goes through', async () => {
  const r = await claude('set_fader', { strip: 'ch6', change_db: 3 });
  assert.equal(r.ok, true, r.text);
  assert.equal(await voxDb(), -6);
});

test('a raise of more than 6 dB in one step is refused and changes nothing', async () => {
  await refused(claude, 'set_fader', { strip: 'ch6', change_db: 9 }, /limit 6 dB/);
  await refused(claude, 'set_send', { strip: 'ch6', bus: 1, level_db: 10 }, /limit 6 dB/);
  await refused(claude, 'set_trim', { strip: 'ch6', change_db: 12 }, /limit 6 dB/);
  await refused(claude, 'set_eq_band', { strip: 'ch6', band: 2, gain_db: 12 }, /limit 6 dB/);
  await refused(claude, 'set_dynamics', { strip: 'ch6', makeup_db: 20 }, /limit 6 dB/);
  assert.equal(await voxDb(), -9);
});

test('Claude can make a big change when the user asked for one; a local model cannot', async () => {
  const big = { strip: 'ch6', change_db: 9, allow_large_change: true };
  await refused(local, 'set_fader', big, /limit 6 dB/);
  assert.equal(await voxDb(), -9);
  const r = await claude('set_fader', big);
  assert.equal(r.ok, true, r.text);
  assert.equal(await voxDb(), 0);
});

test('the raw OSC tool cannot be used to get around the limit', async () => {
  for (const address of [
    VOX, '/main/st/mix/fader', '/dca/1/fader', '/ch/06/mix/01/level', '/ch/06/mix/mlevel',
    '/ch/06/preamp/trim', '/ch/06/eq/2/g', '/ch/06/dyn/mgain', '/headamp/000/gain',
  ])
    await refused(claude, 'osc_set', { address, value: 1, type: 'f' }, /Refused/);
  assert.equal(await voxDb(), -9);
});

test('routing, outputs, phantom power and scenes are blocked', async () => {
  for (const address of [
    '/config/routing/IN/1-8', '/outputs/main/01/src', '/headamp/000/phantom', '//outputs/main/01/src',
    '/load', '/save', '/copy', '/delete', '/rename', '/-action/goscene',
  ])
    await refused(claude, 'osc_set', { address, value: 1, type: 'i' }, /Blocked for safety/);
});

test('"set it to" and "move it by" in one request is refused', async () => {
  await refused(claude, 'set_fader', { strip: 'ch6', db: 0, change_db: 2 }, /not both/);
  await refused(claude, 'set_trim', { strip: 'ch6', trim_db: 3, change_db: -2 }, /not both/);
  await refused(claude, 'set_send', { strip: 'ch6', bus: 1, level_db: -10, change_db: 3 }, /not both/);
  assert.equal(await voxDb(), -9);
});
