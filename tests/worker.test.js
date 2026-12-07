import test from 'node:test';
import assert from 'node:assert/strict';
const module = await import('../src/service-worker.js').catch(() => ({}));
const CHANNEL = 'linux-sb-post-filter';
const extensionSender = { id: 'test-extension', url: 'chrome-extension://test-extension/options.html' };
const siteSender = { id: 'test-extension', url: 'https://linux.sb/' };

function setup() {
  assert.equal(typeof module.createService, 'function', 'service factory must exist');
  const calls = [];
  const listeners = {};
  const settings = { retentionDays: 10 };
  const repo = {
    async getSettings() { return { ...settings }; },
    async setRetentionDays(days) { settings.retentionDays = days; calls.push(['set', days]); return { ...settings }; },
    async hide(topicId) { calls.push(['hide', topicId]); return { topicId, hiddenAt: 100 }; },
    async lookup(topicIds) { calls.push(['lookup', topicIds]); return { records: [], ...settings }; },
    async restore(id) { calls.push(['restore', id]); },
    async restoreAll() { calls.push(['restoreAll']); },
    async cleanup() { calls.push(['cleanup']); return { removed: 0 }; },
    async list(options) { calls.push(['list', options]); return { records: [], total: 0, nextCursor: null, ...settings }; }
  };
  const event = name => ({ addListener(fn) { listeners[name] = fn; } });
  const api = {
    runtime: { id: 'test-extension', onMessage: event('message'), onInstalled: event('installed'), onStartup: event('startup'), async openOptionsPage() { calls.push(['options']); } },
    tabs: { async query(query) { calls.push(['tabs', query]); return [{ id: 1 }, { id: 2 }]; }, async sendMessage(id, message) { calls.push(['notify', id, message]); } },
    alarms: { onAlarm: event('alarm'), async get() { return undefined; }, async create(name, value) { calls.push(['alarm', name, value]); } }
  };
  return { service: module.createService(api, repo), repo, api, calls, listeners };
}
const message = (action, data = {}) => ({ channel: CHANNEL, action, ...data });

test('worker accepts a lookup only from the actual extension on linux.sb', async () => {
  const { service, calls } = setup();
  await service.handle(message('LOOKUP', { topicIds: ['12'] }), siteSender);
  assert.ok(calls.some(([type]) => type === 'lookup'));
  await assert.rejects(() => service.handle(message('LOOKUP', { topicIds: ['12'] }), { id: 'evil', url: 'https://linux.sb/' }));
  await assert.rejects(() => service.handle(message('LOOKUP', { topicIds: ['12'] }), { ...siteSender, url: 'https://evil.example/' }));
});

test('site content cannot change retention or clear all history', async () => {
  const { service } = setup();
  await assert.rejects(() => service.handle(message('SET_RETENTION', { days: 5 }), siteSender));
  await assert.rejects(() => service.handle(message('RESTORE_ALL'), siteSender));
  await assert.rejects(() => service.handle(message('LIST'), siteSender));
});

test('valid hide persists first and sends live state-change notifications', async () => {
  const { service, calls } = setup();
  await service.handle(message('HIDE', { topicId: '12' }), siteSender);
  assert.ok(calls.some(([type, id]) => type === 'hide' && id === '12'));
  const notifications = calls.filter(([type]) => type === 'notify');
  assert.equal(notifications.length, 2);
  assert.equal(notifications[0][2].action, 'CHANGED');
  assert.deepEqual(calls.find(([type]) => type === 'tabs')[1], { url: 'https://linux.sb/*' });
});

test('extension restore-all clears records before broadcasting', async () => {
  const { service, calls } = setup();
  await service.handle(message('RESTORE_ALL'), extensionSender);
  assert.ok(calls.findIndex(([type]) => type === 'restoreAll') < calls.findIndex(([type]) => type === 'notify'));
});

test('retention is validated at the worker boundary, not only in the UI', async () => {
  const { service, calls } = setup();
  for (const days of [0, 31, 1.5, '', '2e1', null, true]) {
    await assert.rejects(() => service.handle(message('SET_RETENTION', { days }), extensionSender));
  }
  await service.handle(message('SET_RETENTION', { days: '5' }), extensionSender);
  assert.ok(calls.some(([type, days]) => type === 'set' && days === 5));
});

test('worker rejects malformed IDs, unbounded batches and unknown actions', async () => {
  const { service } = setup();
  await assert.rejects(() => service.handle(message('HIDE', { topicId: '../12' }), siteSender));
  await assert.rejects(() => service.handle(message('LOOKUP', { topicIds: Array(501).fill('12') }), siteSender));
  await assert.rejects(() => service.handle(message('LOOKUP', { topicIds: '12' }), siteSender));
  await assert.rejects(() => service.handle(message('UNRECOGNIZED'), extensionSender));
});

test('background registration handles alarms, startup and message replies', async t => {
  const errors = t.mock.method(console, 'error', () => {});
  const { service, listeners, calls } = setup();
  service.register();
  assert.equal(listeners.message({ channel: 'other' }, siteSender, () => assert.fail()), false);
  const response = await new Promise(resolve => {
    assert.equal(listeners.message(message('GET_SETTINGS'), extensionSender, resolve), true);
  });
  assert.equal(response.ok, true);
  assert.equal(response.data.retentionDays, 10);
  const rejected = await new Promise(resolve => listeners.message(message('RESTORE_ALL'), siteSender, resolve));
  assert.equal(rejected.ok, false);
  assert.ok(rejected.error);
  await listeners.startup();
  await listeners.installed();
  await listeners.alarm({ name: 'lsb-expiry-cleanup' });
  assert.ok(calls.some(([type]) => type === 'alarm'));
  assert.ok(calls.filter(([type]) => type === 'cleanup').length >= 3);
  assert.equal(errors.mock.callCount(), 1, 'rejected access is logged once');
});
