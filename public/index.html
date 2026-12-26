import http from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { WebSocketServer } from 'ws';

const PUB = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const PORT = process.env.PORT || 3000;
const CLIENT_ID = process.env.SPOTIFY_CLIENT_ID || '';
const REDIRECT = process.env.SPOTIFY_REDIRECT_URI || `http://127.0.0.1:${PORT}/spotify/callback`;
const SECONDS = 30, ROUNDS = 10, TTL = 2 * 60 * 60 * 1000;
const rooms = new Map(), logins = new Map();
const send = (ws, m) => ws?.readyState === 1 && ws.send(JSON.stringify(m));
const rand = () => crypto.randomBytes(16).toString('base64url');

// ---- Antworten vergleichen (Tippfehler erlaubt) ----
const norm = s => String(s || '').toLowerCase().replace(/ß/g, 'ss').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/\(.*?\)|\[.*?\]| - .*$|\bfeat\.? .*$/g, '').replace(/&/g, 'und').replace(/^(the|der|die|das) /, '').replace(/[^a-z0-9]/g, '');
function distance(a, b) {
  let prev = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(cur[j - 1] + 1, prev[j] + 1, prev[j - 1] + (a[i - 1] !== b[j - 1]));
    prev = cur;
  }
  return prev[b.length];
}
const hit = (guess, truth) => { const g = norm(guess), t = norm(truth); return !!g && !!t && distance(g, t) <= Math.floor(t.length / 5); };

// ---- Spotify (PKCE, wie beim Disco-Bingo) ----
async function tokenRequest(room, params) {
  const r = await fetch('https://accounts.spotify.com/api/token', { method: 'POST', body: new URLSearchParams({ ...params, client_id: CLIENT_ID }) });
  if (!r.ok) return false;
  const t = await r.json();
  room.token = t.access_token; room.refresh = t.refresh_token || room.refresh; room.expires = Date.now() + t.expires_in * 1000;
  return true;
}
async function freshToken(room) {
  if (room.refresh && Date.now() > room.expires - 60000) await tokenRequest(room, { grant_type: 'refresh_token', refresh_token: room.refresh });
  return room.token;
}
function loginUrl(pin) {
  const state = rand(), verifier = crypto.randomBytes(48).toString('base64url');
  logins.set(state, { pin, verifier });
  return 'https://accounts.spotify.com/authorize?' + new URLSearchParams({
    client_id: CLIENT_ID, response_type: 'code', redirect_uri: REDIRECT, state, code_challenge_method: 'S256',
    code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
    scope: 'playlist-read-private playlist-read-collaborative streaming user-read-email user-read-private user-modify-playback-state' });
}
async function loadPlaylist(url, token) {
  const id = String(url).match(/playlist[/:]([a-zA-Z0-9]+)/)?.[1];
  if (!id) throw new Error('Das ist kein Spotify-Playlist-Link.');
  const songs = [];
  for (let offset = 0; offset < 300; offset += 50) {
    const r = await fetch(`https://api.spotify.com/v1/playlists/${id}/items?limit=50&offset=${offset}&market=from_token`, { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) throw new Error(`Spotify gibt die Playlist nicht frei (Fehler ${r.status}).`);
    const data = await r.json();
    for (const e of data.items || []) {
      const t = e.item || e.track;
      if (t?.name && t.artists && !e.is_local && t.is_playable !== false)
        songs.push({ title: t.name, artists: t.artists.map(a => a.name), uri: t.uri, ms: t.duration_ms, cover: t.album?.images?.[0]?.url });
    }
    if (!data.next) break;
  }
  if (!songs.length) throw new Error('In der Playlist ist kein abspielbarer Song.');
  return songs.sort(() => Math.random() - 0.5).slice(0, ROUNDS);
}

// ---- Räume ----
function publish(room) {
  const song = room.songs[room.round];
  const players = [...room.players.values()].sort((a, b) => b.score - a.score);
  const base = { type: 'state', pin: room.pin, phase: room.phase, round: room.round + 1, total: room.songs.length,
    left: Math.max(0, Math.ceil((room.ends - Date.now()) / 1000)),
    solution: room.phase === 'reveal' || room.phase === 'end' ? { title: song.title, artist: song.artists.join(', '), cover: song.cover } : null,
    players: players.map(p => ({ name: p.name, score: p.score, done: !!p.answer, last: room.phase === 'reveal' || room.phase === 'end' ? p.answer : null })) };
  send(room.host, { ...base, connected: !!room.token });
  for (const p of room.players.values()) send(p.ws, { ...base, me: p.name });
}
function reveal(room) {
  if (room.phase !== 'playing') return;
  clearTimeout(room.timer); room.phase = 'reveal'; publish(room);
}
function closeRoom(room) {
  clearTimeout(room.timer);
  for (const ws of [room.host, ...[...room.players.values()].map(p => p.ws)]) send(ws, { type: 'closed' });
  rooms.delete(room.pin);
}
setInterval(() => { for (const r of rooms.values()) if (Date.now() - r.created > TTL) closeRoom(r); for (const [s, l] of logins) if (!rooms.has(l.pin)) logins.delete(s); }, 15 * 60 * 1000);

const TYPES = { '.html': 'text/html; charset=utf-8', '.webp': 'image/webp', '.mp3': 'audio/mpeg' };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/spotify/callback') {
    const login = logins.get(url.searchParams.get('state')), room = login && rooms.get(login.pin);
    const ok = !!room && await tokenRequest(room, { grant_type: 'authorization_code', code: url.searchParams.get('code'), redirect_uri: REDIRECT, code_verifier: login.verifier }).catch(() => false);
    logins.delete(url.searchParams.get('state'));
    if (ok) publish(room);
    res.writeHead(ok ? 200 : 400, { 'Content-Type': TYPES['.html'] });
    return res.end(ok ? '<p>Spotify verbunden. Fenster schließen.</p><script>window.close()</script>' : '<p>Spotify-Login fehlgeschlagen.</p>');
  }
  const file = path.join(PUB, path.normalize(url.pathname === '/' ? '/index.html' : url.pathname));
  if (!file.startsWith(PUB) || !TYPES[path.extname(file)] || !fs.existsSync(file)) { res.writeHead(404); return res.end('Nicht gefunden'); }
  const size = fs.statSync(file).size, range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
  const start = range ? Math.min(+range[1], size - 1) : 0, end = range?.[2] ? Math.max(start, Math.min(+range[2], size - 1)) : size - 1;
  res.writeHead(range ? 206 : 200, { 'Content-Type': TYPES[path.extname(file)], 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1,
    ...(range && { 'Content-Range': `bytes ${start}-${end}/${size}` }) });
  fs.createReadStream(file, { start, end }).pipe(res);
});

new WebSocketServer({ server, maxPayload: 4096 }).on('connection', ws => {
  let room = null, player = null, isHost = false;
  ws.on('message', async raw => {
    try {
      const m = JSON.parse(raw);
      if (m.type === 'create') {
        let pin; do pin = String(crypto.randomInt(1000, 10000)); while (rooms.has(pin));
        room = { pin, key: rand(), host: ws, players: new Map(), songs: [], round: 0, phase: 'lobby', ends: 0, created: Date.now() };
        rooms.set(pin, room); isHost = true;
        send(ws, { type: 'hosted', pin, key: room.key, login: CLIENT_ID ? loginUrl(pin) : null });
        return publish(room);
      }
      if (m.type === 'rehost' || m.type === 'join') {
        const r = rooms.get(String(m.pin));
        if (!r) return send(ws, { type: 'closed', text: 'Diesen Raum gibt es nicht (mehr).' });
        if (m.type === 'rehost') {
          if (m.key !== r.key) return send(ws, { type: 'closed' });
          room = r; isHost = true; r.host = ws;
          send(ws, { type: 'hosted', pin: r.pin, key: r.key, login: CLIENT_ID ? loginUrl(r.pin) : null });
          return publish(r);
        }
        const name = String(m.name || '').trim().slice(0, 18);
        if (!name) return send(ws, { type: 'error', text: 'Gib erst deinen Namen ein.' });
        const old = r.players.get(name.toLowerCase());
        if (old && old.id !== m.id) return send(ws, { type: 'error', text: 'Der Name ist schon vergeben.' });
        player = old || { name, id: rand(), score: 0, answer: null };
        player.ws = ws; room = r; r.players.set(name.toLowerCase(), player);
        send(ws, { type: 'joined', pin: r.pin, name, id: player.id });
        return publish(r);
      }
      if (!room || !rooms.has(room.pin)) return;
      if (m.type === 'buzz' && player && room.phase === 'playing' && !player.answer) {
        const song = room.songs[room.round], left = Math.max(0, room.ends - Date.now());
        const artist = String(m.artist || '').slice(0, 80), title = String(m.title || '').slice(0, 80);
        const a = song.artists.some(n => hit(artist, n)) || hit(artist, song.artists.join(' ')), t = hit(title, song.title);
        const points = (a ? 100 : 0) + (t ? 100 : 0) + (a || t ? Math.round(left / SECONDS / 10) : 0);
        player.score += points; player.answer = { artist, title, points };
        return [...room.players.values()].every(p => p.answer) ? reveal(room) : publish(room);
      }
      if (!isHost || ws !== room.host) return;
      if (m.type === 'token') return send(ws, { type: 'token', token: await freshToken(room) });
      if (m.type === 'playlist' && room.phase === 'lobby') {
        room.songs = await loadPlaylist(m.url, await freshToken(room));
        send(ws, { type: 'loaded', count: room.songs.length }); return publish(room);
      }
      if (m.type === 'next' && room.songs.length && (room.phase === 'lobby' || room.phase === 'reveal')) {
        if (room.phase === 'reveal') {
          if (room.round + 1 >= room.songs.length) { room.phase = 'end'; return publish(room); }
          room.round++;
        }
        for (const p of room.players.values()) p.answer = null;
        room.phase = 'playing'; room.ends = Date.now() + SECONDS * 1000;
        clearTimeout(room.timer); room.timer = setTimeout(() => reveal(room), SECONDS * 1000);
        publish(room);
        return send(ws, { type: 'play', uri: room.songs[room.round].uri, ms: room.songs[room.round].ms });
      }
      if (m.type === 'reveal') return reveal(room);
      if (m.type === 'close') return closeRoom(room);
    } catch (e) { send(ws, { type: 'error', text: e.message }); }
  });
});
server.listen(PORT, () => console.log(`Läuft auf http://127.0.0.1:${PORT}`));
