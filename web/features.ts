// Side products as modules (Settings › Optional features): the Inbox, the personal assistant on the messengers and Taskdesk's own
// passwords. Each is off by default, so the core app (tasks, cards, Bots, phone) stays small for new people, and shows by
// itself once it is in use (the Inbox: at least one conversation or a connected channel; the assistant: a linked messenger
// or its chat; passwords: a vault). The person's own switch wins either way (`features` in their settings).
//
// EXPERIMENTAL BETA — NOT READY TO USE (Inbox):
// The `inbox` feature is an experimental beta feature and is NOT ready for general use.
// For new users it is completely hidden from the UI (sidebar, command palette, shortcuts, keybindings, Bots, and
// Settings › App › Sidebar) and must NEVER auto-enable on navigation or shortcuts. New users can only opt in
// explicitly via Settings › App › Advanced, where a prominent warning states that it is an experimental beta feature
// not ready to use.
//
// Developer is the same kind of switch for the coding parts (folders and branches on New task, the terminal, changes,
// places, model details): off for everyday use, on by itself once a task ran in a git folder (`gitSeen` in the settings),
// and the first-start question "How will you use Taskdesk?" sets it. Computer use is on until the person says no (the
// first-start question in the desktop app on a Mac, or this switch): only then does anything ask for its permissions.
export type Feature = 'developer' | 'inbox' | 'assistant' | 'passwords' | 'computerUse';
export type FeatureSettings = Partial<Record<Feature, boolean>>;
export type FeatureUse = Partial<Record<Feature, boolean>>;

// The labels and abouts stay English here (ids for the switches); Settings › Optional features translates them at render.
export const FEATURES: { id: Feature; label: string; about: string }[] = [
  { id: 'developer', label: 'Developer tools', about: 'Folders and branches on New chat, the terminal, code changes, places, the machine list and model details' }, // i18n-ignore (translated at render)
  { id: 'inbox', label: 'Inbox', about: 'Experimental beta (not ready to use): mail and chats other people send you, sorted and drafted by agents (G M)' }, // i18n-ignore (translated at render)
  { id: 'assistant', label: 'Personal assistant', about: 'Talk to your agent from WhatsApp, Telegram, Slack, Discord, Lark or email' }, // i18n-ignore (translated at render)
  { id: 'passwords', label: 'Passwords', about: "Taskdesk's own vaults: logins, cards and passkeys for agents and your phone" }, // i18n-ignore (translated at render)
  { id: 'computerUse', label: 'Computer use', about: 'Agents use apps on your computer in the background (Cua Driver); the computer asks for its permissions once' }, // i18n-ignore (translated at render)
];

/** Computer use (Cua Driver on the person's computer) is on unless the person said no (the first-start question
 *  "Should agents use apps on this computer?", Settings › Optional features). Off: no Cua connector, no permission asks for it. */
export const computerUseOn = (set: FeatureSettings | undefined): boolean => set?.computerUse !== false;

/** The module a Settings section or page belongs to: opening it turns the module on. */
export function featureOfSection(id: string): Feature | null {
  if (id === 'passwords') return 'passwords';
  if (id === 'inbox') return 'inbox';
  if (['whatsapp', 'telegram', 'slack', 'discord', 'lark', 'email'].includes(id)) return 'assistant';
  return null;
}

/** Shown: the person's own switch, else on while it is in use. */
export function featureOn(f: Feature, set: FeatureSettings | undefined, use: FeatureUse): boolean {
  const own = set?.[f];
  return typeof own === 'boolean' ? own : !!use[f];
}

/** Only known features with a boolean; anything else drops (back to automatic). */
export function featuresOf(v: unknown): FeatureSettings {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const out: FeatureSettings = {};
  for (const { id } of FEATURES) if (typeof o[id] === 'boolean') out[id] = o[id] as boolean;
  return out;
}

/** Settings › Passwords and keys is always listed: Keys is a page inside it on every app (web/settings.cases.json), and
 *  on a server the page is where the first vault is made, with the Passwords switch on top. "Off" shows next to it on
 *  a server while the feature is off (before the first vault); opening the page does not turn it on, its switch does.
 *  A computer's own service has no vaults (they live on a server, routes/passwords.ts), so no "Off" there: the page
 *  holds Keys and says where website logins work. */
export function passwordsEntry(server: boolean, on: boolean): { state?: string } {
  if (!server) return {};
  return on ? {} : { state: 'Off' };
}
