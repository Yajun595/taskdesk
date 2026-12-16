// Lists UI text in web/*.tsx that does not go through t(...) (web/i18n.ts), so the German UI stays complete.
// --missing lists the keys passed to t() that web/i18n/de.ts has no German for.
// Usage: node scripts/i18n-scan.mjs [--json] [files...]; exits 1 when it finds any. web/i18n.test.ts runs it too.
// A string on a line with `i18n-ignore` (or right below such a line) is skipped: names, code, key caps.
import { parseAst } from 'vite';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const T_CALLS = new Set(['t', 'tr', 'translate', 'tn', 'tNodes', 'translateNodes']);
const ATTRS = new Set(['title', 'placeholder', 'aria-label', 'alt', 'label', 'data-tip', 'hint', 'tip', 'emptyText', 'sub', 'desc', 'heading', 'empty']);
// Names and words that read the same in German: never flagged alone.
const SAME = /^(Taskdesk|GitHub|Google|Microsoft|Apple|Slack|Telegram|Discord|Lark|WhatsApp|Linear|Claude|Claude Code|Codex|OpenRouter|Ollama|LM Studio|Chrome|Safari|Tailscale|iPhone|iPad|Android|Mac|Windows|Linux|OK|ID|URL|API|PR|CI|SSH|Opus|Sonnet|Haiku|Antigravity|Google Antigravity|OpenAI|E-?[Mm]ail|Bots?|Workflows?|To-dos?|Inbox|Passkey|Esc|Enter|Tab|Shift|Cmd|Ctrl|Alt|Option|esc|cron|Markdown|HTML|JSON|PDF|SVG|QR|1Password|Bitwarden|KeePassXC|Cua Driver|Touch ID|Face ID|Gmail|Notion|Sentry|Stripe|Cloudflare|Headscale|Xcode|TestFlight|Electron|Node|pnpm|git|gh|Admin|admin|Beta|beta|Stable|stable|Edge|edge|Status|Team|Workflow|Flows|Limit|Live|Online|Offline|offline|online|Name|Tags?|Labels?|Backlog|Board|Details|Chat|Agent|Agents|Server|Browser|Terminal|Model|Modell|Login|Logins|Token|Tokens|Cache|Push|Web Push)$/;

const letters = (s) => /[A-Za-z]{2,}/.test(s);
function flagged(text) {
  const s = String(text).replace(/\s+/g, ' ').trim();
  if (!s || !letters(s)) return false;
  if (SAME.test(s)) return false;
  if (/^[\w./-]+\.(ts|tsx|md|json|sh|mjs|cjs|png|svg)$/.test(s)) return false; // file names
  if (/^(https?:|mailto:|taskdesk:|#\/|\/api\/|\.\/|~\/|\/)/.test(s)) return false; // addresses, paths
  if (/^[a-z0-9_.:-]+$/.test(s)) return false; // code tokens, ids, class names
  if (/^[⌘⇧⌥⌃↵←→↑↓\w +·]{1,6}$/.test(s) && !/[a-z]{3}/.test(s)) return false; // key caps like "⇧A"
  return true;
}

const isNode = (v) => v && typeof v === 'object' && typeof v.type === 'string';
function children(n) {
  const out = [];
  for (const k in n) {
    if (k === 'parent') continue;
    const v = n[k];
    if (Array.isArray(v)) { for (const x of v) if (isNode(x)) out.push(x); } else if (isNode(v)) out.push(v);
  }
  return out;
}
const calleeName = (c) => (c.type === 'Identifier' ? c.name : c.type === 'MemberExpression' && c.property?.type === 'Identifier' ? c.property.name : '');
// Calls whose string arguments the person reads (toasts, confirms, errors).
const UI_CALLS = new Set(['flash', 'flashNote', 'current', 'setToast', 'record', 'recordCant', 'undoable', 'cant', 'toast', 'notify', 'confirm', 'alert', 'prompt', 'setError', 'setErr', 'setMsg', 'setMessage', 'setStatus', 'setNote', 'setHint', 'say', 'showToast', 'fail', 'setFlash', 'setInfo', 'setWarn', 'setProblem']);
// Object properties that hold UI text (command lists, menus, steps).
const PROPS = new Set(['label', 'title', 'text', 'hint', 'desc', 'description', 'placeholder', 'sub', 'help', 'tip', 'body', 'empty', 'heading', 'summary', 'detail', 'blurb', 'caption', 'subtitle', 'question', 'confirm', 'cta', 'button', 'action', 'lead', 'what', 'why', 'how', 'note', 'message', 'msg', 'name']);
const PASS = new Set(['ConditionalExpression', 'LogicalExpression', 'ParenthesizedExpression', 'TemplateLiteral', 'TSAsExpression', 'TSNonNullExpression']);

function attrName(a) {
  const n = a.name;
  return n.type === 'JSXIdentifier' ? n.name : n.type === 'JSXNamespacedName' ? `${n.namespace.name}:${n.name.name}` : '';
}

// Is a literal shown as text: inside JSX children or a text attribute, through ?: || ?? && + and templates, and not inside t()?
function shown(stack) {
  for (let i = stack.length - 2; i >= 0; i--) {
    const p = stack[i], child = stack[i + 1];
    if (p.type === 'CallExpression') return UI_CALLS.has(calleeName(p.callee)) && p.arguments.includes(child);
    if (p.type === 'NewExpression') return calleeName(p.callee) === 'Error' && p.arguments.includes(child);
    if (p.type === 'Property' && p.value === child) {
      const k = p.key.type === 'Identifier' ? p.key.name : p.key.value;
      return PROPS.has(k);
    }
    if (p.type === 'ConditionalExpression' && p.test === child) return false;
    if (p.type === 'BinaryExpression') { if (p.operator !== '+') return false; continue; }
    if (p.type === 'LogicalExpression' && p.operator === '&&' && p.left === child) return false;
    if (PASS.has(p.type) || p.type === 'BinaryExpression') continue;
    if (p.type === 'JSXExpressionContainer') {
      const host = stack[i - 1];
      if (!host) return false;
      if (host.type === 'JSXAttribute') return ATTRS.has(attrName(host));
      return host.type === 'JSXElement' || host.type === 'JSXFragment';
    }
    return false;
  }
  return false;
}

export function scanSource(file, src) {
  let ast;
  try { ast = parseAst(src, { lang: 'tsx' }); } catch (e) { return [{ file, line: 0, text: `parse error: ${e.message}` }]; }
  const lines = src.split('\n');
  const starts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === '\n') starts.push(i + 1);
  // parseAst gives UTF-16 offsets for JS strings (oxc converts); find the line by binary search.
  const lineOf = (pos) => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (starts[m] <= pos) lo = m; else hi = m - 1; } return lo; };
  const out = [];
  const add = (node, text) => {
    if (!flagged(text)) return;
    const ln = lineOf(node.start);
    if (/i18n-ignore/.test(lines[ln] ?? '') || /i18n-ignore/.test(lines[ln - 1] ?? '')) return;
    out.push({ file, line: ln + 1, text: String(text).replace(/\s+/g, ' ').trim() });
  };
  const stack = [];
  const visit = (n) => {
    stack.push(n);
    if (n.type === 'JSXText') add(n, n.value);
    else if (n.type === 'JSXAttribute' && n.value?.type === 'Literal' && typeof n.value.value === 'string' && ATTRS.has(attrName(n))) add(n, n.value.value);
    else if (n.type === 'Literal' && typeof n.value === 'string' && shown(stack)) add(n, n.value);
    else if (n.type === 'TemplateLiteral' && shown(stack)) add(n, n.quasis.map((q) => q.value.cooked ?? q.value.raw).join(' '));
    if (!(n.type === 'CallExpression' && T_CALLS.has(calleeName(n.callee)))) for (const c of children(n)) visit(c);
    stack.pop();
  };
  visit(ast);
  return out;
}

// The UI files: every .tsx and .ts of web/ but tests and the dictionaries. keymap.data.ts is data: its labels, notes and
// groups are translated where they show (Keybindings.tsx), and web/keymap.data.test.ts checks each has German.
export function webFiles() {
  return readdirSync(join(root, 'web'))
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.ts$/.test(f) && !/^i18n/.test(f) && f !== 'keymap.data.ts')
    .map((f) => join('web', f));
}

export function scanWeb(files) {
  const list = files?.length ? files : webFiles();
  return list.flatMap((f) => scanSource(f, readFileSync(join(root, f), 'utf8')));
}

// Every literal key passed to t()/tr()/tNodes() (translate(lang, key): the second argument), for the German check.
export function keysUsed(files) {
  const list = files?.length ? files : webFiles();
  const out = [];
  for (const file of list) {
    let ast;
    try { ast = parseAst(readFileSync(join(root, file), 'utf8'), { lang: 'tsx' }); } catch { continue; }
    const visit = (n) => {
      if (n.type === 'CallExpression') {
        const name = calleeName(n.callee);
        if (T_CALLS.has(name)) {
          const arg = n.arguments[name === 'translate' || name === 'translateNodes' ? 1 : 0];
          if (arg?.type === 'Literal' && typeof arg.value === 'string') out.push({ file, key: arg.value });
          else if (arg?.type === 'TemplateLiteral' && arg.expressions.length === 0) out.push({ file, key: arg.quasis[0].value.cooked });
        }
      }
      for (const c of children(n)) visit(c);
    };
    visit(ast);
  }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const files = args.filter((a) => !a.startsWith('--'));
  if (args.includes('--missing')) {
    const { DE } = await import('../web/i18n/de.ts');
    const miss = [...new Map(keysUsed(files).filter((k) => !(k.key in DE)).map((k) => [k.key, k])).values()];
    for (const m of miss) console.log(`${m.file}  ${JSON.stringify(m.key)}`);
    console.error(`${miss.length} keys without German`);
    process.exit(miss.length ? 1 : 0);
  }
  const hits = scanWeb(files);
  if (json) console.log(JSON.stringify(hits, null, 1));
  else {
    for (const h of hits) console.log(`${h.file}:${h.line}  ${h.text}`);
    const per = {};
    for (const h of hits) per[h.file] = (per[h.file] ?? 0) + 1;
    console.error(Object.entries(per).sort((a, b) => b[1] - a[1]).map(([f, n]) => `${n}\t${f}`).join('\n'));
    console.error(`${hits.length} untranslated`);
  }
  process.exit(hits.length ? 1 : 0);
}
