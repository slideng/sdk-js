# Slide SDK for JavaScript

JavaScript / TypeScript SDK for **[Slide](https://slide.com.ng)** audio and video meetings. One package for **browsers** and **Node.js**. People on the web app, Android, Swing and your own code can all be in the same room.

[![npm](https://img.shields.io/npm/v/@slideng/sdk/next?label=npm)](https://www.npmjs.com/package/@slideng/sdk)
[![License](https://img.shields.io/badge/license-Apache%202.0-blue.svg)](LICENSE)

> **Status:** release candidate `1.0.0-rc.1`. The API may change before `1.0.0`.

## Features

- Audio, camera and screen sharing (browser), headless audio for bots (Node)
- Room chat, raise hand, mute, and peer-to-peer file transfer (up to 25 MB)
- Host controls: mute everyone, end the meeting for all
- AI meeting notes: the room creator is emailed a summary, decisions and action items
- Fully typed, no UI framework needed, tiny (one dependency: `socket.io-client`)

## Install

```bash
npm install @slideng/sdk@next
```

For **Node.js** with audio/video/files, also install a WebRTC implementation:

```bash
npm install @roamhq/wrtc
```

## Quick start: browser

```ts
import { SlideClient } from '@slideng/sdk';

const slide = new SlideClient();                       // https://slide.com.ng

slide.on('chat', (m) => console.log(`${m.name}: ${m.text}`));
slide.on('participant-joined', (p) => console.log(`${p.name} joined`));
slide.on('track', ({ participant, kind, stream }) => {
  if (kind === 'camera') videoElementFor(participant.id).srcObject = stream;
});                                                    // remote audio plays automatically

const { inviteLink } = await slide.join({ room: 'weekly-sync', name: 'Ada', email: 'ada@example.com' });
await slide.startCamera();
slide.sendChat('Hello everyone');
```

Your own camera preview comes from the `local-track` event. A complete page is in [`examples/browser.html`](examples/browser.html).

## Quick start: Node.js

```ts
import wrtc from '@roamhq/wrtc';
import { SlideClient } from '@slideng/sdk';

const slide = new SlideClient({ webrtc: wrtc });
slide.on('chat', (m) => { if (!m.mine && m.text === '!ping') slide.sendChat('pong'); });
slide.on('file', (f) => fs.writeFileSync(f.name, f.data));

await slide.join({ room: 'weekly-sync', name: 'Slide Bot' });
```

See [`examples/node-bot.mjs`](examples/node-bot.mjs).

### Voice bots (send and receive audio)

```ts
import { createNodeAudio, listenAudio, pcmToWav } from '@slideng/sdk/node';

const mic = createNodeAudio(wrtc);                    // a microphone you feed with PCM
await slide.join({ room, name: 'Voice Bot', micTrack: mic.track });
await mic.playPcm(samples /* Int16Array, mono */, 48000);   // paced in real time

slide.on('track', ({ kind, stream }) => {             // hear other people
  if (kind === 'audio') listenAudio(wrtc, stream.getAudioTracks()[0], (frame) => { /* 10 ms of Int16 PCM */ });
});

slide.sendAudioClip(pcmToWav(samples, 16000), 'audio/wav');   // optional: feed the AI notes
```

### Chat-only clients (no WebRTC)

Omit `webrtc` in Node and the client works in **signaling-only mode**: join, chat, state, host controls, and `sendAudioClip`. There is no audio, video or file sharing. Other participants will see a bot like this as still "connecting", so use `@roamhq/wrtc` for bots that should look present.

## API

### `new SlideClient(options?)`

| Option | Default | |
|---|---|---|
| `server` | `https://slide.com.ng` | Your Slide server |
| `webrtc` | browser globals | `@roamhq/wrtc` in Node |
| `autoPlayAudio` | `true` | Browser: play remote audio with hidden `<audio>` elements |
| `notes` | `true` | Browser: send microphone clips for AI notes (see below) |

### Methods

| Method | |
|---|---|
| `join({ room, name, email?, audio?, micTrack? })` | Resolves with `{ id, hostId, isHost, peers, inviteLink }` |
| `leave()` / `close()` | Leave and release everything |
| `setMuted(bool)` / `setHandRaised(bool)` | |
| `sendChat(text)` | |
| `startCamera()` / `stopCamera()` | Browser |
| `startScreenShare()` / `stopScreenShare()` | Browser. One sharer per room |
| `setCameraTrack(track\|null)` / `setScreenTrack(track\|null)` | Use your own tracks (Node, canvas, virtual cameras) |
| `sendFile(blobOrBytes, name?, type?, onProgress?)` | Resolves with the number of recipients |
| `sendAudioClip(bytes, mime?)` | Audio for the AI notes (Node) |
| `muteAll()` / `endMeeting()` | Host only |
| `getStream(participantId, 'audio'\|'camera'\|'screen')` | Latest remote stream |

Properties: `id`, `room`, `hostId`, `isHost`, `self`, `participants`, `isMuted`, `isHandRaised`, `isCameraOn`, `isSharingScreen`, `inviteLink`.
Static: `SlideClient.newRoomCode()`, `SlideClient.isValidRoomCode(code)`, `SlideClient.inviteLink(room, server?)`.

### Events

`client.on(event, handler)` returns an unsubscribe function. `once` and `off` also exist. A throwing listener never breaks the call: it is reported as an `error` event.

| Event | Payload |
|---|---|
| `participant-joined` / `participant-left` / `participant-state` | `Participant` |
| `host-changed` | `{ hostId }` |
| `chat` | `{ id, name, text, ts, mine }` |
| `track` | `{ participant, kind, track, stream }` remote audio, camera or screen |
| `local-track` | `{ kind, track \| null }` your own tracks, for previews |
| `peer-state` | `{ participant, state }` connection state to one person |
| `file-progress` / `file` | receive progress / `{ from, name, size, type, data, toBlob() }` |
| `force-mute` / `share-denied` | `{ by }` |
| `meeting-ending` / `meeting-ended` | `MeetingEnd` has `guest`, `notesSent`, `to`, `message` |
| `disconnected` / `error` | `{ reason }` / `Error` |

`join` rejects with a `SlideError` whose `code` is one of `invalid-room`, `invalid-name`, `mic-error`, `unreachable`, `rejected` (room full, link expired), `timeout`, `reused`.

## Things to know

- **AI notes are on by default**, like the Slide web app. In the browser, microphone clips are sent to the server for transcription and the room creator is emailed the result. Tell your users, or pass `notes: false`.
- **CORS:** pages served from `slide.com.ng` just work. A page on **another website** needs the Slide server started with `CORS_ORIGIN=https://your-site.com`. Node clients are not affected.
- **Calls across different networks** need a TURN server configured on the Slide server (`TURN_SECRET` and `TURN_URLS`).
- **Node + wrtc and exiting:** `@roamhq/wrtc` keeps native threads alive, so call `process.exit()` when your script is finished.
- A `SlideClient` is **single-use**. Create a new one for each meeting.
- Room codes are 3 to 40 characters from `a-z`, `0-9` and `-`. Invite links look like `https://slide.com.ng/meet/<code>`.

## Development

```bash
npm install
npm test        # builds, then runs an end-to-end test with two real WebRTC peers
```

The tests run against a small in-process server that mirrors the Slide server's events. Before releasing, also try a real call against `https://slide.com.ng` from a browser tab.

## Publish to npm (maintainers)

1. Create the npm organisation `slideng` (needed for the `@slideng/` scope), or rename the package in `package.json`.
2. `npm login` (use two-factor authentication).
3. `npm publish --access public --tag next` for release candidates. Use `npm publish --access public` for `1.0.0`.

## License

Apache License 2.0. See [LICENSE](LICENSE).
