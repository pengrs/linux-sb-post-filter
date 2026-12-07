import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Script } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { createRepository } from '../src/database.js';
import { createService } from '../src/service-worker.js';
import { DAY_MS } from '../src/policy.js';
const sourcePath = new URL('../src/content.js', import.meta.url);
const source = await readFile(sourcePath, 'utf8');
const tick = () => new Promise(setImmediate);

test('real repository, background routing and two DOM tabs share hide, restore and expiry state', async t => {
  let now = Date.UTC(2026, 11, 1);
  const repository = createRepository({ indexedDB: new IDBFactory(), IDBKeyRange, now: () => now });
  t.after(() => repository.close());
  const tabs = [];
  const pending = new Set();
  const api = {
    runtime: { id: 'integration-test' },
    tabs: {
      async query() { return tabs.map((_, index) => ({ id: index })); },
      async sendMessage(id, message) { tabs[id].listeners.forEach(listener => listener(message)); }
    },
    alarms: { async get() { return { name: 'lsb-expiry-cleanup' }; }, async create() {} }
  };
  const service = createService(api, repository);
  const channel = 'linux-sb-post-filter';
  const uiSender = { id: api.runtime.id, url: 'chrome-extension://integration-test/options.html' };
  await service.handle({ channel, action: 'SET_RETENTION', days: 5 }, uiSender);

  for (let index = 0; index < 2; index++) {
    const dom = new JSDOM('<ul class="post-list"><li class="post-item"><a class="post-title" href="/topic/12">帖子12</a></li><li class="post-item"><a class="post-title" href="/topic/34">帖子34</a></li></ul>', { url: 'https://linux.sb/', runScripts: 'outside-only' });
    t.after(() => dom.window.close());
    const listeners = [];
    tabs.push({ dom, listeners });
    dom.window.Date.now = () => now;
    dom.window.chrome = { runtime: {
      onMessage: { addListener: listener => listeners.push(listener) },
      sendMessage(message) {
        const task = service.handle(message, { id: api.runtime.id, url: 'https://linux.sb/' })
          .then(data => ({ ok: true, data }), error => ({ ok: false, error: error.message }));
        pending.add(task);
        void task.finally(() => pending.delete(task));
        return task;
      }
    } };
    new Script(source, { filename: fileURLToPath(sourcePath) }).runInContext(dom.getInternalVMContext());
  }
  async function settle() {
    for (let i = 0; i < 12; i++) {
      await tick();
      if (pending.size) await Promise.all([...pending]);
    }
  }
  const firstRow = tab => tab.dom.window.document.querySelector('.post-item');
  await settle();
  firstRow(tabs[0]).querySelector('.lsb-filter-hide').click();
  await settle();
  assert.equal((await repository.list()).total, 1);
  for (const tab of tabs) assert.equal(firstRow(tab).dataset.lsbFilterHidden, 'true', 'both open tabs hide the same ID');

  await service.handle({ channel, action: 'RESTORE_ALL' }, uiSender);
  await settle();
  for (const tab of tabs) assert.notEqual(firstRow(tab).dataset.lsbFilterHidden, 'true');
  assert.deepEqual(await repository.getSettings(), { retentionDays: 5 });

  firstRow(tabs[1]).querySelector('.lsb-filter-hide').click();
  await settle();
  now += 5 * DAY_MS;
  assert.deepEqual(await service.maintain(), { removed: 1 });
  await settle();
  for (const tab of tabs) assert.notEqual(firstRow(tab).dataset.lsbFilterHidden, 'true', 'maintenance restores both tabs at expiry');
  assert.equal((await repository.list()).total, 0);
});
