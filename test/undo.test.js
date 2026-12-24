// Undo must put the desk back where it was before the user's last action.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { startMockX32 } from '../src/mock-x32.js';
import { X32Client } from '../src/x32client.js';

const PORT = 10724;
const VOX = '/ch/06/mix/fader';
let sim, x32;

before(async () => {
  sim = await startMockX32({ port: PORT, quiet: true });
  x32 = new X32Client();
  await x32.connect('127.0.0.1', PORT);
});
after(() => {
  x32.disconnect();
  sim.close();
});
const put = (address, value) => x32.set(address, value, 'f', { log: false });
beforeEach(async () => {
  x32.changeLog.length = 0;
  await put(VOX, 0.5);
});
const near = async (address, want) => {
  const got = await x32.get(address);
  assert.ok(Math.abs(got - want) < 0.001, `${address} is ${got}, should be ${want}`);
};
const drag = async (address, ...values) => {
  for (const v of values) await x32.set(address, v, 'f', { source: 'ui' });
};

test('one undo takes back a whole drag', async () => {
  await drag(VOX, 0.55, 0.6, 0.65, 0.7);
  assert.equal((await x32.undo(1)).length, 1);
  await near(VOX, 0.5);
});

test('drags on two faders are two changes', async () => {
  await put('/ch/01/mix/fader', 0.75);
  await drag(VOX, 0.6, 0.7);
  await drag('/ch/01/mix/fader', 0.7, 0.6);
  await x32.undo(1);
  await near('/ch/01/mix/fader', 0.75);
  await near(VOX, 0.7);
  await x32.undo(1);
  await near(VOX, 0.5);
});

test('one undo takes back both halves of an EQ dot drag', async () => {
  const [f, g] = ['/ch/06/eq/2/f', '/ch/06/eq/2/g'];
  await put(f, 0.4);
  await put(g, 0.5);
  for (const v of [0.45, 0.5, 0.55]) {
    await drag(f, v);
    await drag(g, v + 0.1);
  }
  assert.equal((await x32.undo(1)).length, 1);
  await near(f, 0.4);
  await near(g, 0.5);
});

test("the assistant's changes stay separate, and undo in order", async () => {
  await drag(VOX, 0.6);
  await x32.set(VOX, 0.65, 'f', { source: 'claude' });
  await x32.set(VOX, 0.7, 'f', { source: 'claude' });
  await drag(VOX, 0.8, 0.9);
  for (const want of [0.7, 0.65, 0.6, 0.5]) {
    await x32.undo(1);
    await near(VOX, want);
  }
});

test('switches pressed quickly are separate changes', async () => {
  await x32.set('/ch/06/mix/on', 0, 'i', { source: 'ui' });
  await x32.set('/ch/06/mix/on', 1, 'i', { source: 'ui' });
  assert.equal(x32.changeLog.length, 2);
});
