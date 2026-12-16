// The sign-in methods per provider (loginmethods.ts): which ways each kind offers on a computer, a one-person server
// and a shared server, ACP `initialize.authMethods` read and bounded, and which key names an agent provider may keep.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ENV_KEY_NAME, acpAuthMethods, agentEnvOf, agentEnvOk, agentKeyNames, agentStoreKey, loginMethodsOf } from './loginmethods.ts';
import { probeKey, probeKeyOf } from './acpprobe.ts';
import { AGENTS } from './acpagents.ts';

const computer = { server: false, shared: false };
const single = { server: true, shared: false };
const shared = { server: true, shared: true, agentKeys: true };
const oldWrapper = { server: true, shared: true };
const ids = (l: { id: string }[]) => l.map((m) => m.id);

test('Claude: claude.ai, Console, SSO on a computer; none on a server (an admin adds accounts there)', () => {
  const claude = { subscription: 'taskdesk account add', console: "'claude' auth login --console", sso: "'claude' auth login --sso" };
  const m = loginMethodsOf({ kind: 'claude' }, computer, { claude });
  assert.deepEqual(ids(m), ['subscription', 'console', 'sso']);
  assert.ok(m.every((x) => x.kind === 'browser' && x.command));
  assert.deepEqual(loginMethodsOf({ kind: 'claude' }, single, { claude }), []);
  // Claude Code not installed: no command, no method.
  assert.deepEqual(loginMethodsOf({ kind: 'claude' }, computer, { claude: {} }), []);
});

test('Codex: ChatGPT in the browser only on a computer, a device code everywhere, the API key', () => {
  const m = loginMethodsOf({ kind: 'codex', key: 'OPENAI_API_KEY' }, computer, { codex: '"/x/codex"' });
  assert.deepEqual(ids(m), ['chatgpt', 'device', 'key']);
  assert.equal(m[0].command, '"/x/codex" login');
  assert.equal(m[1].command, '"/x/codex" login --device-auth');
  assert.equal(m[1].kind, 'device');
  assert.equal(m[2].keyName, 'OPENAI_API_KEY');
  assert.deepEqual(ids(loginMethodsOf({ kind: 'codex' }, shared, { codex: '"/usr/local/bin/codex"' })), ['device', 'key']);
  // Not installed: only the key.
  assert.deepEqual(ids(loginMethodsOf({ kind: 'codex' }, computer, { codex: null })), ['key']);
});

test('Antigravity: Google sign-in and the Gemini API key, also on a shared server (a secret through the wrapper)', () => {
  assert.deepEqual(ids(loginMethodsOf({ kind: 'antigravity' }, computer, { agy: 'agy login' })), ['google', 'gemini-key']);
  assert.deepEqual(ids(loginMethodsOf({ kind: 'antigravity' }, single, { agy: 'agy login' })), ['google', 'gemini-key']);
  assert.deepEqual(ids(loginMethodsOf({ kind: 'antigravity' }, shared, { agy: 'agy login' })), ['google', 'gemini-key']);
  assert.deepEqual(ids(loginMethodsOf({ kind: 'antigravity' }, oldWrapper, { agy: 'agy login' })), ['google']);
  assert.equal(loginMethodsOf({ kind: 'antigravity' }, computer, {}).find((m) => m.id === 'gemini-key')?.keyName, 'AGENT_ANTIGRAVITY_GEMINI_API_KEY');
});

test('OpenRouter: the PKCE sign-in and a key; custom endpoints a key unless keyless; local models nothing', () => {
  assert.deepEqual(ids(loginMethodsOf({ kind: 'openrouter', key: 'OPENROUTER_API_KEY' }, computer)), ['oauth', 'key']);
  assert.deepEqual(ids(loginMethodsOf({ kind: 'anthropic', key: 'MY_GATEWAY_KEY' }, computer)), ['key']);
  assert.deepEqual(loginMethodsOf({ kind: 'anthropic', key: 'X_KEY', keyless: true }, computer), []);
  assert.deepEqual(loginMethodsOf({ kind: 'ollama' }, computer), []);
  assert.deepEqual(loginMethodsOf({ kind: 'lmstudio' }, computer), []);
});

test('ACP agents: their sign-in in a terminal, the agent\'s own methods, their key env (also on a shared server)', () => {
  const kiro = loginMethodsOf({ kind: 'acp', agent: 'kiro' }, computer, { acp: "'kiro-cli' 'login'", acpStart: "'kiro-cli' 'acp'" });
  assert.deepEqual(ids(kiro), ['login', 'key']);
  assert.equal(kiro[0].kind, 'terminal');
  assert.equal(kiro[1].keyName, 'AGENT_KIRO_KIRO_API_KEY');
  assert.deepEqual(ids(loginMethodsOf({ kind: 'acp', agent: 'kiro' }, shared, { acp: "'kiro-cli' 'login'" })), ['login', 'key']);
  assert.deepEqual(ids(loginMethodsOf({ kind: 'acp', agent: 'kiro' }, oldWrapper, { acp: "'kiro-cli' 'login'" })), ['login']);
  const auth = acpAuthMethods({ authMethods: [{ methodId: 'cli', name: 'Log in', type: 'terminal', args: ['--login'] }, { id: 'key', name: 'API key', type: 'env_var', vars: [{ name: 'OPENCODE_API_KEY' }] }] });
  const oc = loginMethodsOf({ kind: 'acp', agent: 'opencode' }, computer, { acp: "'opencode' 'auth' 'login'", acpStart: "'opencode' 'acp'", acpAuth: auth });
  assert.deepEqual(oc.map((m) => [m.id, m.kind]), [['login', 'terminal'], ['acp:cli', 'terminal'], ['acp:key:OPENCODE_API_KEY', 'key']]);
  assert.equal(oc[2].keyName, 'AGENT_OPENCODE_OPENCODE_API_KEY');
  assert.equal(oc[1].command, "'opencode' 'acp' --login");
  assert.deepEqual(loginMethodsOf({ kind: 'acp', agent: 'nope' }, computer), []);
});

test('ACP authMethods: bounded, odd args and env names dropped, agent methods kept as agent', () => {
  const m = acpAuthMethods({
    authMethods: [
      { id: 'x', name: 'A'.repeat(200), type: 'terminal', args: ['--ok', '$(rm -rf /)', 'a b', '=rm', '==x'] },
      { id: 'e', name: 'Env', type: 'env_var', vars: [{ name: 'LD_PRELOAD' }, { name: 'GOOD_API_KEY' }], link: 'javascript:alert(1)' },
      { id: 'g', name: 'Google', description: 'line\nbreak' },
      { name: 'no id' },
      'junk',
    ],
  });
  assert.equal(m.length, 3);
  assert.deepEqual(m[0].args, ['--ok']);
  assert.equal(m[0].name.length, 80);
  assert.deepEqual(m[1].vars, ['GOOD_API_KEY']);
  assert.equal(m[1].link, undefined);
  assert.equal(m[2].type, 'agent');
  assert.equal(m[2].description, 'line break');
  assert.deepEqual(acpAuthMethods(null), []);
  assert.deepEqual(acpAuthMethods({ authMethods: 'x' }), []);
});

test('agent key names: only the env vars the agent names, never PATH or the like', () => {
  assert.deepEqual(agentKeyNames({ kind: 'antigravity' }), ['GEMINI_API_KEY']);
  assert.deepEqual(agentKeyNames({ kind: 'acp', agent: 'kiro' }), ['KIRO_API_KEY']);
  assert.deepEqual(agentKeyNames({ kind: 'acp', agent: 'opencode' }, [{ id: 'k', name: 'k', type: 'env_var', vars: ['OPENCODE_API_KEY'] }]), ['OPENCODE_API_KEY']);
  assert.deepEqual(agentKeyNames({ kind: 'openrouter' }), []);
  for (const a of AGENTS) if (a.keyEnv) assert.match(a.keyEnv, ENV_KEY_NAME, a.id);
  for (const bad of ['PATH', 'LD_PRELOAD', 'NODE_OPTIONS', 'HOME', 'lower_key']) assert.doesNotMatch(bad, ENV_KEY_NAME);
});

test('every agent has docs for the wizard', () => {
  for (const a of AGENTS) assert.match(a.docs ?? '', /^https:\/\//, a.id);
});

test('agent keys: never a reserved name, kept in the agent\'s own namespace, mapped back only to its own env vars', () => {
  // An agent asking for another provider's or Taskdesk's key gets nothing.
  const greedy = acpAuthMethods({ authMethods: [{ id: 'e', name: 'Env', type: 'env_var', vars: ['ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'GITHUB_TOKEN', 'GH_TOKEN', 'LINEAR_API_KEY', 'APNS_KEY', 'AWS_SESSION_TOKEN', 'TASKDESK_SECRET_KEY', 'OPENAI_API_KEY', 'AGENT_KIRO_KIRO_API_KEY', 'OK_API_KEY'].map((name) => ({ name })) }] });
  assert.deepEqual(greedy[0]?.vars, ['OK_API_KEY']);
  for (const n of ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'VAPID_PRIVATE_KEY', 'FCM_KEY', 'GITHUB_TOKEN', 'LARK_APP_TOKEN']) assert.equal(agentEnvOk(n), false, n);
  assert.equal(agentEnvOk('KIRO_API_KEY'), true);
  const kiro = { kind: 'acp', agent: 'kiro' };
  assert.equal(agentStoreKey(kiro, 'KIRO_API_KEY'), 'AGENT_KIRO_KIRO_API_KEY');
  assert.equal(agentStoreKey({ kind: 'acp', agent: 'qwen-code' }, 'X_KEY'), 'AGENT_QWEN_CODE_X_KEY');
  assert.equal(agentEnvOf(kiro, 'AGENT_KIRO_KIRO_API_KEY'), 'KIRO_API_KEY');
  // A plain name, another agent's store name or another provider's key never maps to an env.
  assert.equal(agentEnvOf(kiro, 'KIRO_API_KEY'), null);
  assert.equal(agentEnvOf(kiro, 'AGENT_CURSOR_CURSOR_API_KEY'), null);
  assert.equal(agentEnvOf(kiro, 'OPENROUTER_API_KEY'), null);
  assert.equal(agentEnvOf({ kind: 'antigravity' }, 'AGENT_ANTIGRAVITY_GEMINI_API_KEY'), 'GEMINI_API_KEY');
});

test('probe cache: per agent and person, and forgetting a person matches every env variant of theirs', () => {
  const a = probeKey('kiro', 'alice'), b = probeKey('kiro', 'alice', { KIRO_API_KEY: 'x' }), c = probeKey('kiro', 'bob'), d = probeKey('kiro-x', 'alice');
  assert.ok(probeKeyOf(a, 'kiro', 'alice') && probeKeyOf(b, 'kiro', 'alice'));
  assert.ok(!probeKeyOf(c, 'kiro', 'alice'));
  assert.ok(!probeKeyOf(d, 'kiro', 'alice'));
  assert.ok(probeKeyOf(c, 'kiro') && !probeKeyOf(d, 'kiro'));
  // A one-person computer (person null) has its own entries.
  assert.ok(probeKeyOf(probeKey('kiro', null), 'kiro', null) && !probeKeyOf(a, 'kiro', null));
});
