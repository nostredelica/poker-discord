import createRooms from './rooms.js';

const TABLE_CODE = /^[A-Z0-9]{4,8}$/, NEW_CODE_LENGTH = 6, BODY_MAX = 2000, SWEEP_MS = 10000, SNAPSHOT_KEY = 'table';
const NOT_SEATED = {error:'You are not at this table'};
const JSON_HEADERS = {'Content-Type':'application/json'};

const reply = (status, body) => new Response(JSON.stringify(body), {status, headers:JSON_HEADERS});
const discordSettings = env => ({discordClientId:env.DISCORD_CLIENT_ID || '', discordClientSecret:env.DISCORD_CLIENT_SECRET || ''});
const tableFor = (env, code) => env.TABLES.get(env.TABLES.idFromName(code));
const sendToTable = (env, code, path, body) =>
  tableFor(env, code).fetch('https://table' + path, {method:'POST', headers:JSON_HEADERS, body:JSON.stringify(body)});

async function readBody(request){
  const text = await request.text();
  if (text.length > BODY_MAX) throw new Error('Body too large');
  let parsed;
  try { parsed = JSON.parse(text || '{}'); } catch (e) { throw new Error('Bad JSON'); }
  return parsed && typeof parsed === 'object' ? parsed : {};
}

async function joinTable(env, api, body){
  const verified = await api.withVerifiedDiscordIdentity(body);
  const code = api.requestedCode(verified) || api.randomCode(NEW_CODE_LENGTH);
  if (!TABLE_CODE.test(code)) return reply(400, {error:'Table code must be 4–8 letters or digits'});
  return sendToTable(env, code, '/api/join', Object.assign(verified, {room:code}));
}

async function route(request, env){
  const url = new URL(request.url), path = url.pathname.replace(/^\/\.proxy/, '');
  const api = createRooms(discordSettings(env));
  if (request.method === 'GET'){
    if (path === '/api/config') return reply(200, api.publicConfig());
    if (path === '/api/ws'){
      const code = url.searchParams.get('room') || '';
      if (!TABLE_CODE.test(code) || request.headers.get('Upgrade') !== 'websocket') return reply(404, NOT_SEATED);
      return tableFor(env, code).fetch(request);
    }
    if (path !== url.pathname && !path.startsWith('/api/')) return env.ASSETS.fetch(new Request(new URL(path + url.search, url), request));
  } else if (request.method === 'POST'){
    const body = await readBody(request);
    if (path === '/api/token') return reply(...await api.exchangeDiscordCode(body));
    if (path === '/api/join') return joinTable(env, api, body);
    if (path === '/api/act'){
      const code = String(body.room || '');
      return TABLE_CODE.test(code) ? sendToTable(env, code, '/api/act', body) : reply(404, NOT_SEATED);
    }
  }
  return reply(404, {error:'Not found'});
}

export default {
  async fetch(request, env){
    try { return await route(request, env); }
    catch (e) { return reply(400, {error:String(e.message || e)}); }
  },
};

export class Table {
  constructor(state, env){
    this.storage = state.storage;
    this.env = env;
    this.rooms = null;
    this.loading = null;
    this.sweeper = null;
  }

  load(){
    if (!this.loading) this.loading = this.restoreSavedTable();
    return this.loading;
  }

  async restoreSavedTable(){
    const store = {
      save: snapshot => this.storage.put(SNAPSHOT_KEY, snapshot).catch(e => console.error('save failed', e)),
      remove: () => this.storage.delete(SNAPSHOT_KEY).catch(e => console.error('remove failed', e)),
    };
    this.rooms = createRooms(Object.assign(discordSettings(this.env), {store}));
    this.rooms.restore(await this.storage.get(SNAPSHOT_KEY));
  }

  sweepWhileTableExists(){
    if (this.sweeper || !this.rooms.size()) return;
    this.sweeper = setInterval(() => {
      this.rooms.sweepLobbiesAndSendHeartbeats();
      if (!this.rooms.size()){ clearInterval(this.sweeper); this.sweeper = null; }
    }, SWEEP_MS);
  }

  openSocket(url){
    const seat = this.rooms.seatedClient(url);
    if (!seat) return reply(404, NOT_SEATED);
    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    const send = text => { try { server.send(text); } catch (e) { return; } };
    const close = () => { try { server.close(1000, 'closed'); } catch (e) { return; } };
    const detach = this.rooms.attachConnection(seat.room, seat.pid, seat.c, {send, close, ping: () => send('{}')});
    server.addEventListener('close', detach);
    server.addEventListener('error', detach);
    return new Response(null, {status:101, webSocket:client});
  }

  async fetch(request){
    await this.load();
    const url = new URL(request.url);
    let response;
    if (request.headers.get('Upgrade') === 'websocket') response = this.openSocket(url);
    else {
      const body = await request.json();
      response = reply(...(url.pathname === '/api/join' ? this.rooms.join(body) : this.rooms.act(body)));
    }
    this.sweepWhileTableExists();
    return response;
  }
}
