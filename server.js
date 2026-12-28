import http from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { WebSocketServer } from 'ws';
import { createGlobal } from './global.js';

const PUB = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const PORT = process.env.PORT || 3000;
const CLIENT_ID = process.env.SPOTIFY_CLIENT_ID || '';
const REDIRECT = process.env.SPOTIFY_REDIRECT_URI?.trim() || `${process.env.RENDER_EXTERNAL_URL || `http://127.0.0.1:${PORT}`}/spotify/callback`;
const SONG = 30, AFTER = 10, TTL = 2 * 60 * 60 * 1000;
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

// ---- Schreibweisen angleichen: Sonderzeichen, Zahlwörter, Slang, -ing/-in' ----
const plain = s => String(s || '').toLowerCase().replace(/ß/g, 'ss').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const NUMBERS = new Map();
{
  const de = 'null eins zwei drei vier funf sechs sieben acht neun zehn elf zwolf dreizehn vierzehn funfzehn sechzehn siebzehn achtzehn neunzehn'.split(' ');
  const deTens = 'zwanzig dreissig vierzig funfzig sechzig siebzig achtzig neunzig'.split(' ');
  const en = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
  const enTens = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
  const low = (n, small, tens, join) => n < 20 ? small[n] : n % 10 === 0 ? tens[n / 10 - 2] : join(small[n % 10], tens[(n - n % 10) / 10 - 2]);
  for (let n = 0; n < 1000; n++) {
    const h = Math.floor(n / 100), r = n % 100;
    const d = low(r, de, deTens, (a, b) => `${a === 'eins' ? 'ein' : a}und${b}`);
    const e = low(r, en, enTens, (a, b) => b + a);
    if (!h) { NUMBERS.set(d, n); NUMBERS.set(e, n); continue; }
    const dh = `${h === 1 ? 'ein' : de[h]}hundert${r ? d : ''}`;
    for (const k of [dh, `${en[h]}hundred${r ? e : ''}`, `${en[h]}hundredand${r ? e : ''}`]) NUMBERS.set(k, n);
    if (h === 1) { NUMBERS.set(dh.slice(3), n); NUMBERS.set(`ahundred${r ? e : ''}`, n); }
  }
  for (const k of ['tausend', 'eintausend', 'onethousand', 'athousand', 'thousand']) NUMBERS.set(k, 1000);
}
const LONG = { u: 'you', ya: 'you', gonna: 'going to', wanna: 'want to', gotta: 'got to', kinda: 'kind of', gimme: 'give me', lemme: 'let me', outta: 'out of', cuz: 'because', coz: 'because', cause: 'because' };
function words(s) {
  const raw = plain(s).replace(/\(.*?\)|\[.*?\]| - .*$|\bfeat\.? .*$/g, ' ').replace(/&/g, ' und ').replace(/['’‘´`.]/g, '')
    .split(/[^a-z0-9]+/).filter(Boolean).flatMap(w => Object.hasOwn(LONG, w) ? LONG[w].split(' ') : [w]);
  const out = [];
  for (let i = 0; i < raw.length;) {
    let len = Math.min(5, raw.length - i);
    while (len && !NUMBERS.has(raw.slice(i, i + len).join(''))) len--;
    const w = len ? String(NUMBERS.get(raw.slice(i, i + len).join(''))) : raw[i];
    out.push(w === 'and' ? 'und' : w.length > 4 ? w.replace(/ing$/, 'in') : w);
    i += len || 1;
  }
  return out;
}
const canon = s => words(s).join(' ').replace(/^(the|der|die|das) /, '').replace(/ /g, '');

// Andere Schreibweise als im Original (u/you, gonna/going to, -ing/-in) kostet 0,5
const SLANG = [/\b(u|you|ya)\b/g, /\b(gonna|going to|goin to)\b/g, /\b(wanna|want to)\b/g, /\b(gotta|got to)\b/g, /\b(kinda|kind of)\b/g,
  /\b(gimme|give me)\b/g, /\b(lemme|let me)\b/g, /\b(outta|out of)\b/g, /\b(cuz|coz|cause|because)\b/g];
function otherSpelling(guess, truth) {
  const clean = s => plain(s).replace(/['’‘´`.]/g, '').replace(/[^a-z0-9]+/g, ' ');
  const g = clean(guess), t = clean(truth);
  const forms = (s, re) => [...new Set(s.match(re) || [])].sort().join();
  if (SLANG.some(re => { const a = forms(g, re), b = forms(t, re); return a && b && a !== b; })) return true;
  const endings = s => new Map([...s.matchAll(/\b([a-z]{2,})(ing|in)\b/g)].map(m => [m[1], m[2]]));
  const te = endings(t);
  return [...endings(g)].some(([stem, end]) => te.has(stem) && te.get(stem) !== end);
}
// Exakt 1:1 samt Sonderzeichen (Groß/klein egal)
const literal = s => String(s || '').toLowerCase().replace(/[’‘´`]/g, "'").replace(/\s+/g, ' ').trim();

// ---- Punkte 0-5,5 ----
const errors = (guess, truth) => { const g = canon(guess), t = canon(truth); return g && t ? { e: distance(g, t), n: t.length } : null; };
const within = (x, share) => !!x && x.e <= (x.n < 4 ? 0 : Math.max(1, Math.floor(x.n * share)));
const exact = (guess, truth) => errors(guess, truth)?.e === 0;
// genau ein Wort fehlt, der Rest stimmt
function oneShort(guess, truth) {
  const g = words(guess).join(' '), t = words(truth);
  return t.length > 1 && t.some((_, i) => t.filter((_, j) => j !== i).join(' ') === g);
}
function rateTitle(artist, title, artists, truth) {
  const titleOk = exact(title, truth), titleShort = oneShort(title, truth);
  const titleGood = titleOk || titleShort || within(errors(title, truth), 0.2);
  if (!titleGood && !within(errors(title, truth), 0.4)) return 0;
  const given = String(artist || '').split(/\s*(?:,|&|\/|\+|;| und | and | feat\.? | ft\.? | x )\s*/i).filter(Boolean);
  const whole = exact(artist, artists.join(' '));
  const matched = artists.filter(a => whole || exact(artist, a) || given.some(g => exact(g, a))).length;
  const all = matched === artists.length;
  const wordShort = artists.length === 1 && oneShort(artist, artists[0]);
  if (titleOk && all) return 5;
  if (titleShort && all) return 4;
  if (titleOk && (wordShort || (artists.length > 1 && matched === artists.length - 1))) return 4;
  const artistNear = matched > 0 || wordShort || artists.some(a => oneShort(artist, a) || within(errors(artist, a), 0.4) || given.some(g => within(errors(g, a), 0.4)));
  if (titleGood) return artistNear || titleOk ? 3 : 2;
  return artistNear ? 2 : 1;
}

// Zusätze (Version, Remix, Edit, Remaster …) zählen nicht. Echte Klammerteile im Titel darf man mitschreiben.
const EXTRA = /[([][^)\]]*(version|remix|mix|edit|remaster|live|mono|stereo|feat)[^)\]]*[)\]]/gi;
function baseRate(artist, title, artists, truth) {
  const full = String(truth).replace(EXTRA, ' ').replace(/ [-–] .*$/, '').replace(/[()[\]]/g, ' ');
  const points = Math.max(rateTitle(artist, title, artists, truth), rateTitle(artist, title, artists, full));
  if (points) return points;
  // Titel falsch, aber ein Interpret richtig: halber Punkt
  const given = String(artist || '').split(/\s*(?:,|&|\/|\+|;| und | and | feat\.? | ft\.? | x )\s*/i).filter(Boolean);
  return artists.some(a => exact(artist, a) || given.some(g => exact(g, a))) ? 0.5 : 0;
}

function rate(artist, title, artists, truth) {
  const points = baseRate(artist, title, artists, truth);
  if (points < 1) return points;
  if (otherSpelling(title, truth) || otherSpelling(artist, artists.join(' '))) return points - 0.5;
  const titles = [truth, String(truth).replace(EXTRA, '').replace(/ [-–] .*$/, '')].map(literal);
  const names = [', ', ' & ', ' und ', ' and ', ' x ', ' feat. ', ' ft. ', ' + ', ' '].map(j => literal(artists.join(j)));
  return points === 5 && titles.includes(literal(title)) && names.includes(literal(artist)) ? 5.5 : points;
}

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
  return shuffle(songs);
}

// ---- Playlists ohne Anmeldung (Hörproben) ----
const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
async function publicPlaylist(url) {
  const m = String(url).match(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(playlist|album)\/([a-zA-Z0-9]+)/);
  if (!m) throw new Error('Das ist kein Spotify-Playlist-Link.');
  const html = await (await fetch(`https://open.spotify.com/embed/${m[1]}/${m[2]}`)).text();
  const data = html.match(/id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)?.[1];
  const list = data && JSON.parse(data).props?.pageProps?.state?.data?.entity?.trackList;
  if (!list?.length) throw new Error('Die Playlist ist nicht öffentlich lesbar. Stell sie auf öffentlich oder nimm die Konserve.');
  return shuffle(list.map(t => ({ title: t.title, artists: t.subtitle.split(/,\s*/), preview: t.audioPreview?.url })));
}
async function preview(song) {
  if (song.preview) return song.preview;
  const r = await fetch(`https://itunes.apple.com/search?country=DE&media=music&entity=song&limit=1&term=${encodeURIComponent(song.artists[0] + ' ' + song.title)}`);
  return song.preview = (await r.json()).results?.[0]?.previewUrl;
}

async function myPlaylists(token) {
  const list = [];
  for (let offset = 0; offset < 200; offset += 50) {
    const r = await fetch(`https://api.spotify.com/v1/me/playlists?limit=50&offset=${offset}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) throw new Error(`Deine Playlists konnten nicht geladen werden (Fehler ${r.status}).`);
    const data = await r.json();
    for (const x of data.items || []) if (x?.id) list.push({ id: x.id, name: x.name, count: (x.items || x.tracks)?.total });
    if (!data.next) break;
  }
  return list;
}

// ---- Räume ----
const sockets = room => [...new Set([room.host, ...[...room.players.values()].map(p => p.ws)])];
function publish(room) {
  const list = [...room.players.values()].sort((a, b) => b.score - a.score);
  const base = { type: 'state', pin: room.pin, phase: room.phase, song: room.n, fast: room.fast, global: room.global, round: room.rev ? room.round : 0,
    table: { top: [...room.table.values()].sort((a, b) => b.points - a.points),
      avg: [...room.table.values()].map(e => ({ ...e, avg: e.points / e.songs })).sort((a, b) => b.avg - a.avg) }, left: Math.max(0, Math.ceil((room.ends - Date.now()) / 1000)),
    gameLeft: room.deadline ? Math.max(0, Math.ceil((room.deadline - Date.now()) / 1000)) : room.minutes * 60,
    history: room.phase === 'end' ? room.history : null,
    players: list.map(p => ({ name: p.name, score: p.score, done: !!p.answer })) };
  for (const ws of sockets(room)) {
    const me = [...room.players.values()].find(p => p.ws === ws);
    send(ws, { ...base, me: me?.name, host: ws === room.host, connected: !!room.token, loaded: room.songs.length, login: ws === room.host && CLIENT_ID && !room.token ? room.login : null });
  }
}
function later(room, seconds, fn) {
  clearTimeout(room.timer); room.ends = Date.now() + seconds * 1000;
  room.timer = setTimeout(fn, seconds * 1000);
}
function finish(room) { clearTimeout(room.timer); clearTimeout(room.clock); room.phase = 'end'; publish(room); }
function score(room) {
  if (!['playing', 'closing'].includes(room.phase)) return;
  clearTimeout(room.timer);
  const song = room.songs[room.index], artists = song.artists;
  const answers = [...room.players.values()].filter(p => p.answer).map(p => {
    const { artist, title, at } = p.answer;
    return { p, artist, title, at, points: rate(artist, title, artists, song.title) };
  }).sort((x, y) => y.points - x.points || x.at - y.at);
  // Zeitbonus nach Zeit statt Rang, nur ab 4 Punkten: bis 10 s +2, bis 20 s +1
  for (const x of answers) {
    const sec = (x.at - room.began) / 1000;
    x.bonus = x.points < 4 ? 0 : sec <= 10 ? 2 : sec <= 20 ? 1 : 0;
    x.points += x.bonus; x.p.score += x.points;
  }
  // Raum-Tabelle: bleibt über mehrere Spiele, bis der Raum geschlossen wird
  for (const [k, p] of room.players) {
    const e = room.table.get(k) || { name: p.name, points: 0, songs: 0 };
    e.points += answers.find(x => x.p === p)?.points || 0; e.songs++; room.table.set(k, e);
  }
  room.fast = answers.filter(x => x.bonus).length;
  room.history.push({ title: song.title, artist: song.artists.join(', '), answers: answers.map(x => ({ name: x.p.name, artist: x.artist, title: x.title, bonus: x.bonus, points: x.points })) });
  if (Date.now() >= room.deadline || room.index + 1 >= room.songs.length) return finish(room);
  room.phase = 'wait'; publish(room);
  // Global: nächste Platte kommt von selbst
  if (room.global) later(room, 5, () => start(room).catch(() => finish(room)));
}
async function start(room) {
  if (room.phase !== 'wait' || room.busy) return;
  room.busy = true;
  let song, url;
  try {
    // Songs ohne Hörprobe werden übersprungen
    while ((song = room.songs[++room.index])) if ((!room.global && !room.rev && song.uri) || (url = await preview(song).catch(() => null))) break;
  } finally { room.busy = false; }
  if (room.phase !== 'wait') return;
  if (!song) { if (room.history.length) return finish(room); room.index = -1; throw new Error('Keine abspielbaren Songs gefunden.'); }
  for (const p of room.players.values()) p.answer = null;
  if (!room.deadline) { // Spielzeit läuft ab dem ersten Countdown
    room.deadline = Date.now() + room.minutes * 60000;
    room.clock = setTimeout(() => room.phase === 'wait' && finish(room), room.minutes * 60000);
  }
  const first = room.n === 0, before = room.round;
  // Rückwärtsrunde: zweite Hälfte der Spielzeit
  room.round = room.rev && Date.now() >= room.deadline - room.minutes * 30000 ? 2 : 1;
  const go = () => {
    room.began = Date.now(); room.phase = 'playing'; later(room, SONG, () => score(room)); publish(room);
    const rev = room.round === 2, src = url || (rev && song.preview);
    const msg = { type: 'play', uri: room.global || rev ? null : song.uri, ms: song.ms, rev, url: rev && src ? solo.share(src) : url };
    for (const ws of room.global ? sockets(room) : [room.host]) send(ws, msg);
  };
  room.n++;
  if (room.global && !first && before === room.round) return go(); // Countdown nur beim Spielstart
  room.phase = 'count'; publish(room);
  later(room, 3.5, go);
}
function reset(room) {
  clearTimeout(room.timer); clearTimeout(room.clock);
  Object.assign(room, { phase: 'setup', songs: [], history: [], index: -1, n: 0, round: 1, deadline: 0, ends: 0 });
  for (const p of room.players.values()) { p.score = 0; p.answer = null; }
}
function closeRoom(room) {
  clearTimeout(room.timer); clearTimeout(room.clock);
  for (const ws of sockets(room)) send(ws, { type: 'closed' });
  rooms.delete(room.pin);
}
setInterval(() => { for (const r of rooms.values()) if (Date.now() - r.created > TTL) closeRoom(r); for (const [k, l] of logins) if (!rooms.has(l.pin)) logins.delete(k); }, 15 * 60 * 1000);

const TYPES = { '.html': 'text/html; charset=utf-8', '.webp': 'image/webp', '.mp3': 'audio/mpeg' };
// ---- Zugangscode (ACCESS_CODE in Render unter Environment) ----
const CODE = process.env.ACCESS_CODE?.trim();
if (!CODE) console.warn('ACHTUNG: ACCESS_CODE fehlt, die Seite ist für alle offen.');
const PASS = CODE && crypto.createHmac('sha256', CODE).update('watt').digest('hex');
const allowed = req => !CODE || String(req.headers.cookie || '').split(/;\s*/).includes(`watt=${PASS}`);
const tries = new Map();
setInterval(() => tries.clear(), 10 * 60 * 1000);
const gatePage = text => `<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Zugang</title>
<body style="margin:0;min-height:100dvh;display:grid;place-items:center;background:#f3ead3;font-family:sans-serif;text-align:center">
<form method="post" action="/code" style="padding:20px"><h1>Watt war datt?</h1><p>${text}</p>
<input type="password" name="code" required aria-label="Zugangscode" placeholder="Zugangscode" style="font-size:18px;padding:12px;border:2px solid #1a1026;border-radius:8px">
<p><button style="font-size:18px;padding:12px 24px">Rein da</button></p></form>`;
function gate(req, res) {
  const html = (status, text) => { res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(gatePage(text)); };
  if (req.method !== 'POST' || req.url !== '/code') return html(401, 'Nur für die private Runde.');
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',').pop().trim();
  const n = (tries.get(ip) || 0) + 1;
  if (n > 10) return html(429, 'Zu viele Versuche. Warte 10 Minuten.');
  let body = '';
  req.on('data', d => { body += d; if (body.length > 500) req.destroy(); });
  req.on('end', () => {
    if (new URLSearchParams(body).get('code')?.trim() !== CODE) { tries.set(ip, n); return html(401, 'Der Code stimmt nicht.'); }
    const secure = req.headers['x-forwarded-proto']?.startsWith('https') ? '; Secure' : '';
    res.writeHead(303, { Location: '/', 'Set-Cookie': `watt=${PASS}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${secure}` });
    res.end();
  });
}

const solo = createGlobal({ send, rate, publicPlaylist, preview, norm, shuffle });
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/spotify/callback') {
    const login = logins.get(url.searchParams.get('state')), room = login && rooms.get(login.pin);
    const ok = !!room && await tokenRequest(room, { grant_type: 'authorization_code', code: url.searchParams.get('code'), redirect_uri: REDIRECT, code_verifier: login.verifier }).catch(() => false);
    if (ok) logins.delete(url.searchParams.get('state'));
    if (ok) publish(room);
    res.writeHead(ok ? 200 : 400, { 'Content-Type': TYPES['.html'] });
    return res.end(ok ? '<p>Spotify verbunden. Fenster schließen.</p><script>window.close()</script>' : '<p>Spotify-Login fehlgeschlagen.</p>');
  }
  if (!allowed(req)) return gate(req, res);
  if (url.pathname.startsWith('/global/audio/')) return solo.audio(url.pathname.split('/').pop(), res);
  const file = path.join(PUB, path.normalize(url.pathname === '/' ? '/index.html' : url.pathname));
  if (!file.startsWith(PUB) || !TYPES[path.extname(file)] || !fs.existsSync(file)) { res.writeHead(404); return res.end('Nicht gefunden'); }
  const size = fs.statSync(file).size, range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
  const start = range ? Math.min(+range[1], size - 1) : 0, end = range?.[2] ? Math.max(start, Math.min(+range[2], size - 1)) : size - 1;
  res.writeHead(range ? 206 : 200, { 'Content-Type': TYPES[path.extname(file)], 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1,
    ...(range && { 'Content-Range': `bytes ${start}-${end}/${size}` }) });
  fs.createReadStream(file, { start, end }).pipe(res);
});

new WebSocketServer({ server, maxPayload: 4096, verifyClient: ({ req }) => allowed(req) }).on('connection', socket => {
  let room = null, player = null;
  socket.on('message', async raw => {
    try {
      const m = JSON.parse(raw);
      if (/^g(top|start|next|play|guess|del)$/.test(m.type)) return await solo.message(socket, m);
      if (m.type === 'create') {
        let pin; do pin = String(crypto.randomInt(1000, 10000)); while (rooms.has(pin));
        room = { pin, key: rand(), host: socket, players: new Map(), table: new Map(), minutes: 10, created: Date.now() };
        reset(room); rooms.set(pin, room); room.login = loginUrl(pin);
        send(socket, { type: 'hosted', pin, key: room.key }); return publish(room);
      }
      if (m.type === 'drop') { // Seite wurde neu geladen: alten Raum löschen
        const r = rooms.get(String(m.pin));
        if (r && r.key === m.key) closeRoom(r);
        return;
      }
      if (m.type === 'rehost') {
        const r = rooms.get(String(m.pin));
        if (!r || r.key !== m.key) return send(socket, { type: 'closed' });
        const me = [...r.players.values()].find(p => p.ws === r.host);
        room = r; r.host = socket; if (me) { me.ws = socket; player = me; }
        return publish(r);
      }
      if (m.type === 'join') {
        const r = rooms.get(String(m.pin)), name = String(m.name || '').trim().slice(0, 18);
        if (!name) return send(socket, { type: 'error', text: 'Gib erst deinen Namen ein.' });
        const old = r?.players.get(name.toLowerCase());
        if (!r || (r.phase === 'setup' && !old)) return send(socket, { type: 'nc' });
        if (old && old.id !== m.id) return send(socket, { type: 'error', text: 'Der Name ist schon vergeben.' });
        player = old || { name, id: rand(), score: 0, answer: null };
        player.ws = socket; room = r; r.players.set(name.toLowerCase(), player);
        send(socket, { type: 'joined', pin: r.pin, name, id: player.id }); return publish(r);
      }
      if (!room || rooms.get(room.pin) !== room) return;
      if (m.type === 'buzz' && player && ['playing', 'closing'].includes(room.phase) && !player.answer && `${m.artist || ''}${m.title || ''}`.trim()) {
        player.answer = { artist: String(m.artist || '').slice(0, 80), title: String(m.title || '').slice(0, 80), at: Date.now() };
        if ([...room.players.values()].every(p => p.answer)) return score(room);
        return publish(room);
      }
      if (m.type === 'leave' && player && socket !== room.host) { room.players.delete(player.name.toLowerCase()); publish(room); room = player = null; return; }
      if (socket !== room.host) return;
      if (m.type === 'token') return send(socket, { type: 'token', token: await freshToken(room) });
      if (m.type === 'playlists' && room.token) return send(socket, { type: 'playlists', list: await myPlaylists(await freshToken(room)) });
      if (m.type === 'load' && room.phase === 'setup') {
        room.songs = m.konserve ? shuffle((await solo.konserve()).map(s => ({ ...s })))
          : room.token ? await loadPlaylist(m.url, await freshToken(room)) : await publicPlaylist(m.url);
        return publish(room);
      }
      if (m.type === 'open' && room.phase === 'setup') {
        room.global = m.mode === 'global'; room.rev = !!m.rev;
        const name = String(m.name || '').trim().slice(0, 18);
        if (!name) throw new Error('Gib erst deinen Namen ein.');
        if (!room.songs.length) throw new Error('Pack erst den Plattenkoffer.');
        for (const [k, p] of room.players) if (p.ws === socket) room.players.delete(k);
        if (room.players.has(name.toLowerCase())) throw new Error('Der Name ist schon vergeben.');
        player = { name, id: rand(), score: 0, answer: null, ws: socket }; room.players.set(name.toLowerCase(), player);
        room.minutes = [3, 5, 10, 15, 20].includes(+m.minutes) ? +m.minutes : 10;
        room.phase = 'wait'; return publish(room);
      }
      if (m.type === 'start') return await start(room);
      if (m.type === 'again' && room.phase === 'end') { reset(room); room.login = loginUrl(room.pin); return publish(room); }
      if (m.type === 'close') return closeRoom(room);
    } catch (e) { send(socket, { type: 'error', text: e.message }); }
  });
});
server.listen(PORT, () => console.log(`Läuft auf Port ${PORT}. Spotify Redirect URI: ${REDIRECT}`));
