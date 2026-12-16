// Lists UI text in the phone apps (ios/ Swift, android/ Kotlin) that does not go through tr() (I18n.swift, I18n.kt).
// Usage: node scripts/i18n-phone-scan.mjs [ios|android] [--missing] [files...]; exits 1 when it finds any.
// --missing lists keys passed to tr("…") that have no German in that app's dictionaries.
// A string on a line with `i18n-ignore` (or right below such a line) is skipped: names, code, key caps.
// It reads lines, not a syntax tree: it finds the common UI calls (Text("…"), Button("…"), title = "…", …) and a
// fallback after ?? (Swift) or ?: (Kotlin), which most often stands in for text the server did not send.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export const APPS = {
  ios: { dirs: ['ios/Taskdesk', 'ios/TaskdeskShare', 'ios/TaskdeskAutoFill', 'ios/TaskdeskNotify'], ext: '.swift', dict: 'ios/Taskdesk/i18n', prefix: 'i18n-de-' },
  android: { dirs: ['android/app/src/main/java'], ext: '.kt', dict: 'android/app/src/main/assets/i18n', prefix: 'de-' },
};

// What comes right before a literal the person reads.
const SWIFT = /(?:\b(?:Text|Button|Label|Toggle|Section|TextField|SecureField|Picker|Menu|Link|LabeledContent|Stepper|DatePicker|ProgressView|ContentUnavailableView|GroupBox|DisclosureGroup|ShareLink|NavigationLink|Tab)\(\s*|\.(?:navigationTitle|alert|confirmationDialog|help|accessibilityLabel|accessibilityHint|accessibilityValue|badge|searchable)\((?:[^()"]*?(?:text|prompt):\s*)?\s*|\b(?:title|message|label|placeholder|prompt|subtitle|hint|detail|note|caption|header|footer|text|body|reason|explain|empty|heading|summary|tip|why|what|how|lead|question|action|cta|button|confirm|status|line|error|done):\s*|\?\?\s*)$/;
const KOTLIN = /(?:\b(?:Text|Button|Toast\.makeText\([^"]*|setContentTitle|setContentText|setTicker|setSubText|showSnackbar|addAction\([^"]*|setTitle|setMessage|setNegativeButton|setPositiveButton|setDescription|NotificationChannel\([^"]*)\(\s*|\b(?:text|title|label|placeholder|contentDescription|message|subtitle|hint|detail|note|caption|header|footer|body|reason|explain|empty|heading|summary|tip|why|what|how|lead|question|action|cta|button|confirm|status|line|error|supportingText|onClickLabel|done)\s*=\s*(?:\{\s*Text\(\s*)?|\?:\s*|\berror\.value\s*=\s*|\bflash\(\s*|\btoast\(\s*)$/;

// Any call of a capitalised name (a view, a composable, a row part) takes UI text too, but these never show it.
const NOT_UI = /\b(?:Log|Regex|Uri|URL|URLRequest|URLComponents|URLQueryItem|Color|Locale|Date|DateFormatter|Data|UUID|Notification\.Name|NSPredicate|NSRegularExpression|Image|AsyncImage|SystemImage|Font|Bundle|UserDefaults|Logger|File|FileManager|JSONObject|JSONArray|Json|Intent|ComponentName|Pattern|SimpleDateFormat|DateTimeFormatter|MediaType|Request|Builder|Key|KeyGenParameterSpec|SecretKeySpec|Cipher|Signature|MessageDigest|Mac|CharSet|Charset|Paint|Icon|ImageVector|PathParser|Path|Base64|Process|ProcessBuilder|Thread|Exception|IllegalStateException|IllegalArgumentException|IOException|NSError|Error|Selector|NSPredicate|URLSessionConfiguration|NWEndpoint|NWConnection|WKWebView|WKUserScript|JSContext|SHA256|HKDF|SymmetricKey|AES|P256|Pair|Triple|Regex)\(\s*$/;
const ANY_UI_CALL = /\b[A-Z][A-Za-z0-9]*\(\s*$/;
const SAME = /^(Taskdesk|GitHub|Google|Microsoft|Apple|Slack|Telegram|Discord|Lark|WhatsApp|Linear|Claude|Claude Code|Codex|OpenRouter|Ollama|LM Studio|Chrome|Safari|Tailscale|iPhone|iPad|Android|Mac|Windows|Linux|OK|ID|URL|API|PR|CI|SSH|Opus|Sonnet|Haiku|Antigravity|Google Antigravity|OpenAI|E-?[Mm]ail|Bots?|Workflows?|To-dos?|Inbox|Passkey|Passkeys|Face ID|Touch ID|1Password|Bitwarden|KeePassXC|Gmail|Admin|admin|Beta|Stable|Edge|Status|Team|Workflow|Flows|Limit|Live|Online|Offline|offline|online|Name|Tags?|Labels?|Backlog|Board|Details|Chat|Agent|Agents|Server|Browser|Terminal|Login|Logins|Token|Tokens|Cache|Push|Web Push|Taskdesk network|Demo|Markdown|JSON|PDF|QR|Cua Driver|Xcode|TestFlight)$/;

const letters = (s) => /[A-Za-z]{2,}/.test(s);
export function flagged(text) {
  const s = text.replace(/\\\(([^)]*)\)|\$\{[^}]*\}|\$\w+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s || !letters(s)) return false;
  if (SAME.test(s)) return false;
  if (/^[\w./-]+\.(swift|kt|json|png|svg|md)$/.test(s)) return false;
  if (/^(https?:|mailto:|taskdesk:|otpauth:|#\/|\/api\/|\/)/.test(s)) return false;
  if (/^[a-z0-9_.:\-]+$/.test(s)) return false; // ids, keys, icon names
  if (/^[A-Z0-9_.:\-]+$/.test(s) && s.length < 5) return false; // tiny codes
  if (/^[a-z][a-zA-Z0-9]*(\.[a-zA-Z0-9]+)+$/.test(s)) return false; // SF Symbol names like "chevron.right"
  return true;
}

// Every "…" literal of a line with its start index (skips escaped quotes; a string of only interpolation is a code).
function literals(line) {
  const out = [];
  for (let i = 0; i < line.length; i++) {
    if (line[i] !== '"') continue;
    if (line.slice(i, i + 3) === '"""') return out; // multi-line strings: left to review
    let j = i + 1, depth = 0;
    for (; j < line.length; j++) {
      if (line[j] === '\\' && line[j + 1] === '(') { depth++; j++; continue; }
      if (line[j] === '\\') { j++; continue; }
      if (depth && line[j] === '(') depth++;
      else if (depth && line[j] === ')') depth--;
      else if (!depth && line[j] === '"') break;
    }
    out.push({ start: i, text: line.slice(i + 1, j) });
    i = j;
  }
  return out;
}

const stripComment = (line) => {
  // A // outside a string starts a comment.
  let inStr = false;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\') { i++; continue; }
    if (line[i] === '"') inStr = !inStr;
    if (!inStr && line[i] === '/' && line[i + 1] === '/') return line.slice(0, i);
  }
  return line;
};

export function scanSource(app, file, src) {
  const pat = app === 'ios' ? SWIFT : KOTLIN;
  const lines = src.split('\n');
  const out = [];
  let inBlock = false;
  lines.forEach((raw, n) => {
    let line = raw;
    if (inBlock) { const e = line.indexOf('*/'); if (e < 0) return; line = line.slice(e + 2); inBlock = false; }
    const b = line.indexOf('/*');
    if (b >= 0 && !line.slice(0, b).includes('"')) { const e = line.indexOf('*/', b); if (e < 0) { inBlock = true; line = line.slice(0, b); } else line = line.slice(0, b) + line.slice(e + 2); }
    if (/^\s*(\/\/|\*|import |package |@)/.test(line)) return;
    if (/i18n-ignore/.test(raw) || /i18n-ignore/.test(lines[n - 1] ?? '')) return;
    line = stripComment(line);
    for (const lit of literals(line)) {
      const before = line.slice(0, lit.start);
      if (/\btr\(\s*$/.test(before)) continue;
      if (!pat.test(before) && !(ANY_UI_CALL.test(before) && !NOT_UI.test(before))) continue;
      if (!flagged(lit.text)) continue;
      out.push({ file, line: n + 1, text: lit.text });
    }
  });
  return out;
}

function walk(dir, ext) {
  const out = [];
  let names = [];
  try { names = readdirSync(dir); } catch { return out; }
  for (const n of names) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) out.push(...walk(p, ext));
    else if (p.endsWith(ext)) out.push(p);
  }
  return out;
}

export function appFiles(app) {
  const a = APPS[app];
  return a.dirs.flatMap((d) => walk(join(root, d), a.ext)).map((p) => relative(root, p)).filter((f) => !/I18n\.(swift|kt)$/.test(f));
}

export function scanApp(app, files) {
  const list = files?.length ? files : appFiles(app);
  return list.flatMap((f) => scanSource(app, f, readFileSync(join(root, f), 'utf8')));
}

/** The app's German, per file: { file: { key: german } }. */
export function dictFiles(app) {
  const a = APPS[app];
  const dir = join(root, a.dict);
  const out = {};
  for (const n of readdirSync(dir)) if (n.startsWith(a.prefix) && n.endsWith('.json')) out[join(a.dict, n)] = JSON.parse(readFileSync(join(dir, n), 'utf8'));
  return out;
}

export function german(app) {
  return Object.assign({}, ...Object.values(dictFiles(app)));
}

/** Every literal key passed to tr("…") (interpolation-free). */
/**
 * The keys Create my server's engine sends as `busyKey`, `errorKey` and a VPS's `specKey` (electron/createflow.cjs,
 * electron/cloudcreate.cjs): the literals after `busy:`, `error:`, `onStep(`, `ProviderError(kind, ` and `SPEC`, and every
 * variant `plainError` builds. The apps pass them to tr() at run time, so the literal-key scan cannot see them.
 */
export function engineKeys() {
  const cc = createRequire(import.meta.url)(join(root, 'electron/cloudcreate.cjs'));
  const keys = new Set();
  for (const f of ['electron/createflow.cjs', 'electron/cloudcreate.cjs']) {
    const src = readFileSync(join(root, f), 'utf8');
    const re = /(?:\bbusy: |\berror: |onStep\(|ProviderError\('\w+', |const SPEC = )'((?:[^'\\]|\\.)+)'/g;
    for (const m of src.matchAll(re)) keys.add(m[1].replace(/\\'/g, "'"));
  }
  const bodies = [{}, { message: 'x' }, { error: { code: 'limit_exceeded' } }, { error: { code: 'resource_unavailable' } }, { error: { code: 'payment_required' } }];
  for (const p of Object.keys(cc.PROVIDERS)) for (const st of [0, 401, 403, 412, 429, 500]) for (const b of bodies) keys.add(cc.plainError(p, st, b).key);
  return [...keys].sort();
}

export function keysUsed(app, files) {
  const list = files?.length ? files : appFiles(app);
  const out = [];
  for (const file of list) {
    const src = readFileSync(join(root, file), 'utf8');
    const re = /\btr\(\s*"((?:[^"\\]|\\.)*)"/g;
    let m;
    while ((m = re.exec(src))) {
      if (/\\\(|\$\{|\$[a-zA-Z]/.test(m[1])) { out.push({ file, key: m[1], interpolated: true }); continue; }
      out.push({ file, key: m[1].replace(/\\"/g, '"').replace(/\\n/g, '\n').replace(/\\\\/g, '\\') });
    }
  }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const apps = args.filter((a) => a in APPS);
  const files = args.filter((a) => !a.startsWith('--') && !(a in APPS));
  let bad = 0;
  for (const app of apps.length ? apps : Object.keys(APPS)) {
    const mine = files.filter((f) => f.endsWith(APPS[app].ext));
    if (files.length && !mine.length) continue;
    if (args.includes('--missing')) {
      const de = german(app);
      const miss = [...new Map(keysUsed(app, mine).filter((k) => k.interpolated || !(k.key in de)).map((k) => [k.key, k])).values()];
      for (const m of miss) console.log(`${m.file}  ${JSON.stringify(m.key)}${m.interpolated ? '  (interpolation inside tr(): use {marks})' : ''}`);
      console.error(`${app}: ${miss.length} keys without German`);
      bad += miss.length;
    } else {
      const hits = scanApp(app, mine);
      for (const h of hits) console.log(`${h.file}:${h.line}  ${h.text}`);
      const per = {};
      for (const h of hits) per[h.file] = (per[h.file] ?? 0) + 1;
      console.error(Object.entries(per).sort((a, b) => b[1] - a[1]).map(([f, n]) => `${n}\t${f}`).join('\n'));
      console.error(`${app}: ${hits.length} untranslated`);
      bad += hits.length;
    }
  }
  process.exit(bad ? 1 : 0);
}
