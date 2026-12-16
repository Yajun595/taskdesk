import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FEATURES, featureOfSection, featureOn, featuresOf, passwordsEntry } from './features.ts';
import { KEYMAP } from './keymap.data.ts';

test('a side product is off until it is in use, and the own switch wins', () => {
  assert.equal(featureOn('inbox', {}, {}), false);
  assert.equal(featureOn('inbox', undefined, { inbox: true }), true);
  assert.equal(featureOn('inbox', { inbox: false }, { inbox: true }), false);
  assert.equal(featureOn('passwords', { passwords: true }, {}), true);
  assert.equal(featureOn('assistant', { inbox: true }, {}), false);
});

test('featuresOf keeps only known features with a boolean', () => {
  assert.deepEqual(featuresOf({ inbox: true, assistant: 'yes', x: true, passwords: false }), { inbox: true, passwords: false });
  assert.deepEqual(featuresOf(null), {});
});

test('Developer is off by default, on once a task ran in a git folder, and the own switch wins', () => {
  assert.equal(featureOn('developer', {}, {}), false);
  assert.equal(featureOn('developer', {}, { developer: true }), true);
  assert.equal(featureOn('developer', { developer: false }, { developer: true }), false);
  assert.equal(featureOn('developer', { developer: true }, {}), true);
  assert.deepEqual(featuresOf({ developer: true, inbox: 1 }), { developer: true });
});

test('Settings › Passwords and keys is always listed, so Keys and the first vault can always be reached', () => {
  // Off (no vault yet, or turned off): still listed, with "Off"; its switch sits on top of the page.
  assert.deepEqual(passwordsEntry(true, false), { state: 'Off' });
  assert.deepEqual(passwordsEntry(true, true), {});
  // A computer's own service has no vaults (they live on a server), but Keys is inside the page: listed, no "Off".
  assert.deepEqual(passwordsEntry(false, false), {});
  assert.deepEqual(passwordsEntry(false, true), {});
});

test('a section or page of a module names that module, so opening it turns the module on', () => {
  assert.equal(featureOfSection('passwords'), 'passwords');
  assert.equal(featureOfSection('inbox'), 'inbox');
  for (const m of ['whatsapp', 'telegram', 'slack', 'discord', 'lark', 'email']) assert.equal(featureOfSection(m), 'assistant');
  assert.equal(featureOfSection('general'), null);
  assert.equal(featureOfSection('logins'), null);
});

test('Inbox is marked experimental beta (not ready to use) and gated behind when: inbox in keymap', () => {
  const inbox = FEATURES.find((f) => f.id === 'inbox');
  assert.ok(inbox, 'inbox feature exists');
  assert.match(inbox.about, /experimental beta/i);
  assert.match(inbox.about, /not ready to use/i);
  const openInbox = KEYMAP.find((a) => a.id === 'tasks.inbox');
  assert.equal(openInbox?.when, 'inbox');
  const inboxActions = KEYMAP.filter((a) => a.group === 'Inbox');
  assert.ok(inboxActions.length > 0);
  for (const a of inboxActions) assert.equal(a.when, 'inbox', `${a.id} must be gated behind when: 'inbox'`);
});
