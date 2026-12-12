// A headless Node participant: joins a room, greets people and answers "!ping" in chat.
// Run:  npm i @slideng/sdk @roamhq/wrtc   then   node node-bot.mjs my-room
import wrtc from '@roamhq/wrtc';
import { SlideClient } from '@slideng/sdk';

const room = process.argv[2] || SlideClient.newRoomCode();
const slide = new SlideClient({ webrtc: wrtc });

slide.on('participant-joined', (p) => slide.sendChat(`Welcome, ${p.name}!`));
slide.on('chat', (m) => { if (!m.mine && m.text.trim() === '!ping') slide.sendChat('pong'); });
slide.on('file', (f) => console.log(`received ${f.name} (${f.size} bytes) from ${f.from.name}`));
slide.on('meeting-ended', (e) => { console.log(e.message); process.exit(0); }); // wrtc: exit explicitly
slide.on('error', (e) => console.error('error:', e.message));

const joined = await slide.join({ room, name: 'Slide Bot' });
console.log('Joined. Invite link:', joined.inviteLink);
process.on('SIGINT', () => { slide.leave(); process.exit(0); });
