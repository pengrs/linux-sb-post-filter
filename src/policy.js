export const DAY_MS = 86_400_000;
export const DEFAULT_DAYS = 10;

export function normalizeTopicId(value) {
  const decimal = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof decimal !== 'string' || !decimal.length || decimal.length > 16 || /[^0-9]/.test(decimal)) {
    throw new TypeError('帖子 ID 必须是有效的正整数');
  }
  const number = Number(decimal);
  if (!Number.isSafeInteger(number) || number <= 0) throw new TypeError('帖子 ID 超出有效范围');
  return String(number);
}

export function topicIdFromUrl(href, base = 'https://linux.sb/') {
  if (typeof href !== 'string' || !href.trim()) return null;
  try {
    const url = new URL(href, base);
    if (url.origin !== 'https://linux.sb' || url.username || url.password) return null;
    const match = /^\/topic\/([0-9]{1,16})\/?$/.exec(url.pathname);
    return match ? normalizeTopicId(match[1]) : null;
  } catch { return null; }
}

export function validateDays(value) {
  const validString = typeof value === 'string' && value.length > 0 && value.length <= 16 && !/[^0-9]/.test(value);
  const number = validString ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isInteger(number) || number < 1 || number > 30) {
    throw new RangeError('请输入 1–30 之间的整数天数');
  }
  return number;
}

export function expiresAt(hiddenAt, days) {
  if (!Number.isSafeInteger(hiddenAt) || hiddenAt < 0) throw new TypeError('隐藏时间无效');
  return hiddenAt + validateDays(days) * DAY_MS;
}

export function isExpired(record, days, now = Date.now()) {
  return now >= expiresAt(record.hiddenAt, days);
}
