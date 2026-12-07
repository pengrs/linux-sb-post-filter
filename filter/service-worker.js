import { createRepository } from './database.js';
import { normalizeTopicId, validateDays } from './policy.js';

const CHANNEL = 'linux-sb-post-filter';
const ALARM = 'lsb-expiry-cleanup';
const SITE_ACTIONS = new Set(['LOOKUP', 'HIDE', 'RESTORE', 'OPEN_OPTIONS']);
const UI_ACTIONS = new Set([...SITE_ACTIONS, 'GET_SETTINGS', 'SET_RETENTION', 'RESTORE_ALL', 'LIST']);

function authorize(api, message, sender) {
  if (sender?.id !== api.runtime.id || message?.channel !== CHANNEL) throw new Error('请求来源无效');
  let url;
  try { url = new URL(sender.url); } catch { throw new Error('请求来源无效'); }
  // sender.id 已校验为本扩展，因此本扩展的任意页面（popup/popup.html、options.html）都是可信 UI；
  // 修复：此前白名单写死 '/popup.html'，而 popup 实际位于 '/popup/popup.html'，导致弹窗内帖子收纳全部报"操作失败"。
  const ui = url.protocol === 'chrome-extension:' && url.hostname === api.runtime.id;
  const site = url.origin === 'https://linux.sb' || url.origin === 'http://linux.sb';
  if (!(ui ? UI_ACTIONS : site ? SITE_ACTIONS : new Set()).has(message.action)) {
    throw new Error('不允许的扩展操作');
  }
}

function lookupIds(topicIds) {
  if (!Array.isArray(topicIds) || topicIds.length > 500) throw new TypeError('一次最多查询 500 个帖子');
  return [...new Set(topicIds.map(normalizeTopicId))];
}

export function createService(api, repository) {
  async function notify() {
    try {
      const tabs = await api.tabs.query({ url: 'https://linux.sb/*' });
      const message = { channel: CHANNEL, action: 'CHANGED' };
      const sends = tabs.filter(tab => Number.isInteger(tab.id)).map(tab => api.tabs.sendMessage(tab.id, message));
      if (api.runtime.sendMessage) sends.push(api.runtime.sendMessage(message));
      // A tab loaded before installation, or a closed popup, has no listener. Persistence still succeeded.
      await Promise.allSettled(sends);
    } catch (error) {
      console.warn('帖子收纳：同步通知未送达，刷新列表后将重新读取记录', error);
    }
  }

  async function ensureAlarm() {
    if (!await api.alarms.get(ALARM)) await api.alarms.create(ALARM, { periodInMinutes: 30 });
  }

  async function maintain() {
    await ensureAlarm();
    const result = await repository.cleanup();
    if (result.removed > 0) await notify();
    return result;
  }

  async function dispatch(message) {
    switch (message.action) {
      case 'LOOKUP': return repository.lookup(lookupIds(message.topicIds));
      case 'GET_SETTINGS': return repository.getSettings();
      case 'LIST': return repository.list({ limit: message.limit ?? 50, cursor: message.cursor ?? null });
      case 'OPEN_OPTIONS': await api.runtime.openOptionsPage(); return {};
      case 'HIDE': return repository.hide(normalizeTopicId(message.topicId));
      case 'RESTORE': await repository.restore(normalizeTopicId(message.topicId)); return {};
      case 'RESTORE_ALL': await repository.restoreAll(); return {};
      case 'SET_RETENTION': return repository.setRetentionDays(validateDays(message.days));
      default: throw new Error('不支持的扩展操作');
    }
  }

  async function handle(message, sender) {
    authorize(api, message, sender);
    const result = await dispatch(message);
    if (['HIDE', 'RESTORE', 'RESTORE_ALL', 'SET_RETENTION'].includes(message.action)) await notify();
    return result;
  }

  function register() {
    api.runtime.onMessage.addListener((message, sender, respond) => {
      if (message?.channel !== CHANNEL || message.action === 'CHANGED') return false;
      void handle(message, sender).then(data => respond({ ok: true, data })).catch(error => {
        console.error('帖子收纳：后台请求失败', error);
        const detail = error instanceof TypeError || error instanceof RangeError
          ? error.message : '操作失败，请重新打开扩展或刷新页面后重试';
        respond({ ok: false, error: detail });
      });
      return true;
    });
    api.runtime.onInstalled.addListener(maintain);
    api.runtime.onStartup.addListener(maintain);
    api.alarms.onAlarm.addListener(alarm => alarm.name === ALARM ? maintain() : undefined);
    void ensureAlarm().catch(error => console.error('帖子收纳：无法创建定时清理任务', error));
  }

  return { handle, maintain, register };
}

if (typeof chrome !== 'undefined' && chrome.runtime?.id) {
  createService(chrome, createRepository({ indexedDB, IDBKeyRange })).register();
}
