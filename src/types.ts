/// <reference lib="dom" />

export type TrackKind = 'audio' | 'camera' | 'screen';
export type ConnectionState = 'new' | 'connecting' | 'connected' | 'disconnected' | 'failed' | 'closed';

/** Someone in the room. The SDK updates these objects in place: treat them as read-only. */
export interface Participant {
  readonly id: string;
  readonly name: string;
  muted: boolean;
  hand: boolean;
  /** Their camera is on. */
  cam: boolean;
  /** They are sharing their screen. */
  sharing: boolean;
}

export interface ChatMessage { id: string; name: string; text: string; ts: number; mine: boolean }

export interface ReceivedFile {
  from: Participant;
  name: string;
  size: number;
  type: string;
  data: Uint8Array;
  /** Browser only: the data as a Blob. */
  toBlob(): Blob;
}

export interface MeetingEnd {
  ok: boolean;
  notesSent: boolean;
  /** Address the AI notes were emailed to, if any. */
  to: string;
  reason: string;
  /** True when you were a guest and the host ended the meeting. */
  guest: boolean;
  /** Human readable one-liner. */
  message: string;
}

/** The WebRTC implementation to use. In browsers this is picked up from globals; in Node pass `@roamhq/wrtc`. */
export interface WebRtcImpl {
  RTCPeerConnection: typeof RTCPeerConnection;
  MediaStream: typeof MediaStream;
  /** Present on @roamhq/wrtc. Lets headless clients make silent placeholder tracks and send/receive raw audio. */
  nonstandard?: any;
}

export interface SlideOptions {
  /** Slide server. Default `https://slide.com.ng`. */
  server?: string;
  /** Node.js: `import wrtc from '@roamhq/wrtc'` and pass it here. Omit for a chat-only (signaling-only) client. */
  webrtc?: Partial<WebRtcImpl>;
  /** Browser: play remote audio automatically with hidden <audio> elements. Default true. */
  autoPlayAudio?: boolean;
  /**
   * AI meeting notes: send microphone audio clips to the server for transcription (browser, when a real microphone is used).
   * Everyone in the room is affected, so tell your users. Default true, like the Slide web app.
   */
  notes?: boolean;
}

export interface JoinOptions {
  /** 3 to 40 characters from a-z, 0-9 and "-". */
  room: string;
  name: string;
  /** Optional. The room creator's address receives the AI notes when the meeting ends. */
  email?: string;
  /** Browser: `false` to join without asking for the microphone, or constraints for getUserMedia. Default true. */
  audio?: boolean | MediaTrackConstraints;
  /** Use your own microphone track instead of calling getUserMedia (also how Node bots send audio). */
  micTrack?: MediaStreamTrack;
}

export interface JoinResult {
  id: string;
  hostId: string | null;
  isHost: boolean;
  /** People already in the room. */
  peers: Participant[];
  inviteLink: string;
}

export interface SlideEvents {
  'participant-joined': Participant;
  'participant-left': Participant;
  /** Mute / hand / camera / screen-share state changed. */
  'participant-state': Participant;
  'host-changed': { hostId: string };
  chat: ChatMessage;
  /** A remote microphone, camera or screen arrived. Attach `stream` to a <video> element. */
  track: { participant: Participant; kind: TrackKind; track: MediaStreamTrack; stream: MediaStream };
  /** Your own camera/screen/mic changed (use it for a local preview). `track` is null when stopped. */
  'local-track': { kind: TrackKind; track: MediaStreamTrack | null };
  'peer-state': { participant: Participant; state: ConnectionState };
  'file-progress': { from: Participant; name: string; percent: number };
  file: ReceivedFile;
  /** The host muted everyone. You are muted already; unmute when ready. */
  'force-mute': { by: string };
  'share-denied': { by: string };
  'meeting-ending': undefined;
  'meeting-ended': MeetingEnd;
  disconnected: { reason: string };
  error: Error;
}

export class SlideError extends Error {
  constructor(message: string, public code = 'slide-error') { super(message); this.name = 'SlideError'; }
}
