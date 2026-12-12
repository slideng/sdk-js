# Slide SDK for JavaScript

JavaScript and TypeScript SDK for **[Slide](https://slide.com.ng)** audio and video meetings. One package works in **browsers** and **Node.js**. People using the Slide web app, Android, Swing and your own code can all be in the same room.

[![npm](https://img.shields.io/npm/v/@slideng/sdk/next?label=npm)](https://www.npmjs.com/package/@slideng/sdk)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue.svg)](LICENSE)
[![Live demo](https://img.shields.io/badge/demo-try%20it%20now-0E6B6B)](https://slide.com.ng/js-demo.html)

> **Status:** release candidate `1.0.0-rc.1`. The API may change before `1.0.0`. Please [open an issue](https://github.com/slideng/slide-sdk-js/issues) if something breaks.
> **Try it live:** [slide.com.ng/js-demo.html](https://slide.com.ng/js-demo.html) — a single-page browser demo of this SDK. Join from a button click (browsers block autoplay until then), open the same link in a second tab or on your phone, and you have a call.

## Contents

- [Features](#features)
- [Install](#install)
- [Quick start](#quick-start)
- [Concepts](#concepts)
- [API reference](#api-reference)
- [Node.js helpers](#nodejs-helpers-slidengsdknode)
- [Recipes](#recipes)
- [Privacy and AI notes](#privacy-and-ai-notes)
- [Server requirements](#server-requirements)
- [Troubleshooting](#troubleshooting)
- [Development and testing](#development-and-testing)
- [Publishing (maintainers)](#publishing-maintainers)
- [License](#license)

## Features

- Audio calls, camera video and screen sharing in the browser
- Headless participants for Node.js: chat bots, recorders, voice agents
- Room chat, raise hand, mute, and peer-to-peer file transfer (up to 25 MB)
- Host controls: mute everyone, end the meeting for all
- AI meeting notes: the room creator is emailed a summary, decisions, action items and recommendations
- Fully typed, ESM and CommonJS builds, one runtime dependency (`socket.io-client`)

## Install

```bash
npm install @slideng/sdk@next
```

In **Node.js**, if you want audio, video or file transfer, also install a WebRTC implementation:

```bash
npm install @roamhq/wrtc
```

Requirements: Node.js 18 or later (building this repository needs Node 22). Browsers: any current browser with WebRTC.

The package has two entry points:

| Import | Contents |
|---|---|
| `@slideng/sdk` | `SlideClient`, `SlideError`, `newRoomCode`, all types |
| `@slideng/sdk/node` | Node-only audio helpers: `createNodeAudio`, `listenAudio`, `pcmToWav` |

Both ESM (`import`) and CommonJS (`require`) are supported.

## Quick start

### Browser

```ts
import { SlideClient } from '@slideng/sdk';

const slide = new SlideClient();                  // talks to https://slide.com.ng

slide.on('chat', (m) => console.log(`${m.name}: ${m.text}`));
slide.on('participant-joined', (p) => console.log(`${p.name} joined`));
slide.on('track', ({ participant, kind, stream }) => {
  if (kind === 'camera') videoFor(participant.id).srcObject = stream;
});                                               // remote audio plays automatically

const { inviteLink } = await slide.join({ room: 'weekly-sync', name: 'Ada' });
await slide.startCamera();
slide.sendChat('Hello everyone');
```

Your own camera preview arrives through the `local-track` event. A complete working page is in [`examples/browser.html`](examples/browser.html).

### Node.js

```ts
import wrtc from '@roamhq/wrtc';
import { SlideClient } from '@slideng/sdk';

const slide = new SlideClient({ webrtc: wrtc });

slide.on('chat', (m) => { if (!m.mine && m.text === '!ping') slide.sendChat('pong'); });
slide.on('file', (f) => fs.writeFileSync(f.name, f.data));

await slide.join({ room: 'weekly-sync', name: 'Slide Bot' });
```

See [`examples/node-bot.mjs`](examples/node-bot.mjs). With CommonJS: `const { SlideClient } = require('@slideng/sdk');`.

### Chat-only (no WebRTC)

In Node, if you omit `webrtc`, the client runs in **signaling-only mode**. It can join, chat, change state, use host controls and send audio clips for the AI notes. There is no audio, video or file sharing. Other participants will see this client as still "connecting", so use `@roamhq/wrtc` for bots that should look present.

## Live demo

**[Open the demo →](https://slide.com.ng/js-demo.html)**

The demo page is a complete, self-contained example built with this SDK. It loads the
published `@slideng/sdk@next` build from a CDN via an import map, so it always tracks
the current release candidate with no build step.

What it shows:

- Joining from a button click (satisfies browser autoplay rules)
- Local camera preview via `local-track`
- Remote audio (automatic) and remote camera/screen tiles via `track`
- Chat, raise hand, mute, camera toggle, screen share
- File send with progress and download
- Host controls (mute all, end meeting) shown only to the host
- AI notes on/off toggle and a custom `server` field under **Advanced**

To try a real call:

1. Open the demo on two devices (or two browser profiles — a single browser often
   shares the microphone/camera between tabs).
2. Use the same room code on both.
3. If the two devices are on different networks, the Slide server must have
   `TURN_SECRET` / `TURN_URLS` configured, otherwise the call may not connect
   (see [Server requirements](#server-requirements)).

Your own camera preview arrives through the `local-track` event. A complete working page is in [`examples/browser.html`](examples/browser.html) — the same file is hosted live at [slide.com.ng/js-demo.html](https://slide.com.ng/js-demo.html).

## Concepts

- **Room:** a meeting identified by a code of 3 to 40 characters from `a-z`, `0-9` and `-`, for example `weekly-sync`. Anyone who knows the code can join. A room holds up to 8 people by default (a server setting).
- **Invite link:** `https://slide.com.ng/meet/<room-code>`. It opens the Slide web app. `client.inviteLink` gives you the link for the current room.
- **Participant:** someone else in the room. The SDK keeps `muted`, `hand`, `cam` and `sharing` up to date in place.
- **Slots:** every participant has three media slots: microphone, camera and screen. They are swapped with `replaceTrack`, so turning the camera on or off never renegotiates the call.
- **Host:** the person who created the room. Only the host can use `muteAll()` and `endMeeting()`. If the host leaves, hosting passes to someone else (`host-changed`).
- **Single use:** a `SlideClient` represents one seat in one meeting. After `leave()`, `close()` or the end of a meeting, create a new one.
- **Transport:** signaling goes through the Slide server (Socket.IO). Audio, video and files go directly between participants over WebRTC.

## API reference

### `new SlideClient(options?)`

| Option | Type | Default | Description |
|---|---|---|---|
| `server` | `string` | `https://slide.com.ng` | Slide server address |
| `webrtc` | `{ RTCPeerConnection, MediaStream, nonstandard? }` | browser globals | Pass `@roamhq/wrtc` in Node |
| `autoPlayAudio` | `boolean` | `true` | Browser: play remote audio with hidden `<audio>` elements |
| `notes` | `boolean` | `true` | Browser: send microphone clips for AI notes ([details](#privacy-and-ai-notes)) |

### `client.join(options): Promise<JoinResult>`

| Option | Type | Description |
|---|---|---|
| `room` | `string` | Room code (required) |
| `name` | `string` | Display name, up to 24 characters (required) |
| `email` | `string` | Optional. The room creator's address receives the AI notes |
| `audio` | `boolean \| MediaTrackConstraints` | Browser: `false` joins without a microphone (you start muted). Default `true` |
| `micTrack` | `MediaStreamTrack` | Use your own microphone track instead of `getUserMedia` (also how Node bots send audio) |

Resolves with:

```ts
{ id: string; hostId: string | null; isHost: boolean; peers: Participant[]; inviteLink: string }
```

`peers` are the people already in the room. The browser asks for microphone permission during `join`. Rejects with a [`SlideError`](#errors).

### Controls

| Method | Description |
|---|---|
| `setMuted(muted: boolean)` | Mute or unmute your microphone |
| `setHandRaised(raised: boolean)` | Raise or lower your hand |
| `sendChat(text: string)` | Send a chat message to the room (up to 500 characters) |
| `startCamera(constraints?)` | Browser: turn on the camera. Rejects with `camera-error` if blocked |
| `stopCamera()` | Turn the camera off |
| `startScreenShare()` | Browser: share a screen or window. Only one person can share at a time |
| `stopScreenShare()` | Stop sharing |
| `setCameraTrack(track \| null)` | Use your own track as the camera (Node, canvas, virtual cameras) |
| `setScreenTrack(track \| null)` | Use your own track as the screen |
| `sendFile(file, name?, type?, onProgress?)` | Send a file to everyone connected. Returns the number of recipients |
| `sendAudioClip(bytes, mime = 'audio/wav')` | Send a roughly 10 second clip for the AI notes (Node bots) |
| `muteAll()` | Host only. Mutes everyone else |
| `endMeeting(): Promise<MeetingEnd>` | Host only. Ends the meeting for everyone. Resolves once the notes are written and emailed (can take a while) |
| `leave()` | Leave only yourself. Hosting passes on |
| `close()` | Release everything. `leave()` calls this |
| `getStream(participantId, kind)` | Latest remote `MediaStream` for `'audio'`, `'camera'` or `'screen'`, if one arrived |

`sendFile` accepts a `Blob`/`File` (browser), `ArrayBuffer` or `Uint8Array`/`Buffer`. Files must be between 1 byte and 25 MB. File names are sanitised.

### Properties

| Property | Type | Description |
|---|---|---|
| `id` | `string` | Your participant id |
| `room` | `string` | Current room code |
| `hostId` | `string \| null` | Who the host is |
| `isHost` | `boolean` | Whether you are the host |
| `self` | `Participant \| null` | Your own state |
| `participants` | `Participant[]` | Everyone else in the room |
| `isMuted`, `isHandRaised`, `isCameraOn`, `isSharingScreen` | `boolean` | Your own state |
| `inviteLink` | `string` | Link for the current room |

### Static helpers

| Helper | Description |
|---|---|
| `SlideClient.newRoomCode()` | A fresh code like `5bg-2bga-vsc` |
| `SlideClient.isValidRoomCode(code)` | Check the 3 to 40 character `a-z0-9-` rule |
| `SlideClient.inviteLink(room, server?)` | Build an invite link |

### Events

Subscribe with `client.on(event, handler)`. It returns a function that unsubscribes. `client.once(...)` and `client.off(...)` also exist.

| Event | Payload | When |
|---|---|---|
| `participant-joined` | `Participant` | Someone joined |
| `participant-left` | `Participant` | Someone left |
| `participant-state` | `Participant` | Their mute, hand, camera or screen-share state changed |
| `host-changed` | `{ hostId }` | Hosting passed to someone |
| `chat` | `{ id, name, text, ts, mine }` | A chat message, including your own (`mine: true`) |
| `track` | `{ participant, kind, track, stream }` | A remote microphone (`'audio'`), `'camera'` or `'screen'` arrived |
| `local-track` | `{ kind, track \| null }` | Your own microphone, camera or screen changed. Use for local previews |
| `peer-state` | `{ participant, state }` | Connection state to one person: `new`, `connecting`, `connected`, `disconnected`, `failed`, `closed` |
| `file-progress` | `{ from, name, percent }` | Progress of an incoming file |
| `file` | `{ from, name, size, type, data, toBlob() }` | A file arrived. `data` is a `Uint8Array` |
| `force-mute` | `{ by }` | The host muted everyone. You are muted already; unmute when ready |
| `share-denied` | `{ by }` | Someone else is already sharing |
| `meeting-ending` | `undefined` | The host is ending the meeting |
| `meeting-ended` | `MeetingEnd` | The meeting is over. The client closes itself shortly after |
| `disconnected` | `{ reason }` | The connection to the server was lost |
| `error` | `Error` | A non-fatal problem, or an error thrown by one of your listeners |

A throwing listener never breaks a live call. It is reported through the `error` event instead.

### Types

```ts
interface Participant { readonly id: string; readonly name: string; muted: boolean; hand: boolean; cam: boolean; sharing: boolean }
interface ChatMessage { id: string; name: string; text: string; ts: number; mine: boolean }
interface MeetingEnd { ok: boolean; notesSent: boolean; to: string; reason: string; guest: boolean; message: string }
type TrackKind = 'audio' | 'camera' | 'screen';
type ConnectionState = 'new' | 'connecting' | 'connected' | 'disconnected' | 'failed' | 'closed';
```

Treat `Participant` objects as read-only: the SDK updates them in place. All types are exported from `@slideng/sdk`.

### Errors

`join` and other methods reject with a `SlideError`, which has a friendly `message` and a `code`:

| Code | Meaning |
|---|---|
| `invalid-room` | Room code is not 3 to 40 characters of `a-z0-9-` |
| `invalid-name` | Name is empty |
| `mic-error` | Microphone blocked, missing or busy (browser). Pass `audio: false` to join without one |
| `unreachable` | Could not reach the Slide server |
| `rejected` | The server refused the join. The message says why, for example room full or link expired |
| `timeout` | The server did not answer |
| `reused` | This client was already used. Create a new `SlideClient` |
| `not-joined` | The method needs you to be in a room first |
| `no-camera`, `camera-error` | Camera unavailable or blocked |
| `no-screen`, `screen-error` | Screen sharing unavailable or failed |
| `no-webrtc` | The action needs WebRTC (pass `webrtc: wrtc` in Node) |
| `no-media` | No way to create media in this environment. Pass a `micTrack` |
| `file-size` | File is empty or over 25 MB |
| `not-host` | Only the host can do this |

## Node.js helpers (`@slideng/sdk/node`)

Helpers for headless participants built on `@roamhq/wrtc`.

### `createNodeAudio(wrtc): NodeAudio`

Creates a microphone you feed with audio. Pass `audio.track` as `micTrack` when joining.

| Member | Description |
|---|---|
| `track` | The `MediaStreamTrack` to pass as `micTrack` |
| `pushPcm(samples, sampleRate = 48000)` | Queue mono 16-bit PCM (`Int16Array`). Sent immediately, so call it in real time |
| `playPcm(samples, sampleRate = 48000)` | Like `pushPcm` but paced at real-time speed. Resolves when finished |
| `stop()` | Release the track |

`sampleRate` should divide evenly into 10 ms frames, for example 8000, 16000, 24000 or 48000.

### `listenAudio(wrtc, track, onFrame): () => void`

Receive someone's audio as raw PCM. `onFrame` gets `{ samples: Int16Array, sampleRate, channelCount }` for every 10 ms. Returns a function that stops listening.

### `pcmToWav(samples, sampleRate, channels = 1): Uint8Array`

Wraps PCM in a WAV header, which is what `sendAudioClip` expects.

## Recipes

### Voice bot: speak and listen

```ts
import wrtc from '@roamhq/wrtc';
import { SlideClient } from '@slideng/sdk';
import { createNodeAudio, listenAudio } from '@slideng/sdk/node';

const slide = new SlideClient({ webrtc: wrtc });
const mic = createNodeAudio(wrtc);

slide.on('track', ({ kind, stream }) => {
  if (kind !== 'audio') return;
  listenAudio(wrtc, stream.getAudioTracks()[0], (frame) => {
    // 10 ms of Int16 PCM from this participant: feed it to speech recognition
  });
});

await slide.join({ room: 'support-line', name: 'Voice Bot', micTrack: mic.track });
await mic.playPcm(textToSpeechSamples, 48000);   // Int16Array, mono
```

### Record the room for AI notes from a bot

```ts
import { pcmToWav } from '@slideng/sdk/node';

// every ~10 seconds
slide.sendAudioClip(pcmToWav(samples, 16000), 'audio/wav');
```

### Show everyone's video (browser)

```ts
const tiles = new Map<string, HTMLVideoElement>();

slide.on('track', ({ participant, kind, stream }) => {
  if (kind === 'audio') return;                         // audio already plays
  let v = tiles.get(`${participant.id}|${kind}`);
  if (!v) {
    v = document.createElement('video');
    v.autoplay = true; v.playsInline = true;
    document.body.append(v);
    tiles.set(`${participant.id}|${kind}`, v);
  }
  v.srcObject = stream;
});

slide.on('participant-left', (p) => {
  for (const key of ['camera', 'screen']) tiles.get(`${p.id}|${key}`)?.remove();
});
```

Use `participant-state` (`cam`, `sharing`) to decide when to hide a tile.

### Screen sharing

```ts
await slide.startScreenShare();
slide.on('share-denied', ({ by }) => alert(`${by} is already sharing`));
slide.stopScreenShare();
```

### Send and receive files

```ts
// send (browser)
input.onchange = () => slide.sendFile(input.files[0], undefined, undefined, (p) => bar.value = p);

// receive
slide.on('file-progress', ({ name, percent }) => console.log(name, percent));
slide.on('file', (f) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(f.toBlob());
  a.download = f.name;
  a.click();
});
```

Small `.txt`, `.csv`, `.pdf`, `.docx` and `.pptx` files are also passed to the server for the AI notes.

### Host controls

```ts
if (slide.isHost) {
  slide.muteAll();
  const end = await slide.endMeeting();   // waits for notes to be written and emailed
  console.log(end.message);               // for example "Notes emailed to ada@example.com"
}
```

### React sketch

```tsx
import { useEffect, useRef, useState } from 'react';
import { SlideClient, type ChatMessage } from '@slideng/sdk';

export function useSlide(room: string, name: string) {
  const ref = useRef<SlideClient>();
  const [messages, setMessages] = useState<ChatMessage[]>([]);

  useEffect(() => {
    const slide = (ref.current = new SlideClient());
    const off = slide.on('chat', (m) => setMessages((all) => [...all, m]));
    slide.join({ room, name }).catch(console.error);
    return () => { off(); slide.leave(); };
  }, [room, name]);

  return { slide: ref, messages };
}
```

This is a starting point, not a tested component. Create the client inside the effect (the client is single-use) and call `leave()` in the cleanup.

## Privacy and AI notes

- **AI notes are on by default**, the same as the Slide web app. In the browser, when a real microphone is used, the SDK records short audio clips of each participant's own microphone and sends them to the Slide server for transcription. The room creator receives a summary, decisions, action items and recommendations by email when the meeting ends.
- Because everyone in the room is affected, **tell your users**, or turn it off with `new SlideClient({ notes: false })`.
- Clips are skipped while you are muted.
- Node clients never send audio for the notes unless you call `sendAudioClip` yourself.
- The `email` you pass to `join` is only used if you are the first person in the room (the creator).

## Server requirements

These are settings on the Slide server, not the SDK:

- **CORS:** pages served from `slide.com.ng` work as they are. A page on **another website** needs the server started with `CORS_ORIGIN=https://your-site.com`. Node clients are not affected.
- **TURN:** calls between people on different networks often fail without a TURN server. Set `TURN_SECRET` and `TURN_URLS` on the server.
- **Room size:** `MAX_PER_ROOM` (default 8).
- **Link expiry:** meeting links expire after `LINK_TTL_HOURS` (default 24) once first used.
- **AI notes** need the speech-to-text, summary and email settings configured on the server.

To use your own deployment, pass its address: `new SlideClient({ server: 'https://meet.example.com' })`.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `unreachable` error or `connect_error` from a web page | The server's CORS setting does not allow your site. Set `CORS_ORIGIN` on the Slide server |
| `mic-error` | Allow the microphone in the browser, close other apps using it, or join with `audio: false` |
| People connect on one network but not across networks | Configure a TURN server on the Slide server |
| No remote audio in the browser | Browsers block autoplay until the user has interacted with the page. Join from a button click |
| No video from someone | Handle the `track` event and attach `stream` to a `<video autoplay playsinline>` |
| "This meeting link has expired" | Links expire after `LINK_TTL_HOURS`. Start a new room |
| "This room is full" | The room holds 8 people by default |
| Node script does not exit, or crashes when it ends | `@roamhq/wrtc` keeps native threads alive. Call `process.exit()` when you are done |
| `Cannot find module '@roamhq/wrtc'` | Run `npm install @roamhq/wrtc`, or omit `webrtc` for a chat-only client |
| TypeScript: cannot find `RTCPeerConnection` | The package's types reference the DOM library. Make sure `lib` includes `"DOM"` or that `skipLibCheck` is on |
| `Error: This client was already used` | Create a new `SlideClient` for every meeting |

## Development and testing

```bash
git clone https://github.com/slideng/slide-sdk-js.git
cd slide-sdk-js
npm install
npm test
```

`npm test` builds the package and runs an end-to-end suite with real WebRTC peers (two Node clients connect, exchange chat and state, transfer a file byte-for-byte, exchange audio, and use host controls). The tests run against a small in-process server in `test/mock-server.mjs` that mirrors the events of the Slide server. Before a release, also run a real call against `https://slide.com.ng` from a browser tab.

Other scripts: `npm run typecheck`, `npm run build`.

Project layout:

```
src/client.ts    SlideClient: join, controls, files, notes, events
src/peer.ts      One WebRTC connection: negotiation, tracks, data channel
src/node.ts      Node audio helpers
src/types.ts     Public types and SlideError
test/            End-to-end tests and the mock server
examples/        Browser page and Node bot
```

## Publishing (maintainers)

1. Create the npm organisation `slideng` (the `@slideng/` scope), or rename the package in `package.json`.
2. Turn on two-factor authentication on your npm account and choose **Authorization and publishing**.
3. Sign in with `npm login`.
4. Publish a release candidate, entering the current code from your authenticator app:

   ```bash
   npm publish --access public --tag next --otp=123456
   ```

   Publish a stable release without `--tag next`. `npm run prepublishOnly` runs the type check and the full test suite first.
5. Verify with `npm view @slideng/sdk dist-tags`.

A published version can never be overwritten, so fix mistakes by publishing a new version (for example `1.0.0-rc.2`). Never commit or paste npm tokens. If one leaks, delete it under Access Tokens on npmjs.com right away.

Common publish error: `E403 ... Two-factor authentication ... is required` means the account has no 2FA enabled for publishing. Turn it on and pass `--otp`.

## License

Apache License 2.0. See [LICENSE](LICENSE).
