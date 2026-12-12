export const isBrowser = typeof window !== 'undefined' && typeof document !== 'undefined';
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export const ROOM_RE = /^[a-z0-9-]{3,40}$/;
export const MAX_FILE = 25 * 1024 * 1024;
export const CHUNK = 16384;

const SLUG = 'abcdefghjkmnpqrstuvwxyz23456789';
export function newRoomCode(): string {
  const part = (n: number) => Array.from({ length: n }, () => SLUG[Math.floor(Math.random() * SLUG.length)]).join('');
  return `${part(3)}-${part(4)}-${part(3)}`;
}

export function toBase64(data: Uint8Array): string {
  const B = (globalThis as any).Buffer;
  if (B) return B.from(data.buffer, data.byteOffset, data.byteLength).toString('base64');
  let s = '';
  for (let i = 0; i < data.length; i += 0x8000) s += String.fromCharCode.apply(null, data.subarray(i, i + 0x8000) as unknown as number[]);
  return btoa(s);
}

export function concat(parts: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

/** ArrayBuffer, Buffer or typed array -> Uint8Array (no copy when possible). */
export function asBytes(d: unknown): Uint8Array | null {
  if (d instanceof ArrayBuffer) return new Uint8Array(d);
  if (ArrayBuffer.isView(d)) return new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
  return null;
}

export const END_REASONS: Record<string, string> = {
  'no-organizer-email': 'Meeting ended. No organizer email was set, so nothing was sent',
  'smtp-not-configured': 'Meeting ended. The email server is not set up',
  'smtp-send-failed': 'Meeting ended, but the email could not be sent',
  'recipient-rejected': 'Meeting ended, but the email address was rejected',
};

export function trimSlash(s: string): string { return s.replace(/\/+$/, ''); }
