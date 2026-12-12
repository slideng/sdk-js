import { io, type Socket } from 'socket.io-client';
import { TypedEmitter } from './emitter';
import { PeerLink, type PeerHost } from './peer';
import {
  SlideError,
  type ChatMessage, type ConnectionState, type JoinOptions, type JoinResult, type MeetingEnd,
  type Participant, type SlideEvents, type SlideOptions, type TrackKind, type WebRtcImpl,
} from './types';
import { END_REASONS, MAX_FILE, ROOM_RE, isBrowser, newRoomCode, toBase64, trimSlash } from './util';

export const DEFAULT_SERVER = 'https://slide.com.ng';

type FileInput = Blob | ArrayBuffer | Uint8Array;

/**
 * One seat in one Slide room. Works in browsers and in Node.js against the same server as the Slide web app,
 * so web, Android, Swing and Node participants can share a room.
 *
 * ```ts
 * const slide = new SlideClient();
 * slide.on('chat', (m) => console.log(m.name, m.text));
 * await slide.join({ room: 'weekly-sync', name: 'Ada' });
 * ```
 * A client is single-use: after `leave()` or the end of the meeting, create a new one.
 */
export class SlideClient extends TypedEmitter<SlideEvents> implements PeerHost {
  readonly server: string;
  private readonly opts: SlideOptions;
  impl: WebRtcImpl;
  private readonly hasRtc: boolean;
  private socket: Socket | null = null;
  private peers = new Map<string, PeerLink>();
  private people = new Map<string, Participant>();
  private _self: Participant | null = null;
  private _room = '';
  private _hostId: string | null = null;
  private joined = false;
  private closed = false;
  private ended = false;
  private endWaiters: Array<(e: MeetingEnd) => void> = [];

  // PeerHost fields
  rtcConfig: RTCConfiguration = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };
  myId = '';
  audioTrack!: MediaStreamTrack;
  camTrack: MediaStreamTrack | null = null;
  screenTrack: MediaStreamTrack | null = null;
  localStream!: MediaStream;
  screenStream!: MediaStream;

  private ownMic: MediaStream | null = null;
  private realMic = false;
  private ownCam = false;
  private ownScreen = false;
  private muted = false;
  private hand = false;
  private audioEls = new Map<string, HTMLAudioElement>();
  private streams = new Map<string, MediaStream>();
  private recorder: { stop(): void } | null = null;
  private made: MediaStreamTrack[] = []; // placeholder tracks we created and must release

  constructor(options: SlideOptions = {}) {
    super();
    this.opts = options;
    this.server = trimSlash(options.server || DEFAULT_SERVER);
    const g = globalThis as any;
    const rtc = options.webrtc?.RTCPeerConnection || g.RTCPeerConnection;
    this.impl = { RTCPeerConnection: rtc, MediaStream: options.webrtc?.MediaStream || g.MediaStream, nonstandard: options.webrtc?.nonstandard } as WebRtcImpl;
    this.hasRtc = !!rtc;
  }

  // ------------------------------------------------------------ static helpers

  /** A fresh room code like "5bg-2bga-vsc" (same format as the web app's "New room"). */
  static newRoomCode = newRoomCode;
  static isValidRoomCode(code: string): boolean { return ROOM_RE.test((code || '').trim().toLowerCase()); }
  static inviteLink(room: string, server = DEFAULT_SERVER): string { return `${trimSlash(server)}/meet/${room.trim().toLowerCase()}`; }

  // ------------------------------------------------------------ state

  get id(): string { return this.myId; }
  get room(): string { return this._room; }
  get hostId(): string | null { return this._hostId; }
  get isHost(): boolean { return !!this.myId && this.myId === this._hostId; }
  get self(): Participant | null { return this._self; }
  /** Everyone else in the room. */
  get participants(): Participant[] { return [...this.people.values()]; }
  get isMuted(): boolean { return this.muted; }
  get isHandRaised(): boolean { return this.hand; }
  get isCameraOn(): boolean { return !!this.camTrack; }
  get isSharingScreen(): boolean { return !!this.screenTrack; }
  get inviteLink(): string { return SlideClient.inviteLink(this._room, this.server); }
  /** Latest remote stream of a participant (microphone, camera or screen), if one arrived. */
  getStream(participantId: string, kind: TrackKind): MediaStream | undefined { return this.streams.get(`${participantId}|${kind}`); }

  // ------------------------------------------------------------ joining

  async join(o: JoinOptions): Promise<JoinResult> {
    if (this.closed || this.socket) throw new SlideError('This client was already used. Create a new SlideClient.', 'reused');
    const room = (o.room || '').trim().toLowerCase();
    const name = (o.name || '').trim().slice(0, 24);
    if (!name) throw new SlideError('Enter a name so others know who you are.', 'invalid-name');
    if (!ROOM_RE.test(room)) throw new SlideError('Room codes use 3–40 letters, numbers or dashes.', 'invalid-room');
    this._room = room;

    try {
      if (this.hasRtc) await this.prepareMedia(o);
      const socket = (this.socket = io(this.server, { reconnection: false, forceNew: true }));
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', () => resolve());
        socket.once('connect_error', (e: Error) => reject(new SlideError(`Can't reach the Slide server (${e.message}).`, 'unreachable')));
      });
      this.bind(socket);
      const res: any = await new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new SlideError('The Slide server did not answer.', 'timeout')), 15000);
        socket.emit('join-room', { roomId: room, name, email: (o.email || '').trim() }, (r: any) => { clearTimeout(t); resolve(r); });
      });
      if (res.error) throw new SlideError(res.error, 'rejected');

      this.myId = res.id;
      this._hostId = res.host || null;
      if (res.iceServers) this.rtcConfig = { iceServers: res.iceServers };
      this._self = { id: this.myId, name, muted: false, hand: false, cam: false, sharing: false };
      this.joined = true;

      const peers: Participant[] = [];
      for (const p of res.peers || []) {
        const part: Participant = { id: p.id, name: p.name || 'Guest', muted: !!p.muted, hand: !!p.hand, cam: !!p.cam, sharing: !!p.sharing };
        this.people.set(part.id, part); peers.push(part);
        this.link(part.id, true); // the newcomer makes the first offer
      }
      if (this.opts.notes !== false && this.realMic) this.startNotes();
      if (this.hasRtc) this.emit('local-track', { kind: 'audio', track: this.audioTrack });
      return { id: this.myId, hostId: this._hostId, isHost: this.isHost, peers, inviteLink: this.inviteLink };
    } catch (e) {
      this.close();
      throw e;
    }
  }

  private async prepareMedia(o: JoinOptions): Promise<void> {
    const MS = this.impl.MediaStream;
    this.localStream = new MS();
    this.screenStream = new MS();
    const md = (globalThis as any).navigator?.mediaDevices;
    if (o.micTrack) { this.audioTrack = o.micTrack; this.realMic = true; return; }
    if (o.audio !== false && md?.getUserMedia) {
      try {
        const audio = typeof o.audio === 'object' ? o.audio : { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
        this.ownMic = await md.getUserMedia({ audio });
        this.audioTrack = this.ownMic!.getAudioTracks()[0];
        this.realMic = true;
        return;
      } catch (e: any) {
        const msgs: Record<string, string> = {
          NotAllowedError: 'Microphone access was blocked. Allow it in your browser settings, then try again.',
          NotFoundError: 'No microphone was found. Plug one in and try again.',
          NotReadableError: 'Your microphone is being used by another app. Close it and try again.',
        };
        throw new SlideError(msgs[e?.name] || 'Could not start your microphone. Pass { audio: false } to join without one.', 'mic-error');
      }
    }
    this.audioTrack = this.placeholder('audio');
    this.muted = true; // joined without a microphone
  }

  /** A silent / empty track that keeps a media slot alive. */
  private placeholder(kind: 'audio' | 'video'): MediaStreamTrack {
    const ns = this.impl.nonstandard;
    let t: MediaStreamTrack | undefined;
    if (ns) t = kind === 'audio' ? new ns.RTCAudioSource().createTrack() : new ns.RTCVideoSource().createTrack();
    else if (isBrowser) {
      if (kind === 'video') {
        const c = document.createElement('canvas'); c.width = c.height = 2;
        t = (c as any).captureStream(1).getVideoTracks()[0];
      } else {
        const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext;
        t = new Ctx().createMediaStreamDestination().stream.getAudioTracks()[0];
      }
    }
    if (t) { this.made.push(t); return t; }
    throw new SlideError('Pass a micTrack (or use @roamhq/wrtc) to join from this environment.', 'no-media');
  }
  placeholderVideo(): MediaStreamTrack { return this.placeholder('video'); }

  private link(id: string, initiator: boolean): void {
    if (!this.hasRtc) return; // chat-only client
    this.peers.get(id)?.close();
    this.peers.set(id, new PeerLink(this, id, initiator));
  }

  // ------------------------------------------------------------ controls

  setMuted(m: boolean): void {
    this.muted = m;
    if (this.audioTrack) this.audioTrack.enabled = !m;
    this.pushState();
  }

  setHandRaised(h: boolean): void { this.hand = h; this.pushState(); }

  sendChat(text: string): void { if (this.socket && this.joined && text && text.trim()) this.socket.emit('chat', text.trim()); }

  /** Host only: mutes everyone else (they can unmute themselves). */
  muteAll(): void { if (this.isHost) this.socket?.emit('host-mute-all'); }

  /** Use your own camera track (or null to stop). In browsers `startCamera()` does this for you. */
  setCameraTrack(track: MediaStreamTrack | null): void { this.applyLocal('camera', track, false); }
  /** Use your own screen track (or null to stop). In browsers `startScreenShare()` does this for you. */
  setScreenTrack(track: MediaStreamTrack | null): void { this.applyLocal('screen', track, false); }

  async startCamera(constraints?: MediaTrackConstraints): Promise<void> {
    const md = (globalThis as any).navigator?.mediaDevices;
    if (!md?.getUserMedia) throw new SlideError('Camera is not available here. Use setCameraTrack() with your own track.', 'no-camera');
    try {
      const s: MediaStream = await md.getUserMedia({ video: constraints || { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 24 } } });
      this.applyLocal('camera', s.getVideoTracks()[0], true);
    } catch (e: any) {
      throw new SlideError(e?.name === 'NotAllowedError' ? 'Camera access was blocked.' : 'Could not start the camera.', 'camera-error');
    }
  }
  stopCamera(): void { this.applyLocal('camera', null, false); }

  async startScreenShare(): Promise<void> {
    const md = (globalThis as any).navigator?.mediaDevices;
    if (!md?.getDisplayMedia) throw new SlideError("Screen sharing isn't supported on this device. Attach a file in chat instead.", 'no-screen');
    for (const p of this.people.values()) if (p.sharing) { this.emit('share-denied', { by: p.name }); return; }
    try {
      const s: MediaStream = await md.getDisplayMedia({ video: { frameRate: { ideal: 15 } }, audio: false });
      const t = s.getVideoTracks()[0];
      (t as any).contentHint = 'detail';
      this.applyLocal('screen', t, true);
    } catch (e: any) {
      if (e?.name !== 'NotAllowedError') throw new SlideError('Could not share the screen.', 'screen-error');
    }
  }
  stopScreenShare(): void { this.applyLocal('screen', null, false); }

  private applyLocal(kind: 'camera' | 'screen', track: MediaStreamTrack | null, owned: boolean): void {
    if (!this.joined || !this.hasRtc) throw new SlideError('Join a room first.', 'not-joined');
    const old = kind === 'camera' ? this.camTrack : this.screenTrack;
    const ownedOld = kind === 'camera' ? this.ownCam : this.ownScreen;
    if (old && old !== track) { old.onended = null; if (ownedOld) old.stop(); }
    if (kind === 'camera') { this.camTrack = track; this.ownCam = owned; } else { this.screenTrack = track; this.ownScreen = owned; }
    if (track) track.onended = () => this.applyLocal(kind, null, false);
    for (const p of this.peers.values()) kind === 'camera' ? p.setCamera(track) : p.setScreen(track);
    this.emit('local-track', { kind, track });
    this.pushState();
  }

  /**
   * Host only: ends the meeting for everyone. Resolves for the host once the AI notes were written and emailed
   * (can take a while). Guests receive `meeting-ending` and `meeting-ended`.
   */
  endMeeting(): Promise<MeetingEnd> {
    if (!this.joined || !this.isHost || !this.socket) return Promise.reject(new SlideError('Only the host can end the meeting.', 'not-host'));
    return new Promise<MeetingEnd>((resolve, reject) => {
      const timer = setTimeout(() => resolve(this.makeEnd({ ok: false, reason: 'timeout' })), 60000);
      this.endWaiters.push((e) => { clearTimeout(timer); resolve(e); });
      for (const p of this.peers.values()) p.sendText('{"t":"meeting-end"}'); // reaches guests even if the server is slow
      this.socket!.emit('end-meeting', (r: any) => {
        if (r && (r.reason === 'not-host' || r.reason === 'not-in-room')) { clearTimeout(timer); reject(new SlideError(r.reason, r.reason)); }
      });
    });
  }

  /** Leaves for yourself only. If you are the host, hosting passes to someone else. */
  leave(): void {
    try { if (this.socket && this.joined) this.socket.emit('leave-room'); } catch { /* ignore */ }
    this.close();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.recorder?.stop();
    for (const p of this.peers.values()) p.close();
    this.peers.clear();
    for (const el of this.audioEls.values()) { el.srcObject = null; el.remove(); }
    this.audioEls.clear();
    if (this.ownCam) this.camTrack?.stop();
    if (this.ownScreen) this.screenTrack?.stop();
    this.ownMic?.getTracks().forEach((t) => t.stop());
    for (const t of this.made) { try { t.stop(); } catch { /* ignore */ } }
    this.made = [];
    this.camTrack = this.screenTrack = null;
    this.socket?.disconnect();
  }

  // ------------------------------------------------------------ files and AI notes

  /** Sends a file (max 25 MB) peer-to-peer to everyone connected. Resolves with how many people it went to. */
  async sendFile(file: FileInput, name?: string, type?: string, onProgress?: (percent: number) => void): Promise<number> {
    if (!this.joined) throw new SlideError('Join a room first.', 'not-joined');
    if (!this.hasRtc) throw new SlideError('File sharing needs WebRTC (pass webrtc: @roamhq/wrtc in Node).', 'no-webrtc');
    let data: Uint8Array;
    const anyFile = file as any;
    if (typeof Blob !== 'undefined' && file instanceof Blob) { data = new Uint8Array(await file.arrayBuffer()); name = name || anyFile.name; type = type || file.type; }
    else if (file instanceof ArrayBuffer) data = new Uint8Array(file);
    else data = file as Uint8Array;
    const fn = (name || 'file').replace(/[\\/]/g, '_').slice(0, 120);
    const mime = type || 'application/octet-stream';
    if (data.length === 0 || data.length > MAX_FILE) throw new SlideError('Files must be between 1 byte and 25 MB.', 'file-size');
    this.shareWithNotes(fn, mime, data);
    const open = [...this.peers.values()].filter((p) => p.isOpen);
    if (!open.length) return 0;
    const meta = JSON.stringify({ t: 'meta', name: fn, size: data.length, type: mime });
    open.forEach((p) => p.sendText(meta));
    const chunks = PeerLink.chunks(data);
    let sent = 0;
    for (const c of chunks) {
      for (const p of open) await p.sendBytes(c);
      sent += c.length;
      onProgress?.(Math.min(100, Math.floor((sent / data.length) * 100)));
    }
    open.forEach((p) => p.sendText('{"t":"end"}'));
    return open.length;
  }

  private shareWithNotes(name: string, type: string, data: Uint8Array): void { // text-like files also feed the AI notes
    if (!this.socket || data.length > 4 * 1024 * 1024 || !/\.(txt|csv|pdf|docx|pptx)$/i.test(name)) return;
    this.socket.emit('file-for-summary', { name, type, data: toBase64(data) });
  }

  /** Send an audio clip for the AI notes (Node bots; browsers do this automatically). WAV or WebM, roughly 10 seconds each. */
  sendAudioClip(data: Uint8Array, mime = 'audio/wav'): void {
    if (!this.socket || !this.joined || this.ended) return;
    this.socket.emit('audio-chunk', { audio: toBase64(data), mime, ts: Date.now() });
  }

  private startNotes(): void {
    const MR = (globalThis as any).MediaRecorder;
    if (!isBrowser || !MR) return;
    const mime = ['audio/webm;codecs=opus', 'audio/webm'].find((m) => MR.isTypeSupported(m));
    if (!mime) return;
    const stream = new this.impl.MediaStream([this.audioTrack]);
    let rec: any = null, timer: ReturnType<typeof setTimeout>;
    // Each 10 second clip is its own complete recording; later pieces of a long recording can't be transcribed alone
    const cycle = () => {
      let r: any;
      try { r = rec = new MR(stream, { mimeType: mime }); } catch { rec = null; return; }
      r.ondataavailable = async (e: BlobEvent) => {
        if (this.muted || !e.data || e.data.size < 4000) return;
        this.sendAudioClip(new Uint8Array(await e.data.arrayBuffer()), 'audio/webm');
      };
      r.onstop = () => { if (rec === r) cycle(); };
      r.start();
      timer = setTimeout(() => r.state === 'recording' && r.stop(), 10000);
    };
    cycle();
    this.recorder = { stop: () => { clearTimeout(timer); const r = rec; rec = null; try { r && r.state !== 'inactive' && r.stop(); } catch { /* ignore */ } } };
  }

  // ------------------------------------------------------------ server events

  private bind(s: Socket): void {
    s.on('user-joined', (p: { id: string; name: string }) => {
      const part: Participant = { id: p.id, name: p.name || 'Guest', muted: false, hand: false, cam: false, sharing: false };
      this.people.set(part.id, part);
      this.link(part.id, false);
      this.emit('participant-joined', part);
    });
    s.on('user-left', (p: { id: string }) => {
      this.peers.get(p.id)?.close(); this.peers.delete(p.id);
      for (const k of ['audio', 'camera', 'screen']) this.streams.delete(`${p.id}|${k}`);
      const el = this.audioEls.get(p.id); if (el) { el.srcObject = null; el.remove(); this.audioEls.delete(p.id); }
      const part = this.people.get(p.id);
      this.people.delete(p.id);
      if (part) this.emit('participant-left', part);
    });
    s.on('peer-state', (st: any) => {
      const p = this.people.get(st.id);
      if (!p) return;
      p.muted = !!st.muted; p.hand = !!st.hand; p.cam = !!st.cam; p.sharing = !!st.sharing;
      this.emit('participant-state', p);
    });
    s.on('host-changed', (h: { id: string }) => { this._hostId = h.id; this.emit('host-changed', { hostId: h.id }); });
    s.on('offer', (d: any) => { if (d?.offer) this.peers.get(d.sender)?.handleOffer(d.offer); });
    s.on('answer', (d: any) => { if (d?.answer) this.peers.get(d.sender)?.handleAnswer(d.answer); });
    s.on('ice-candidate', (d: any) => { if (d?.candidate) this.peers.get(d.sender)?.handleCandidate(d.candidate); });
    s.on('chat', (m: any) => this.emit('chat', { id: m.id, name: m.name, text: m.text, ts: m.ts, mine: m.id === this.myId }));
    s.on('force-mute', (d: any) => { if (!this.muted) { this.setMuted(true); this.emit('force-mute', { by: d?.by || 'The host' }); } });
    s.on('share-denied', (d: any) => { if (this.screenTrack) this.stopScreenShare(); this.emit('share-denied', { by: d?.by || 'Someone' }); });
    s.on('meeting-ending', () => this.emit('meeting-ending', undefined));
    s.on('meeting-ended', (d: any) => this.finishEnding(this.makeEnd(d || {})));
    s.on('disconnect', (reason: string) => { if (this.joined && !this.closed && !this.ended) { this.emit('disconnected', { reason }); } });
  }

  private makeEnd(d: { ok?: boolean; notesSent?: boolean; to?: string; reason?: string; guest?: boolean }): MeetingEnd {
    const e = { ok: !!d.ok, notesSent: !!d.notesSent, to: d.to || '', reason: d.reason || '', guest: !!d.guest };
    const message = e.guest ? 'The host ended this meeting.' : e.notesSent ? `Notes emailed to ${e.to}` : END_REASONS[e.reason] || 'Meeting ended';
    return { ...e, message };
  }

  private finishEnding(end: MeetingEnd): void {
    if (this.ended) return;
    this.ended = true;
    this.recorder?.stop();
    this.endWaiters.splice(0).forEach((w) => w(end));
    this.emit('meeting-ended', end);
    setTimeout(() => this.close(), 1500);
  }

  // ------------------------------------------------------------ PeerHost callbacks

  signal(event: 'offer' | 'answer' | 'ice-candidate', target: string, payload: Record<string, unknown>): void {
    if (this.socket && !this.closed) this.socket.emit(event, { target, ...payload });
  }

  onRemoteTrack(peerId: string, kind: TrackKind, track: MediaStreamTrack, stream: MediaStream): void {
    const p = this.people.get(peerId);
    if (!p) return;
    this.streams.set(`${peerId}|${kind}`, stream);
    if (kind === 'audio' && isBrowser && this.opts.autoPlayAudio !== false) {
      let el = this.audioEls.get(peerId);
      if (!el) { el = document.createElement('audio'); el.autoplay = true; (el as any).playsInline = true; document.body.appendChild(el); this.audioEls.set(peerId, el); }
      el.srcObject = stream;
      el.play().catch(() => {}); // may need a user gesture; the browser retries on interaction
    }
    this.emit('track', { participant: p, kind, track, stream });
  }

  onConnectionState(peerId: string, state: ConnectionState): void {
    const p = this.people.get(peerId);
    if (p) this.emit('peer-state', { participant: p, state });
  }

  onFileProgress(peerId: string, name: string, percent: number): void {
    const p = this.people.get(peerId);
    if (p) this.emit('file-progress', { from: p, name, percent });
  }

  onFile(peerId: string, f: { name: string; type: string; size: number; data: Uint8Array }): void {
    const p = this.people.get(peerId);
    if (!p) return;
    this.emit('file', { from: p, name: f.name, size: f.size, type: f.type, data: f.data, toBlob: () => new Blob([f.data as BlobPart], { type: f.type }) });
  }

  onPeerMeetingEnd(peerId: string): void { // only the host's word counts
    if (peerId === this._hostId) this.finishEnding(this.makeEnd({ ok: true, guest: true }));
  }

  onProblem(err: Error): void { this.emit('error', err); }

  private pushState(): void {
    if (this._self) { this._self.muted = this.muted; this._self.hand = this.hand; this._self.cam = !!this.camTrack; this._self.sharing = !!this.screenTrack; }
    if (!this.socket || !this.joined || this.closed) return;
    this.socket.emit('state', { muted: this.muted, hand: this.hand, cam: !!this.camTrack, sharing: !!this.screenTrack });
  }
}
