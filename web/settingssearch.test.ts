import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { catalogEntries, hitWhere, markParts, searchSettings, settingsRows, SETTINGS_INDEX, type SearchCtx } from "./settingssearch.ts";
import { englishOf } from "./i18n.ts";
import type { SettingsId } from "./Settings.tsx";

const SECTIONS: { id: SettingsId; label: string }[] = [
  { id: "profile", label: "Profile" },
  { id: "behavior", label: "Chats" },
  { id: "notifications", label: "Notifications" },
  { id: "voice", label: "Voice" },
  { id: "app", label: "App" },
  { id: "keybindings", label: "Keybindings" },
  { id: "care", label: "Maintenance" },
  { id: "accounts", label: "AI providers" },
  { id: "places", label: "Environments" },
  { id: "usage", label: "AI cost" },
  { id: "load", label: "Load" },
  { id: "logins", label: "Connectors" },
  { id: "folders", label: "Per folder" },
  { id: "passwords", label: "Passwords and keys" },
  { id: "secrets", label: "Keys" },
  { id: "mac", label: "Your computer" },
  { id: "phone", label: "Phone app" },
  { id: "chats", label: "Messenger apps" },
  { id: "whatsapp", label: "WhatsApp" },
  { id: "telegram", label: "Telegram" },
  { id: "lark", label: "Lark" },
  { id: "browser", label: "Agent browser" },
  { id: "people", label: "Team" },
];
const SERVER: SearchCtx = { server: true, mp: true, electron: true };
const rows = settingsRows(SECTIONS, SERVER, catalogEntries(true));
const first = (q: string) => searchSettings(q, rows)[0];

test("a row's own words find it first", () => {
  assert.deepEqual([first("voice")?.label, first("voice")?.isSection], ["Voice", true]);
  assert.equal(first("shortcut hints")?.label, "Shortcut hints");
  assert.equal(first("sound")?.label, "Sound when a chat needs you");
  assert.equal(first("channel")?.label, "Channel");
  assert.equal(first("update auto")?.label, "Update automatically");
});

test("a section's name finds the section first", () => {
  assert.deepEqual([first("ai cost")?.label, first("ai cost")?.isSection], ["AI cost", true]);
  assert.ok(searchSettings("usage", rows).slice(0, 3).some((h) => h.section === "usage" && h.isSection), "the old name still finds it");
  assert.equal(first("whatsapp")?.isSection, true);
});

test("the old section names still find the renamed sections", () => {
  for (const [old, id] of [["places", "places"], ["care", "care"], ["behavior", "behavior"], ["general", "app"], ["optional features", "app"], ["secrets", "secrets"], ["personal assistant", "chats"]] as const)
    assert.ok(searchSettings(old, rows).slice(0, 3).some((h) => h.section === id && h.isSection), old);
});

test("other words people type find the row", () => {
  assert.equal(first("microphone")?.label, "Microphone");
  assert.equal(first("dictation")?.section, "voice");
  assert.deepEqual([first("hotkeys")?.label, first("hotkeys")?.section], ["Keybindings", "keybindings"]);
  assert.equal(first("keyboard shortcuts")?.section, "keybindings");
  assert.ok(searchSettings("gemini", rows).slice(0, 3).some((h) => h.label === "Google Antigravity"));
  assert.equal(first("bitwarden")?.section, "passwords");
  assert.ok(searchSettings("touch id", rows).slice(0, 2).some((h) => h.label === "Approve commands first"));
  assert.equal(first("computer guard")?.label, "Approve commands first");
});

test("typos still find it", () => {
  assert.equal(first("notifcations")?.label, "Notifications");
  assert.equal(first("shrotcut")?.section, "keybindings");
  assert.equal(first("whatsap")?.label, "WhatsApp");
});

test("single adjacent-letter transposition in 4-6 char words matches with distance 1", () => {
  assert.equal(first("voiec")?.label, "Voice");
  assert.equal(first("suond")?.label, "Sound when a chat needs you");
  assert.equal(first("pohne")?.label, "Phone app");
  // two edits away from "voice" must not match when max=1
  assert.ok(!searchSettings("voeic", rows).some((h) => h.label === "Voice input"));
  assert.ok(!searchSettings("vxxce", rows).some((h) => h.label === "Voice input"));
});

test("connectors of the catalog are found by name", () => {
  const h = first("linear");
  assert.equal(h?.label, "Linear");
  assert.equal(h?.section, "logins");
  // Slack is both a connector and a chat app (Settings › Messenger apps): "slack" finds both.
  const slack = searchSettings("slack", rows).filter((x) => x.label === "Slack");
  assert.deepEqual(new Set(slack.map((x) => x.section)), new Set(["logins", "chats"]));
  assert.equal(settingsRows(SECTIONS.concat({ id: "connectors", label: "Connectors" }), { server: false, mp: false, electron: true }, catalogEntries(false)).find((r) => r.label === "Slack" && r.section !== "chats")?.section, "connectors");
});

test("every typed word must fit; nothing found is empty", () => {
  assert.deepEqual(searchSettings("voice zebra", rows), []);
  assert.deepEqual(searchSettings("   ", rows), []);
});

test("rows of a section or a mode not shown here stay out", () => {
  const mac = settingsRows(SECTIONS.filter((s) => s.id !== "passwords"), { server: false, mp: false, electron: false });
  assert.ok(!mac.some((r) => r.section === "passwords"));
  assert.ok(!mac.some((r) => r.label === "Only my chats"));
  assert.ok(mac.some((r) => r.label === "Keep the computer awake while chats work"));
  assert.ok(!rows.some((r) => r.label === "Keep the computer awake while chats work"));
});

test("markParts marks what was typed, at a word's start first", () => {
  assert.deepEqual(markParts("Voice input", "inp"), [["Voice ", false], ["inp", true], ["ut", false]]);
  assert.deepEqual(markParts("Show Bots", ""), [["Show Bots", false]]);
});

test("markParts marks labels with quotes, which fold() drops", () => {
  assert.deepEqual(markParts("Task names in the app's language", "language"), [
    ["Task names in the app's ", false],
    ["language", true],
  ]);
  assert.deepEqual(markParts("Sites with “Sign in with Google”", "google"), [
    ["Sites with “Sign in with ", false],
    ["Google", true],
    ["”", false],
  ]);
  assert.deepEqual(markParts("Agent's folder for this chat", "folder"), [
    ["Agent's ", false],
    ["folder", true],
    [" for this chat", false],
  ]);
});

test("every fixed label of a settings row in web/ is in the index", () => {
  const known = new Set(SETTINGS_INDEX.flatMap((e) => [e.label, e.find ?? ""]));
  // Placeholders and lines that only show a state, not a setting.
  const skip = new Set(["Loading…", "None yet", "No sites yet", "Nobody yet: link your account above.", "No vault yet", "None connected", "Not set up yet", "Why it waits", "Why", "Newest", "Updates", "How", "None", ""]);
  const missing: string[] = [];
  for (const f of readdirSync(new URL(".", import.meta.url)).filter((f) => f.endsWith(".tsx"))) {
    const src = readFileSync(new URL(f, import.meta.url), "utf8");
    // A plain label="…" or a translated one, label={tr("…")} / label={t("…")} (web/i18n.ts: the English text is the key).
    for (const m of src.matchAll(/<(?:SetRow|SetSwitch|SetGroup|SetTitle)\b[^>]*?\b(?:label|title)=(?:"([^"]*)"|\{\s*(?:tr|t)\(\s*(["'])((?:(?!\2)[^\\])*)\2\s*[,)])/g)) {
      const label = englishOf(m[1] ?? m[3] ?? "");
      // A label with {name} in it is no fixed label (it was a template before the translation).
      if (!/\{\w+\}/.test(label) && !skip.has(label) && !known.has(label) && !SECTIONS.some((s) => s.label === label)) missing.push(`${f}: ${label}`);
    }
  }
  assert.deepEqual(missing, [], "add these rows to SETTINGS_INDEX in web/settingssearch.ts (or to skip here when they are no setting)");
});

test("a word inside another word of the other words does not count (voice ≠ invoices)", () => {
  assert.ok(!searchSettings("voice", rows).some((h) => h.label === "Stripe"));
});

test("a hit's place names each part once", () => {
  assert.equal(hitWhere({ isSection: false, sectionLabel: "Features", group: "Features", label: "Passwords" }), "Features");
  assert.equal(hitWhere({ isSection: false, sectionLabel: "Passwords", group: "Passwords", label: "Your vaults" }), "Passwords");
  assert.equal(hitWhere({ isSection: false, sectionLabel: "Passwords", group: "More", label: "Cards" }), "Passwords › More");
  assert.equal(hitWhere({ isSection: false, sectionLabel: "General", group: "Updates", label: "Updates" }), "General");
  assert.equal(hitWhere({ isSection: true, sectionLabel: "Care", label: "Care" }), "Section");
});

test("load and upgrade words find Settings › Load", () => {
  assert.equal(first("load")?.section, "load");
  assert.equal(first("upgrade server")?.section, "load");
});

test("key and token words find Settings › Passwords and keys › Keys", () => {
  assert.ok(searchSettings("api key", rows).slice(0, 3).some((h) => h.section === "secrets"));
  assert.equal(searchSettings("secrets", rows)[0]?.section, "secrets");
  assert.ok(searchSettings("bot token", rows).some((h) => h.section === "secrets"));
});
