// Minimal Slide signaling server that mirrors the events of the real server.js (join-room, relay, state, chat,
// host-mute-all, end-meeting, audio-chunk, file-for-summary). Used only by the tests.
import { createServer } from 'node:http';
import { Server } from 'socket.io';

export async function startMock() {
  const http = createServer();
  const io = new Server(http, { cors: { origin: false }, maxHttpBufferSize: 8e6 });
  const rooms = new Map();
  const stats = { audioChunks: 0, docs: [], ended: [] };

  io.on('connection', (socket) => {
    const room = () => rooms.get(socket.data.room);
    socket.on('join-room', (p, ack) => {
      if (typeof ack !== 'function') return;
      const id = p && p.roomId;
      if (typeof id !== 'string' || !/^[a-z0-9-]{3,40}$/i.test(id)) return ack({ error: 'Room codes use 3–40 letters, numbers or dashes.' });
      let m = rooms.get(id);
      if (!m) { m = new Map(); rooms.set(id, m); }
      if (m.size >= 8) return ack({ error: 'This room is full (8 people).' });
      const name = String(p.name || 'Guest').replace(/[<>]/g, '').slice(0, 24) || 'Guest';
      const peers = [...m].map(([pid, v]) => ({ id: pid, ...v }));
      m.set(socket.id, { name, muted: false, hand: false, cam: false, sharing: false });
      if (!m.host || !m.has(m.host)) m.host = socket.id;
      socket.join(id); socket.data.room = id; socket.data.name = name;
      ack({ id: socket.id, peers, host: m.host, iceServers: [] });
      socket.to(id).emit('user-joined', { id: socket.id, name });
    });
    for (const ev of ['offer', 'answer', 'ice-candidate']) {
      socket.on(ev, (d) => { const m = room(); if (m && d && m.has(d.target)) socket.to(d.target).emit(ev, { ...d, target: undefined, sender: socket.id }); });
    }
    socket.on('state', (s) => {
      const m = room(); if (!m) return; const me = m.get(socket.id);
      me.muted = !!s.muted; me.hand = !!s.hand; me.cam = !!s.cam;
      const other = [...m].find(([i, q]) => i !== socket.id && q.sharing);
      me.sharing = !!s.sharing && !other;
      if (s.sharing && other) socket.emit('share-denied', { by: other[1].name });
      socket.to(socket.data.room).emit('peer-state', { id: socket.id, ...me });
    });
    socket.on('host-mute-all', () => { const m = room(); if (m && m.host === socket.id) socket.to(socket.data.room).emit('force-mute', { by: socket.data.name }); });
    socket.on('chat', (t) => { const m = room(); if (m && typeof t === 'string' && t.trim()) io.to(socket.data.room).emit('chat', { id: socket.id, name: m.get(socket.id).name, text: t.slice(0, 500), ts: Date.now() }); });
    socket.on('audio-chunk', (d) => { if (d && typeof d.audio === 'string') stats.audioChunks++; });
    socket.on('file-for-summary', (d) => { if (d && d.name) stats.docs.push(d.name); });
    socket.on('end-meeting', async (ack) => {
      const reply = (r) => typeof ack === 'function' && ack(r);
      const m = room(); if (!m) return reply({ ok: false, reason: 'not-in-room' });
      if (m.host !== socket.id) return reply({ ok: false, reason: 'not-host' });
      const id = socket.data.room; stats.ended.push(id);
      socket.to(id).emit('meeting-ending', { by: socket.data.name });
      await new Promise((r) => setTimeout(r, 300));
      socket.to(id).emit('meeting-ended', { ok: true, guest: true });
      socket.emit('meeting-ended', { ok: false, notesSent: false, reason: 'no-organizer-email' });
      reply({ ok: false, reason: 'no-organizer-email' });
    });
    const leave = () => {
      const id = socket.data.room; const m = rooms.get(id); if (!m) return;
      socket.data.room = null; socket.leave(id); m.delete(socket.id);
      socket.to(id).emit('user-left', { id: socket.id });
      if (m.host === socket.id && m.size) { m.host = m.keys().next().value; io.to(id).emit('host-changed', { id: m.host }); }
      if (!m.size) rooms.delete(id);
    };
    socket.on('leave-room', leave);
    socket.on('disconnect', leave);
  });

  await new Promise((r) => http.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${http.address().port}`;
  return { url, stats, close: () => new Promise((r) => { io.close(() => r()); http.closeAllConnections?.(); }) };
}
