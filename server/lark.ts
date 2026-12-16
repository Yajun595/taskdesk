// Lark (international, open.larksuite.com): the person talks to their Taskdesk agent in a direct message with a
// Lark custom app bot of their own (channels.ts is the chat). The person makes a custom app in the Lark Developer
// Console, turns on Bot + Persistent Connection (WebSocket) and pastes the App ID and App Secret in
// Settings › Messenger apps › Lark. Taskdesk opens the app's WebSocket long connection (`pbbp2` binary frames), so
// nothing needs a public address. Only Lark users on the person's allowlist reach the agent: a new user joins by
// sending the bot a one-time code (TD-…) in a direct message (p2p). Group chats, other users and bots are ignored.
//
// Question cards come as Lark Card JSON 2.0 interactive cards with callback buttons (a press sends the choice's number
// and removes the buttons), voice notes are transcribed, photos and files are attached by path, replies quote the
// person's message, reactions use Lark's emoji types. Commands: /new, /stop, /help (or plain new / stop / help).
//
// Data per person: <data>/channels/lark/<person>/config.json (allowlist, chat id, bot name/open_id, app id) and
// secret.json (only the non-secret appId; appSecret lives in the vaults as MESSENGER_LARK_APP_SECRET).
// Plain fetch, Node's built-in WebSocket and node:zlib, plus the minimal pbbp2 Protobuf codec below — zero extra deps.
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { MEDIA_MAX, readMediaFor } from './routes/media.ts';
import { addChannelApi } from './routes/channels.ts';
import { getPerson, isMultiplayer } from './people.ts';
import { botTaken, cardOpen, claimCode, clip, dropCodes, inOrder, inbound, keyOf, linkCode, ownWords, personOfKey, registerChannel, saveFile, say, store, type Channel } from './channels.ts';

/** `names`: how each allowed user is called ("Ada Lovelace"), shown next to their open_id in Settings. */
type Config = { allow: string[]; names?: Record<string, string>; chatId: string | null; bot: string | null; botOpenId: string | null; appId: string | null };
type Secret = { appId: string; appSecret: string };
const files = store<Config, Secret>('lark', () => ({ allow: [], chatId: null, bot: null, botOpenId: null, appId: null }));

export const larkAvailable = () => process.env.TASKDESK_LARK !== 'off' && process.env.TASKDESK_DEMO !== '1';
const API = () => (process.env.TASKDESK_LARK_API || 'https://open.larksuite.com').replace(/\/+$/, '');

type State = 'off' | 'connecting' | 'connected' | 'error';
type Conn = { state: State; error?: string; stop: boolean; ws?: WebSocket; cleanup?: () => void };
const conns = new Map<string, Conn>();

/** Cached tenant_access_token per appId (valid ~2h; refreshed 2 min before expiry or on token rejection). */
const tokens = new Map<string, { token: string; expiresAt: number }>();
/** Recent event ids seen over the WebSocket, so Lark retries on slow networks do not run the agent twice. */
const seenEvents = new Set<string>();
/** Users (`<personKey>:<openId>`) whose contact lookup was already attempted, to avoid retrying missing scopes per message. */
const nameTried = new Set<string>();
/** Recent interactive cards sent (by message_id), so card.action.trigger strips buttons inline without an extra read. */
const sentCards = new Map<string, { text: string; choices: { label: string }[] }>();

export const isAppId = (v: unknown): v is string => typeof v === 'string' && /^cli_[a-zA-Z0-9]{8,48}$/.test(v.trim());
export const isAppSecret = (v: unknown): v is string => typeof v === 'string' && /^[^\s]{12,128}$/.test(v.trim());

// ---------- minimal pbbp2 Protobuf binary codec ----------
// Schema (`pbbp2` over Lark WS):
//   Header: 1=key(string), 2=value(string)
//   Frame:  1=seq_id(uint64), 2=log_id(uint64), 3=service(int32), 4=method(int32: 0=control,1=data),
//           5=headers(repeated Header), 6=payload_encoding(string), 7=payload_type(string), 8=payload(bytes), 9=log_id_new(string)

export type PbHeader = { key: string; value: string };
export type PbFrame = {
  seqId: bigint;
  logId: bigint;
  service: number;
  method: number;
  headers: PbHeader[];
  payloadEncoding?: string;
  payloadType?: string;
  payload?: Buffer;
  logIdNew?: string;
};

function writeVarint(v: bigint | number): Buffer {
  let n = BigInt.asUintN(64, BigInt(v));
  const out: number[] = [];
  do {
    let b = Number(n & 0x7fn);
    n >>= 7n;
    if (n > 0n) b |= 0x80;
    out.push(b);
  } while (n > 0n);
  return Buffer.from(out);
}

function readVarint(buf: Buffer, offset: number): [bigint, number] {
  let res = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < buf.length) {
    const b = buf[pos++];
    res |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) return [res, pos];
    shift += 7n;
    if (shift > 63n) throw new Error('pbbp2: varint too long');
  }
  throw new Error('pbbp2: truncated varint');
}

function skipField(buf: Buffer, pos: number, wire: number): number {
  if (wire === 0) return readVarint(buf, pos)[1];
  if (wire === 1) {
    if (pos + 8 > buf.length) throw new Error('pbbp2: truncated 64-bit field');
    return pos + 8;
  }
  if (wire === 2) {
    const [len, next] = readVarint(buf, pos);
    const end = next + Number(len);
    if (end > buf.length) throw new Error('pbbp2: truncated bytes field');
    return end;
  }
  if (wire === 5) {
    if (pos + 4 > buf.length) throw new Error('pbbp2: truncated 32-bit field');
    return pos + 4;
  }
  throw new Error(`pbbp2: unsupported wire type ${wire}`);
}

function writeFieldBytes(field: number, data: Buffer): Buffer {
  return Buffer.concat([writeVarint((field << 3) | 2), writeVarint(data.length), data]);
}
const writeFieldStr = (field: number, s: string) => writeFieldBytes(field, Buffer.from(s, 'utf8'));
const writeFieldVarint = (field: number, v: bigint | number) => Buffer.concat([writeVarint((field << 3) | 0), writeVarint(v)]);

function encodeHeader(h: PbHeader): Buffer {
  return Buffer.concat([writeFieldStr(1, h.key), writeFieldStr(2, h.value)]);
}

function decodeHeader(buf: Buffer): PbHeader {
  let key = '';
  let value = '';
  let pos = 0;
  while (pos < buf.length) {
    const [tag, afterTag] = readVarint(buf, pos);
    const field = Number(tag >> 3n);
    const wire = Number(tag & 7n);
    if (wire === 2 && (field === 1 || field === 2)) {
      const [len, afterLen] = readVarint(buf, afterTag);
      const end = afterLen + Number(len);
      if (end > buf.length) throw new Error('pbbp2: truncated header string');
      const s = buf.subarray(afterLen, end).toString('utf8');
      if (field === 1) key = s;
      else value = s;
      pos = end;
    } else pos = skipField(buf, afterTag, wire);
  }
  return { key, value };
}

export function encodeFrame(f: PbFrame): Buffer {
  // seq_id, log_id, service, method are proto2 required fields: always encode them even when zero.
  const parts: Buffer[] = [
    writeFieldVarint(1, f.seqId),
    writeFieldVarint(2, f.logId),
    writeFieldVarint(3, f.service),
    writeFieldVarint(4, f.method),
  ];
  for (const h of f.headers) parts.push(writeFieldBytes(5, encodeHeader(h)));
  if (f.payloadEncoding) parts.push(writeFieldStr(6, f.payloadEncoding));
  if (f.payloadType) parts.push(writeFieldStr(7, f.payloadType));
  if (f.payload && f.payload.length > 0) parts.push(writeFieldBytes(8, f.payload));
  if (f.logIdNew) parts.push(writeFieldStr(9, f.logIdNew));
  return Buffer.concat(parts);
}

export function decodeFrame(buf: Buffer): PbFrame {
  const f: PbFrame = { seqId: 0n, logId: 0n, service: 0, method: 0, headers: [] };
  let pos = 0;
  while (pos < buf.length) {
    const [tag, afterTag] = readVarint(buf, pos);
    const field = Number(tag >> 3n);
    const wire = Number(tag & 7n);
    if (wire === 0 && (field === 1 || field === 2 || field === 3 || field === 4)) {
      const [val, next] = readVarint(buf, afterTag);
      if (field === 1) f.seqId = val;
      else if (field === 2) f.logId = val;
      else if (field === 3) f.service = Number(BigInt.asIntN(32, val));
      else f.method = Number(BigInt.asIntN(32, val));
      pos = next;
    } else if (wire === 2 && field >= 5 && field <= 9) {
      const [len, afterLen] = readVarint(buf, afterTag);
      const end = afterLen + Number(len);
      if (end > buf.length) throw new Error('pbbp2: truncated frame field');
      const slice = buf.subarray(afterLen, end);
      if (field === 5) f.headers.push(decodeHeader(slice));
      else if (field === 6) f.payloadEncoding = slice.toString('utf8');
      else if (field === 7) f.payloadType = slice.toString('utf8');
      else if (field === 8) f.payload = Buffer.from(slice);
      else f.logIdNew = slice.toString('utf8');
      pos = end;
    } else pos = skipField(buf, afterTag, wire);
  }
  return f;
}

const headerVal = (headers: PbHeader[], key: string) => headers.find((h) => h.key === key)?.value ?? '';

// ---------- Lark Open API ----------

type LarkError = Error & { code?: number; status?: number; auth?: boolean };

const AUTH_ERROR_CODES = new Set([10003, 10014, 10200, 20001, 20003, 99991643, 1000040344, 1000040345]);
const TOKEN_EXPIRED_CODES = new Set([99991661, 99991663, 99991664]);

async function getToken(appId: string, appSecret: string, force = false): Promise<string> {
  const cacheKey = `${appId}:${appSecret}`;
  const cached = !force ? tokens.get(cacheKey) : undefined;
  if (cached && cached.expiresAt > Date.now()) return cached.token;
  const r = await fetch(`${API()}/open-apis/auth/v3/tenant_access_token/internal`, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
  });
  const j = (await r.json().catch(() => ({}))) as { code?: number; msg?: string; tenant_access_token?: string; expire?: number };
  if (j.code !== 0 || !j.tenant_access_token) {
    const e = new Error(`Lark auth: ${j.msg ?? r.status}`) as LarkError;
    e.code = j.code;
    e.status = r.status;
    e.auth = r.status === 401 || r.status === 403 || (typeof j.code === 'number' && AUTH_ERROR_CODES.has(j.code));
    throw e;
  }
  const ttlMs = Math.max(60_000, ((j.expire ?? 7200) - 120) * 1000);
  tokens.set(cacheKey, { token: j.tenant_access_token, expiresAt: Date.now() + ttlMs });
  return j.tenant_access_token;
}

async function call<T = Record<string, unknown>>(sec: Secret, method: string, route: string, body?: unknown, retried = false): Promise<T> {
  const token = await getToken(sec.appId, sec.appSecret, retried);
  const form = body instanceof FormData;
  const r = await fetch(`${API()}${route}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(!form && body !== undefined ? { 'content-type': 'application/json; charset=utf-8' } : {}),
    },
    body: body === undefined ? undefined : form ? body : JSON.stringify(body),
  });
  if (r.status === 429 && !retried) {
    const rawRetry = r.headers.get('retry-after');
    let retrySec = Number(rawRetry);
    if (!Number.isFinite(retrySec) && rawRetry) {
      const parsedDate = Date.parse(rawRetry);
      if (Number.isFinite(parsedDate)) retrySec = Math.ceil((parsedDate - Date.now()) / 1000);
    }
    const wait = Math.min(10_000, Math.max(1000, (Number.isFinite(retrySec) && retrySec > 0 ? retrySec : 1) * 1000));
    await new Promise((res) => setTimeout(res, wait));
    return call(sec, method, route, body, true);
  }
  const j = (await r.json().catch(() => ({}))) as { code?: number; msg?: string; data?: T } & T;
  if (typeof j.code === 'number' && TOKEN_EXPIRED_CODES.has(j.code) && !retried) {
    return call(sec, method, route, body, true);
  }
  if (!r.ok || (typeof j.code === 'number' && j.code !== 0)) {
    const shown = route.replace(/\/om_[^/?]+/g, '/…');
    const e = new Error(`Lark ${method} ${shown}: ${j.msg ?? j.code ?? r.status}`) as LarkError;
    e.code = j.code;
    e.status = r.status;
    e.auth = r.status === 401 || (typeof j.code === 'number' && AUTH_ERROR_CODES.has(j.code));
    throw e;
  }
  return (j.data !== undefined && j.data !== null ? j.data : j) as T;
}

type WsEndpoint = { URL: string; ClientConfig?: { PingInterval?: number; ReconnectCount?: number; ReconnectInterval?: number; ReconnectNonce?: number } };

async function getWsEndpoint(appId: string, appSecret: string): Promise<WsEndpoint> {
  const r = await fetch(`${API()}/callback/ws/endpoint`, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8', locale: 'en' },
    body: JSON.stringify({ AppID: appId, AppSecret: appSecret }),
  });
  const j = (await r.json().catch(() => ({}))) as { code?: number; msg?: string; data?: WsEndpoint };
  if (!r.ok || j.code !== 0 || !j.data?.URL) {
    const e = new Error(`Lark ws/endpoint: ${j.msg ?? j.code ?? r.status}`) as LarkError;
    e.code = j.code;
    e.status = r.status;
    e.auth = r.status === 401 || r.status === 403 || (typeof j.code === 'number' && AUTH_ERROR_CODES.has(j.code));
    throw e;
  }
  return j.data;
}

// ---------- text ----------

/** Markdown for Lark interactive card `markdown` element: headings become bold, images become links. */
export function toLark(md: string): string {
  const blocks: string[] = [];
  let s = md.replace(/\r/g, '').replace(/```[\s\S]*?```/g, (m) => `\u0000${blocks.push(m) - 1}\u0000`);
  s = s
    .replace(/!\[[^\]]*\]\(([^)\s]+)\)/g, '$1')
    .replace(/^#{1,6}\s+(.+)$/gm, '**$1**')
    .replace(/\n{3,}/g, '\n\n');
  return s.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => blocks[Number(i)]).trim();
}

/** Plain text from Lark messages (strips @ mentions like `@_user_1` using the event's mention list when present). */
export function fromLark(t: string, mentions: { key?: string; name?: string }[] = []): string {
  let out = t;
  for (const m of mentions) {
    if (m.key) out = out.replaceAll(m.key, m.name ? `@${m.name}` : '').trim();
  }
  return out.trim();
}

type PostLocale = { title?: string; content?: { tag?: string; text?: string; href?: string; user_name?: string; image_key?: string }[][] };

/** Extracts text and embedded image keys from a Lark rich-text (`post`) payload. */
function parsePostContent(raw: unknown): { text: string; images: string[] } {
  const doc = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  let locale: PostLocale | undefined;
  if (Array.isArray(doc.content)) locale = doc as PostLocale;
  else if (doc.en_us && typeof doc.en_us === 'object') locale = doc.en_us as PostLocale;
  else if (doc.zh_cn && typeof doc.zh_cn === 'object') locale = doc.zh_cn as PostLocale;
  else locale = Object.values(doc).find((v): v is PostLocale => !!v && typeof v === 'object' && Array.isArray((v as PostLocale).content));
  const lines: string[] = [];
  const images: string[] = [];
  if (locale?.title) lines.push(locale.title);
  for (const para of locale?.content ?? []) {
    if (!Array.isArray(para)) continue;
    let line = '';
    for (const el of para) {
      if (!el || typeof el !== 'object') continue;
      if (el.tag === 'text') line += el.text ?? '';
      else if (el.tag === 'a') line += el.text && el.href && el.text !== el.href ? `${el.text} (${el.href})` : el.href || el.text || '';
      else if (el.tag === 'at') line += el.user_name ? `@${el.user_name}` : '';
      else if (el.tag === 'img' && el.image_key) images.push(el.image_key);
    }
    if (line.trim()) lines.push(line.trim());
  }
  return { text: lines.join('\n').trim(), images };
}

/** Extracts readable text from a Lark interactive card message (Card JSON 2.0 or `/messages/:id` flattened elements). */
function parseInteractiveContent(raw: unknown): string {
  if (!raw || typeof raw !== 'object') return '';
  const doc = raw as { title?: unknown; body?: { elements?: unknown }; elements?: unknown };
  const lines: string[] = [];
  const collectEl = (el: unknown) => {
    if (!el || typeof el !== 'object') return;
    if (Array.isArray(el)) {
      let line = '';
      for (const item of el) {
        if (!item || typeof item !== 'object') continue;
        const o = item as { tag?: string; text?: string | { content?: string }; content?: string; href?: string };
        if (o.tag === 'button') continue;
        if (typeof o.content === 'string' && (o.tag === 'markdown' || o.tag === 'plain_text' || o.tag === 'lark_md')) {
          line += o.content;
        } else if (o.tag === 'a') {
          const t = typeof o.text === 'string' ? o.text : '';
          line += t && o.href && t !== o.href ? `${t} (${o.href})` : o.href || t;
        } else if (typeof o.text === 'string') {
          line += o.text;
        } else if (o.text && typeof o.text === 'object' && typeof o.text.content === 'string') {
          line += o.text.content;
        }
      }
      if (line.trim()) lines.push(line.trim());
      return;
    }
    const o = el as { tag?: string; text?: string | { content?: string }; content?: string };
    if (o.tag === 'button') return;
    if ((o.tag === 'markdown' || o.tag === 'plain_text' || o.tag === 'lark_md') && typeof o.content === 'string' && o.content.trim()) {
      lines.push(o.content.trim());
    } else if (o.tag === 'div' && o.text && typeof o.text === 'object' && typeof o.text.content === 'string' && o.text.content.trim()) {
      lines.push(o.text.content.trim());
    } else if (typeof o.text === 'string' && o.text.trim()) {
      lines.push(o.text.trim());
    } else if (typeof o.content === 'string' && o.content.trim()) {
      lines.push(o.content.trim());
    }
  };
  if (typeof doc.title === 'string' && doc.title.trim()) lines.push(doc.title.trim());
  if (Array.isArray(doc.body?.elements)) for (const el of doc.body.elements) collectEl(el);
  if (Array.isArray(doc.elements)) for (const el of doc.elements) collectEl(el);
  return lines.join('\n').trim();
}

/** Lark emoji_type names for the emoji the agent uses most; others are skipped. Keys strip \uFE0F for matching. */
const EMOJI: Record<string, string> = {
  '👍': 'THUMBSUP', '✅': 'DONE', '🔍': 'OnIt', '📅': 'CheckMark', '🛠': 'HAMMER', '😂': 'LAUGH',
  '❤': 'HEART', '🙏': 'THANKS', '👀': 'OnIt', '🎉': 'PARTY', '🔥': 'FIRE', '👌': 'OK', '🤔': 'THINKING',
  '💡': 'SMART', '⏳': 'COFFEE', '😊': 'SMILE', '🙂': 'SLIGHT', '👏': 'APPLAUSE',
  '❌': 'CrossMark', '💪': 'MUSCLE',
};
export const reactionType = (emoji: string) => EMOJI[emoji.replace(/\uFE0F/g, '')] ?? null;

// ---------- state ----------

export type LarkStatus = { available: boolean; state: State; bot: string | null; allow: string[]; names: Record<string, string>; linked: boolean; error?: string; code?: string; link?: string; until?: number };

const isLinked = (person: string | null) => !!files.secret(person)?.appSecret && files.read(person).allow.length > 0;

export function larkStatus(person: string | null): LarkStatus {
  const cfg = files.read(person);
  const c = conns.get(keyOf(person));
  return {
    available: larkAvailable(),
    state: c?.state ?? 'off',
    bot: cfg.bot,
    allow: cfg.allow,
    names: Object.fromEntries(cfg.allow.map((a) => [a, cfg.names?.[a] ?? ''])),
    linked: isLinked(person),
    ...(c?.error ? { error: c.error } : {}),
  };
}

/** Saves the App ID and App Secret after Lark accepts them and returns the bot info. */
export async function setTokens(person: string | null, appId: unknown, appSecret: unknown): Promise<LarkStatus> {
  if (!larkAvailable()) throw new Error('Lark is off on this server (TASKDESK_LARK=off).');
  if (!isAppId(appId)) throw new Error('Paste the App ID (it starts with cli_), from Credentials & Basic Info in your Lark app.');
  if (!isAppSecret(appSecret)) throw new Error('Paste the App Secret, from Credentials & Basic Info in your Lark app.');
  const id = appId.trim();
  const sec = appSecret.trim();
  const cred: Secret = { appId: id, appSecret: sec };
  let botInfo: { bot?: { app_name?: string; open_id?: string; activate_status?: number } };
  try {
    // Lark's /bot/v3/info returns `{ code: 0, bot: { app_name, open_id, activate_status } }` at top level.
    botInfo = await call<{ bot?: { app_name?: string; open_id?: string; activate_status?: number } }>(cred, 'GET', '/open-apis/bot/v3/info');
  } catch (e) {
    const err = e as LarkError;
    if (err.auth) throw new Error('Lark refused the App ID or App Secret. Copy both again from Credentials & Basic Info.');
    throw err;
  }
  const botName = botInfo.bot?.app_name?.trim() || id;
  const botOpenId = botInfo.bot?.open_id?.trim() || '';
  if (!botOpenId) throw new Error('Turn on the Bot feature in your Lark app (Add Features › Bot) first.');
  if (botTaken(files, person, (c) => c.appId === id || (!!botOpenId && c.botOpenId === botOpenId))) {
    throw new Error('Someone else on this server connected this Lark app already. Make an app of your own.');
  }
  const prev = files.secret(person);
  stop(person);
  if (prev && (prev.appId !== id || prev.appSecret !== sec)) tokens.delete(`${prev.appId}:${prev.appSecret}`);
  files.setSecret(person, cred);
  files.write(person, { appId: id, bot: botName, botOpenId });
  void connect(person);
  await waitUp(person);
  return larkStatus(person);
}

/** A one-time code the person sends the bot in a direct message; that Lark user may write then. */
export function larkLink(person: string | null): LarkStatus {
  const cfg = files.read(person);
  if (!cfg.bot || !files.secret(person)?.appSecret) throw new Error('Add the App ID and App Secret first.');
  const { code, until } = linkCode(person, 'lark');
  const link = cfg.appId ? `https://applink.larksuite.com/client/bot/open?appId=${encodeURIComponent(cfg.appId)}` : undefined;
  return { ...larkStatus(person), code, until, ...(link ? { link } : {}) };
}

/** Who may write (Lark user open_ids, ou_…); the person only. */
export function setLarkAllow(person: string | null, ids: unknown): LarkStatus {
  const list = (Array.isArray(ids) ? ids : [ids]).map((x) => String(x ?? '').trim());
  if (list.some((x) => !/^ou_[a-zA-Z0-9]{10,64}$/.test(x))) throw new Error('Lark user Open IDs start with ou_ (e.g. ou_0123456789abcdef). Linking with a code is easier.');
  files.write(person, { allow: [...new Set(list)] });
  return larkStatus(person);
}

/** Forgets the credentials and who may write, and stops. */
export function larkUnlink(person: string | null): LarkStatus {
  stop(person);
  dropCodes(person, 'lark');
  const sec = files.secret(person);
  if (sec) tokens.delete(`${sec.appId}:${sec.appSecret}`);
  files.setSecret(person, null);
  files.write(person, { bot: null, botOpenId: null, appId: null, allow: [], names: {}, chatId: null });
  const prefix = `${keyOf(person)}:`;
  for (const k of nameTried) if (k.startsWith(prefix)) nameTried.delete(k);
  conns.delete(keyOf(person));
  return larkStatus(person);
}

function stop(person: string | null) {
  const c = conns.get(keyOf(person));
  if (!c) return;
  c.stop = true;
  try {
    c.ws?.close();
  } catch {
    // already closed
  }
  c.cleanup?.();
}

async function waitUp(person: string | null) {
  for (let i = 0; i < 40; i++) {
    const s = conns.get(keyOf(person))?.state;
    if (s === 'connected' || s === 'error') return;
    await new Promise((r) => setTimeout(r, 250));
  }
}

// ---------- WebSocket long connection ----------

type ChunkEntry = { parts: (Buffer | undefined)[]; received: number; at: number };
type LarkEventEnvelope = {
  schema?: string;
  header?: { event_id?: string; event_type?: string };
  event?: Record<string, unknown>;
};

async function connect(person: string | null) {
  const key = keyOf(person);
  const sec = files.secret(person);
  if (!sec?.appId || !sec?.appSecret) return;
  const conn: Conn = { state: 'connecting', stop: false };
  conns.set(key, conn);
  let tries = 0;
  let seq = 0;
  while (!conn.stop) {
    try {
      const ep = await getWsEndpoint(sec.appId, sec.appSecret);
      if (conn.stop) break;
      const service = Number(new URL(ep.URL).searchParams.get('service_id') || 0);
      let pingMs = Math.max(5_000, (ep.ClientConfig?.PingInterval ?? 120) * 1000);
      const chunksMap = new Map<string, ChunkEntry>();
      await new Promise<void>((resolve) => {
        const ws = new WebSocket(ep.URL);
        ws.binaryType = 'arraybuffer';
        conn.ws = ws;
        let pingTimer: NodeJS.Timeout | undefined;
        let quiet: NodeJS.Timeout | undefined;
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(handshake);
          clearTimeout(quiet);
          clearInterval(pingTimer);
          if (conn.ws === ws) conn.ws = undefined;
          if (conn.cleanup === finish) conn.cleanup = undefined;
          resolve();
        };
        conn.cleanup = finish;
        const drop = () => {
          try {
            ws.close();
          } catch {
            // already closed
          }
          setTimeout(finish, 5_000).unref();
        };
        const handshake = setTimeout(drop, 30_000);
        handshake.unref();
        const alive = () => {
          clearTimeout(quiet);
          quiet = setTimeout(drop, Math.max(3 * pingMs, 5 * 60_000));
          quiet.unref();
        };
        const sendFrame = (f: PbFrame) => ws.send(new Uint8Array(encodeFrame(f)));
        const sendPing = () => {
          if (conn.stop || ws.readyState !== WebSocket.OPEN) return;
          sendFrame({ seqId: BigInt(++seq), logId: 0n, service, method: 0, headers: [{ key: 'type', value: 'ping' }] });
        };
        const resetPing = (ms: number) => {
          const next = Math.max(5_000, ms);
          if (pingTimer && next === pingMs) return;
          pingMs = next;
          clearInterval(pingTimer);
          pingTimer = setInterval(sendPing, pingMs);
          pingTimer.unref();
        };
        ws.onopen = () => {
          clearTimeout(handshake);
          if (conn.stop) return drop();
          conn.state = 'connected';
          conn.error = undefined;
          tries = 0;
          alive();
          sendPing();
          resetPing(pingMs);
          console.log(`[lark] ${key}: connected as ${files.read(person).bot}`);
        };
        ws.onmessage = (m) => {
          if (conn.stop) return drop();
          alive();
          const raw = m.data instanceof ArrayBuffer ? Buffer.from(m.data) : Buffer.isBuffer(m.data) ? m.data : Buffer.from(String(m.data));
          let frame: PbFrame;
          try {
            frame = decodeFrame(raw);
          } catch {
            return;
          }
          const ftype = headerVal(frame.headers, 'type');
          if (frame.method === 0) {
            if (ftype === 'pong' && frame.payload?.length) {
              try {
                const cfg = JSON.parse(frame.payload.toString('utf8')) as { PingInterval?: number };
                if (typeof cfg.PingInterval === 'number' && cfg.PingInterval > 0) resetPing(cfg.PingInterval * 1000);
              } catch {
                // ignore malformed pong
              }
            }
            return;
          }
          if (frame.method !== 1) return;
          const payload = reassemble(chunksMap, frame);
          if (!payload) return;
          let bodyBuf = payload;
          if (frame.payloadEncoding === 'gzip') {
            try {
              bodyBuf = gunzipSync(payload, { maxOutputLength: 16 * 1024 * 1024 });
            } catch {
              return;
            }
          }
          let env: LarkEventEnvelope;
          try {
            env = JSON.parse(bodyBuf.toString('utf8')) as LarkEventEnvelope;
          } catch {
            return;
          }
          const t0 = Date.now();
          let ackBody: Record<string, unknown> = { code: 200 };
          const isCard = ftype === 'card' || env.header?.event_type === 'card.action.trigger';
          if (isCard) {
            const cardResp = handleCard(person, env);
            if (Object.keys(cardResp).length) ackBody = { code: 200, data: Buffer.from(JSON.stringify(cardResp)).toString('base64') };
          } else {
            void inOrder(`lark:${key}`, () => handleEvent(person, sec, env)).catch((e) => console.error(`[lark] ${key}: ${(e as Error).message}`));
          }
          // Lark requires the ACK frame with biz_rt within 3 seconds, else it retries the event/card callback.
          const ackFrame: PbFrame = {
            seqId: frame.seqId,
            logId: frame.logId,
            service: frame.service,
            method: frame.method,
            headers: [...frame.headers, { key: 'biz_rt', value: String(Date.now() - t0) }],
            payload: Buffer.from(JSON.stringify(ackBody), 'utf8'),
          };
          if (ws.readyState === WebSocket.OPEN) sendFrame(ackFrame);
        };
        ws.onclose = () => finish();
        ws.onerror = () => {
          if (!conn.stop) console.error(`[lark] ${key}: WebSocket error`);
          drop();
        };
      });
    } catch (e) {
      if (conn.stop) break;
      const err = e as LarkError;
      if (err.auth) {
        conn.state = 'error';
        conn.error = 'Lark refused the App ID or App Secret. Add them again.';
        console.error(`[lark] ${key}: credentials refused`);
        return;
      }
      console.error(`[lark] ${key}: ${err.message}`);
    }
    if (conn.stop) break;
    conn.state = 'connecting';
    tries++;
    await new Promise((r) => setTimeout(r, Math.min(60_000, 1000 * 2 ** Math.min(tries, 6))));
  }
  conn.state = 'off';
}

function reassemble(map: Map<string, ChunkEntry>, frame: PbFrame): Buffer | null {
  const payload = frame.payload ?? Buffer.alloc(0);
  const sumRaw = headerVal(frame.headers, 'sum');
  if (!sumRaw) return payload;
  const sum = Number(sumRaw);
  const seqRaw = headerVal(frame.headers, 'seq');
  const seq = seqRaw ? Number(seqRaw) : 0;
  if (!Number.isInteger(sum) || sum < 1 || sum > 256) return null;
  if (sum === 1) return payload;
  const msgId = headerVal(frame.headers, 'message_id');
  if (!msgId || !Number.isInteger(seq) || seq < 0 || seq >= sum) return null;
  const now = Date.now();
  for (const [k, v] of map) if (now - v.at > 30_000) map.delete(k);
  const existing = map.get(msgId);
  if (existing && existing.parts.length !== sum) {
    map.delete(msgId);
    return null;
  }
  const entry = existing ?? { parts: new Array<Buffer | undefined>(sum), received: 0, at: now };
  if (!entry.parts[seq]) {
    entry.parts[seq] = payload;
    entry.received++;
  }
  entry.at = now;
  map.set(msgId, entry);
  if (entry.received < sum) return null;
  map.delete(msgId);
  return Buffer.concat(entry.parts.map((p) => p ?? Buffer.alloc(0)));
}

function allowed(person: string | null, openId: string | undefined, text: string): 'yes' | 'joined' | 'no' {
  if (!openId) return 'no';
  const cfg = files.read(person);
  if (openId === cfg.botOpenId) return 'no';
  if (cfg.allow.includes(openId)) return 'yes';
  if (claimCode('lark', person, text)) {
    files.write(person, { allow: [...cfg.allow, openId] });
    return 'joined';
  }
  return 'no';
}

/** The user's display name, kept for Settings (best-effort; contact permission is optional). */
async function rememberName(person: string | null, sec: Secret, openId: string) {
  const r = await call<{ user?: { name?: string; en_name?: string } }>(sec, 'GET', `/open-apis/contact/v3/users/${encodeURIComponent(openId)}?user_id_type=open_id`).catch(() => null);
  const name = r?.user?.name || r?.user?.en_name || '';
  const cfg = files.read(person);
  if (name && cfg.names?.[openId] !== name) files.write(person, { names: { ...cfg.names, [openId]: name } });
}

const asCommand = (t: string) => (/^\/?(new|neu|stop|help|start)$/i.test(t.trim()) ? `/${t.trim().replace(/^\//, '').toLowerCase()}` : t);

function rememberEvent(id?: string): boolean {
  if (!id) return true;
  if (seenEvents.has(id)) return false;
  seenEvents.add(id);
  if (seenEvents.size > 2000) seenEvents.delete(seenEvents.values().next().value!);
  return true;
}

function handleCard(person: string | null, env: LarkEventEnvelope): Record<string, unknown> {
  if (!rememberEvent(env.header?.event_id)) return {};
  const ev = (env.event ?? {}) as {
    operator?: { open_id?: string };
    action?: { value?: { card?: string; pick?: string } | string };
    context?: { open_message_id?: string; open_chat_id?: string };
  };
  const openId = ev.operator?.open_id;
  const val = ev.action?.value;
  const raw = typeof val === 'string' ? val : val?.card ? `${val.card}:${val.pick ?? ''}` : String(val?.pick ?? '');
  const pick = /^(?:([\w-]{1,40}):)?(\d{1,2})$/.exec(raw);
  if (allowed(person, openId, '') !== 'yes' || !pick) return {};
  const msgId = ev.context?.open_message_id;
  const cardId = pick[1];
  const idx = Number(pick[2]);
  const open = !cardId || cardOpen(person, cardId);
  const cached = msgId ? sentCards.get(msgId) : undefined;
  if (msgId) sentCards.delete(msgId);
  void inOrder(`lark:${keyOf(person)}`, () => inbound(person, 'lark', { text: pick[2], pick: true, ...(cardId ? { card: cardId } : {}) })).catch((e) =>
    console.error(`[lark] ${keyOf(person)}: ${(e as Error).message}`),
  );
  if (cached) {
    const chosen = open ? cached.choices[idx - 1]?.label : undefined;
    const content = chosen ? `${cached.text}\n\n✓ **${chosen}**` : cached.text;
    return {
      card: { type: 'raw', data: { schema: '2.0', config: { update_multi: true }, body: { elements: [{ tag: 'markdown', content }] } } },
    };
  }
  return {};
}

type LarkMsgEvent = {
  sender?: { sender_type?: string; sender_id?: { open_id?: string } };
  message?: {
    message_id?: string;
    parent_id?: string;
    chat_id?: string;
    chat_type?: string;
    message_type?: string;
    content?: string;
    mentions?: { key?: string; name?: string }[];
  };
};

const MAX_DOWNLOAD = 100_000_000;

async function downloadResource(sec: Secret, messageId: string, fileKey: string, type: 'image' | 'file', retried = false): Promise<Buffer | null> {
  const token = await getToken(sec.appId, sec.appSecret, retried);
  const r = await fetch(`${API()}/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/resources/${encodeURIComponent(fileKey)}?type=${type}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (r.status === 401 && !retried) return downloadResource(sec, messageId, fileKey, type, true);
  if (!r.ok) {
    if (!retried && (r.headers.get('content-type') ?? '').includes('application/json')) {
      const j = (await r.json().catch(() => ({}))) as { code?: number };
      if (typeof j.code === 'number' && TOKEN_EXPIRED_CODES.has(j.code)) return downloadResource(sec, messageId, fileKey, type, true);
    }
    return null;
  }
  const len = Number(r.headers.get('content-length') || 0);
  if (len > MAX_DOWNLOAD) return null;
  if (!r.body) {
    const buf = Buffer.from(await r.arrayBuffer());
    return buf.length <= MAX_DOWNLOAD ? buf : null;
  }
  const reader = r.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_DOWNLOAD) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total);
}

async function quotedText(sec: Secret, parentId: string): Promise<string | undefined> {
  const r = await call<{ items?: { body?: { content?: string }; msg_type?: string }[] }>(sec, 'GET', `/open-apis/im/v1/messages/${encodeURIComponent(parentId)}`).catch(() => null);
  const item = r?.items?.[0];
  if (item?.body?.content) {
    try {
      const parsed = JSON.parse(item.body.content) as { text?: string };
      if (item.msg_type === 'text' && parsed.text) return parsed.text.trim();
      if (item.msg_type === 'post') return parsePostContent(parsed).text || undefined;
      if (item.msg_type === 'interactive') return parseInteractiveContent(parsed) || sentCards.get(parentId)?.text || undefined;
    } catch {
      // ignore non-text quote
    }
  }
  return sentCards.get(parentId)?.text || undefined;
}

function rememberNameTry(key: string) {
  if (nameTried.has(key)) return;
  nameTried.add(key);
  if (nameTried.size > 2000) nameTried.delete(nameTried.values().next().value!);
}

async function handleEvent(person: string | null, sec: Secret, env: LarkEventEnvelope) {
  if (!rememberEvent(env.header?.event_id)) return;
  if (env.header?.event_type !== 'im.message.receive_v1') return;
  const ev = (env.event ?? {}) as LarkMsgEvent;
  const m = ev.message;
  const openId = ev.sender?.sender_id?.open_id;
  if (!m?.message_id || !m.chat_id || ev.sender?.sender_type === 'app' || m.chat_type !== 'p2p') return;

  let text = '';
  let postImages: string[] = [];
  let parsed: Record<string, unknown> = {};
  try {
    parsed = m.content ? (JSON.parse(m.content) as Record<string, unknown>) : {};
  } catch {
    parsed = {};
  }

  if (m.message_type === 'text') {
    text = fromLark(String(parsed.text ?? ''), m.mentions ?? []);
  } else if (m.message_type === 'post') {
    const post = parsePostContent(parsed);
    text = fromLark(post.text, m.mentions ?? []);
    postImages = post.images;
  } else if (m.message_type === 'image') {
    if (typeof parsed.image_key !== 'string') return;
  } else if (m.message_type === 'audio' || m.message_type === 'file' || m.message_type === 'media') {
    if (typeof parsed.file_key !== 'string') return;
  } else {
    return;
  }

  // Authorize before downloading or writing any attachments to disk.
  const who = allowed(person, openId, text);
  if (who === 'no') {
    console.log(`[lark] ${keyOf(person)}: ignored a message from a user not on the allowlist`);
    return;
  }
  files.write(person, { chatId: m.chat_id });
  const tryKey = openId ? `${keyOf(person)}:${openId}` : '';
  if (who === 'joined') {
    if (openId) {
      rememberNameTry(tryKey);
      void rememberName(person, sec, openId);
    }
    return say(person, ownWords(person, 'Linked. This chat is your Taskdesk agent now. Write to start. /help shows the commands.'), [], { via: larkChannel });
  }
  if (openId && !files.read(person).names?.[openId] && !nameTried.has(tryKey)) {
    rememberNameTry(tryKey);
    void rememberName(person, sec, openId);
  }

  const filesGot: string[] = [];
  let audio: Buffer | undefined;
  if (m.message_type === 'post') {
    for (const imgKey of postImages) {
      const buf = await downloadResource(sec, m.message_id, imgKey, 'image');
      if (buf) filesGot.push(saveFile(buf, `lark-${imgKey}.png`, 'lk', person));
    }
  } else if (m.message_type === 'image' && typeof parsed.image_key === 'string') {
    const buf = await downloadResource(sec, m.message_id, parsed.image_key, 'image');
    if (buf) filesGot.push(saveFile(buf, `lark-${m.message_id}.png`, 'lk', person));
  } else if (m.message_type === 'audio' && typeof parsed.file_key === 'string') {
    const buf = await downloadResource(sec, m.message_id, parsed.file_key, 'file');
    if (buf) audio = buf;
  } else if ((m.message_type === 'file' || m.message_type === 'media') && typeof parsed.file_key === 'string') {
    const buf = await downloadResource(sec, m.message_id, parsed.file_key, 'file');
    if (buf) filesGot.push(saveFile(buf, String(parsed.file_name || `lark-${m.message_id}`), 'lk', person));
  }

  const quoted = m.parent_id ? await quotedText(sec, m.parent_id) : undefined;
  await inbound(person, 'lark', { text: asCommand(text), audio, files: filesGot, quoted, native: { chatId: m.chat_id, messageId: m.message_id } });
}

// ---------- the adapter ----------

const IMAGE = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);
const FILE_TYPES: Record<string, string> = { '.pdf': 'pdf', '.doc': 'doc', '.docx': 'doc', '.xls': 'xls', '.xlsx': 'xls', '.ppt': 'ppt', '.pptx': 'ppt' };
const LARK_IMAGE_MAX = Math.min(MEDIA_MAX, 10 * 1024 * 1024);
const LARK_FILE_MAX = Math.min(MEDIA_MAX, 30 * 1024 * 1024);

function buildCard(text: string, choices?: { label: string }[], cardId?: string) {
  const elements: Record<string, unknown>[] = [{ tag: 'markdown', content: text }];
  if (choices?.length) {
    for (const [n, c] of choices.slice(0, 20).entries()) {
      elements.push({
        tag: 'button',
        text: { tag: 'plain_text', content: clip(`${n + 1}. ${c.label}`, 64) },
        type: n === 0 ? 'primary' : 'default',
        behaviors: [{ type: 'callback', value: { ...(cardId ? { card: cardId } : {}), pick: String(n + 1) } }],
      });
    }
  }
  return { schema: '2.0', config: { update_multi: true }, body: { elements } };
}

export const larkChannel: Channel = {
  id: 'lark',
  label: 'Lark',
  available: larkAvailable,
  live: (person) => conns.get(keyOf(person))?.state === 'connected' && isLinked(person) && !!files.read(person).chatId,
  linked: isLinked,
  format: toLark,
  maxLen: 3500,
  buttons: true,
  async send(person, msg) {
    const sec = files.secret(person);
    const chat = files.read(person).chatId;
    if (!sec || !chat) return;
    const q = msg.quote as { chatId?: string; messageId?: string } | undefined;
    for (const [i, part] of msg.parts.entries()) {
      const last = i === msg.parts.length - 1;
      const choices = last && msg.choices?.length ? msg.choices : undefined;
      const card = buildCard(part, choices, msg.card);
      const content = JSON.stringify(card);
      const useReply = i === 0 && !!q?.messageId && q.chatId === chat;
      const sendDirect = () => call<{ message_id?: string }>(sec, 'POST', '/open-apis/im/v1/messages?receive_id_type=chat_id', { receive_id: chat, msg_type: 'interactive', content });
      let sent: { message_id?: string };
      if (useReply) {
        try {
          sent = await call<{ message_id?: string }>(sec, 'POST', `/open-apis/im/v1/messages/${encodeURIComponent(q.messageId!)}/reply`, { msg_type: 'interactive', content });
        } catch (e) {
          if ((e as LarkError).auth) throw e;
          sent = await sendDirect();
        }
      } else {
        sent = await sendDirect();
      }
      if (choices && sent?.message_id) {
        sentCards.set(sent.message_id, { text: part, choices });
        if (sentCards.size > 200) sentCards.delete(sentCards.keys().next().value!);
      }
    }
    for (const f of msg.media) {
      const ext = path.extname(f).toLowerCase();
      const data = readMediaFor(person, f, IMAGE.has(ext) ? LARK_IMAGE_MAX : LARK_FILE_MAX);
      if (!data) continue;
      if (IMAGE.has(ext)) {
        const fd = new FormData();
        fd.append('image_type', 'message');
        fd.append('image', new Blob([data]), path.basename(f));
        const up = await call<{ image_key?: string }>(sec, 'POST', '/open-apis/im/v1/images', fd);
        if (up.image_key) await call(sec, 'POST', '/open-apis/im/v1/messages?receive_id_type=chat_id', { receive_id: chat, msg_type: 'image', content: JSON.stringify({ image_key: up.image_key }) });
      } else {
        const fd = new FormData();
        fd.append('file_type', FILE_TYPES[ext] ?? 'stream');
        fd.append('file_name', path.basename(f));
        fd.append('file', new Blob([data]), path.basename(f));
        const up = await call<{ file_key?: string }>(sec, 'POST', '/open-apis/im/v1/files', fd);
        if (up.file_key) await call(sec, 'POST', '/open-apis/im/v1/messages?receive_id_type=chat_id', { receive_id: chat, msg_type: 'file', content: JSON.stringify({ file_key: up.file_key }) });
      }
    }
  },
  async react(person, native, emoji) {
    const sec = files.secret(person);
    const n = native as { messageId?: string } | undefined;
    if (!sec || !n?.messageId) throw new Error('Lark is not connected');
    const emojiType = emoji ? reactionType(emoji) : null;
    if (!emojiType) return;
    await call(sec, 'POST', `/open-apis/im/v1/messages/${encodeURIComponent(n.messageId)}/reactions`, { reaction_type: { emoji_type: emojiType } }).catch((e: LarkError) => {
      // Ignore duplicate or unsupported reaction errors rather than failing the turn.
      if (e.code !== 231001 && e.code !== 231002) throw e;
    });
  },
};
registerChannel(larkChannel);

export function startLark() {
  if (!larkAvailable()) return;
  for (const k of files.people()) {
    const p = personOfKey(k);
    if (p === null || !isMultiplayer() || getPerson(p)) void connect(p);
  }
}

addChannelApi('lark', {
  available: larkAvailable,
  status: larkStatus,
  setup: (person, body) => setTokens(person, body.appId, body.appSecret),
  link: larkLink,
  allow: setLarkAllow,
  unlink: larkUnlink,
});
