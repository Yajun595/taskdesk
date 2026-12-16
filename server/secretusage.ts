// "Used by" of a secret (Settings › Passwords and keys › Keys, docs/secrets.md): computed, never stored, from what names a key:
// connectors (their keys, the kit), AI model providers (providers.json `key`), voice (the cloud service picked in
// Settings › Voice), messengers (channels.ts MESSENGER_KEYS) and agents' keys (AGENT_<AGENT>_<VAR>). A secret nothing
// names is "Agents and scripts" (used with `taskdesk secret get`). `to` is the Settings section that uses it.
import { getPerson, isMultiplayer } from './people.ts';
import { listProviders } from './providers.ts';
import { CLOUD_LABELS, KEY_NAMES } from './speech/cloud.ts';
import { speechPrefs } from './speech/prefs.ts';
import { MESSENGER_KEYS } from './channels.ts';
import { lastLogins, refreshLogins } from './logins.ts';

export type UsedBy = { kind: 'connector' | 'provider' | 'voice' | 'messenger' | 'agent'; label: string; to: string; id?: string };
const MESSENGER_LABELS: Record<string, string> = { telegram: 'Telegram', discord: 'Discord', slack: 'Slack', lark: 'Lark', email: 'Email' };

/** Which connector uses which key (`service/name`): the person's from the last Connectors read on a shared server,
 *  else the kit's own list on this computer. */
export async function connectorKeys(person: string): Promise<{ name: string; keys: string[] }[]> {
  if (isMultiplayer()) {
    // Nothing read yet since the start (the first check runs a minute later): read once now, quietly.
    let l = lastLogins(person);
    const p = l ? null : getPerson(person);
    if (p) l = await refreshLogins(p, { notify: false }).catch(() => undefined);
    return (l?.connectors ?? []).map((c) => ({ name: c.name, keys: c.keys ?? [] }));
  }
  try {
    const file = '../kit/lib/connectors.mjs';
    const kit = (await import(file)) as { loadConnectors: () => Record<string, unknown>; secretsOf: (c: unknown) => string[] };
    return Object.entries(kit.loadConnectors()).map(([name, c]) => ({ name, keys: kit.secretsOf(c).map((k) => `taskdesk/${k}`) }));
  } catch {
    return [];
  }
}

/** `service/name` → what uses it. Pure but for its inputs, which the caller reads (tests pass their own). */
export function usedByMap(input: { connectors: { name: string; keys: string[] }[]; providers: { id: string; name: string; key?: string; kind: string }[]; voice?: string | null }): Map<string, UsedBy[]> {
  const out = new Map<string, UsedBy[]>();
  const add = (key: string, u: UsedBy) => out.set(key, [...(out.get(key) ?? []), u]);
  for (const c of input.connectors) for (const k of c.keys) add(k, { kind: 'connector', label: `${c.name} connector`, to: 'connectors', id: c.name });
  for (const p of input.providers) if (p.key && p.kind !== 'claude') add(`taskdesk/${p.key}`, { kind: 'provider', label: `${p.name} model provider`, to: 'accounts', id: p.id });
  if (input.voice && input.voice in KEY_NAMES) {
    const v = input.voice as keyof typeof KEY_NAMES;
    add(`taskdesk/${KEY_NAMES[v]}`, { kind: 'voice', label: `Voice › ${CLOUD_LABELS[v]}`, to: 'voice' });
  }
  for (const [id, fields] of Object.entries(MESSENGER_KEYS)) for (const name of Object.values(fields ?? {})) add(`taskdesk/${name}`, { kind: 'messenger', label: `Messengers › ${MESSENGER_LABELS[id] ?? id}`, to: id });
  return out;
}

/** Agents' own keys (loginmethods.ts agentStoreKey: AGENT_<AGENT>_<VAR>) belong to that agent's provider. */
export function agentKeyUse(name: string): UsedBy | null {
  const m = /^AGENT_([A-Z0-9]+)_[A-Z0-9_]+$/.exec(name);
  return m ? { kind: 'agent', label: `${m[1].charAt(0)}${m[1].slice(1).toLowerCase()} agent`, to: 'accounts' } : null;
}

export async function usageFor(person: string): Promise<(service: string, name: string) => UsedBy[]> {
  const map = usedByMap({ connectors: await connectorKeys(person), providers: listProviders(), voice: speechPrefs(isMultiplayer() ? person : null).cloud?.provider ?? null });
  return (service, name) => {
    const list = map.get(`${service}/${name}`) ?? [];
    const agent = service === 'taskdesk' ? agentKeyUse(name) : null;
    return agent ? [...list, agent] : list;
  };
}
