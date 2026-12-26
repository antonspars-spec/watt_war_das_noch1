import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import { WebSocketServer } from 'ws';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = process.env.PORT || 3000;
const app = express();

app.use(express.json());
app.use(express.static(__dirname));

app.get('/health', (_req, res) => {
  res.json({ ok: true, game: 'Watt war datt gleich nochmal...' });
});

// Optionaler Endpunkt für Spotify PKCE Token-Tausch (falls benötigt)
app.post('/api/spotify/token', async (req, res) => {
  const { clientId, code, codeVerifier, redirectUri } = req.body || {};
  if (!clientId || !code || !codeVerifier || !redirectUri) {
    return res.status(400).json({ error: 'Missing PKCE parameters' });
  }
  try {
    const body = new URLSearchParams({
      client_id: clientId,
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
    });
    const r = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    const data = await r.json();
    res.status(r.status).json(data);
  } catch (err) {
    res.status(500).json({ error: 'Token exchange failed', details: String(err) });
  }
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

// Einfacher In-Memory-Room-Store: pin -> Set<WebSocket>
const rooms = new Map();

function broadcast(pin, payload, excludeWs = null) {
  const clients = rooms.get(pin);
  if (!clients) return;
  const msg = JSON.stringify(payload);
  for (const client of clients) {
    if (client !== excludeWs && client.readyState === 1) {
      client.send(msg);
    }
  }
}

wss.on('connection', (ws) => {
  let currentPin = null;

  ws.on('message', (raw) => {
    let data;
    try {
      data = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (data.type === 'join') {
      currentPin = String(data.pin || '4279');
      if (!rooms.has(currentPin)) rooms.set(currentPin, new Set());
      rooms.get(currentPin).add(ws);
      ws.send(JSON.stringify({ type: 'joined', pin: currentPin }));
      broadcast(currentPin, { type: 'presence', role: data.role || 'player', name: data.name || 'Gast' }, ws);
      return;
    }

    if (!currentPin) return;

    if (data.type === 'buzz' || data.type === 'host_state' || data.type === 'round_start' || data.type === 'reveal') {
      broadcast(currentPin, { ...data, serverTs: Date.now() });
    }
  });

  ws.on('close', () => {
    if (currentPin && rooms.has(currentPin)) {
      rooms.get(currentPin).delete(ws);
      if (rooms.get(currentPin).size === 0) rooms.delete(currentPin);
    }
  });
});

// Fallback auf index.html für SPA-Routen
app.get('*', (_req, res) => {
  const indexPath = path.join(__dirname, 'index.html');
  if (fs.existsSync(indexPath)) {
    res.sendFile(indexPath);
  } else {
    res.status(404).send('index.html not found');
  }
});

server.listen(PORT, () => {
  console.log(`Server läuft auf http://localhost:${PORT}`);
});