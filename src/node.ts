/**
 * Node.js helpers for headless participants (bots, recorders, voice agents) on top of `@roamhq/wrtc`.
 * Import from "@slideng/sdk/node".
 */

export interface NodeAudio {
  /** Pass as `micTrack` when joining. */
  track: MediaStreamTrack;
  /** Queue raw 16-bit mono PCM. Must be played in real time: see `playPcm` for a paced version. */
  pushPcm(samples: Int16Array, sampleRate?: number): void;
  /** Like `pushPcm` but paced at real-time speed. Resolves when the audio has been played. */
  playPcm(samples: Int16Array, sampleRate?: number): Promise<void>;
  stop(): void;
}

/** A microphone you can feed with PCM audio (text-to-speech, files, music). */
export function createNodeAudio(wrtc: any): NodeAudio {
  const source = new wrtc.nonstandard.RTCAudioSource();
  const track: MediaStreamTrack = source.createTrack();
  const feed = (frame: Int16Array, sampleRate: number) =>
    source.onData({ samples: frame, sampleRate, bitsPerSample: 16, channelCount: 1, numberOfFrames: frame.length });
  const frames = (samples: Int16Array, sampleRate: number) => {
    const n = Math.floor(sampleRate / 100); // WebRTC wants exactly 10 ms per call
    const out: Int16Array[] = [];
    for (let i = 0; i + n <= samples.length; i += n) out.push(samples.slice(i, i + n));
    return out;
  };
  return {
    track,
    pushPcm(samples, sampleRate = 48000) { for (const f of frames(samples, sampleRate)) feed(f, sampleRate); },
    async playPcm(samples, sampleRate = 48000) {
      const t0 = Date.now();
      let i = 0;
      for (const f of frames(samples, sampleRate)) {
        const wait = t0 + i * 10 - Date.now();
        if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        feed(f, sampleRate); i++;
      }
    },
    stop() { try { track.stop(); } catch { /* ignore */ } },
  };
}

export interface PcmFrame { samples: Int16Array; sampleRate: number; channelCount: number }

/** Receive someone's audio as raw PCM frames (10 ms each). Returns a function that stops listening. */
export function listenAudio(wrtc: any, track: MediaStreamTrack, onFrame: (frame: PcmFrame) => void): () => void {
  const sink = new wrtc.nonstandard.RTCAudioSink(track);
  sink.ondata = (d: any) => onFrame({ samples: d.samples, sampleRate: d.sampleRate, channelCount: d.channelCount });
  return () => sink.stop();
}

/** Wrap PCM in a WAV header (what `SlideClient.sendAudioClip` expects). */
export function pcmToWav(samples: Int16Array, sampleRate: number, channels = 1): Uint8Array {
  const bytes = samples.length * 2;
  const buf = new ArrayBuffer(44 + bytes), v = new DataView(buf);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + bytes, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, channels, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * channels * 2, true);
  v.setUint16(32, channels * 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, bytes, true);
  new Int16Array(buf, 44).set(samples);
  return new Uint8Array(buf);
}
