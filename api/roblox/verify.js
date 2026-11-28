import { applySecurityHeaders, checkRateLimit, getClientIp } from '../_paymentSecurity.js';

async function readJsonBody(req) {
  if (Buffer.isBuffer(req.body)) {
    const raw = req.body.toString('utf8').trim();
    if (!raw) return {};
    try {
      return JSON.parse(raw);
    } catch {
      return {};
    }
  }
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string' && req.body.trim()) {
    try {
      return JSON.parse(req.body);
    } catch {
      return {};
    }
  }
  if (req && typeof req[Symbol.asyncIterator] === 'function') {
    try {
      const chunks = [];
      for await (const chunk of req) {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
      }
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return {};
      return JSON.parse(raw);
    } catch {
      return {};
    }
  }
  return {};
}

export default async function handler(req, res) {
  applySecurityHeaders(res, true);
  if (req.method !== 'POST') {
    res.status(405).json({ status: 'network_error', message: 'Method not allowed' });
    return;
  }

  const clientIp = getClientIp(req);
  const rate = checkRateLimit(`roblox-verify:${clientIp}`, 20, 5 * 60 * 1000);
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfterSec));
    res.status(429).json({
      status: 'network_error',
      message: `Too many verification checks. Please wait ${rate.retryAfterSec} seconds.`,
    });
    return;
  }

  const body = await readJsonBody(req);
  const cleanUsername = String(body.username || '').trim();
  const targetGroupId = Number(body.groupId);

  if (
    !/^[a-zA-Z0-9_]{3,20}$/.test(cleanUsername) ||
    !Number.isInteger(targetGroupId) ||
    targetGroupId <= 0
  ) {
    res.status(400).json({
      status: 'user_not_found',
      message: 'Please enter a valid Roblox username (3-20 letters, numbers, or underscores).',
    });
    return;
  }

  try {
    let userId =
      typeof body.knownUserId === 'number' &&
      Number.isInteger(body.knownUserId) &&
      body.knownUserId > 0
        ? body.knownUserId
        : null;
    let canonicalUsername = cleanUsername;

    if (!userId) {
      const userRes = await fetch('https://users.roblox.com/v1/usernames/users', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'Cache-Control': 'no-cache, no-store',
          'User-Agent': 'RobuxOra-Verifier/1.0',
        },
        body: JSON.stringify({ usernames: [cleanUsername], excludeBannedUsers: true }),
        cache: 'no-store',
        signal: AbortSignal.timeout(8000),
      });

      if (!userRes.ok) {
        res.json({
          status: 'network_error',
          message: 'Unable to reach Roblox API right now.',
        });
        return;
      }

      const userJson = await userRes.json();
      const found = userJson?.data?.[0];
      if (!found || typeof found.id !== 'number') {
        res.json({
          status: 'user_not_found',
          message: 'Roblox username not found. Please check your spelling and try again.',
        });
        return;
      }

      userId = found.id;
      canonicalUsername = found.name || cleanUsername;
    }

    const groupsRes = await fetch(
      `https://groups.roblox.com/v1/users/${userId}/groups/roles?_cb=${Date.now()}`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'Cache-Control': 'no-cache, no-store',
          Pragma: 'no-cache',
          'User-Agent': 'RobuxOra-Verifier/1.0',
        },
        cache: 'no-store',
        signal: AbortSignal.timeout(8000),
      }
    );

    if (!groupsRes.ok) {
      res.json({
        status: 'network_error',
        message: 'Unable to check Roblox groups right now.',
      });
      return;
    }

    const groupsJson = await groupsRes.json();
    const list = Array.isArray(groupsJson?.data) ? groupsJson.data : [];
    const joined = list.some((item) => Number(item?.group?.id) === targetGroupId);

    if (!joined) {
      res.json({ status: 'not_joined', userId, username: canonicalUsername });
      return;
    }

    res.json({ status: 'verified', userId, username: canonicalUsername });
  } catch {
    res.json({
      status: 'network_error',
      message: 'Network error while reaching Roblox API.',
    });
  }
}
