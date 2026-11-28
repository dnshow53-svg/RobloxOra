import {
  ADMIN_EMAIL,
  applySecurityHeaders,
  checkRateLimit,
  createAdminToken,
  getClientIp,
  isAdminRequest,
  resetRateLimit,
  verifyAdminEmail,
  verifyAdminPassword,
  verifyFirebaseAdminIdToken,
} from '../_paymentSecurity.js';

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
  if (req.body && typeof req.body === 'object') {
    return req.body;
  }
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
  const method = String(req.method || 'GET').toUpperCase();
  if (method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  if (method === 'GET') {
    if (!isAdminRequest(req)) {
      res.status(401).json({ ok: false, error: 'Admin session invalid or expired.' });
      return;
    }
    res.status(200).json({ ok: true, email: ADMIN_EMAIL });
    return;
  }
  if (method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const clientIp = getClientIp(req);
  const rateBucket = `admin-login:${clientIp}`;
  const rate = checkRateLimit(rateBucket, 5, 15 * 60 * 1000);
  if (!rate.allowed) {
    res.setHeader('Retry-After', String(rate.retryAfterSec));
    res.status(429).json({
      error: `Too many failed login attempts. Please wait ${rate.retryAfterSec} seconds before trying again.`,
    });
    return;
  }

  const body = await readJsonBody(req);

  // Support verified Firebase Admin Google ID token exchange for in-memory API Bearer token
  if (typeof body.firebaseIdToken === 'string' && body.firebaseIdToken.trim()) {
    try {
      const verifiedPayload = await verifyFirebaseAdminIdToken(body.firebaseIdToken.trim());
      if (!verifiedPayload) {
        res.status(401).json({ error: 'Invalid or unauthorized Firebase Admin token.' });
        return;
      }
      resetRateLimit(rateBucket);
      const token = createAdminToken(ADMIN_EMAIL);
      res.status(200).json({ ok: true, email: ADMIN_EMAIL, token });
      return;
    } catch {
      res.status(401).json({ error: 'Unable to verify Firebase Admin session.' });
      return;
    }
  }

  const cleanEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';

  if (!verifyAdminEmail(cleanEmail) || !verifyAdminPassword(password)) {
    res.status(401).json({ error: 'Invalid Admin email or password.' });
    return;
  }

  resetRateLimit(rateBucket);
  const token = createAdminToken(ADMIN_EMAIL);
  res.status(200).json({ ok: true, email: ADMIN_EMAIL, token });
}
