// The Lark adapter against a fake Lark Open Platform (REST API + pbbp2 WebSocket long connection):
// Protobuf frame codec, chunked/gzip frames, ping/pong, connecting the app, linking a user with a one-time code,
// strangers and group chats ignored, Card JSON 2.0 buttons and card.action.trigger callbacks, media, reactions, Disconnect.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { WebSocketServer, type WebSocket } from 'ws';
import { until } from './testuntil.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'td-lk-'));
fs.mkdirSync(path.join(dir, 'data', 'events'), { recursive: true });
process.env.TASKDESK_DATA = path.join(dir, 'data');
process.env.TASKDESK_SECRETS_DIR = path.join(dir, 'secrets');
process.env.HOME = dir;
process.env.TASKDESK_MOBILE = '0';
process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:9';
process.env.ANTHROPIC_API_KEY = 'test-no-key';
delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
delete process.env.OPENAI_API_KEY;
delete process.env.OPENROUTER_API_KEY;

const APP_ID = ['cli', 'a1b2c3d4e5f60001'].join('_');
const APP_SECRET = ['test', 'lark', 'secret', '000011112222'].join('-');
const TOKEN = ['t', 'lark', 'token', '00001111'].join('-');
const BOT_OPEN = ['ou', 'bot0000000000001'].join('_');
const ADA = ['ou', 'ada0000000000001'].join('_');
const ZED = ['ou', 'zed0000000000002'].join('_');
const CHAT = ['oc', 'chat000000000001'].join('_');

type Call = { method: string; route: string; body: unknown };
const calls: Call[] = [];
const wsFrames: Buffer[] = [];
let sock: WebSocket | null = null;
let botEnabled = true;
let currentToken = TOKEN;
let tokenGen = 0;
let failNextCall = false;
let endpointTransientOnce = false;

const api = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (d: Buffer) => chunks.push(d));
  req.on('end', () => {
    const raw = Buffer.concat(chunks);
    const route = req.url ?? '';
    const ct = req.headers['content-type'] ?? '';
    let body: unknown = {};
    if (ct.includes('application/json') && raw.length) body = JSON.parse(raw.toString('utf8'));
    else if (ct.includes('multipart/form-data')) body = { multipart: raw.toString('latin1') };
    calls.push({ method: req.method ?? 'GET', route, body });
    const send = (j: unknown, status = 200) => {
      res.statusCode = status;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(j));
    };

    if (route === '/open-apis/auth/v3/tenant_access_token/internal') {
      const b = body as { app_id?: string; app_secret?: string };
      if (b.app_id !== APP_ID || b.app_secret !== APP_SECRET) return send({ code: 10014, msg: 'app secret invalid' });
      return send({ code: 0, msg: 'ok', tenant_access_token: currentToken, expire: 7200 });
    }
    if (route === '/callback/ws/endpoint') {
      const b = body as { AppID?: string; AppSecret?: string };
      if (b.AppID !== APP_ID || b.AppSecret !== APP_SECRET) return send({ code: 1000040345, msg: 'invalid credentials' });
      if (endpointTransientOnce) {
        endpointTransientOnce = false;
        return send({ code: 1000040343, msg: 'system busy' });
      }
      return send({ code: 0, msg: 'ok', data: { URL: `ws://127.0.0.1:${port}/ws?service_id=42`, ClientConfig: { PingInterval: 60 } } });
    }
    if (failNextCall) {
      failNextCall = false;
      currentToken = `${TOKEN}-${++tokenGen}`;
      return send({ code: 99991663, msg: 'token expired' }, 401);
    }
    if (req.headers.authorization !== `Bearer ${currentToken}`) return send({ code: 99991663, msg: 'invalid token' }, 401);

    if (route === '/open-apis/bot/v3/info') {
      return send({ code: 0, msg: 'ok', bot: botEnabled ? { app_name: 'Taskdesk Bot', open_id: BOT_OPEN, activate_status: 2 } : {} });
    }
    if (route.startsWith(`/open-apis/contact/v3/users/${ADA}`)) {
      return send({ code: 0, data: { user: { name: 'Ada Lovelace', en_name: 'Ada Lovelace' } } });
    }
    if (route.startsWith(`/open-apis/contact/v3/users/${ZED}`)) {
      return send({ code: 41050, msg: 'no permission' }, 403);
    }
    if (route === '/open-apis/im/v1/messages/om_card_parent') {
      return send({
        code: 0,
        data: {
          items: [
            {
              msg_type: 'interactive',
              body: {
                content: JSON.stringify({
                  schema: '2.0',
                  body: {
                    elements: [
                      { tag: 'markdown', content: 'Previous agent reply' },
                      { tag: 'button', text: { tag: 'plain_text', content: '1. Yes' } },
                    ],
                  },
                }),
              },
            },
          ],
        },
      });
    }
    if (route === '/open-apis/im/v1/messages/om_card_flat') {
      return send({
        code: 0,
        data: {
          items: [
            {
              msg_type: 'interactive',
              body: { content: JSON.stringify({ title: 'Summary', elements: [[{ tag: 'text', text: 'Line one' }]] }) },
            },
          ],
        },
      });
    }
    if (route === '/open-apis/im/v1/messages/om_recalled/reply') {
      return send({ code: 230011, msg: 'message recalled' }, 400);
    }
    if (route === '/open-apis/im/v1/messages?receive_id_type=chat_id' || /^\/open-apis\/im\/v1\/messages\/[^/]+\/reply$/.test(route)) {
      return send({ code: 0, data: { message_id: `om_out_${calls.length}` } });
    }
    if (route === '/open-apis/im/v1/images') return send({ code: 0, data: { image_key: 'img_up_1' } });
    if (route === '/open-apis/im/v1/files') return send({ code: 0, data: { file_key: 'file_up_1' } });
    if (/^\/open-apis\/im\/v1\/messages\/[^/]+\/reactions$/.test(route)) return send({ code: 0, data: { reaction_id: 'rx_1' } });
    if (route.includes('/resources/img_in_1')) {
      res.setHeader('content-type', 'image/png');
      return res.end(Buffer.from('PNGDATA'));
    }
    if (route.includes('/resources/aud_in_1')) {
      res.setHeader('content-type', 'audio/ogg');
      return res.end(Buffer.from('AUDIODATA'));
    }
    return send({ code: 0, data: {} });
  });
});

const wss = new WebSocketServer({ server: api, path: '/ws' });
wss.on('connection', (ws) => {
  sock = ws;
  ws.on('message', (data) => {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
    wsFrames.push(buf);
    const f = lk.decodeFrame(buf);
    if (f.method === 0 && f.headers.some((h) => h.key === 'type' && h.value === 'ping')) {
      ws.send(
        lk.encodeFrame({
          seqId: f.seqId,
          logId: f.logId,
          service: f.service,
          method: 0,
          headers: [{ key: 'type', value: 'pong' }],
          payload: Buffer.from(JSON.stringify({ PingInterval: 90 }), 'utf8'),
        }),
      );
    }
  });
});

await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
const port = (api.address() as { port: number }).port;
process.env.TASKDESK_LARK_API = `http://127.0.0.1:${port}`;

const lk = await import('./lark.ts');
const channels = await import('./channels.ts');
const store = await import('./store.ts');
const runner = await import('./runner.ts');

const stopAllTasks = () => {
  for (const t of store.listTasks()) runner.stop(t.id);
};

after(() => {
  stopAllTasks();
  lk.larkUnlink(null);
  wss.close();
  api.close();
});

let seq = 0;
function sendWsEvent(payloadObj: unknown, opts: { type?: string; gzip?: boolean; chunked?: boolean; msgId?: string } = {}) {
  const raw = Buffer.from(JSON.stringify(payloadObj), 'utf8');
  const data = opts.gzip ? gzipSync(raw) : raw;
  const ftype = opts.type ?? 'event';
  const msgId = opts.msgId ?? `m_${++seq}`;
  if (opts.chunked && data.length > 10) {
    const mid = Math.floor(data.length / 2);
    const parts = [data.subarray(0, mid), data.subarray(mid)];
    parts.forEach((p, idx) => {
      sock!.send(
        lk.encodeFrame({
          seqId: BigInt(seq),
          logId: BigInt(seq),
          service: 42,
          method: 1,
          headers: [
            { key: 'type', value: ftype },
            { key: 'message_id', value: msgId },
            { key: 'sum', value: '2' },
            { key: 'seq', value: String(idx) },
          ],
          ...(opts.gzip ? { payloadEncoding: 'gzip' } : {}),
          payload: p,
        }),
      );
    });
    return;
  }
  sock!.send(
    lk.encodeFrame({
      seqId: BigInt(++seq),
      logId: BigInt(seq),
      service: 42,
      method: 1,
      headers: [
        { key: 'type', value: ftype },
        { key: 'message_id', value: msgId },
      ],
      ...(opts.gzip ? { payloadEncoding: 'gzip' } : {}),
      payload: data,
    }),
  );
}

const dm = (openId: string, text: string, extra: { chatType?: string; messageType?: string; content?: string; senderType?: string; eventId?: string; parentId?: string } = {}) =>
  sendWsEvent({
    schema: '2.0',
    header: { event_id: extra.eventId ?? `ev_${++seq}`, event_type: 'im.message.receive_v1' },
    event: {
      sender: { sender_type: extra.senderType ?? 'user', sender_id: { open_id: openId } },
      message: {
        message_id: `om_in_${seq}`,
        ...(extra.parentId ? { parent_id: extra.parentId } : {}),
        chat_id: CHAT,
        chat_type: extra.chatType ?? 'p2p',
        message_type: extra.messageType ?? 'text',
        content: extra.content ?? JSON.stringify({ text }),
      },
    },
  });

const posted = () => calls.filter((c) => c.method === 'POST' && c.route.includes('/open-apis/im/v1/messages'));

function uploadCount(): number {
  const root = path.join(dir, 'data', 'uploads');
  if (!fs.existsSync(root)) return 0;
  let total = 0;
  const walk = (p: string) => {
    for (const e of fs.readdirSync(p, { withFileTypes: true })) {
      const full = path.join(p, e.name);
      if (e.isDirectory()) walk(full);
      else total++;
    }
  };
  walk(root);
  return total;
}

function chatLogText(): string {
  const chatRoot = path.join(dir, 'data', 'whatsapp', 'local', 'chat');
  if (!fs.existsSync(chatRoot)) return '';
  return fs
    .readdirSync(chatRoot)
    .filter((f) => f.endsWith('.jsonl'))
    .flatMap((f) => fs.readFileSync(path.join(chatRoot, f), 'utf8').trim().split('\n').filter(Boolean))
    .map((line) => (JSON.parse(line) as { text?: string }).text ?? '')
    .join('\n---\n');
}

test('pbbp2 binary codec round-trips frames, 64-bit ints, proto2 required zeros, headers and unknown fields', () => {
  const frame = {
    seqId: 9007199254740993n,
    logId: 123456789012345n,
    service: 42,
    method: 1,
    headers: [
      { key: 'type', value: 'event' },
      { key: 'message_id', value: 'msg-1' },
    ],
    payloadEncoding: 'gzip',
    payloadType: 'application/json',
    payload: Buffer.from('hello world'),
    logIdNew: 'log-new-1',
  };
  const bin = lk.encodeFrame(frame);
  const decoded = lk.decodeFrame(bin);
  assert.deepEqual(decoded, frame);
  // Appending an unknown varint field (field 15, wire 0) is skipped cleanly.
  const withUnknown = Buffer.concat([bin, Buffer.from([0x78, 0x01])]);
  assert.deepEqual(lk.decodeFrame(withUnknown), frame);

  // Proto2 required fields 1..4 (even 0) and Header fields 1..2 (even '') must always be encoded on the wire.
  const zeroFrame = { seqId: 0n, logId: 0n, service: 0, method: 0, headers: [{ key: 'type', value: '' }] };
  const zeroBin = lk.encodeFrame(zeroFrame);
  assert.ok(zeroBin.includes(Buffer.from([0x08, 0x00, 0x10, 0x00, 0x18, 0x00, 0x20, 0x00])), 'fields 1..4 zero values emitted');
  assert.ok(zeroBin.includes(Buffer.from([0x12, 0x00])), 'header field 2 empty string emitted');
  assert.deepEqual(lk.decodeFrame(zeroBin), zeroFrame);
});

test('wrong credentials or missing bot capability are refused cleanly before saving', async () => {
  await assert.rejects(lk.setTokens(null, 'bad-id', APP_SECRET), /cli_/);
  await assert.rejects(lk.setTokens(null, APP_ID, 'short'), /App Secret/);
  await assert.rejects(lk.setTokens(null, APP_ID, 'wrong-secret-value'), /refused/);
  botEnabled = false;
  await assert.rejects(lk.setTokens(null, APP_ID, APP_SECRET), /Bot feature/);
  botEnabled = true;
  assert.equal(lk.larkStatus(null).bot, null);
});

test('connect, transient busy retry, ping/pong, link with one-time code, ignore strangers and group chats', async () => {
  endpointTransientOnce = true;
  const st = await lk.setTokens(null, APP_ID, APP_SECRET);
  assert.equal(st.state, 'connected');
  assert.equal(endpointTransientOnce, false);
  assert.equal(st.bot, 'Taskdesk Bot');
  assert.equal(st.linked, false);
  assert.equal(lk.larkChannel.live(null), false);

  await until('ping sent on ws connect', () => wsFrames.some((b) => lk.decodeFrame(b).method === 0), 3000);

  // Stranger, wrong code, and group chat must all be ignored.
  dm(ZED, 'hello');
  dm(ZED, 'TD-00000000');
  const link = lk.larkLink(null);
  assert.match(link.code!, /^TD-[0-9A-F]{8}$/);
  assert.match(link.link!, /^https:\/\/applink\.larksuite\.com\/client\/bot\/open\?appId=/);
  dm(ADA, link.code!, { chatType: 'group' });
  // test-waits: allow: verify ignored messages produce no allowlist entries or replies
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(lk.larkStatus(null).allow, []);
  assert.equal(posted().length, 0);

  // Real p2p DM with one-time code links Ada, stores display name and replies.
  dm(ADA, link.code!);
  await until('lark user allowed', () => lk.larkStatus(null).allow.length === 1, 3000);
  await until('linked reply sent', () => posted().some((c) => /Linked/.test(JSON.stringify(c.body))), 3000);
  await until('lark user display name fetched', () => lk.larkStatus(null).names[ADA] === 'Ada Lovelace', 3000);
  assert.equal(lk.larkStatus(null).linked, true);
  assert.equal(lk.larkChannel.live(null), true);

  // Verify ACK frame carried biz_rt and code 200.
  const ack = wsFrames.map((b) => lk.decodeFrame(b)).find((f) => f.method === 1 && f.headers.some((h) => h.key === 'biz_rt'));
  assert.ok(ack, 'data ACK frame sent with biz_rt');
  assert.equal(JSON.parse(ack.payload!.toString('utf8')).code, 200);

  // Code is single-use.
  dm(ZED, link.code!);
  // test-waits: allow: verify exhausted link code does not admit a second user
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(lk.larkStatus(null).allow, [ADA]);
});

test('chunked & gzipped event frames reassemble cleanly', async () => {
  const before = posted().length;
  sendWsEvent(
    {
      schema: '2.0',
      header: { event_id: 'ev_chunk_gz', event_type: 'im.message.receive_v1' },
      event: {
        sender: { sender_type: 'user', sender_id: { open_id: ADA } },
        message: { message_id: 'om_gz_1', chat_id: CHAT, chat_type: 'p2p', message_type: 'text', content: JSON.stringify({ text: '/help' }) },
      },
    },
    { gzip: true, chunked: true, msgId: 'chunked_msg_1' },
  );
  await until('help reply sent from chunked gzipped frame', () => posted().length > before, 3000);
  const last = posted().at(-1)!.body as { content: string };
  assert.match(last.content, /\/new/);
});

test('malformed gzip and invalid chunk headers are ignored without dropping connection', async () => {
  const before = posted().length;
  sock!.send(
    lk.encodeFrame({
      seqId: BigInt(++seq),
      logId: BigInt(seq),
      service: 42,
      method: 1,
      headers: [
        { key: 'type', value: 'event' },
        { key: 'message_id', value: 'bad_gz' },
      ],
      payloadEncoding: 'gzip',
      payload: Buffer.from('not-valid-gzip'),
    }),
  );
  for (const sum of ['abc', '999']) {
    sock!.send(
      lk.encodeFrame({
        seqId: BigInt(++seq),
        logId: BigInt(seq),
        service: 42,
        method: 1,
        headers: [
          { key: 'type', value: 'event' },
          { key: 'message_id', value: `bad_chunk_${sum}` },
          { key: 'sum', value: sum },
          { key: 'seq', value: '0' },
        ],
        payload: Buffer.from('{}'),
      }),
    );
  }
  dm(ADA, '/help', { eventId: 'ev_after_bad_frames' });
  await until('connection stays alive after bad frames', () => posted().length > before, 3000);
});

test('unauthorized media does not download or touch disk', async () => {
  calls.length = 0;
  const beforePosted = posted().length;
  const beforeUploads = uploadCount();
  dm(ZED, '', { messageType: 'image', content: JSON.stringify({ image_key: 'img_in_1' }) });
  dm(ZED, '', { messageType: 'file', content: JSON.stringify({ file_key: 'aud_in_1', file_name: 'secret.bin' }) });
  dm(ZED, '', { messageType: 'post', content: JSON.stringify({ en_us: { content: [[{ tag: 'text', text: 'hi' }, { tag: 'img', image_key: 'img_in_1' }]] } }) });
  // Serializes on the same inOrder queue so ADA's reply guarantees ZED's events ran first.
  dm(ADA, '/help', { eventId: 'ev_sync_after_zed' });
  await until('sync /help answered after ZED media', () => posted().length > beforePosted, 3000);
  assert.equal(calls.filter((c) => c.route.includes('/resources/')).length, 0);
  assert.equal(uploadCount(), beforeUploads);
});

test('authorized inbound image, ja_jp post, audio download with token refresh, and interactive quotes', async () => {
  calls.length = 0;
  const beforeUploads = uploadCount();
  dm(ADA, '', { messageType: 'image', content: JSON.stringify({ image_key: 'img_in_1' }) });
  await until('image downloaded and saved', () => uploadCount() === beforeUploads + 1 && calls.some((c) => c.route.includes('/resources/img_in_1')), 3000);

  dm(ADA, '', {
    messageType: 'post',
    content: JSON.stringify({ ja_jp: { title: '通知', content: [[{ tag: 'text', text: 'こんにちは' }, { tag: 'img', image_key: 'img_in_1' }]] } }),
  });
  await until('ja_jp post text and image recorded', () => uploadCount() === beforeUploads + 2 && chatLogText().includes('こんにちは'), 3000);

  failNextCall = true;
  dm(ADA, '', { messageType: 'audio', content: JSON.stringify({ file_key: 'aud_in_1' }) });
  await until('audio retried after 401 token refresh', () => calls.filter((c) => c.route.includes('/resources/aud_in_1')).length === 2, 3000);

  const beforeQuote = posted().length;
  dm(ADA, '/help', { eventId: 'ev_quote_card_2', parentId: 'om_card_parent' });
  dm(ADA, '/help', { eventId: 'ev_quote_card_flat', parentId: 'om_card_flat' });
  await until('interactive card quotes processed', () => posted().length >= beforeQuote + 2 && chatLogText().includes('Previous agent reply') && chatLogText().includes('Summary\nLine one'), 3000);
  stopAllTasks();
});

test('event_id deduplication drops duplicate events', async () => {
  const before = posted().length;
  dm(ADA, '/help', { eventId: 'ev_dup_1' });
  dm(ADA, '/help', { eventId: 'ev_dup_1' });
  dm(ADA, '/new', { eventId: 'ev_dup_after' });
  await until('dedup sync /new processed', () => posted().slice(before).some((c) => /fresh chat/.test(JSON.stringify(c.body))), 3000);
  assert.equal(posted().length - before, 2);
});

test('Card JSON 2.0 buttons, unauthorized card ignore, and card.action.trigger updates the card inline', async () => {
  calls.length = 0;
  wsFrames.length = 0;
  await lk.larkChannel.send(null, { parts: ['Tea or coffee?'], media: [], choices: [{ label: 'Tea' }, { label: 'Coffee' }], card: 'card_123' });
  const msgCall = posted().at(-1)!;
  const msgBody = msgCall.body as { receive_id: string; msg_type: string; content: string };
  assert.equal(msgBody.receive_id, CHAT);
  assert.equal(msgBody.msg_type, 'interactive');
  const card = JSON.parse(msgBody.content) as {
    schema: string;
    body: { elements: { tag: string; text?: { content: string }; behaviors?: { type: string; value: { card: string; pick: string } }[] }[] };
  };
  assert.equal(card.schema, '2.0');
  const btns = card.body.elements.filter((e) => e.tag === 'button');
  assert.deepEqual(
    btns.map((b) => [b.text?.content, b.behaviors?.[0].value]),
    [
      ['1. Tea', { card: 'card_123', pick: '1' }],
      ['2. Coffee', { card: 'card_123', pick: '2' }],
    ],
  );

  // Unauthorized card click gets no inline card update and does not consume sentCards.
  const sentMsgId = `om_out_${calls.length}`;
  wsFrames.length = 0;
  sendWsEvent(
    {
      schema: '2.0',
      header: { event_id: 'ev_card_zed', event_type: 'card.action.trigger' },
      event: {
        operator: { open_id: ZED },
        action: { tag: 'button', value: { card: 'card_123', pick: '2' } },
        context: { open_message_id: sentMsgId, open_chat_id: CHAT },
      },
    },
    { type: 'card' },
  );
  await until('unauthorized card ACK received', () => wsFrames.some((b) => {
    const f = lk.decodeFrame(b);
    return f.method === 1 && f.headers.some((h) => h.key === 'biz_rt');
  }), 3000);
  const zedAck = wsFrames.map((b) => lk.decodeFrame(b)).find((f) => f.method === 1 && f.headers.some((h) => h.key === 'biz_rt'))!;
  assert.equal(JSON.parse(zedAck.payload!.toString('utf8')).data, undefined);

  // Trigger card callback from ADA (`om_out_...`).
  wsFrames.length = 0;
  sendWsEvent(
    {
      schema: '2.0',
      header: { event_id: 'ev_card_click_1', event_type: 'card.action.trigger' },
      event: {
        operator: { open_id: ADA },
        action: { tag: 'button', value: { card: 'card_123', pick: '2' } },
        context: { open_message_id: sentMsgId, open_chat_id: CHAT },
      },
    },
    { type: 'card' },
  );
  await until('card ACK with updated card sent', () => wsFrames.some((b) => {
    const f = lk.decodeFrame(b);
    return f.method === 1 && f.headers.some((h) => h.key === 'biz_rt') && f.payload && JSON.parse(f.payload.toString('utf8')).data;
  }), 3000);
  const ack = wsFrames.map((b) => lk.decodeFrame(b)).find((f) => f.method === 1 && f.headers.some((h) => h.key === 'biz_rt') && JSON.parse(f.payload!.toString('utf8')).data)!;
  const ackJson = JSON.parse(ack.payload!.toString('utf8')) as { code: number; data: string };
  assert.equal(ackJson.code, 200);
  const resp = JSON.parse(Buffer.from(ackJson.data, 'base64').toString('utf8')) as { card: { type: string; data: { body: { elements: { tag: string; content: string }[] } } } };
  assert.equal(resp.card.type, 'raw');
  assert.equal(resp.card.data.body.elements.every((e) => e.tag !== 'button'), true, 'buttons removed after click');
});

test('media upload, quoted reply, chatId guard, fallback, token expiry, emoji reactions, allowlist and botTaken', async () => {
  calls.length = 0;
  // Write inside uploads folder so readMediaFor allows it.
  const uploadImg = channels.saveFile(Buffer.from('PNG'), 'shot.png', 't', null);
  await lk.larkChannel.send(null, { parts: ['Here is an answer'], media: [uploadImg], quote: { chatId: CHAT, messageId: 'om_parent_9' } });
  assert.ok(calls.some((c) => c.route === '/open-apis/im/v1/messages/om_parent_9/reply'));
  assert.ok(calls.some((c) => c.route === '/open-apis/im/v1/images'));

  // Mismatched chatId does not call /reply.
  calls.length = 0;
  await lk.larkChannel.send(null, { parts: ['Wrong chat quote'], media: [], quote: { chatId: 'oc_other', messageId: 'om_parent_9' } });
  assert.ok(!calls.some((c) => c.route.includes('/reply')));
  assert.ok(calls.some((c) => c.route === '/open-apis/im/v1/messages?receive_id_type=chat_id'));

  // Recalled /reply falls back to normal chat message send.
  calls.length = 0;
  await lk.larkChannel.send(null, { parts: ['Fallback send'], media: [], quote: { chatId: CHAT, messageId: 'om_recalled' } });
  assert.ok(calls.some((c) => c.route === '/open-apis/im/v1/messages/om_recalled/reply'));
  assert.ok(calls.some((c) => c.route === '/open-apis/im/v1/messages?receive_id_type=chat_id'));

  // call() transparently refreshes token on 99991663 and retries.
  calls.length = 0;
  failNextCall = true;
  await lk.larkChannel.send(null, { parts: ['After expiry'], media: [] });
  assert.ok(calls.some((c) => c.route === '/open-apis/auth/v3/tenant_access_token/internal'));
  assert.ok(calls.filter((c) => c.route === '/open-apis/im/v1/messages?receive_id_type=chat_id').length === 2);

  await lk.larkChannel.react!(null, { messageId: 'om_parent_9' }, '👍');
  const rxCall = calls.find((c) => c.route === '/open-apis/im/v1/messages/om_parent_9/reactions');
  assert.deepEqual(rxCall?.body, { reaction_type: { emoji_type: 'THUMBSUP' } });
  assert.equal(lk.reactionType('❌'), 'CrossMark');
  assert.equal(lk.reactionType('❤️'), 'HEART');
  assert.equal(lk.reactionType('❤'), 'HEART');
  assert.equal(lk.reactionType('🛠️'), 'HAMMER');
  assert.equal(lk.reactionType('🛠'), 'HAMMER');
  assert.equal(lk.reactionType('🙂'), 'SLIGHT');
  assert.equal(lk.reactionType('💡'), 'SMART');
  assert.equal(lk.reactionType('🚀'), null);

  assert.equal(lk.toLark('# Heading\n\n**bold** and ![alt](https://example.com/a.png)'), '**Heading**\n\n**bold** and https://example.com/a.png');
  assert.equal(lk.fromLark('@_user_1 hello', [{ key: '@_user_1', name: 'Taskdesk' }]), '@Taskdesk hello');

  assert.throws(() => lk.setLarkAllow(null, ['bad-id']), /ou_/);
  assert.deepEqual(lk.setLarkAllow(null, [ADA, ZED, ZED]).allow, [ADA, ZED]);

  // Manual allowlist user without contact scope looks up name at most once.
  calls.length = 0;
  const beforeZed = posted().length;
  dm(ZED, '/help', { eventId: 'ev_zed_name_1' });
  dm(ZED, '/help', { eventId: 'ev_zed_name_2' });
  await until('manual allowlist replies sent', () => posted().length >= beforeZed + 2, 3000);
  assert.equal(calls.filter((c) => c.route.startsWith(`/open-apis/contact/v3/users/${ZED}`)).length, 1);

  // Another person on the server cannot connect the same Lark app (botTaken).
  const bobDir = path.join(dir, 'data', 'channels', 'lark', 'bob');
  fs.mkdirSync(bobDir, { recursive: true });
  fs.writeFileSync(path.join(bobDir, 'config.json'), JSON.stringify({ appId: APP_ID, botOpenId: BOT_OPEN, allow: [], chatId: null, bot: 'Other' }));
  fs.writeFileSync(path.join(bobDir, 'secret.json'), JSON.stringify({ appId: APP_ID }));
  try {
    await assert.rejects(lk.setTokens(null, APP_ID, APP_SECRET), /Someone else/);
  } finally {
    fs.rmSync(bobDir, { recursive: true, force: true });
  }
});

test('Disconnect forgets credentials and allowlist, and keeps appSecret out of secret.json', () => {
  const secFile = path.join(dir, 'data', 'channels', 'lark', 'local', 'secret.json');
  assert.ok(fs.existsSync(secFile));
  assert.ok(!fs.readFileSync(secFile, 'utf8').includes(APP_SECRET), 'secret.json must not hold appSecret');

  const st = lk.larkUnlink(null);
  assert.equal(st.bot, null);
  assert.deepEqual(st.allow, []);
  assert.equal(st.linked, false);
  assert.throws(() => lk.larkLink(null), /App ID/);
});
