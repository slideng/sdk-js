import type { ConnectionState, TrackKind, WebRtcImpl } from './types';
import { CHUNK, MAX_FILE, asBytes, concat, sleep } from './util';

/** What a PeerLink needs from the client that owns it. */
export interface PeerHost {
  impl: WebRtcImpl;
  rtcConfig: RTCConfiguration;
  myId: string;
  audioTrack: MediaStreamTrack;
  camTrack: MediaStreamTrack | null;
  screenTrack: MediaStreamTrack | null;
  localStream: MediaStream;
  screenStream: MediaStream;
  placeholderVideo(): MediaStreamTrack;
  signal(event: 'offer' | 'answer' | 'ice-candidate', target: string, payload: Record<string, unknown>): void;
  onRemoteTrack(peerId: string, kind: TrackKind, track: MediaStreamTrack, stream: MediaStream): void;
  onConnectionState(peerId: string, state: ConnectionState): void;
  onFileProgress(peerId: string, name: string, percent: number): void;
  onFile(peerId: string, file: { name: string; type: string; size: number; data: Uint8Array }): void;
  onPeerMeetingEnd(peerId: string): void;
  onProblem(err: Error): void;
}

const toInit = (d: RTCSessionDescription | RTCSessionDescriptionInit | null) => (d ? { type: d.type, sdp: d.sdp } : null);

/**
 * One RTCPeerConnection to one participant, laid out exactly like the Slide web app:
 * audio, camera and screen slots (swapped with replaceTrack, never renegotiated) plus a pre-negotiated
 * data channel "files" (id 1). Uses "perfect negotiation": the newcomer offers first, collisions are resolved by a polite/impolite rule.
 */
export class PeerLink {
  readonly pc: RTCPeerConnection;
  readonly dc: RTCDataChannel;
  private audioSender: RTCRtpSender;
  readonly camSender: RTCRtpSender;
  readonly screenSender: RTCRtpSender;
  private readonly polite: boolean;
  private making = false;
  private ignore = false;
  private negotiated: boolean;
  private remoteSet = false;
  private needAgain = false;
  private closed = false;
  private pending: RTCIceCandidateInit[] = [];
  private chain: Promise<void> = Promise.resolve();
  private retry: ReturnType<typeof setTimeout> | undefined;
  private rx: { name: string; type: string; size: number; parts: Uint8Array[]; got: number; last: number } | null = null;
  private state: ConnectionState = 'new';

  constructor(private host: PeerHost, readonly id: string, initiator: boolean) {
    const { impl } = host;
    this.polite = host.myId > id;
    this.negotiated = initiator;
    const pc = (this.pc = new impl.RTCPeerConnection(host.rtcConfig));

    this.dc = pc.createDataChannel('files', { negotiated: true, id: 1, ordered: true });
    this.dc.binaryType = 'arraybuffer';
    this.dc.onmessage = (e) => this.onChannelMessage(e.data);

    // Fixed slots: microphone, camera, screen. The web page relies on this order.
    this.audioSender = pc.addTrack(host.audioTrack, host.localStream);
    this.camSender = pc.addTrack(host.placeholderVideo(), host.localStream);
    this.screenSender = pc.addTrack(host.placeholderVideo(), host.screenStream);
    // Create both slots first, then empty them (otherwise a browser could reuse the first slot for the second)
    this.camSender.replaceTrack(null).catch(() => {});
    this.screenSender.replaceTrack(null).catch(() => {});
    if (host.camTrack) this.camSender.replaceTrack(host.camTrack).catch(() => {});
    if (host.screenTrack) this.screenSender.replaceTrack(host.screenTrack).catch(() => {});

    pc.onicecandidate = (e) => {
      const c = e.candidate;
      if (!c || !c.candidate) return;
      host.signal('ice-candidate', id, { candidate: { candidate: c.candidate, sdpMid: c.sdpMid, sdpMLineIndex: c.sdpMLineIndex, usernameFragment: (c as any).usernameFragment } });
    };

    pc.ontrack = (e) => {
      if (e.track.kind === 'audio') {
        host.onRemoteTrack(id, 'audio', e.track, e.streams[0] || new impl.MediaStream([e.track]));
      } else {
        // first video slot = camera, second = screen (same order on both sides)
        const videos = pc.getTransceivers().filter((t) => t.receiver.track && t.receiver.track.kind === 'video');
        const slot = videos.findIndex((t) => t.receiver.track.id === e.track.id);
        host.onRemoteTrack(id, slot === 1 ? 'screen' : 'camera', e.track, e.streams[0] || new impl.MediaStream([e.track]));
      }
    };

    const stateChanged = () => this.onState();
    pc.onconnectionstatechange = stateChanged;
    pc.oniceconnectionstatechange = stateChanged;

    pc.onnegotiationneeded = () => {
      if (!this.negotiated) return; // the newcomer makes the first offer; the other side only answers
      this.queue(() => this.negotiate());
    };
  }

  // ---- negotiation

  private queue(fn: () => Promise<void>): void {
    this.chain = this.chain.then(() => (this.closed ? undefined : fn())).catch((e) => { if (!this.closed) this.host.onProblem(e instanceof Error ? e : new Error(String(e))); });
  }

  private async negotiate(): Promise<void> {
    const pc = this.pc;
    if (pc.signalingState !== 'stable') { this.needAgain = true; return; }
    this.needAgain = false;
    this.making = true;
    try {
      const offer = await pc.createOffer();
      if (pc.signalingState !== 'stable') return;
      await pc.setLocalDescription(offer);
      this.host.signal('offer', this.id, { offer: toInit(pc.localDescription) });
    } finally { this.making = false; }
  }

  handleOffer(offer: RTCSessionDescriptionInit): void {
    this.queue(async () => {
      const pc = this.pc;
      this.ignore = !this.polite && (this.making || pc.signalingState !== 'stable');
      if (this.ignore) return;
      if (pc.signalingState === 'have-local-offer') { try { await pc.setLocalDescription({ type: 'rollback' }); } catch { /* implicit rollback below */ } }
      await pc.setRemoteDescription(offer);
      this.remoteSet = true;
      await this.flush();
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      this.negotiated = true; // from now on this side may also start renegotiations
      this.host.signal('answer', this.id, { answer: toInit(pc.localDescription) });
      if (this.needAgain) await this.negotiate();
    });
  }

  handleAnswer(answer: RTCSessionDescriptionInit): void {
    this.queue(async () => {
      if (this.pc.signalingState !== 'have-local-offer') return;
      await this.pc.setRemoteDescription(answer);
      this.remoteSet = true;
      await this.flush();
      if (this.needAgain) await this.negotiate();
    });
  }

  handleCandidate(c: RTCIceCandidateInit): void {
    this.queue(async () => {
      if (!c || !c.candidate) return;
      if (!this.remoteSet) { this.pending.push(c); return; }
      try { await this.pc.addIceCandidate(c); } catch (e) { if (!this.ignore) throw e; }
    });
  }

  private async flush(): Promise<void> {
    while (this.pending.length) { try { await this.pc.addIceCandidate(this.pending.shift()!); } catch { /* stale candidate */ } }
  }

  private onState(): void {
    const pc = this.pc;
    let s: ConnectionState;
    if (typeof pc.connectionState === 'string') s = pc.connectionState as ConnectionState;
    else {
      const m: Record<string, ConnectionState> = { new: 'new', checking: 'connecting', connected: 'connected', completed: 'connected', disconnected: 'disconnected', failed: 'failed', closed: 'closed' };
      s = m[pc.iceConnectionState] || 'new';
    }
    if (s === this.state) return;
    this.state = s;
    clearTimeout(this.retry);
    this.host.onConnectionState(this.id, s);
    // Either side may restart ICE; perfect negotiation resolves any collision
    if (s === 'disconnected') this.retry = setTimeout(() => { if (this.state === 'disconnected' && !this.closed) pc.restartIce(); }, 4000);
    if (s === 'failed' && !this.closed) pc.restartIce();
  }

  // ---- track control (called by the client when your camera / screen / mic change)

  setCamera(track: MediaStreamTrack | null): void { this.camSender.replaceTrack(track).catch(() => {}); }
  setScreen(track: MediaStreamTrack | null): void { this.screenSender.replaceTrack(track).catch(() => {}); }
  setMic(track: MediaStreamTrack): void { this.audioSender.replaceTrack(track).catch(() => {}); }

  // ---- data channel: files and "meeting-end"

  get isOpen(): boolean { return !this.closed && this.dc.readyState === 'open'; }
  get buffered(): number { return this.dc.bufferedAmount; }
  sendText(s: string): void { if (this.isOpen) this.dc.send(s); }

  async sendBytes(data: Uint8Array): Promise<void> {
    while (this.isOpen && this.dc.bufferedAmount > 1 << 20) await sleep(5); // back-pressure
    if (this.isOpen) this.dc.send(data as unknown as ArrayBuffer);
  }

  private onChannelMessage(data: unknown): void {
    if (typeof data === 'string') {
      let m: any;
      try { m = JSON.parse(data); } catch { return; }
      if (m.t === 'meta' && m.size > 0 && m.size <= MAX_FILE) {
        const name = String(m.name || 'file').replace(/[\\/\u0000-\u001f]/g, '_').slice(0, 120);
        this.rx = { name, type: String(m.type || ''), size: +m.size, parts: [], got: 0, last: -1 };
      } else if (m.t === 'meeting-end') {
        this.host.onPeerMeetingEnd(this.id);
      } else if (m.t === 'end' && this.rx) {
        const r = this.rx; this.rx = null;
        this.host.onFileProgress(this.id, r.name, 100);
        this.host.onFile(this.id, { name: r.name, type: r.type, size: r.got, data: concat(r.parts, r.got) });
      }
      return;
    }
    const b = asBytes(data), r = this.rx;
    if (!b || !r || r.got + b.length > r.size) return;
    r.parts.push(b); r.got += b.length;
    const pct = Math.floor((r.got / r.size) * 100);
    if (pct !== r.last && pct < 100) { r.last = pct; this.host.onFileProgress(this.id, r.name, pct); }
  }

  static chunks(data: Uint8Array): Uint8Array[] {
    const out: Uint8Array[] = [];
    for (let off = 0; off < data.length; off += CHUNK) out.push(data.subarray(off, Math.min(data.length, off + CHUNK)));
    return out;
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.retry);
    try { this.dc.close(); } catch { /* already closed */ }
    try { this.pc.close(); } catch { /* already closed */ }
  }
}
