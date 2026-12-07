import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
const popup = await import('../popup.js').catch(() => ({}));
const options = await import('../options.js').catch(() => ({}));
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(setImmediate); };
async function setup(t, filename) {
  const html = await readFile(new URL(`../${filename}`, import.meta.url), 'utf8').catch(() => '');
  const dom = new JSDOM(html, { url: `https://extension.invalid/${filename}` });
  t.after(() => dom.window.close());
  const calls = [];
  let records = [{ topicId: '12', hiddenAt: 1000000000, expiresAt: 1864000000 }];
  let retentionDays = 10;
  const api = { runtime: { onMessage: { addListener() {} }, async openOptionsPage() { calls.push('options'); }, async sendMessage(message) {
    calls.push(message);
    if (message.action === 'RESTORE_ALL') records = [];
    if (message.action === 'RESTORE') records = records.filter(record => record.topicId !== message.topicId);
    if (message.action === 'SET_RETENTION') retentionDays = message.days;
    return { ok: true, data: { records, total: records.length, nextCursor: null, retentionDays } };
  } } };
  return { document: dom.window.document, window: dom.window, calls, api };
}

test('popup displays current settings and provides one-click restore-all', async t => {
  assert.equal(typeof popup.initPopup, 'function');
  const context = await setup(t, 'popup.html');
  await popup.initPopup(context.document, context.api);
  assert.match(context.document.querySelector('#summary').textContent, /1/);
  context.document.querySelector('#restore-all').click();
  await flush();
  assert.ok(context.calls.some(call => call.action === 'RESTORE_ALL'));
  assert.match(context.document.querySelector('#summary').textContent, /0/);
  context.document.querySelector('#open-options').click();
  await flush();
  assert.ok(context.calls.includes('options'));
});

test('options manually saves only integer retention days from 1 through 30', async t => {
  assert.equal(typeof options.initOptions, 'function');
  const context = await setup(t, 'options.html');
  await options.initOptions(context.document, context.api);
  const input = context.document.querySelector('#retention-days');
  assert.equal(input.value, '10');
  input.value = '5';
  context.document.querySelector('#settings-form').dispatchEvent(new context.window.Event('submit', { cancelable: true }));
  await flush();
  assert.ok(context.calls.some(call => call.action === 'SET_RETENTION' && call.days === 5));
  for (const value of ['0', '31', '1.5', '', '2e1']) {
    const count = context.calls.filter(call => call.action === 'SET_RETENTION').length;
    input.value = value;
    context.document.querySelector('#settings-form').dispatchEvent(new context.window.Event('submit', { cancelable: true }));
    await flush();
    assert.equal(context.calls.filter(call => call.action === 'SET_RETENTION').length, count);
    assert.match(context.document.querySelector('#status').textContent, /1.*30/);
  }
});

test('options lists individual restoration buttons and renders safe text', async t => {
  assert.equal(typeof options.initOptions, 'function');
  const context = await setup(t, 'options.html');
  await options.initOptions(context.document, context.api);
  const button = context.document.querySelector('[data-restore-id="12"]');
  assert.ok(button);
  assert.equal(context.document.querySelector('#history a').getAttribute('href'), 'https://linux.sb/topic/12');
  button.click();
  await flush();
  assert.ok(context.calls.some(call => call.action === 'RESTORE' && call.topicId === '12'));
  assert.equal(context.document.querySelectorAll('[data-restore-id]').length, 0);
});

test('successful restore followed by a failed read is reported as restored, not failed', async t => {
  const context = await setup(t, 'popup.html');
  const send = context.api.runtime.sendMessage;
  let committed = false;
  context.api.runtime.sendMessage = async message => {
    if (committed && message.action === 'LIST') return { ok: false, error: '读取失败' };
    const response = await send(message);
    if (message.action === 'RESTORE_ALL') committed = true;
    return response;
  };
  await popup.initPopup(context.document, context.api);
  context.document.querySelector('#restore-all').click();
  await flush();
  assert.equal(committed, true);
  const text = context.document.querySelector('#status').textContent;
  assert.match(text, /已恢复|已清空/);
  assert.doesNotMatch(text, /恢复失败/);
});

test('successful setting save followed by a failed read is not reported as an unsuccessful save', async t => {
  const context = await setup(t, 'options.html');
  const send = context.api.runtime.sendMessage;
  let committed = false;
  context.api.runtime.sendMessage = async message => {
    if (committed && message.action === 'LIST') return { ok: false, error: '读取失败' };
    const response = await send(message);
    if (message.action === 'SET_RETENTION') committed = true;
    return response;
  };
  await options.initOptions(context.document, context.api);
  context.document.querySelector('#retention-days').value = '5';
  context.document.querySelector('#settings-form').dispatchEvent(new context.window.Event('submit', { cancelable: true }));
  await flush();
  assert.equal(committed, true);
  const text = context.document.querySelector('#status').textContent;
  assert.match(text, /已保存/);
  assert.doesNotMatch(text, /操作失败/);
});

test('restore-all copy never falsely claims a delivery acknowledgment from website tabs', async t => {
  const context = await setup(t, 'popup.html');
  await popup.initPopup(context.document, context.api);
  context.document.querySelector('#restore-all').click();
  await flush();
  const text = context.document.querySelector('#status').textContent;
  assert.doesNotMatch(text, /已同步|也会同步显示/);
  assert.match(text, /刷新/);
});

test('popup surfaces failed reads rather than displaying a fake success', async t => {
  assert.equal(typeof popup.initPopup, 'function');
  const context = await setup(t, 'popup.html');
  context.api.runtime.sendMessage = async () => ({ ok: false, error: '读取失败' });
  await popup.initPopup(context.document, context.api);
  assert.match(context.document.querySelector('#status').textContent, /失败/);
  assert.equal(context.document.querySelector('#restore-all').disabled, true);
});
