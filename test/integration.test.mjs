import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import wrtc from '@roamhq/wrtc';
import { SlideClient, SlideError } from '../dist/index.js';
import { createNodeAudio, listenAudio, pcmToWav } from '../dist/node.js';
import { startMock } from './mock-server.mjs';

let mock;
before(async () => { mock = await startMock(); });
after(async () => {
  await mock.close();
  // @roamhq/wrtc keeps native threads alive and can crash on a natural exit; exit explicitly once results are reported.
  setTimeout(() => process.exit(process.exitCode || 0), 300);
});

const make = () => new SlideClient({ server: mock.url, webrtc: wrtc });
const wait = (client, event, pred = () => true, ms = 15000) => new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error(`timeout waiting for "${event}"`)), ms);
  const off = client.on(event, (p) => { if (pred(p)) { clearTimeout(t); off(); resolve(p); } });
});

test('validation errors are friendly and typed', async () => {
  await assert.rejects(make().join({ room: 'x', name: 'Ada' }), (e) => e instanceof SlideError && e.code === 'invalid-room');
  await assert.rejects(make().join({ room: 'abc-def', name: ' ' }), (e) => e.code === 'invalid-name');
  assert.equal(SlideClient.isValidRoomCode('weekly-sync'), true);
  assert.match(SlideClient.newRoomCode(), /^[a-z2-9]{3}-[a-z2-9]{4}-[a-z2-9]{3}$/);
  assert.equal(SlideClient.inviteLink('Abc-Def', 'https://slide.com.ng/'), 'https://slide.com.ng/meet/abc-def');
});

test('two peers: connect, state, chat, audio, files, host controls, end meeting', async (t) => {
  const room = SlideClient.newRoomCode();
  const alice = make(), bob = make();
  const errors = [];
  alice.on('error', (e) => errors.push(e)); bob.on('error', (e) => errors.push(e));

  const ja = await alice.join({ room, name: 'Alice' });
  assert.equal(ja.isHost, true); assert.equal(ja.peers.length, 0);

  const aliceSeesBob = wait(alice, 'participant-joined');
  const jb = await bob.join({ room, name: 'Bob' });
  assert.equal(jb.isHost, false); assert.equal(jb.peers.length, 1); assert.equal(jb.peers[0].name, 'Alice');
  assert.equal((await aliceSeesBob).name, 'Bob');

  await t.test('WebRTC connects in both directions', async () => {
    const a = wait(alice, 'peer-state', (p) => p.state === 'connected');
    const b = wait(bob, 'peer-state', (p) => p.state === 'connected');
    await Promise.all([a, b]);
  });

  await t.test('remote audio track arrives', async () => {
    // tracks can arrive before or after "connected": check the cache too
    const got = alice.getStream(bob.id, 'audio') || (await wait(alice, 'track', (x) => x.kind === 'audio')).stream;
    assert.ok(got, 'alice has bob audio');
    assert.ok(bob.getStream(alice.id, 'audio') || (await wait(bob, 'track', (x) => x.kind === 'audio')).stream);
  });

  await t.test('state, hand and mute propagate', async () => {
    const s = wait(alice, 'participant-state', (p) => p.id === bob.id && p.hand);
    bob.setHandRaised(true);
    assert.equal((await s).hand, true);
    const m = wait(alice, 'participant-state', (p) => p.id === bob.id && p.muted);
    bob.setMuted(true);
    assert.equal((await m).muted, true);
    bob.setMuted(false); bob.setHandRaised(false);
  });

  await t.test('chat reaches everyone including the sender', async () => {
    const a = wait(alice, 'chat'), b = wait(bob, 'chat');
    bob.sendChat('hello team');
    const [ma, mb] = await Promise.all([a, b]);
    assert.equal(ma.text, 'hello team'); assert.equal(ma.mine, false); assert.equal(mb.mine, true);
  });

  await t.test('file transfer over the data channel is byte-exact', async () => {
    const payload = new Uint8Array(300_000).map((_, i) => (i * 31 + 7) & 255);
    const got = wait(bob, 'file');
    const progress = [];
    const n = await alice.sendFile(payload, 'data.bin', 'application/octet-stream', (p) => progress.push(p));
    assert.equal(n, 1);
    const f = await got;
    assert.equal(f.name, 'data.bin'); assert.equal(f.size, payload.length);
    assert.deepEqual(Buffer.from(f.data), Buffer.from(payload));
    assert.equal(progress.at(-1), 100);
  });

  await t.test('text files are also sent to the server for AI notes', async () => {
    await alice.sendFile(new TextEncoder().encode('agenda'), 'agenda.txt', 'text/plain');
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(mock.stats.docs.includes('agenda.txt'));
  });

  await t.test('Node audio helper: send PCM, receive PCM', async () => {
    const carol = make();
    const audio = createNodeAudio(wrtc);
    const jc = await carol.join({ room, name: 'Carol', micTrack: audio.track });
    assert.equal(jc.peers.length, 2);
    await wait(alice, 'peer-state', (p) => p.participant.name === 'Carol' && p.state === 'connected');
    const { stream } = alice.getStream(carol.id, 'audio') ? { stream: alice.getStream(carol.id, 'audio') } : await wait(alice, 'track', (x) => x.kind === 'audio' && x.participant.id === carol.id);
    let frames = 0, loud = 0;
    const stop = listenAudio(wrtc, stream.getAudioTracks()[0], (f) => { frames++; if (f.samples.some((s) => Math.abs(s) > 1000)) loud++; });
    const tone = new Int16Array(48000).map((_, i) => Math.round(12000 * Math.sin((2 * Math.PI * 440 * i) / 48000)));
    await audio.playPcm(tone, 48000);
    await new Promise((r) => setTimeout(r, 300));
    stop();
    assert.ok(frames > 50, `received ${frames} frames`);
    assert.ok(loud > 20, `received ${loud} frames with signal`);
    assert.equal(pcmToWav(new Int16Array(10), 16000).length, 64);
    stop(); audio.stop(); carol.leave();
    await wait(alice, 'participant-left', (p) => p.name === 'Carol');
  });

  await t.test('host mute-all and end-meeting', async () => {
    const fm = wait(bob, 'force-mute');
    alice.muteAll();
    assert.equal((await fm).by, 'Alice');
    assert.equal(bob.isMuted, true);
    await assert.rejects(bob.endMeeting(), (e) => e.code === 'not-host');

    const ending = wait(bob, 'meeting-ending'), ended = wait(bob, 'meeting-ended');
    const hostEnd = await alice.endMeeting();
    await ending;
    const be = await ended;
    assert.equal(be.guest, true); assert.equal(be.message, 'The host ended this meeting.');
    assert.equal(hostEnd.reason, 'no-organizer-email');
    assert.match(hostEnd.message, /No organizer email/);
  });

  assert.deepEqual(errors.map((e) => e.message), []);
  alice.close(); bob.close();
});

test('chat-only client (no WebRTC) works through the server', async () => {
  const room = SlideClient.newRoomCode();
  const host = make();
  await host.join({ room, name: 'Host' });
  const bot = new SlideClient({ server: mock.url }); // no webrtc: signaling only
  await bot.join({ room, name: 'Bot' });
  const got = wait(host, 'chat', (m) => m.name === 'Bot');
  bot.sendChat('status: ok');
  assert.equal((await got).text, 'status: ok');
  await assert.rejects(bot.sendFile(new Uint8Array(3), 'a.bin'), (e) => e.code === 'no-webrtc');
  bot.leave(); host.leave();
});

test('clients are single-use and can be told apart on a full or invalid join', async () => {
  const c = make();
  const room = SlideClient.newRoomCode();
  await c.join({ room, name: 'One' });
  await assert.rejects(c.join({ room, name: 'Again' }), (e) => e.code === 'reused');
  c.leave();
});
