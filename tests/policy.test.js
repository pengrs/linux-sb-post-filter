import test from 'node:test';
import assert from 'node:assert/strict';

const policy = await import('../src/policy.js').catch(() => ({}));
const DAY_MS = 86_400_000;
const START = Date.UTC(2026, 11, 1, 12);

function exportedFunction(name) {
  assert.equal(typeof policy[name], 'function', `policy.js must export ${name}()`);
  return policy[name];
}

// Invalid IDs must never become usable IDs. The contract permits rejection
// through a null result or an Error, without prescribing a particular error type.
function assertInvalidTopicId(normalizeTopicId, value, label) {
  let result;
  try {
    result = normalizeTopicId(value);
  } catch (error) {
    assert.ok(error instanceof Error, `${label}: rejection must use an Error`);
    return;
  }
  assert.equal(result, null, `${label}: invalid input must not yield an ID`);
}

test('policy exposes the exact day length and ten-day default', () => {
  assert.equal(policy.DAY_MS, DAY_MS);
  assert.equal(policy.DEFAULT_DAYS, 10);
});

test('normalizeTopicId accepts positive safe integer numbers', () => {
  const normalizeTopicId = exportedFunction('normalizeTopicId');
  for (const value of [1, 42, 37_922, 9_999_999_999_999, Number.MAX_SAFE_INTEGER]) {
    assert.equal(normalizeTopicId(value), String(value));
  }
});

test('normalizeTopicId canonicalizes decimal strings without losing precision', () => {
  const normalizeTopicId = exportedFunction('normalizeTopicId');
  const cases = [
    ['1', '1'],
    ['37922', '37922'],
    ['00037922', '37922'],
    ['0000000000000001', '1'],
    ['9007199254740991', '9007199254740991'],
  ];
  for (const [value, expected] of cases) {
    assert.equal(normalizeTopicId(value), expected, value);
  }
});

test('normalizeTopicId rejects zero, fractions, negatives and unsafe numbers', () => {
  const normalizeTopicId = exportedFunction('normalizeTopicId');
  const cases = [
    ['zero', 0],
    ['negative zero', -0],
    ['negative integer', -1],
    ['fraction', 1.5],
    ['unsafe integer', Number.MAX_SAFE_INTEGER + 1],
    ['seventeen-digit number', 10_000_000_000_000_000],
    ['NaN', NaN],
    ['positive infinity', Infinity],
    ['negative infinity', -Infinity],
  ];
  for (const [label, value] of cases) {
    assertInvalidTopicId(normalizeTopicId, value, label);
  }
});

test('normalizeTopicId rejects malformed, unsafe and non-ASCII decimal strings', () => {
  const normalizeTopicId = exportedFunction('normalizeTopicId');
  const values = [
    '', ' ', '0', '0000', '-1', '+1', '1.0', '1.5', '1e3', '1E3',
    '0x10', '0b10', '1_000', ' 42', '42 ', '42\n', '\t42', '4 2',
    '42/1', '42abc', '9007199254740992', '9007199254740993',
    '10000000000000000', '999999999999999999999999999999',
    '１２３', '١٢٣', '帖子42', "42' OR 1=1 --", '42\u0000',
  ];
  for (const value of values) {
    assertInvalidTopicId(normalizeTopicId, value, JSON.stringify(value));
  }
});

test('normalizeTopicId rejects missing values and non-number/non-string types', () => {
  const normalizeTopicId = exportedFunction('normalizeTopicId');
  const cases = [
    ['undefined', undefined], ['null', null], ['true', true], ['false', false],
    ['empty array', []], ['numeric array', [42]], ['object', {}],
    ['boxed number', new Number(42)], ['bigint', 42n], ['symbol', Symbol('42')],
  ];
  for (const [label, value] of cases) {
    assertInvalidTopicId(normalizeTopicId, value, label);
  }
});

test('topicIdFromUrl accepts HTTPS topic links with an optional slash, query or hash', () => {
  const topicIdFromUrl = exportedFunction('topicIdFromUrl');
  const cases = [
    ['https://linux.sb/topic/37922', '37922'],
    ['https://linux.sb/topic/00037922/', '37922'],
    ['https://linux.sb/topic/37922?sort=latest', '37922'],
    ['https://linux.sb/topic/37922#reply-4', '37922'],
    ['https://linux.sb/topic/37922/?q=%E5%B8%96%E5%AD%90#reply', '37922'],
    ['https://linux.sb/topic/9007199254740991', '9007199254740991'],
  ];
  for (const [href, expected] of cases) {
    assert.equal(topicIdFromUrl(href), expected, href);
  }
});

test('topicIdFromUrl resolves relative links against the default or explicit base', () => {
  const topicIdFromUrl = exportedFunction('topicIdFromUrl');
  assert.equal(topicIdFromUrl('/topic/00042'), '42');
  assert.equal(topicIdFromUrl('topic/42'), '42');
  assert.equal(topicIdFromUrl('//linux.sb/topic/42'), '42');
  assert.equal(topicIdFromUrl('../topic/42', 'https://linux.sb/latest/'), '42');
  assert.equal(topicIdFromUrl('/topic/42', 'https://linux.sb/latest?page=2'), '42');
  assert.equal(topicIdFromUrl('/topic/42', 'https://example.invalid/'), null);
  assert.equal(topicIdFromUrl('/topic/42', 'http://linux.sb/'), null);
  assert.equal(topicIdFromUrl('/topic/42', 'not a URL'), null);
});

test('topicIdFromUrl rejects foreign origins, alternate protocols and misleading hosts', () => {
  const topicIdFromUrl = exportedFunction('topicIdFromUrl');
  const values = [
    'https://example.invalid/topic/42',
    '//example.invalid/topic/42',
    'http://linux.sb/topic/42',
    'ftp://linux.sb/topic/42',
    'file:///topic/42',
    'javascript:alert(42)',
    'data:text/plain,/topic/42',
    'https://www.linux.sb/topic/42',
    'https://linux.sb.example.invalid/topic/42',
    'https://linux.sb@evil.invalid/topic/42',
    'https://linux.sb:8443/topic/42',
  ];
  for (const href of values) {
    assert.equal(topicIdFromUrl(href), null, href);
  }
});

test('topicIdFromUrl rejects other routes and invalid or overlong topic IDs', () => {
  const topicIdFromUrl = exportedFunction('topicIdFromUrl');
  const values = [
    '/', '/latest', '/topics/42', '/other/topic/42', '/topic', '/topic/',
    '/topic/42/extra', '/topic/42//', '/topic/0', '/topic/000', '/topic/-1',
    '/topic/+1', '/topic/1.5', '/topic/1e3', '/topic/%34%32', '/topic/帖子',
    '/topic/9007199254740992', '/topic/10000000000000000',
    '/?next=/topic/42', '/#topic/42',
  ];
  for (const href of values) {
    assert.equal(topicIdFromUrl(href), null, href);
  }
});

test('topicIdFromUrl safely rejects absent, empty and incorrectly typed href values', () => {
  const topicIdFromUrl = exportedFunction('topicIdFromUrl');
  for (const value of [undefined, null, '', ' ', 42, true, false, [], {}, Symbol('href')]) {
    assert.equal(topicIdFromUrl(value), null);
  }
});

test('validateDays accepts every number and integer string in the inclusive 1..30 range', () => {
  const validateDays = exportedFunction('validateDays');
  for (let days = 1; days <= 30; days += 1) {
    assert.equal(validateDays(days), days);
    assert.equal(validateDays(String(days)), days);
  }
  assert.equal(validateDays('0010'), 10);
});

test('validateDays rejects out-of-range values and fractional numbers', () => {
  const validateDays = exportedFunction('validateDays');
  const values = [0, -0, -1, 31, Number.MAX_SAFE_INTEGER, 0.999, 1.5, 30.001, '0', '-1', '31'];
  for (const value of values) {
    assert.throws(() => validateDays(value), undefined, `must reject ${String(value)}`);
  }
});

test('validateDays rejects empty strings, exponent notation, decimals and illegal characters', () => {
  const validateDays = exportedFunction('validateDays');
  const values = [
    '', ' ', '\n\t', '1e1', '1E1', '1.0', '10.5', '.5', '0xA', '0b10',
    '1_0', '10days', '１０', '十', "10' OR 1=1 --", '10\u0000',
  ];
  for (const value of values) {
    assert.throws(() => validateDays(value), undefined, `must reject ${JSON.stringify(value)}`);
  }
});

test('validateDays rejects null, booleans, non-finite numbers and coercible objects', () => {
  const validateDays = exportedFunction('validateDays');
  const values = [
    undefined, null, true, false, NaN, Infinity, -Infinity,
    [], [10], {}, new Number(10), 10n, Symbol('days'),
  ];
  for (const value of values) {
    assert.throws(() => validateDays(value));
  }
});

test('expiresAt derives expiry from the original timestamp and the supplied retention', () => {
  const expiresAt = exportedFunction('expiresAt');
  for (const hiddenAt of [0, START, START + 123]) {
    for (const days of [1, 10, 30]) {
      assert.equal(expiresAt(hiddenAt, days), hiddenAt + days * DAY_MS);
    }
  }
  assert.equal(expiresAt(START, '10'), START + 10 * DAY_MS);
});

test('isExpired uses an exact greater-than-or-equal expiry boundary', () => {
  const isExpired = exportedFunction('isExpired');
  const record = Object.freeze({ topicId: '42', hiddenAt: START });
  for (const days of [1, 10, 30]) {
    const expiry = START + days * DAY_MS;
    assert.equal(isExpired(record, days, expiry - 1), false, `${days} days: one ms before`);
    assert.equal(isExpired(record, days, expiry), true, `${days} days: exact expiry`);
    assert.equal(isExpired(record, days, expiry + 1), true, `${days} days: one ms after`);
  }
  assert.deepEqual(record, { topicId: '42', hiddenAt: START });
});

test('isExpired recalculates expiry using current settings rather than stale cached expiry', () => {
  const isExpired = exportedFunction('isExpired');
  const record = Object.freeze({
    topicId: '42',
    hiddenAt: START,
    expiresAt: START + DAY_MS,
  });
  const now = START + 2 * DAY_MS;
  assert.equal(isExpired(record, 1, now), true);
  assert.equal(isExpired(record, 10, now), false);
  assert.equal(isExpired(record, 30, now), false);
});

test('isExpired keeps newly hidden and future-dated records active before their expiry', () => {
  const isExpired = exportedFunction('isExpired');
  assert.equal(isExpired({ topicId: '1', hiddenAt: START }, 10, START), false);
  assert.equal(isExpired({ topicId: '2', hiddenAt: START + DAY_MS }, 1, START), false);
});
