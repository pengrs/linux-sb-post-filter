import test from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';

const database = await import('../src/database.js').catch(() => ({}));
const DAY_MS = 86_400_000;
const START = Date.UTC(2026, 11, 1, 12);
const DATABASE_NAME = 'linux-sb-post-filter-repository-tests';
const METHODS = [
  'getSettings', 'setRetentionDays', 'hide', 'lookup', 'restore',
  'restoreAll', 'cleanup', 'list', 'close',
];

function repositoryFactory() {
  assert.equal(
    typeof database.createRepository,
    'function',
    'database.js must export createRepository()',
  );
  return database.createRepository;
}

async function createFixture(t) {
  const createRepository = repositoryFactory();
  const indexedDB = new IDBFactory();
  let timestamp = START;
  let connections = [];
  const options = {
    indexedDB,
    IDBKeyRange,
    now: () => timestamp,
    databaseName: DATABASE_NAME,
  };
  const open = async () => {
    const repository = await createRepository(options);
    assert.ok(repository && typeof repository === 'object', 'factory must return a repository');
    for (const method of METHODS) {
      assert.equal(typeof repository[method], 'function', `repository must expose ${method}()`);
    }
    connections = [...connections, repository];
    return repository;
  };
  const close = async (repository) => {
    await repository.close();
    connections = connections.filter((connection) => connection !== repository);
  };
  t.after(async () => {
    for (const repository of connections) await repository.close();
  });
  const repository = await open();
  return { repository, open, close, setNow: (value) => { timestamp = value; } };
}

function visibleRecord(topicId, hiddenAt = START, days = 10) {
  return { topicId, hiddenAt, expiresAt: hiddenAt + days * DAY_MS };
}

function assertRecords(actual, expected) {
  assert.ok(Array.isArray(actual), 'records must be an array');
  const byTopicId = (left, right) => left.topicId.localeCompare(right.topicId);
  assert.deepEqual(actual.toSorted(byTopicId), expected.toSorted(byTopicId));
}

test('a fresh repository exposes the complete API and defaults to ten days', async (t) => {
  const { repository } = await createFixture(t);
  assert.deepEqual(await repository.getSettings(), { retentionDays: 10 });
  assert.deepEqual(await repository.lookup([]), { records: [], retentionDays: 10 });
  assert.deepEqual(await repository.list(), {
    records: [], nextCursor: null, total: 0, retentionDays: 10,
  });
  assert.deepEqual(await repository.cleanup(), { removed: 0 });
});

test('retention accepts both boundary values and integer strings', async (t) => {
  const { repository } = await createFixture(t);
  for (const value of [1, 30, '1', '30', '10']) {
    const retentionDays = Number(value);
    assert.deepEqual(await repository.setRetentionDays(value), { retentionDays });
    assert.deepEqual(await repository.getSettings(), { retentionDays });
    assert.equal((await repository.lookup([])).retentionDays, retentionDays);
    assert.equal((await repository.list()).retentionDays, retentionDays);
  }
});

test('invalid retention values reject without changing the saved setting', async (t) => {
  const { repository } = await createFixture(t);
  await repository.setRetentionDays(7);
  const values = [undefined, null, true, false, '', ' ', '1e1', '1.0', 0, 31, 1.5, NaN, Infinity, [10]];
  for (const value of values) {
    await assert.rejects(async () => repository.setRetentionDays(value));
    assert.deepEqual(await repository.getSettings(), { retentionDays: 7 });
  }
});

test('hide saves a canonical ID and returns the persisted hiding time', async (t) => {
  const { repository } = await createFixture(t);
  assert.deepEqual(await repository.hide('00037922'), { topicId: '37922', hiddenAt: START, expiresAt: START + 10 * DAY_MS });
  assert.deepEqual(await repository.hide(42), { topicId: '42', hiddenAt: START, expiresAt: START + 10 * DAY_MS });
  const lookup = await repository.lookup(['37922', '42']);
  assertRecords(lookup.records, [visibleRecord('37922'), visibleRecord('42')]);
  assert.equal(lookup.retentionDays, 10);
});

test('hidden records and settings survive closing and reopening the same database', async (t) => {
  const { repository, close, open } = await createFixture(t);
  await repository.setRetentionDays(30);
  await repository.hide('37922');
  await close(repository);
  const reopened = await open();
  assert.deepEqual(await reopened.getSettings(), { retentionDays: 30 });
  assert.deepEqual(await reopened.lookup(['37922']), {
    records: [visibleRecord('37922', START, 30)], retentionDays: 30,
  });
  assert.equal((await reopened.list()).total, 1);
});

test('lookup returns only requested IDs and does not change its input', async (t) => {
  const { repository } = await createFixture(t);
  await Promise.all(['1', '2', '3'].map((topicId) => repository.hide(topicId)));
  const topicIds = Object.freeze(['3', '1', '999']);
  const result = await repository.lookup(topicIds);
  assertRecords(result.records, [visibleRecord('1'), visibleRecord('3')]);
  assert.equal(result.retentionDays, 10);
  assert.deepEqual(topicIds, ['3', '1', '999']);
  assert.equal((await repository.list()).total, 3);
});

test('lookup canonicalizes requested IDs and returns each record at most once', async (t) => {
  const { repository } = await createFixture(t);
  await repository.hide('42');
  assert.deepEqual(await repository.lookup(['42', '00042', 42, '42']), {
    records: [visibleRecord('42')], retentionDays: 10,
  });
});

test('an empty lookup never returns unrelated stored records', async (t) => {
  const { repository } = await createFixture(t);
  await repository.hide('42');
  assert.deepEqual(await repository.lookup([]), { records: [], retentionDays: 10 });
  assert.equal((await repository.list()).total, 1);
});

test('invalid topic IDs cannot create hidden records', async (t) => {
  const { repository } = await createFixture(t);
  const values = [
    undefined, null, true, [], {}, '', '0', -1, 1.5,
    Number.MAX_SAFE_INTEGER + 1, '9007199254740992', '10000000000000000',
    '１２３', '帖子42', "42' OR 1=1 --",
  ];
  for (const value of values) {
    await assert.rejects(async () => repository.hide(value));
  }
  assert.equal((await repository.list()).total, 0);
});

test('hiding the same canonical ID twice never grows the stored count', async (t) => {
  const { repository } = await createFixture(t);
  await repository.hide('00042');
  await repository.hide(42);
  await repository.hide('42');
  const page = await repository.list();
  assert.equal(page.total, 1);
  assertRecords(page.records, [visibleRecord('42')]);
});

test('hiding an existing ID again refreshes hiddenAt and its effective expiry', async (t) => {
  const { repository, setNow } = await createFixture(t);
  await repository.hide('42');
  const hiddenAt = START + 2 * DAY_MS + 123;
  setNow(hiddenAt);
  assert.deepEqual(await repository.hide('42'), { topicId: '42', hiddenAt, expiresAt: hiddenAt + 10 * DAY_MS });
  assert.deepEqual(await repository.lookup(['42']), {
    records: [visibleRecord('42', hiddenAt)], retentionDays: 10,
  });
  assert.equal((await repository.list()).total, 1);
});

test('lookup stops matching at the exact expiry without an explicit cleanup', async (t) => {
  const { repository, setNow } = await createFixture(t);
  await repository.hide('42');
  setNow(START + 10 * DAY_MS - 1);
  assert.deepEqual(await repository.lookup(['42']), {
    records: [visibleRecord('42')], retentionDays: 10,
  });
  setNow(START + 10 * DAY_MS);
  assert.deepEqual(await repository.lookup(['42']), { records: [], retentionDays: 10 });
  setNow(START + 10 * DAY_MS + 1);
  assert.deepEqual(await repository.lookup(['42']), { records: [], retentionDays: 10 });
});

test('list excludes expired records from both its records and its total', async (t) => {
  const { repository, setNow } = await createFixture(t);
  await repository.hide('1');
  setNow(START + DAY_MS);
  await repository.hide('2');
  setNow(START + 10 * DAY_MS);
  assert.deepEqual(await repository.list(), {
    records: [visibleRecord('2', START + DAY_MS)],
    nextCursor: null,
    total: 1,
    retentionDays: 10,
  });
});

test('cleanup deletes exactly the expired rows, reports the count and is idempotent', async (t) => {
  const { repository, setNow } = await createFixture(t);
  await Promise.all(['1', '2'].map((topicId) => repository.hide(topicId)));
  setNow(START + DAY_MS);
  await repository.hide('3');
  setNow(START + 10 * DAY_MS - 1);
  assert.deepEqual(await repository.cleanup(), { removed: 0 });
  setNow(START + 10 * DAY_MS);
  assert.deepEqual(await repository.cleanup(), { removed: 2 });
  assert.deepEqual(await repository.cleanup(), { removed: 0 });
  assertRecords((await repository.lookup(['1', '2', '3'])).records, [
    visibleRecord('3', START + DAY_MS),
  ]);
  assert.equal((await repository.list()).total, 1);
});

test('shortening retention immediately expires old rows while keeping recent rows', async (t) => {
  const { repository, setNow } = await createFixture(t);
  await repository.hide('1');
  setNow(START + 2 * DAY_MS);
  await repository.hide('2');
  assert.deepEqual(await repository.setRetentionDays(1), { retentionDays: 1 });
  assert.deepEqual(await repository.lookup(['1', '2']), {
    records: [visibleRecord('2', START + 2 * DAY_MS, 1)], retentionDays: 1,
  });
  assert.equal((await repository.list()).total, 1);
});

test('shortening purges expired rows before an immediate extension can revive them', async (t) => {
  const { repository, setNow, close, open } = await createFixture(t);
  await repository.hide('1');
  setNow(START + 2 * DAY_MS);
  await repository.setRetentionDays(1);
  // Deliberately do not read or call cleanup between the two setting changes.
  await repository.setRetentionDays(30);
  assert.deepEqual(await repository.lookup(['1']), { records: [], retentionDays: 30 });
  await close(repository);
  const reopened = await open();
  assert.equal((await reopened.list()).total, 0);
});

test('extending retention recalculates expiry without rewriting hiddenAt', async (t) => {
  const { repository, setNow } = await createFixture(t);
  await repository.setRetentionDays(1);
  await repository.hide('42');
  setNow(START + DAY_MS - 1);
  await repository.setRetentionDays(30);
  setNow(START + 2 * DAY_MS);
  assert.deepEqual(await repository.lookup(['42']), {
    records: [visibleRecord('42', START, 30)], retentionDays: 30,
  });
  setNow(START + 30 * DAY_MS);
  assert.deepEqual(await repository.lookup(['42']), { records: [], retentionDays: 30 });
});

test('increasing retention cannot resurrect records that cleanup has deleted', async (t) => {
  const { repository, setNow } = await createFixture(t);
  await repository.setRetentionDays(1);
  await repository.hide('42');
  setNow(START + DAY_MS);
  assert.deepEqual(await repository.cleanup(), { removed: 1 });
  await repository.setRetentionDays(30);
  assert.deepEqual(await repository.lookup(['42']), { records: [], retentionDays: 30 });
  assert.equal((await repository.list()).total, 0);
});

test('restore removes only the selected canonical ID and is idempotent', async (t) => {
  const { repository } = await createFixture(t);
  await Promise.all(['1', '2', '3'].map((topicId) => repository.hide(topicId)));
  await repository.restore('0002');
  assertRecords((await repository.lookup(['1', '2', '3'])).records, [
    visibleRecord('1'), visibleRecord('3'),
  ]);
  assert.equal((await repository.list()).total, 2);
  await repository.restore('2');
  await repository.restore('999');
  assert.equal((await repository.list()).total, 2);
});

test('individual restoration survives a database restart', async (t) => {
  const { repository, close, open } = await createFixture(t);
  await repository.hide('42');
  await repository.restore('42');
  await close(repository);
  const reopened = await open();
  assert.deepEqual(await reopened.lookup(['42']), { records: [], retentionDays: 10 });
});

test('restoreAll clears records, keeps settings and persists that state after reopening', async (t) => {
  const { repository, close, open } = await createFixture(t);
  await repository.setRetentionDays(7);
  await Promise.all(['1', '2', '3'].map((topicId) => repository.hide(topicId)));
  await repository.restoreAll();
  assert.deepEqual(await repository.getSettings(), { retentionDays: 7 });
  assert.deepEqual(await repository.lookup(['1', '2', '3']), { records: [], retentionDays: 7 });
  await close(repository);
  const reopened = await open();
  assert.deepEqual(await reopened.list(), {
    records: [], nextCursor: null, total: 0, retentionDays: 7,
  });
  await reopened.hide('4');
  assert.deepEqual(await reopened.lookup(['4']), {
    records: [visibleRecord('4', START, 7)], retentionDays: 7,
  });
});

test('restoreAll on an empty repository remains safe and preserves retention', async (t) => {
  const { repository } = await createFixture(t);
  await repository.setRetentionDays(30);
  await repository.restoreAll();
  await repository.restoreAll();
  assert.deepEqual(await repository.list(), {
    records: [], nextCursor: null, total: 0, retentionDays: 30,
  });
});

test('list defaults to fifty records and returns an accurate total and final cursor', async (t) => {
  const { repository } = await createFixture(t);
  await Promise.all(Array.from({ length: 55 }, (_, index) => repository.hide(String(index + 1))));
  const first = await repository.list();
  assert.equal(first.records.length, 50);
  assert.equal(first.total, 55);
  assert.equal(first.retentionDays, 10);
  assert.ok(first.nextCursor && typeof first.nextCursor === 'object');
  const last = first.records.at(-1);
  assert.deepEqual(first.nextCursor, { hiddenAt: last.hiddenAt, topicId: last.topicId });
  const second = await repository.list({ cursor: first.nextCursor });
  assert.equal(second.records.length, 5);
  assert.equal(second.total, 55);
  assert.equal(second.nextCursor, null);
  assert.equal(new Set([...first.records, ...second.records].map((record) => record.topicId)).size, 55);
});

test('same-time pagination never duplicates or loses records across cursor boundaries', async (t) => {
  const { repository } = await createFixture(t);
  const topicIds = ['1', '2', '3', '9', '10', '11', '19', '20', '21', '99', '100', '101', '9007199254740991'];
  await Promise.all(topicIds.map((topicId) => repository.hide(topicId)));
  let cursor = null;
  let records = [];
  let finished = false;
  for (let pageNumber = 0; pageNumber < 6; pageNumber += 1) {
    const page = await repository.list({ limit: 3, cursor });
    assert.equal(page.total, topicIds.length);
    assert.equal(page.retentionDays, 10);
    assert.ok(page.records.length > 0 && page.records.length <= 3);
    records = [...records, ...page.records];
    if (page.nextCursor === null) {
      finished = true;
      break;
    }
    const last = page.records.at(-1);
    assert.deepEqual(page.nextCursor, { hiddenAt: last.hiddenAt, topicId: last.topicId });
    assert.notDeepEqual(page.nextCursor, cursor, 'the cursor must advance');
    cursor = Object.freeze({ ...page.nextCursor });
  }
  assert.equal(finished, true, 'pagination must terminate');
  assert.equal(records.length, topicIds.length);
  assert.equal(new Set(records.map((record) => record.topicId)).size, topicIds.length);
  assertRecords(records, topicIds.map((topicId) => visibleRecord(topicId)));
});

test('a one-record page returns null when no further records remain', async (t) => {
  const { repository } = await createFixture(t);
  await repository.hide('42');
  assert.deepEqual(await repository.list({ limit: 1, cursor: null }), {
    records: [visibleRecord('42')], nextCursor: null, total: 1, retentionDays: 10,
  });
});

test('concurrent hides of the same ID persist one complete record', async (t) => {
  const { repository } = await createFixture(t);
  const results = await Promise.all(Array.from({ length: 32 }, () => repository.hide('42')));
  for (const result of results) assert.deepEqual(result, { topicId: '42', hiddenAt: START, expiresAt: START + 10 * DAY_MS });
  assert.deepEqual(await repository.list(), {
    records: [visibleRecord('42')], nextCursor: null, total: 1, retentionDays: 10,
  });
});

test('concurrent repositories do not lose distinct or duplicate writes', async (t) => {
  const { repository, open } = await createFixture(t);
  const peer = await open();
  const topicIds = Array.from({ length: 32 }, (_, index) => String(index + 1));
  await Promise.all(topicIds.map((topicId, index) => (
    index % 2 === 0 ? repository.hide(topicId) : peer.hide(topicId)
  )));
  await Promise.all([repository.hide('42'), peer.hide('00042')]);
  const expected = [...topicIds, '42'].map((topicId) => visibleRecord(topicId));
  assertRecords((await repository.lookup([...topicIds, '42'])).records, expected);
  assert.equal((await peer.list()).total, expected.length);
});

test('bulk lookup and bounded listing handle more than ten thousand hidden records', async (t) => {
  const { repository } = await createFixture(t);
  const count = 10_001;
  await Promise.all(Array.from({ length: count }, (_, index) => repository.hide(String(index + 1))));
  const lookup = await repository.lookup(Object.freeze(['1', '5000', '10001', '20000']));
  assertRecords(lookup.records, ['1', '5000', '10001'].map((topicId) => visibleRecord(topicId)));
  assert.equal(lookup.retentionDays, 10);
  const page = await repository.list({ limit: 25 });
  assert.equal(page.records.length, 25);
  assert.equal(page.total, count);
  assert.ok(page.nextCursor);
  await repository.restoreAll();
  assert.equal((await repository.list()).total, 0);
});

test('an IndexedDB opening failure rejects hide instead of reporting a successful save', async (t) => {
  const createRepository = repositoryFactory();
  const indexedDB = new IDBFactory();
  const failure = new DOMException('simulated IndexedDB open failure', 'UnknownError');
  const unavailableIndexedDB = new Proxy(indexedDB, {
    get(target, property, receiver) {
      if (property === 'open') return () => { throw failure; };
      return Reflect.get(target, property, receiver);
    },
  });
  await assert.rejects(async () => {
    const repository = await createRepository({
      indexedDB: unavailableIndexedDB,
      IDBKeyRange,
      now: () => START,
      databaseName: DATABASE_NAME,
    });
    assert.equal(typeof repository.hide, 'function', 'repository must expose hide()');
    assert.equal(typeof repository.close, 'function', 'repository must expose close()');
    t.after(async () => repository.close());
    await repository.hide('42');
  }, /simulated IndexedDB open failure/);
});
