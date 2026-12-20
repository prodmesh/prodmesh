import test, { after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Fresh database, invented room and an intercepted fetch: no device or wire IO.
const dir = mkdtempSync(join(tmpdir(), 'prodmesh-position-'));
process.env.PRODMESH_DATA_DIR = dir;
const { rooms } = await import('./roomsStore.js');
const hub = await import('./streamHub.js');
const { stopAll, lyricsTopic, slidePositionTopic } = await import('./lyricsWatcher.js');
const { closeDb } = await import('./db.js');
const ROOM = 'position-fixture';
rooms[ROOM] = { proPresenter: { host: '192.0.2.67' } };
const originalFetch = globalThis.fetch;
const clients = [];
afterEach(() => {
  for (const client of clients.splice(0)) hub.unsubscribe(client);
  stopAll();
  globalThis.fetch = originalFetch;
});
after(() => { closeDb(); rmSync(dir, { recursive: true, force: true }); });

const presentation = {
  current_arrangement: '',
  groups: [
    { uuid: 'verse', name: 'Verse', slides: [{ text: 'Synthetic verse' }, { text: 'Second line' }] },
    { uuid: 'chorus', name: 'Chorus', slides: [{ text: 'Synthetic chorus' }] },
  ],
  arrangements: [{ id: { uuid: 'arr-repeat', name: 'Repeat' }, groups: ['verse', 'chorus', 'verse'] }],
};

function fixture(totalCues) {
  const state = { index: 1, missing: false, offline: false, requests: [], stream: null };
  const body = () => ({ presentation_index: state.missing ? null : {
    index: state.index, presentation_id: { uuid: 'fixture-song', name: 'Synthetic song' },
    ...(totalCues == null ? {} : { total_cues: totalCues }),
  } });
  state.push = () => state.stream?.enqueue(new TextEncoder().encode(JSON.stringify(body())));
  globalThis.fetch = async (url, options = {}) => {
    const parsed = new URL(url);
    assert.equal(parsed.hostname, '192.0.2.67');
    assert.equal(options.method ?? 'GET', 'GET', 'read-only polling');
    state.requests.push(parsed.pathname + parsed.search);
    if (state.offline) throw new Error('synthetic disconnect');
    if (parsed.search) {
      return new Response(new ReadableStream({ start(controller) {
        state.stream = controller;
        options.signal.addEventListener('abort', () => controller.close(), { once: true });
      } }));
    }
    if (parsed.pathname === '/v1/presentation/slide_index') return Response.json(body());
    if (parsed.pathname === '/v1/presentation/active') return Response.json({ presentation });
    if (parsed.pathname === '/v1/playlist/active') return Response.json({ presentation: {
      playlist_item: { id: { index: 0 }, presentation_info: { arrangement_uuid: 'arr-repeat' } },
    } });
    throw new Error(`unexpected fixture URL: ${url}`);
  };
  return state;
}
function subscribe(topic) {
  const frames = [];
  const client = { write: () => true };
  clients.push(client);
  hub.subscribe(client, [topic], (name, value) => frames.push({ name, value }));
  return { client, frames, last: () => frames.at(-1)?.value };
}
async function until(predicate) {
  const start = Date.now();
  while (!predicate()) {
    assert.ok(Date.now() - start < 5500, 'fixture timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

for (const totalCues of [undefined, 5]) {
  test(`position-only subscription resolves repeated arrangements (${totalCues == null ? 'older PP without total_cues' : 'total_cues present'})`, async () => {
    const state = fixture(totalCues);
    const position = subscribe(slidePositionTopic(ROOM));
    assert.equal(position.last(), null, 'starts clear');
    await until(() => position.last()?.count === 5);
    assert.deepEqual(position.last(), { index: 1, count: 5 });
    assert.ok(position.frames.every((frame) => frame.name === slidePositionTopic(ROOM)));
    assert.equal(JSON.stringify(position.frames).includes('Synthetic verse'), false);
    assert.equal(state.requests.filter((url) => url === '/v1/playlist/active').length, totalCues == null ? 1 : 0);

    state.index = 4; state.push();
    await until(() => position.last()?.index === 4);
    assert.deepEqual(position.last(), { index: 4, count: 5 }); // final slide => 0 left
    state.missing = true; state.push();
    await until(() => position.last() === null);
  });
}

test('lyrics and position share one watcher, and either subscriber keeps it alive', async () => {
  const state = fixture(5);
  const position = subscribe(slidePositionTopic(ROOM));
  await until(() => position.last()?.count === 5);
  const lyrics = subscribe(lyricsTopic(ROOM));
  assert.equal(lyrics.last().slides.length, 5);
  assert.equal(state.requests.filter((url) => url.includes('?chunked')).length, 1);
  assert.equal(state.requests.filter((url) => url === '/v1/presentation/active').length, 1);
  hub.unsubscribe(lyrics.client);
  state.index = 2; state.push();
  await until(() => position.last()?.index === 2);
  const lyricsAgain = subscribe(lyricsTopic(ROOM));
  hub.unsubscribe(position.client);
  state.index = 3; state.push();
  await until(() => lyricsAgain.last()?.index === 3);
  hub.unsubscribe(lyricsAgain.client);
  const restart = subscribe(slidePositionTopic(ROOM));
  assert.equal(restart.last(), null, 'restart cannot replay the previous watcher count');
  await until(() => restart.last()?.index === 3);
});

test('confirmed outage blanks both live value and reconnect snapshot, then recovers', async () => {
  const state = fixture(5);
  const position = subscribe(slidePositionTopic(ROOM));
  await until(() => position.last()?.count === 5);
  state.offline = true;
  // Existing lyrics policy: retain through isolated failures, clear on third failed poll.
  await until(() => position.last() === null);
  const reconnect = subscribe(slidePositionTopic(ROOM));
  assert.equal(reconnect.last(), null);
  state.offline = false; state.index = 2;
  await until(() => reconnect.last()?.index === 2);
});
