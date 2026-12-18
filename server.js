'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const createRooms = require('./rooms.js');

const PORT = process.env.PORT || 3000;
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11', WS_PING = Buffer.from([0x89, 0]), WS_OPCODE_CLOSE = 8;
const HTML = 'text/html; charset=utf-8', CSS = 'text/css; charset=utf-8', JS = 'text/javascript; charset=utf-8';
const STATIC = {
  '/': ['index.html', HTML], '/solo': ['solo.html', HTML], '/style.css': ['style.css', CSS], '/table.css': ['table.css', CSS],
  '/table.js': ['table.js', JS], '/discord-sdk.js': ['discord-sdk.js', JS], '/engine.js': ['engine.js', JS],
};

const tables = createRooms({
  speedup: +process.env.EMBER_SPEED || 1,
  discordClientId: process.env.DISCORD_CLIENT_ID,
  discordClientSecret: process.env.DISCORD_CLIENT_SECRET,
});

function json(res, code, obj){
  res.writeHead(code, {'Content-Type':'application/json'}); res.end(JSON.stringify(obj));
}

function readJSON(req){
  return new Promise((resolve, reject) => {
    let s = '';
    req.on('data', d => { s += d; if (s.length > 2000){ reject(new Error('Body too large')); req.destroy(); } });
    req.on('end', () => { try { const o = JSON.parse(s || '{}'); resolve(o && typeof o === 'object' ? o : {}); } catch (e) { reject(new Error('Bad JSON')); } });
    req.on('error', reject);
  });
}

function events(u, req, res){
  const s = tables.seatedClient(u);
  if (!s) return json(res, 404, {error:'You are not at this table'});
  res.writeHead(200, {'Content-Type':'text/event-stream', 'Cache-Control':'no-cache, no-transform', 'Connection':'keep-alive', 'X-Accel-Buffering':'no'});
  req.on('close', tables.attachConnection(s.room, s.pid, s.c, {
    send: text => res.write('data: ' + text + '\n\n'), ping: () => res.write(': hb\n\n'), close: () => res.end()}));
}

function webSocketFrame(text){
  const payload = Buffer.from(text), n = payload.length;
  let head;
  if (n < 126) head = Buffer.from([0x81, n]);
  else if (n < 65536){ head = Buffer.alloc(4); head[0] = 0x81; head[1] = 126; head.writeUInt16BE(n, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x81; head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
  return Buffer.concat([head, payload]);
}

function upgradeToWebSocket(req, socket){
  const u = new URL(req.url, 'http://localhost'), key = req.headers['sec-websocket-key'];
  const s = u.pathname === '/api/ws' && key ? tables.seatedClient(u) : null;
  if (!s) return socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  socket.on('error', () => {});
  socket.on('data', d => { if ((d[0] & 0x0f) === WS_OPCODE_CLOSE) socket.destroy(); });
  socket.on('close', tables.attachConnection(s.room, s.pid, s.c, {
    send: text => socket.write(webSocketFrame(text)), ping: () => socket.write(WS_PING), close: () => socket.destroy()}));
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://localhost');
    if (req.method === 'GET'){
      if (u.pathname === '/api/events') return events(u, req, res);
      if (u.pathname === '/api/config') return json(res, 200, tables.publicConfig());
      const f = STATIC[u.pathname];
      if (f){
        res.writeHead(200, {'Content-Type':f[1], 'Cache-Control':'no-cache'});
        return res.end(fs.readFileSync(path.join(__dirname, 'public', f[0])));
      }
    } else if (req.method === 'POST'){
      const body = await readJSON(req);
      if (u.pathname === '/api/join') return json(res, ...tables.join(await tables.withVerifiedDiscordIdentity(body)));
      if (u.pathname === '/api/token') return json(res, ...await tables.exchangeDiscordCode(body));
      if (u.pathname === '/api/act') return json(res, ...tables.act(body));
    }
    json(res, 404, {error:'Not found'});
  } catch (e) {
    if (!res.headersSent) json(res, 400, {error:String(e.message || e)});
  }
});

setInterval(tables.sweepLobbiesAndSendHeartbeats, 10000);
server.on('upgrade', upgradeToWebSocket);
server.listen(PORT, () => console.log('KONTEN POKERIN listening on http://localhost:' + PORT));
