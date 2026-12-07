import { DAY_MS, DEFAULT_DAYS, normalizeTopicId, validateDays, expiresAt } from './policy.js';

const STORES = ['hidden', 'settings'];
const requestResult = request => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error || new Error('读取本地数据库失败'));
});

function transactionResult(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error || new Error('本地数据库事务已取消'));
    transaction.onerror = () => reject(transaction.error || new Error('本地数据库事务失败'));
  });
}

function deleteExpired(store, range) {
  return new Promise((resolve, reject) => {
    let removed = 0;
    const request = store.index('hiddenAt').openCursor(range);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) { resolve(removed); return; }
      const deletion = cursor.delete();
      deletion.onerror = () => reject(deletion.error);
      deletion.onsuccess = () => { removed += 1; cursor.continue(); };
    };
  });
}

function readPage(store, range, limit) {
  return new Promise((resolve, reject) => {
    const records = [];
    const request = store.index('recency').openCursor(range, 'prev');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor || records.length > limit) { resolve(records); return; }
      records.push(cursor.value);
      cursor.continue();
    };
  });
}

export function createRepository({
  indexedDB = globalThis.indexedDB,
  IDBKeyRange = globalThis.IDBKeyRange,
  now = Date.now,
  databaseName = 'linux-sb-post-filter'
} = {}) {
  let connection = null;

  function open() {
    if (!connection) {
      connection = new Promise((resolve, reject) => {
        const request = indexedDB.open(databaseName, 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          const hidden = db.createObjectStore('hidden', { keyPath: 'topicId' });
          hidden.createIndex('hiddenAt', 'hiddenAt');
          hidden.createIndex('recency', ['hiddenAt', 'topicId']);
          db.createObjectStore('settings').put(DEFAULT_DAYS, 'retentionDays');
        };
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => { db.close(); connection = null; };
          resolve(db);
        };
        request.onerror = () => reject(request.error || new Error('无法打开本地数据库'));
        request.onblocked = () => reject(new Error('数据库被旧版本占用，请关闭旧设置页后重试'));
      }).catch(error => { connection = null; throw error; });
    }
    return connection;
  }

  async function transact(mode, operation) {
    const db = await open();
    const transaction = db.transaction(STORES, mode);
    const completed = transactionResult(transaction);
    // Observe rejection immediately; the original failure is still propagated below.
    void completed.catch(() => {});
    try {
      const result = await operation(transaction);
      await completed;
      return result;
    } catch (error) {
      try { transaction.abort(); } catch { /* Already aborted or completed. */ }
      await completed.catch(() => {});
      throw error;
    }
  }

  async function daysIn(transaction) {
    return validateDays((await requestResult(transaction.objectStore('settings').get('retentionDays'))) ?? DEFAULT_DAYS);
  }

  async function purge(transaction, days, timestamp) {
    return deleteExpired(transaction.objectStore('hidden'), IDBKeyRange.upperBound(timestamp - days * DAY_MS));
  }

  async function cleanOperation(operation) {
    return transact('readwrite', async transaction => {
      const days = await daysIn(transaction);
      const timestamp = now();
      const removed = await purge(transaction, days, timestamp);
      return operation(transaction, days, timestamp, removed);
    });
  }

  async function getSettings() {
    return transact('readonly', async transaction => ({ retentionDays: await daysIn(transaction) }));
  }

  async function setRetentionDays(value) {
    const retentionDays = validateDays(value);
    return cleanOperation(async (transaction, _oldDays, timestamp) => {
      await requestResult(transaction.objectStore('settings').put(retentionDays, 'retentionDays'));
      await purge(transaction, retentionDays, timestamp);
      return { retentionDays };
    });
  }

  async function hide(value) {
    const topicId = normalizeTopicId(value);
    return cleanOperation(async (transaction, retentionDays, timestamp) => {
      const record = { topicId, hiddenAt: timestamp };
      await requestResult(transaction.objectStore('hidden').put(record));
      return { ...record, expiresAt: expiresAt(timestamp, retentionDays) };
    });
  }

  async function lookup(values) {
    if (!Array.isArray(values)) throw new TypeError('帖子查询必须使用 ID 数组');
    const ids = [...new Set(values.map(normalizeTopicId))];
    return cleanOperation(async (transaction, retentionDays) => {
      const store = transaction.objectStore('hidden');
      const matches = await Promise.all(ids.map(id => requestResult(store.get(id))));
      return { records: matches.filter(Boolean).map(record => ({ ...record, expiresAt: expiresAt(record.hiddenAt, retentionDays) })), retentionDays };
    });
  }

  async function restore(value) {
    const topicId = normalizeTopicId(value);
    return cleanOperation(transaction => requestResult(transaction.objectStore('hidden').delete(topicId)));
  }

  async function restoreAll() {
    return transact('readwrite', transaction => requestResult(transaction.objectStore('hidden').clear()));
  }

  async function cleanup() {
    return cleanOperation((_transaction, _days, _timestamp, removed) => ({ removed }));
  }

  async function list({ limit = 50, cursor = null } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new RangeError('每页条数必须在 1–100 之间');
    let range = null;
    if (cursor !== null) {
      if (!cursor || !Number.isSafeInteger(cursor.hiddenAt) || cursor.hiddenAt < 0) throw new TypeError('分页位置无效');
      range = IDBKeyRange.upperBound([cursor.hiddenAt, normalizeTopicId(cursor.topicId)], true);
    }
    return cleanOperation(async (transaction, retentionDays) => {
      const store = transaction.objectStore('hidden');
      const total = await requestResult(store.count());
      const page = await readPage(store, range, limit);
      const records = page.slice(0, limit).map(record => ({ ...record, expiresAt: expiresAt(record.hiddenAt, retentionDays) }));
      const last = records.at(-1);
      const nextCursor = page.length > limit ? { hiddenAt: last.hiddenAt, topicId: last.topicId } : null;
      return { records, nextCursor, total, retentionDays };
    });
  }

  async function close() {
    const db = connection ? await connection : null;
    db?.close();
    connection = null;
  }

  return { getSettings, setRetentionDays, hide, lookup, restore, restoreAll, cleanup, list, close };
}
