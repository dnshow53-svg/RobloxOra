import crypto from 'node:crypto';

export const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'dnshow53@gmail.com').trim().toLowerCase();
export const ADMIN_PASSWORD_SALT = '51c0c6174f3020278f724f2d13cc5279';
export const ADMIN_PASSWORD_HASH =
  '9e33ba706560d5f69067e5eeb4b4250d5ded8b7cccd9d20401ae9b5e3db97fb9c60ced8f5292f0ad2b4ef1501494e5ff4d2d7fdc366eae6a242670598428d5ff';

export const OFFICIAL_MFS_NUMBER = (process.env.MFS_OFFICIAL_RECEIVER || '01764088123').trim();
export const FIREBASE_PROJECT_ID = 'roblox-robux-3a02b';

export const VALID_STATUSES = new Set([
  'Waiting',
  'Pending',
  'Approved',
  'Completed',
  'Cancelled',
]);

export const WEBHOOK_MAX_SKEW_MS = 5 * 60 * 1000; // ±5 minutes anti-replay window
export const NONCE_TTL_MS = 10 * 60 * 1000; // 10 minutes nonce retention
const MAX_SECURITY_LOGS = 500;

// In-process async FIFO lock to serialize payment verification & TrxID reservation against race conditions
let paymentLockTail = Promise.resolve();

export function withPaymentLock(fn) {
  const next = paymentLockTail.then(() => fn(), () => fn());
  paymentLockTail = next.catch(() => {});
  return next;
}

export function verifyAdminEmail(candidate) {
  if (typeof candidate !== 'string') return false;
  const cleanCandidate = candidate.trim().toLowerCase();
  if (!cleanCandidate || !ADMIN_EMAIL) return false;
  const a = crypto.createHash('sha256').update(cleanCandidate, 'utf8').digest();
  const b = crypto.createHash('sha256').update(ADMIN_EMAIL.toLowerCase(), 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

export function verifyAdminPassword(candidate) {
  if (!candidate) return false;
  const cleanCandidate = String(candidate).trim();
  if (!cleanCandidate) return false;
  const rawEnv = process.env.ADMIN_PASSWORD;
  const envPass = typeof rawEnv === 'string' ? rawEnv.trim() : '';
  if (envPass.length > 0) {
    const a = crypto.createHash('sha256').update(cleanCandidate, 'utf8').digest();
    const b = crypto.createHash('sha256').update(envPass, 'utf8').digest();
    if (crypto.timingSafeEqual(a, b)) return true;
  }
  const derived = crypto.scryptSync(cleanCandidate, ADMIN_PASSWORD_SALT, 64);
  const expected = Buffer.from(ADMIN_PASSWORD_HASH, 'hex');
  return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
}

export function hashCustomerPassword(plainPassword) {
  const clean = String(plainPassword || '');
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(clean, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyCustomerPassword(candidate, storedPassword) {
  const cleanCandidate = String(candidate || '');
  const stored = String(storedPassword || '');
  if (!cleanCandidate || !stored) return false;
  if (stored.startsWith('scrypt$')) {
    const parts = stored.split('$');
    if (parts.length !== 3) return false;
    const [, salt, hexHash] = parts;
    if (!salt || !hexHash) return false;
    try {
      const derived = crypto.scryptSync(cleanCandidate, salt, 64);
      const expected = Buffer.from(hexHash, 'hex');
      return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
    } catch {
      return false;
    }
  }
  // Legacy plaintext compatibility with timing-safe comparison
  const a = crypto.createHash('sha256').update(cleanCandidate, 'utf8').digest();
  const b = crypto.createHash('sha256').update(stored, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

export function sanitizeUserForClient(user) {
  if (!user || typeof user !== 'object') return user;
  const { password: _omitted, ...safe } = user;
  return safe;
}

function getSessionSigningKey() {
  const configured = (process.env.ADMIN_SESSION_SECRET || '').trim();
  if (configured) return configured;
  const adminBasis = (process.env.ADMIN_PASSWORD || '').trim() || ADMIN_PASSWORD_HASH;
  return crypto
    .createHmac('sha256', ADMIN_PASSWORD_SALT)
    .update(`robuxora-admin-session:${adminBasis}`, 'utf8')
    .digest('hex');
}

export function createAdminToken(email = ADMIN_EMAIL) {
  const payload = {
    email: String(email || ADMIN_EMAIL).toLowerCase(),
    role: 'admin',
    iat: Date.now(),
    exp: Date.now() + 12 * 60 * 60 * 1000,
    jti: crypto.randomBytes(12).toString('hex'),
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSigningKey())
    .update(encoded, 'utf8')
    .digest('hex');
  return `${encoded}.${sig}`;
}

export function verifyAdminTokenString(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [encoded, providedSig] = token.split('.');
  if (!encoded || !providedSig) return null;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSigningKey())
    .update(encoded, 'utf8')
    .digest('hex');
  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (
      !decoded ||
      decoded.role !== 'admin' ||
      String(decoded.email || '').toLowerCase() !== ADMIN_EMAIL.toLowerCase() ||
      typeof decoded.exp !== 'number' ||
      decoded.exp < Date.now()
    ) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

export function createCustomerToken(user) {
  const payload = {
    userId: String(user?.id || ''),
    email: String(user?.email || '').trim().toLowerCase(),
    role: 'user',
    iat: Date.now(),
    exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
    jti: crypto.randomBytes(12).toString('hex'),
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSigningKey())
    .update(`customer:${encoded}`, 'utf8')
    .digest('hex');
  return `${encoded}.${sig}`;
}

export function verifyCustomerTokenString(token) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [encoded, providedSig] = token.split('.');
  if (!encoded || !providedSig) return null;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSigningKey())
    .update(`customer:${encoded}`, 'utf8')
    .digest('hex');
  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (
      !decoded ||
      decoded.role !== 'user' ||
      !decoded.email ||
      !decoded.userId ||
      typeof decoded.exp !== 'number' ||
      decoded.exp < Date.now()
    ) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

export function extractBearerToken(req) {
  const authHeader = req?.headers?.authorization || req?.headers?.Authorization || '';
  if (typeof authHeader !== 'string') return '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

export function isAdminRequest(req) {
  const token = extractBearerToken(req);
  if (!token) return false;
  return Boolean(verifyAdminTokenString(token));
}

export function getCustomerSessionFromRequest(req) {
  const token = extractBearerToken(req);
  if (!token) return null;
  return verifyCustomerTokenString(token);
}

const rateLimitStore = new Map();

export function checkRateLimit(bucketKey, maxAttempts = 10, windowMs = 15 * 60 * 1000) {
  const now = Date.now();
  if (rateLimitStore.size > 5000) {
    for (const [k, v] of rateLimitStore.entries()) {
      if (v.resetAt <= now) rateLimitStore.delete(k);
    }
  }
  const existing = rateLimitStore.get(bucketKey);
  if (!existing || existing.resetAt <= now) {
    const next = { count: 1, resetAt: now + windowMs };
    rateLimitStore.set(bucketKey, next);
    return { allowed: true, remaining: Math.max(0, maxAttempts - 1), retryAfterSec: 0 };
  }
  existing.count += 1;
  if (existing.count > maxAttempts) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    };
  }
  return {
    allowed: true,
    remaining: Math.max(0, maxAttempts - existing.count),
    retryAfterSec: 0,
  };
}

export function resetRateLimit(bucketKey) {
  rateLimitStore.delete(bucketKey);
}

export function applySecurityHeaders(res, isApi = true) {
  if (!res || typeof res.setHeader !== 'function') return;
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (isApi) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
  }
}

export function isSafeImageUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return true;
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
    return trimmed.length <= 7 * 1024 * 1024;
  }
  if (/^(\/src\/assets\/|\/assets\/|\/uploads\/)[a-zA-Z0-9._\-\/]+$/.test(trimmed)) {
    return !trimmed.includes('..');
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function isSafeRobloxGroupUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'www.roblox.com' || host === 'roblox.com';
  } catch {
    return false;
  }
}

export function hasValidImageMagicBytes(buffer, ext) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return false;
  const e = String(ext || '').toLowerCase();
  if (e === 'png') {
    return (
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a
    );
  }
  if (e === 'jpg' || e === 'jpeg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (e === 'gif') {
    return (
      buffer[0] === 0x47 &&
      buffer[1] === 0x49 &&
      buffer[2] === 0x46 &&
      buffer[3] === 0x38
    );
  }
  if (e === 'webp') {
    return (
      buffer.slice(0, 4).toString('ascii') === 'RIFF' &&
      buffer.slice(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

let cachedGoogleCerts = { certs: null, expiresAtMs: 0 };

async function getFirebasePublicCerts(forceRefresh = false) {
  if (!forceRefresh && cachedGoogleCerts.certs && Date.now() < cachedGoogleCerts.expiresAtMs) {
    return cachedGoogleCerts.certs;
  }
  const res = await fetch(
    'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com',
    { signal: AbortSignal.timeout(6000) }
  );
  if (!res.ok) {
    const err = new Error(`Failed to fetch Firebase public certificates (HTTP ${res.status}).`);
    err.code = 'CERT_FETCH_FAILED';
    throw err;
  }
  const certs = await res.json();
  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const ttlMs = maxAgeMatch ? Math.max(60, Number(maxAgeMatch[1])) * 1000 : 300_000;
  cachedGoogleCerts = { certs, expiresAtMs: Date.now() + ttlMs };
  return certs;
}

export async function verifyFirebaseGoogleIdToken(idToken) {
  if (typeof idToken !== 'string') return null;
  const parts = idToken.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  let header;
  let payload;
  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!header || header.alg !== 'RS256' || !header.kid) return null;

  let certs = await getFirebasePublicCerts(false);
  let certPem = certs?.[header.kid];
  if (!certPem) {
    certs = await getFirebasePublicCerts(true);
    certPem = certs?.[header.kid];
  }
  if (!certPem) return null;

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const signature = Buffer.from(sigB64, 'base64url');
  if (!verifier.verify(certPem, signature)) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  if (
    payload.aud !== FIREBASE_PROJECT_ID ||
    payload.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}` ||
    typeof payload.exp !== 'number' ||
    payload.exp <= nowSec ||
    typeof payload.iat !== 'number' ||
    payload.iat > nowSec + 300 ||
    !payload.sub ||
    payload.email_verified !== true ||
    typeof payload.email !== 'string' ||
    !payload.email.trim()
  ) {
    return null;
  }
  return payload;
}

export async function verifyFirebaseAdminIdToken(idToken) {
  const payload = await verifyFirebaseGoogleIdToken(idToken);
  if (!payload) return null;
  if (!verifyAdminEmail(String(payload.email || ''))) {
    return null;
  }
  return payload;
}

export async function verifyFirebasePhoneIdToken(idToken) {
  if (typeof idToken !== 'string') return null;
  const parts = idToken.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  let header;
  let payload;
  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!header || header.alg !== 'RS256' || !header.kid) return null;

  let certs = await getFirebasePublicCerts(false);
  let certPem = certs?.[header.kid];
  if (!certPem) {
    certs = await getFirebasePublicCerts(true);
    certPem = certs?.[header.kid];
  }
  if (!certPem) return null;

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const signature = Buffer.from(sigB64, 'base64url');
  if (!verifier.verify(certPem, signature)) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  if (
    payload.aud !== FIREBASE_PROJECT_ID ||
    payload.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}` ||
    typeof payload.exp !== 'number' ||
    payload.exp <= nowSec ||
    typeof payload.iat !== 'number' ||
    payload.iat > nowSec + 300 ||
    !payload.sub ||
    typeof payload.phone_number !== 'string' ||
    !/^\+[1-9]\d{7,14}$/.test(payload.phone_number.trim())
  ) {
    return null;
  }
  return payload;
}

export function normalizeAnyPhoneE164(rawPhone) {
  const cleaned = String(rawPhone || '').trim().replace(/[\s\-().]/g, '');
  if (!cleaned) return '';
  const hasPlus = cleaned.startsWith('+');
  const digits = cleaned.replace(/[^\d]/g, '');
  if (!digits) return '';
  if (!hasPlus && /^01[3-9]\d{8}$/.test(digits)) {
    return `+880${digits.slice(1)}`;
  }
  if (!hasPlus && /^1[3-9]\d{8}$/.test(digits)) {
    return `+880${digits}`;
  }
  if (/^8801[3-9]\d{8}$/.test(digits)) {
    return `+${digits}`;
  }
  if (hasPlus && /^[1-9]\d{7,14}$/.test(digits)) {
    return `+${digits}`;
  }
  return '';
}

export function createEmailOtpChallengeToken(email, otpCode) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanOtp = String(otpCode || '').trim();
  const exp = Date.now() + 10 * 60 * 1000;
  const nonce = crypto.randomBytes(8).toString('hex');
  const otpMac = crypto
    .createHmac('sha256', getSessionSigningKey())
    .update(`otp:${cleanEmail}:${cleanOtp}:${exp}:${nonce}`, 'utf8')
    .digest('hex');
  const payload = { email: cleanEmail, exp, nonce, otpMac };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSigningKey())
    .update(`otp-chal:${encoded}`, 'utf8')
    .digest('hex');
  return `${encoded}.${sig}`;
}

export function verifyEmailOtpChallenge(email, otpCode, challengeToken) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanOtp = String(otpCode || '').trim();
  if (!cleanEmail || !/^\d{6}$/.test(cleanOtp) || typeof challengeToken !== 'string' || !challengeToken.includes('.')) {
    return false;
  }
  const [encoded, providedSig] = challengeToken.split('.');
  if (!encoded || !providedSig) return false;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSigningKey())
    .update(`otp-chal:${encoded}`, 'utf8')
    .digest('hex');
  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;

  try {
    const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (
      !decoded ||
      decoded.email !== cleanEmail ||
      typeof decoded.exp !== 'number' ||
      decoded.exp < Date.now() ||
      !decoded.nonce ||
      !decoded.otpMac
    ) {
      return false;
    }
    const candidateMac = crypto
      .createHmac('sha256', getSessionSigningKey())
      .update(`otp:${cleanEmail}:${cleanOtp}:${decoded.exp}:${decoded.nonce}`, 'utf8')
      .digest('hex');
    const c = Buffer.from(candidateMac, 'utf8');
    const d = Buffer.from(String(decoded.otpMac), 'utf8');
    return c.length === d.length && crypto.timingSafeEqual(c, d);
  } catch {
    return false;
  }
}

export function createVerifiedEmailProofToken(email) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const payload = {
    email: cleanEmail,
    purpose: 'signup_email_verified',
    exp: Date.now() + 20 * 60 * 1000,
    jti: crypto.randomBytes(8).toString('hex'),
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSigningKey())
    .update(`email-proof:${encoded}`, 'utf8')
    .digest('hex');
  return `${encoded}.${sig}`;
}

export function verifyEmailProofToken(token, expectedEmail) {
  const cleanExpected = String(expectedEmail || '').trim().toLowerCase();
  if (!cleanExpected || typeof token !== 'string' || !token.includes('.')) return false;
  const [encoded, providedSig] = token.split('.');
  if (!encoded || !providedSig) return false;
  const expectedSig = crypto
    .createHmac('sha256', getSessionSigningKey())
    .update(`email-proof:${encoded}`, 'utf8')
    .digest('hex');
  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  try {
    const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    return Boolean(
      decoded &&
        decoded.purpose === 'signup_email_verified' &&
        decoded.email === cleanExpected &&
        typeof decoded.exp === 'number' &&
        decoded.exp >= Date.now()
    );
  } catch {
    return false;
  }
}

const adminFailedAttemptsMap = new Map();

export function recordAdminFailedAttempt(clientKey) {
  const key = String(clientKey || 'unknown');
  const now = Date.now();
  const existing = adminFailedAttemptsMap.get(key);
  if (!existing || existing.resetAt <= now) {
    const next = { count: 1, resetAt: now + 30 * 60 * 1000 };
    adminFailedAttemptsMap.set(key, next);
    return 1;
  }
  existing.count += 1;
  return existing.count;
}

export function resetAdminFailedAttempts(clientKey) {
  adminFailedAttemptsMap.delete(String(clientKey || 'unknown'));
}

export function normalizeMethodName(method) {
  const m = String(method || '').toLowerCase();
  if (m.includes('rocket') || m.includes('dbbl')) return 'Rocket';
  if (m.includes('bkash') || m.includes('b-kash')) return 'bKash';
  return 'Nagad';
}

export function normalizePhoneNumber(rawPhone, allowRocketAccount = false) {
  const digits = String(rawPhone || '').replace(/[^\d]/g, '');
  if (!digits) return '';
  if (digits.startsWith('8801') && digits.length === 13) {
    return `0${digits.slice(3)}`;
  }
  if (allowRocketAccount && digits.startsWith('8801') && digits.length === 14 && /^8801[3-9]\d{9}$/.test(digits)) {
    return `0${digits.slice(3, 13)}`;
  }
  if (/^01[3-9]\d{8}$/.test(digits)) {
    return digits;
  }
  if (allowRocketAccount && /^01[3-9]\d{9}$/.test(digits)) {
    return digits.slice(0, 11);
  }
  return '';
}

export function phonesMatch(phoneA, phoneB) {
  const a = normalizePhoneNumber(phoneA, true);
  const b = normalizePhoneNumber(phoneB, true);
  return Boolean(a && b && a === b);
}

export function amountsMatchExact(amountA, amountB) {
  return Math.round(Number(amountA || 0) * 100) === Math.round(Number(amountB || 0) * 100);
}

export function validateSenderPhone(rawPhone) {
  const raw = String(rawPhone || '').trim();
  if (!raw) return { valid: true, normalized: '' };
  const normalized = normalizePhoneNumber(raw);
  if (!normalized) {
    return {
      valid: false,
      normalized: '',
      error: 'Invalid Sender Phone Number. Enter a valid 11-digit BD mobile number (e.g. 01XXXXXXXXX).',
    };
  }
  return { valid: true, normalized };
}

export function validateMfsTrxId(method, rawTrxId) {
  const clean = String(rawTrxId || '').trim().toUpperCase();
  if (!clean) {
    return { valid: false, normalized: '', error: 'Transaction ID is required.' };
  }
  if (!/^[A-Z0-9]{6,20}$/.test(clean)) {
    return {
      valid: false,
      normalized: clean,
      error:
        'Invalid Transaction ID format. Use only 6–20 letters and numbers from your Nagad/Rocket SMS (no spaces or symbols).',
    };
  }
  const digitCount = (clean.match(/\d/g) || []).length;
  if (digitCount < 2) {
    return {
      valid: false,
      normalized: clean,
      error:
        'Invalid Transaction ID. Real Nagad, Rocket, and bKash TrxIDs always contain numbers. Please copy the exact TrxID from your payment SMS.',
    };
  }
  if (/^(.)\1{4,}$/.test(clean) || /^123456/.test(clean) || /^012345/.test(clean)) {
    return {
      valid: false,
      normalized: clean,
      error:
        'Test or repeated-digit Transaction IDs are not accepted. Please enter your real payment TrxID.',
    };
  }
  const normalizedMethod = normalizeMethodName(method);
  if (clean.length < 8) {
    return {
      valid: false,
      normalized: clean,
      error: `${normalizedMethod} Transaction ID must be at least 8 characters long.`,
    };
  }
  if (normalizedMethod === 'Rocket' && digitCount < 4) {
    return {
      valid: false,
      normalized: clean,
      error: 'Invalid Rocket Transaction ID. Rocket TxnIds contain at least 4 digits.',
    };
  }
  return { valid: true, normalized: clean };
}

export function parseMfsSmsStrict(rawText, senderHint = '') {
  const text = String(rawText || '').trim();
  if (!text) {
    return { ok: false, suspicious: false, error: 'Empty SMS text.' };
  }
  if (text.length > 1000) {
    return { ok: false, suspicious: true, error: 'SMS payload exceeds allowed length.' };
  }

  const combined = `${senderHint} ${text}`.toLowerCase();
  let method = 'Nagad';
  if (combined.includes('rocket') || combined.includes('16216') || combined.includes('dbbl')) {
    method = 'Rocket';
  } else if (combined.includes('bkash') || combined.includes('b-kash')) {
    method = 'bKash';
  } else if (combined.includes('nagad') || combined.includes('16167')) {
    method = 'Nagad';
  }

  // Must carry real incoming MFS credit phrasing (reject arbitrary spoofed or outgoing text)
  const hasMfsCreditSignal =
    /(you have received|received\s+(?:tk|bdt|taka|money)|money\s+received|send\s*money\s+received|cash[\-\s]*in|received\s+from|credited(?:\s+to|\s+with|\s+tk|\s+bdt)?|p2p\s+(?:transfer|received|from)|fund\s+received|transfer\s+from)/i.test(
      text
    );
  const explicitTrxRegex =
    /(?:trx\s*id|txn\s*id|txid|trxid|txnid|txn\s*no|transaction\s*id)\s*[:#\-]?\s*([A-Z0-9]{6,20})/i;
  const refTrxRegex = /(?:ref(?:\s*id|\s*no)?)\s*[:#\-]?\s*([A-Z0-9]{6,20})/i;
  const trxMatch = text.match(explicitTrxRegex) || text.match(refTrxRegex);

  if (!hasMfsCreditSignal || !trxMatch) {
    return {
      ok: false,
      suspicious: true,
      error:
        'Unrecognized or potentially fabricated SMS format. Must include official MFS receipt text (received Tk/BDT + TrxID/TxnId).',
    };
  }

  // Reject failed/cancelled/reversed MFS notices if present
  if (/\b(failed|cancelled|canceled|reversed|declined|insufficient)\b/i.test(text)) {
    return {
      ok: false,
      suspicious: true,
      error: 'SMS indicates a failed, reversed, or cancelled transaction.',
    };
  }

  // Exclude Fee / Balance / Commission snippets when extracting received BDT amount
  const textWithoutBalOrFee = text.replace(
    /\b(?:new\s+balance|current\s+balance|balance|bal|fee|charge|comm|commission)\b\s*[:#\-]?\s*(?:tk|bdt|taka)?\.?\s*[0-9,]+(?:\.[0-9]{1,2})?(?:\s*(?:tk|bdt|taka))?/gi,
    ' '
  );
  const labeledAmountMatch = textWithoutBalOrFee.match(
    /(?:amount|amt|received|credited|cash[\-\s]*in)\s*[:\-]?\s*(?:tk|bdt|taka)?\.?\s*([0-9,]+(?:\.[0-9]{1,2})?)/i
  );
  const currencyPrefixMatch = textWithoutBalOrFee.match(
    /(?:tk|bdt|taka)\s*\.?\s*([0-9,]+(?:\.[0-9]{1,2})?)/i
  );
  const currencySuffixMatch = textWithoutBalOrFee.match(
    /([0-9,]+(?:\.[0-9]{1,2})?)\s*(?:tk|bdt|taka)\b/i
  );
  const amountMatch = labeledAmountMatch || currencyPrefixMatch || currencySuffixMatch;

  const trxId = trxMatch?.[1]?.toUpperCase().trim() || '';
  const rawAmt = amountMatch?.[1] ? Number(amountMatch[1].replace(/,/g, '')) : 0;
  const amountBdt = Number.isFinite(rawAmt) ? Math.round(rawAmt * 100) / 100 : 0;

  const trxCheck = validateMfsTrxId(method, trxId);
  if (!trxCheck.valid) {
    return { ok: false, suspicious: true, error: trxCheck.error };
  }
  if (!Number.isFinite(amountBdt) || amountBdt <= 0 || amountBdt > 500000) {
    return {
      ok: false,
      suspicious: true,
      error: 'Invalid or out-of-range BDT amount in SMS.',
    };
  }

  const receiverMatch = text.match(
    /(?:\bto\s+(?:a\/c|account|no|wallet)?|\breceiver(?:\s*a\/c|\s*no)?)\s*[:#\-]?\s*(?:\+?88)?(01[3-9]\d{8,9})\b/i
  );
  const receiverInSms = receiverMatch?.[1]
    ? normalizePhoneNumber(receiverMatch[1], true)
    : undefined;
  const expectedReceiver = normalizePhoneNumber(OFFICIAL_MFS_NUMBER, true);

  if (receiverInSms && expectedReceiver && receiverInSms !== expectedReceiver) {
    return {
      ok: false,
      suspicious: true,
      trxId: trxCheck.normalized,
      method,
      amountBdt,
      receiverPhone: receiverInSms,
      error: `Receiver wallet ${receiverInSms} does not match official store wallet ${expectedReceiver}.`,
    };
  }

  const explicitSenderMatch = text.match(
    /(?:\bsender|\buddokta|\bfrom\s+(?:a\/c|account|no)?)\s*[:#\-]?\s*(?:\+?88)?(01[3-9]\d{8,9})\b/i
  );
  let senderPhone = explicitSenderMatch?.[1]
    ? normalizePhoneNumber(explicitSenderMatch[1], true)
    : undefined;

  if (!senderPhone) {
    const allPhoneMatches = Array.from(
      text.matchAll(/(?:\+?88)?(01[3-9]\d{8,9})\b/g)
    );
    for (const m of allPhoneMatches) {
      const candidate = normalizePhoneNumber(m[1], true);
      if (candidate && candidate !== expectedReceiver && candidate !== receiverInSms) {
        senderPhone = candidate;
        break;
      }
    }
  }
  if (senderPhone && (senderPhone === expectedReceiver || senderPhone === receiverInSms)) {
    senderPhone = undefined;
  }

  return {
    ok: true,
    method,
    trxId: trxCheck.normalized,
    amountBdt,
    senderPhone,
    receiverPhone: receiverInSms || OFFICIAL_MFS_NUMBER,
  };
}

export function getClientIp(req) {
  const fwd = req?.headers?.['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim().slice(0, 64);
  }
  return String(req?.socket?.remoteAddress || req?.ip || 'unknown').slice(0, 64);
}

export function appendSecurityLog(store, logInput) {
  const entry = {
    id: `sec-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
    category: logInput.category || 'failed',
    eventType: String(logInput.eventType || 'VERIFICATION_EVENT').slice(0, 80),
    trxId: String(logInput.trxId || '').trim().toUpperCase().slice(0, 32),
    paymentMethod: String(logInput.paymentMethod || '').slice(0, 32),
    submittedAmountBdt:
      typeof logInput.submittedAmountBdt === 'number' && Number.isFinite(logInput.submittedAmountBdt)
        ? logInput.submittedAmountBdt
        : undefined,
    matchedAmountBdt:
      typeof logInput.matchedAmountBdt === 'number' && Number.isFinite(logInput.matchedAmountBdt)
        ? logInput.matchedAmountBdt
        : undefined,
    senderPhone: logInput.senderPhone ? String(logInput.senderPhone).slice(0, 32) : undefined,
    receiverPhone: logInput.receiverPhone ? String(logInput.receiverPhone).slice(0, 32) : OFFICIAL_MFS_NUMBER,
    orderNumber: logInput.orderNumber ? String(logInput.orderNumber).slice(0, 32) : undefined,
    userEmail: logInput.userEmail ? String(logInput.userEmail).slice(0, 160) : undefined,
    reason: String(logInput.reason || '').slice(0, 400),
    source: logInput.source || 'customer_checkout',
    ip: logInput.ip ? String(logInput.ip).slice(0, 64) : undefined,
    flagged: Boolean(logInput.flagged || logInput.category === 'suspicious' || logInput.category === 'duplicate'),
    createdAt: new Date().toISOString(),
  };

  if (!Array.isArray(store.paymentSecurityLogs)) {
    store.paymentSecurityLogs = [];
  }
  store.paymentSecurityLogs = [entry, ...store.paymentSecurityLogs].slice(0, MAX_SECURITY_LOGS);
  return entry;
}

export function pruneWebhookNonces(store, nowMs = Date.now()) {
  const current =
    store.usedWebhookNonces && typeof store.usedWebhookNonces === 'object' && !Array.isArray(store.usedWebhookNonces)
      ? store.usedWebhookNonces
      : {};
  const cleaned = {};
  for (const [k, exp] of Object.entries(current)) {
    if (typeof exp === 'number' && exp > nowMs) {
      cleaned[k] = exp;
    }
  }
  store.usedWebhookNonces = cleaned;
}

export function verifyWebhookRequest(req, rawBody, store) {
  const secret = (process.env.PAYMENT_WEBHOOK_SECRET || '').trim();
  if (!secret) {
    return {
      ok: false,
      status: 503,
      category: 'failed',
      eventType: 'WEBHOOK_NOT_CONFIGURED',
      error: 'PAYMENT_WEBHOOK_SECRET is not configured on the server.',
    };
  }

  const headers = req?.headers || {};
  const rawTs = String(headers['x-webhook-timestamp'] || '').trim();
  const rawNonce = String(headers['x-webhook-nonce'] || '').trim();
  const rawSig = String(headers['x-webhook-signature'] || '').trim();

  if (!rawTs || !rawNonce || !rawSig) {
    return {
      ok: false,
      status: 401,
      category: 'suspicious',
      eventType: 'WEBHOOK_MISSING_AUTH_HEADERS',
      error:
        'Unauthorized webhook request: x-webhook-timestamp, x-webhook-nonce, and x-webhook-signature headers are required.',
    };
  }

  if (!/^[a-zA-Z0-9_\-:.]{8,128}$/.test(rawNonce)) {
    return {
      ok: false,
      status: 400,
      category: 'suspicious',
      eventType: 'WEBHOOK_INVALID_NONCE',
      error: 'Invalid x-webhook-nonce header format.',
    };
  }

  const parsedNum = Number(rawTs);
  if (!Number.isFinite(parsedNum) || parsedNum <= 0) {
    return {
      ok: false,
      status: 401,
      category: 'suspicious',
      eventType: 'WEBHOOK_INVALID_TIMESTAMP',
      error: 'Invalid x-webhook-timestamp header.',
    };
  }
  // Support both unix seconds (10 digits) and unix milliseconds (13 digits)
  const tsMs = parsedNum < 1e12 ? parsedNum * 1000 : parsedNum;
  const nowMs = Date.now();
  if (Math.abs(nowMs - tsMs) > WEBHOOK_MAX_SKEW_MS) {
    return {
      ok: false,
      status: 401,
      category: 'suspicious',
      eventType: 'WEBHOOK_TIMESTAMP_EXPIRED',
      error: 'Webhook request expired or clock skew exceeds 5 minutes (replay check).',
    };
  }

  pruneWebhookNonces(store, nowMs);
  const nonceDigest = crypto.createHash('sha256').update(rawNonce, 'utf8').digest('hex');
  if (store.usedWebhookNonces[nonceDigest]) {
    return {
      ok: false,
      status: 403,
      category: 'suspicious',
      eventType: 'WEBHOOK_REPLAY_DETECTED',
      error: 'Replay attack rejected: webhook nonce has already been used.',
    };
  }

  const providedHex = rawSig.toLowerCase().startsWith('sha256=')
    ? rawSig.slice(7).trim().toLowerCase()
    : rawSig.trim().toLowerCase();

  if (!/^[a-f0-9]{64}$/.test(providedHex)) {
    return {
      ok: false,
      status: 401,
      category: 'suspicious',
      eventType: 'WEBHOOK_MALFORMED_SIGNATURE',
      error: 'Invalid webhook HMAC-SHA256 signature format.',
    };
  }

  const canonical = `${rawTs}.${rawNonce}.${rawBody}`;
  const expectedHex = crypto
    .createHmac('sha256', secret)
    .update(canonical, 'utf8')
    .digest('hex');

  const providedBuf = Buffer.from(providedHex, 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return {
      ok: false,
      status: 401,
      category: 'suspicious',
      eventType: 'WEBHOOK_INVALID_SIGNATURE',
      error: 'Unauthorized webhook request: HMAC signature mismatch.',
    };
  }

  // Record nonce atomically in replay cache
  store.usedWebhookNonces[nonceDigest] = nowMs + NONCE_TTL_MS;
  return { ok: true };
}

export function normalizeSecurityDatabaseFields(store) {
  const usedTrxIds =
    store.usedTrxIds && typeof store.usedTrxIds === 'object' && !Array.isArray(store.usedTrxIds)
      ? { ...store.usedTrxIds }
      : {};

  // Migration: backfill unique TrxID index from existing orders & used verifiedPayments
  if (Array.isArray(store.orders)) {
    for (const o of store.orders) {
      const cleanTrx = String(o?.transactionId || '').trim().toUpperCase();
      if (!cleanTrx) continue;
      if (!usedTrxIds[cleanTrx]) {
        usedTrxIds[cleanTrx] = {
          trxId: cleanTrx,
          method: normalizeMethodName(o.paymentMethod || 'Nagad'),
          orderId: String(o.id || ''),
          orderNumber: String(o.orderNumber || ''),
          userEmail: String(o.userEmail || ''),
          amountBdt: Number(o.priceBdt) || 0,
          status: o.paymentVerified ? 'verified_approved' : 'reserved_pending',
          usedAt: String(o.confirmedAt || o.createdAt || new Date().toISOString()),
        };
      }
    }
  }

  if (Array.isArray(store.verifiedPayments)) {
    for (const p of store.verifiedPayments) {
      const cleanTrx = String(p?.trxId || '').trim().toUpperCase();
      if (!cleanTrx || !p.usedByOrderId) continue;
      if (!usedTrxIds[cleanTrx]) {
        usedTrxIds[cleanTrx] = {
          trxId: cleanTrx,
          method: normalizeMethodName(p.method || 'Nagad'),
          orderId: '',
          orderNumber: String(p.usedByOrderId),
          userEmail: '',
          amountBdt: Number(p.amountBdt) || 0,
          status: 'verified_approved',
          usedAt: String(p.receivedAt || new Date().toISOString()),
        };
      }
    }
  }

  const welcomeEmailSentEmails =
    store.welcomeEmailSentEmails &&
    typeof store.welcomeEmailSentEmails === 'object' &&
    !Array.isArray(store.welcomeEmailSentEmails)
      ? { ...store.welcomeEmailSentEmails }
      : {};

  if (Array.isArray(store.users)) {
    for (const u of store.users) {
      const cleanEmail = String(u?.email || '').trim().toLowerCase();
      if (cleanEmail && !welcomeEmailSentEmails[cleanEmail]) {
        welcomeEmailSentEmails[cleanEmail] = String(u.createdAt || new Date().toISOString());
      }
    }
  }

  store.usedTrxIds = usedTrxIds;
  store.welcomeEmailSentEmails = welcomeEmailSentEmails;
  store.paymentSecurityLogs = Array.isArray(store.paymentSecurityLogs)
    ? store.paymentSecurityLogs.slice(0, MAX_SECURITY_LOGS)
    : [];
  pruneWebhookNonces(store);
  store.schemaVersion = Math.max(3, Number(store.schemaVersion) || 0);
  return store;
}

export function hasWelcomeEmailBeenSent(store, email) {
  const key = String(email || '').trim().toLowerCase();
  if (!key) return true;
  if (store?.welcomeEmailSentEmails && store.welcomeEmailSentEmails[key]) {
    return true;
  }
  if (
    Array.isArray(store?.users) &&
    store.users.some((u) => String(u?.email || '').trim().toLowerCase() === key && u?.welcomeEmailSent)
  ) {
    return true;
  }
  return false;
}

export function markWelcomeEmailSent(store, email) {
  const key = String(email || '').trim().toLowerCase();
  if (!key) return;
  if (
    !store.welcomeEmailSentEmails ||
    typeof store.welcomeEmailSentEmails !== 'object' ||
    Array.isArray(store.welcomeEmailSentEmails)
  ) {
    store.welcomeEmailSentEmails = {};
  }
  if (!store.welcomeEmailSentEmails[key]) {
    store.welcomeEmailSentEmails[key] = new Date().toISOString();
  }
}

export function sanitizeOrderForPublicFeed(order) {
  return {
    id: String(order?.id || ''),
    orderNumber: '',
    userEmail: '',
    userName: 'Customer',
    robloxUsername: '',
    robloxUserId: null,
    packageId: String(order?.packageId || ''),
    packageTitle: String(order?.packageTitle || ''),
    robuxAmount: Number(order?.robuxAmount) || 0,
    priceBdt: Number(order?.priceBdt) || 0,
    paymentMethod: '',
    status: String(order?.status || 'Pending'),
    createdAt: String(order?.createdAt || new Date().toISOString()),
  };
}

export function getPublicStoreView(store, viewer = false) {
  const isAdmin =
    typeof viewer === 'boolean' ? viewer : Boolean(viewer && viewer.isAdmin);
  const customerEmail =
    typeof viewer === 'object' && viewer && typeof viewer.customerEmail === 'string'
      ? viewer.customerEmail.trim().toLowerCase()
      : '';

  if (isAdmin) {
    return {
      packages: store.packages,
      deletedPackageIds: Array.isArray(store.deletedPackageIds) ? store.deletedPackageIds : [],
      packagesUpdatedAtMs: Number(store.packagesUpdatedAtMs) || 0,
      orders: store.orders,
      deletedOrderIds: store.deletedOrderIds,
      users: Array.isArray(store.users) ? store.users.map(sanitizeUserForClient) : [],
      groupSettings: store.groupSettings,
      verifiedPayments: store.verifiedPayments || [],
      paymentSecurityLogs: store.paymentSecurityLogs || [],
    };
  }

  const allOrders = Array.isArray(store.orders) ? store.orders : [];
  const ownOrders = customerEmail
    ? allOrders.filter((o) => String(o?.userEmail || '').toLowerCase() === customerEmail)
    : [];
  const ownIds = new Set(ownOrders.map((o) => o.id));
  const feedOrders = allOrders
    .filter((o) => {
      if (ownIds.has(o.id)) return false;
      const statusLower = String(o?.status || '').trim().toLowerCase();
      return (
        (statusLower === 'pending' ||
          statusLower === 'queued' ||
          statusLower === 'approved' ||
          statusLower === 'completed') &&
        Number(o?.priceBdt) > 0
      );
    })
    .slice(0, 8)
    .map(sanitizeOrderForPublicFeed);

  const visibleUsers = customerEmail && Array.isArray(store.users)
    ? store.users
        .filter((u) => String(u?.email || '').toLowerCase() === customerEmail)
        .map(sanitizeUserForClient)
    : [];

  return {
    packages: store.packages,
    deletedPackageIds: Array.isArray(store.deletedPackageIds) ? store.deletedPackageIds : [],
    packagesUpdatedAtMs: Number(store.packagesUpdatedAtMs) || 0,
    orders: [...ownOrders, ...feedOrders],
    deletedOrderIds: customerEmail ? store.deletedOrderIds : [],
    users: visibleUsers,
    groupSettings: store.groupSettings,
    verifiedPayments: [],
    paymentSecurityLogs: [],
  };
}

export function findDuplicateTrxRecord(store, normalizedTrxId, excludeOrderNumber = '') {
  const key = String(normalizedTrxId || '').trim().toUpperCase();
  if (!key) return null;

  const indexed = store.usedTrxIds?.[key];
  if (indexed && (!excludeOrderNumber || indexed.orderNumber !== excludeOrderNumber)) {
    return {
      orderNumber: indexed.orderNumber || indexed.orderId || 'EXISTING',
      status: indexed.status,
    };
  }

  const existingOrder = (store.orders || []).find(
    (o) =>
      String(o.transactionId || '').trim().toUpperCase() === key &&
      (!excludeOrderNumber || o.orderNumber !== excludeOrderNumber)
  );
  if (existingOrder) {
    return {
      orderNumber: existingOrder.orderNumber,
      status: existingOrder.status,
    };
  }

  const usedLedger = (store.verifiedPayments || []).find(
    (p) =>
      String(p.trxId || '').trim().toUpperCase() === key &&
      Boolean(p.usedByOrderId) &&
      (!excludeOrderNumber || p.usedByOrderId !== excludeOrderNumber)
  );
  if (usedLedger) {
    return {
      orderNumber: usedLedger.usedByOrderId,
      status: 'verified_approved',
    };
  }

  return null;
}

export function verifyAndProcessCustomerPayment(store, params, clientIp = 'unknown') {
  normalizeSecurityDatabaseFields(store);

  const method = normalizeMethodName(params.method || 'Nagad');
  const trxCheck = validateMfsTrxId(method, params.trxId || '');
  const senderCheck = validateSenderPhone(params.senderPhone || '');
  const userEmail = String(params.userEmail || '').trim().toLowerCase();
  const requestedPackageId = String(params.packageId || '').trim();
  const pkg = (store.packages || []).find((p) => p.id === requestedPackageId) || null;
  const expectedAmount = pkg ? Number(pkg.priceBdt) : Number(params.expectedAmountBdt) || 0;
  const orderNumber = String(params.orderNumber || '').trim();

  if (!senderCheck.valid) {
    appendSecurityLog(store, {
      category: 'failed',
      eventType: 'INVALID_SENDER_PHONE',
      trxId: trxCheck.normalized || String(params.trxId || ''),
      paymentMethod: method,
      submittedAmountBdt: expectedAmount || undefined,
      senderPhone: String(params.senderPhone || ''),
      orderNumber,
      userEmail,
      reason: senderCheck.error,
      source: 'customer_checkout',
      ip: clientIp,
    });
    return { ok: false, status: 400, valid: false, verified: false, error: senderCheck.error };
  }

  if (!trxCheck.valid) {
    appendSecurityLog(store, {
      category: 'failed',
      eventType: 'INVALID_TRXID_FORMAT',
      trxId: trxCheck.normalized || String(params.trxId || ''),
      paymentMethod: method,
      submittedAmountBdt: expectedAmount || undefined,
      senderPhone: senderCheck.normalized || undefined,
      orderNumber,
      userEmail,
      reason: trxCheck.error,
      source: 'customer_checkout',
      ip: clientIp,
    });
    return { ok: false, status: 400, valid: false, verified: false, error: trxCheck.error };
  }

  if (!pkg && requestedPackageId) {
    appendSecurityLog(store, {
      category: 'suspicious',
      eventType: 'PACKAGE_TAMPERING_DETECTED',
      trxId: trxCheck.normalized,
      paymentMethod: method,
      submittedAmountBdt: Number(params.expectedAmountBdt) || 0,
      senderPhone: senderCheck.normalized || undefined,
      orderNumber,
      userEmail,
      reason: `Submitted packageId "${requestedPackageId}" does not exist on server.`,
      source: 'customer_checkout',
      ip: clientIp,
      flagged: true,
    });
    return {
      ok: false,
      status: 400,
      valid: false,
      verified: false,
      error: 'Selected package not found on server. Refresh the page and try again.',
    };
  }

  // Enforce unique TrxID (strictly blocks reusing any TrxID)
  const dup = findDuplicateTrxRecord(store, trxCheck.normalized, orderNumber);
  if (dup) {
    const errMsg = `Duplicate Transaction ID blocked: TrxID ${trxCheck.normalized} has already been used (${dup.orderNumber}).`;
    appendSecurityLog(store, {
      category: 'duplicate',
      eventType: 'DUPLICATE_TRXID_BLOCKED',
      trxId: trxCheck.normalized,
      paymentMethod: method,
      submittedAmountBdt: expectedAmount || undefined,
      senderPhone: senderCheck.normalized || undefined,
      orderNumber,
      userEmail,
      reason: errMsg,
      source: 'customer_checkout',
      ip: clientIp,
      flagged: true,
    });
    return {
      ok: false,
      status: 409,
      valid: false,
      verified: false,
      duplicate: true,
      error: errMsg,
    };
  }

  // Check if a verified payment with THIS TrxID exists under a DIFFERENT payment method
  const wrongMethodMatch = (store.verifiedPayments || []).find(
    (p) => p.trxId === trxCheck.normalized && p.method !== method
  );
  if (wrongMethodMatch) {
    const errMsg = `Payment method mismatch: TrxID ${trxCheck.normalized} was received via ${wrongMethodMatch.method}, not ${method}.`;
    appendSecurityLog(store, {
      category: 'suspicious',
      eventType: 'PAYMENT_METHOD_MISMATCH',
      trxId: trxCheck.normalized,
      paymentMethod: method,
      submittedAmountBdt: expectedAmount || undefined,
      matchedAmountBdt: wrongMethodMatch.amountBdt,
      senderPhone: senderCheck.normalized || wrongMethodMatch.senderPhone,
      orderNumber,
      userEmail,
      reason: errMsg,
      source: 'customer_checkout',
      ip: clientIp,
      flagged: true,
    });
    return { ok: false, status: 400, valid: false, verified: false, flagged: true, error: errMsg };
  }

  // Look for matching incoming SMS / Admin verified ledger record
  const matchedPayment = (store.verifiedPayments || []).find(
    (p) =>
      p.trxId === trxCheck.normalized &&
      p.method === method &&
      (!p.usedByOrderId || p.usedByOrderId === orderNumber)
  );

  if (matchedPayment) {
    // Verify Sender Phone if both customer & SMS receipt recorded one
    if (
      senderCheck.normalized &&
      matchedPayment.senderPhone &&
      normalizePhoneNumber(matchedPayment.senderPhone, true) &&
      !phonesMatch(matchedPayment.senderPhone, senderCheck.normalized)
    ) {
      const errMsg = `Sender number mismatch: payment SMS sender (${matchedPayment.senderPhone}) does not match submitted sender (${senderCheck.normalized}). Flagged for Admin review.`;
      appendSecurityLog(store, {
        category: 'suspicious',
        eventType: 'SENDER_PHONE_MISMATCH',
        trxId: trxCheck.normalized,
        paymentMethod: method,
        submittedAmountBdt: expectedAmount || undefined,
        matchedAmountBdt: matchedPayment.amountBdt,
        senderPhone: `${senderCheck.normalized} vs ${matchedPayment.senderPhone}`,
        orderNumber,
        userEmail,
        reason: errMsg,
        source: 'customer_checkout',
        ip: clientIp,
        flagged: true,
      });
      return { ok: false, status: 400, valid: false, verified: false, flagged: true, error: errMsg };
    }

    // Reject and flag underpayment
    if (
      expectedAmount > 0 &&
      !amountsMatchExact(matchedPayment.amountBdt, expectedAmount) &&
      matchedPayment.amountBdt < expectedAmount
    ) {
      const errMsg = `Amount mismatch (underpaid): TrxID ${trxCheck.normalized} received ৳${matchedPayment.amountBdt} BDT, but ${pkg?.title || 'package'} requires ৳${expectedAmount} BDT. Flagged as suspicious.`;
      appendSecurityLog(store, {
        category: 'suspicious',
        eventType: 'UNDERPAYMENT_FLAGGED',
        trxId: trxCheck.normalized,
        paymentMethod: method,
        submittedAmountBdt: expectedAmount,
        matchedAmountBdt: matchedPayment.amountBdt,
        senderPhone: senderCheck.normalized || matchedPayment.senderPhone,
        orderNumber,
        userEmail,
        reason: errMsg,
        source: 'customer_checkout',
        ip: clientIp,
        flagged: true,
      });
      return {
        ok: false,
        status: 400,
        valid: false,
        verified: false,
        flagged: true,
        flagReason: 'underpayment_mismatch',
        error: errMsg,
      };
    }

    // Flag overpayment (amount > expected) and hold Pending for Admin inspection
    if (
      expectedAmount > 0 &&
      !amountsMatchExact(matchedPayment.amountBdt, expectedAmount) &&
      matchedPayment.amountBdt > expectedAmount
    ) {
      const flagMsg = `Amount anomaly flagged: TrxID ${trxCheck.normalized} received ৳${matchedPayment.amountBdt} BDT vs expected ৳${expectedAmount} BDT (overpayment). Order placed on Pending Hold for Admin verification.`;
      appendSecurityLog(store, {
        category: 'suspicious',
        eventType: 'OVERPAYMENT_FLAGGED',
        trxId: trxCheck.normalized,
        paymentMethod: method,
        submittedAmountBdt: expectedAmount,
        matchedAmountBdt: matchedPayment.amountBdt,
        senderPhone: senderCheck.normalized || matchedPayment.senderPhone,
        orderNumber,
        userEmail,
        reason: flagMsg,
        source: 'customer_checkout',
        ip: clientIp,
        flagged: true,
      });
      return {
        ok: true,
        status: 200,
        valid: true,
        verified: false,
        flagged: true,
        flagReason: 'overpayment_mismatch',
        flagMessage: flagMsg,
        normalizedTrxId: trxCheck.normalized,
        orderStatus: 'Pending',
        matchedPayment,
        pkg,
      };
    }

    // Exact server match -> mark verified
    appendSecurityLog(store, {
      category: 'successful',
      eventType: 'SERVER_SMS_VERIFIED',
      trxId: trxCheck.normalized,
      paymentMethod: method,
      submittedAmountBdt: expectedAmount || matchedPayment.amountBdt,
      matchedAmountBdt: matchedPayment.amountBdt,
      senderPhone: senderCheck.normalized || matchedPayment.senderPhone,
      orderNumber,
      userEmail,
      reason: `Matched ${matchedPayment.source === 'sms_webhook' ? 'authenticated SMS webhook' : 'Admin payment ledger'} for ৳${matchedPayment.amountBdt} BDT.`,
      source: matchedPayment.source || 'server_verify',
      ip: clientIp,
      flagged: false,
    });

    return {
      ok: true,
      status: 200,
      valid: true,
      verified: true,
      flagged: false,
      normalizedTrxId: trxCheck.normalized,
      orderStatus: 'Approved',
      matchedPayment,
      pkg,
    };
  }

  // No matching server SMS/ledger payment yet -> keep Pending (NEVER approve unverified payments)
  appendSecurityLog(store, {
    category: 'failed',
    eventType: 'AWAITING_SERVER_SMS_MATCH',
    trxId: trxCheck.normalized,
    paymentMethod: method,
    submittedAmountBdt: expectedAmount || undefined,
    senderPhone: senderCheck.normalized || undefined,
    orderNumber,
    userEmail,
    reason:
      'No verified SMS receipt or Admin ledger match found yet. Order kept Pending until server receives verified payment.',
    source: 'customer_checkout',
    ip: clientIp,
    flagged: false,
  });

  return {
    ok: true,
    status: 200,
    valid: true,
    verified: false,
    flagged: false,
    normalizedTrxId: trxCheck.normalized,
    orderStatus: 'Pending',
    matchedPayment: null,
    pkg,
  };
}

export function reconcilePendingOrdersWithPayments(store, source = 'reconcile') {
  normalizeSecurityDatabaseFields(store);
  const payments = Array.isArray(store.verifiedPayments) ? store.verifiedPayments : [];
  const orders = Array.isArray(store.orders) ? store.orders : [];
  if (payments.length === 0 || orders.length === 0) {
    return { changed: false, approvedOrders: [], flaggedOrders: [] };
  }

  let changed = false;
  const approvedOrders = [];
  const flaggedOrders = [];
  const nowIso = new Date().toISOString();

  // First ensure any already verified/approved order marks its matching receipt as claimed
  for (const ord of orders) {
    const trx = String(ord?.transactionId || '').trim().toUpperCase();
    if (!trx || (!ord.paymentVerified && ord.status !== 'Approved' && ord.status !== 'Completed')) {
      continue;
    }
    const orderMethod = normalizeMethodName(ord.paymentMethod || 'Nagad');
    const unlinked = payments.find(
      (p) =>
        String(p?.trxId || '').trim().toUpperCase() === trx &&
        normalizeMethodName(p.method || 'Nagad') === orderMethod &&
        !p.usedByOrderId
    );
    if (unlinked) {
      unlinked.usedByOrderId = ord.orderNumber;
      changed = true;
    }
  }

  // Second match Pending orders against verified incoming MFS receipts
  for (let i = 0; i < orders.length; i += 1) {
    const ord = orders[i];
    if (!ord || ord.status !== 'Pending' || ord.paymentVerified) continue;
    const trx = String(ord.transactionId || '').trim().toUpperCase();
    if (!trx) continue;
    const orderMethod = normalizeMethodName(ord.paymentMethod || 'Nagad');

    const matched = payments.find(
      (p) =>
        String(p?.trxId || '').trim().toUpperCase() === trx &&
        normalizeMethodName(p.method || 'Nagad') === orderMethod &&
        (!p.usedByOrderId || p.usedByOrderId === ord.orderNumber)
    );

    if (!matched) {
      const wrongMethod = payments.find(
        (p) =>
          String(p?.trxId || '').trim().toUpperCase() === trx &&
          normalizeMethodName(p.method || 'Nagad') !== orderMethod
      );
      if (wrongMethod && ord.paymentFlag !== 'payment_method_mismatch') {
        const flagReason = `Payment method mismatch on Order ${ord.orderNumber}: receipt was ${wrongMethod.method}, customer selected ${orderMethod}.`;
        orders[i] = {
          ...ord,
          paymentFlag: 'payment_method_mismatch',
          paymentFlagReason: flagReason,
        };
        flaggedOrders.push(ord.orderNumber);
        changed = true;
        appendSecurityLog(store, {
          category: 'suspicious',
          eventType: 'RECONCILE_METHOD_MISMATCH',
          trxId: trx,
          paymentMethod: orderMethod,
          submittedAmountBdt: ord.priceBdt,
          matchedAmountBdt: wrongMethod.amountBdt,
          orderNumber: ord.orderNumber,
          userEmail: ord.userEmail,
          reason: flagReason,
          source: matchedSource(source),
          flagged: true,
        });
      }
      continue;
    }

    const senderConflict =
      Boolean(ord.senderPhone && matched.senderPhone) &&
      normalizePhoneNumber(ord.senderPhone, true) &&
      normalizePhoneNumber(matched.senderPhone, true) &&
      !phonesMatch(ord.senderPhone, matched.senderPhone);

    if (senderConflict) {
      if (ord.paymentFlag !== 'sender_mismatch') {
        const flagReason = `Sender phone mismatch on Order ${ord.orderNumber}: SMS from ${matched.senderPhone} vs customer ${ord.senderPhone}.`;
        orders[i] = {
          ...ord,
          paymentFlag: 'sender_mismatch',
          paymentFlagReason: flagReason,
        };
        store.usedTrxIds[trx] = {
          trxId: trx,
          method: orderMethod,
          orderId: ord.id,
          orderNumber: ord.orderNumber,
          userEmail: ord.userEmail,
          amountBdt: matched.amountBdt,
          status: 'flagged_mismatch',
          usedAt: matched.receivedAt || nowIso,
        };
        flaggedOrders.push(ord.orderNumber);
        changed = true;
        appendSecurityLog(store, {
          category: 'suspicious',
          eventType: 'SENDER_PHONE_MISMATCH',
          trxId: trx,
          paymentMethod: orderMethod,
          submittedAmountBdt: ord.priceBdt,
          matchedAmountBdt: matched.amountBdt,
          senderPhone: `${ord.senderPhone} vs ${matched.senderPhone}`,
          orderNumber: ord.orderNumber,
          userEmail: ord.userEmail,
          reason: flagReason,
          source: matchedSource(source),
          flagged: true,
        });
      }
      continue;
    }

    if (!amountsMatchExact(matched.amountBdt, ord.priceBdt)) {
      const isUnder = matched.amountBdt < ord.priceBdt;
      const nextFlag = isUnder ? 'underpayment_mismatch' : 'overpayment_mismatch';
      if (ord.paymentFlag !== nextFlag) {
        const flagReason = `Amount mismatch (${isUnder ? 'underpayment' : 'overpayment'}) on Order ${ord.orderNumber}: received ৳${matched.amountBdt} vs required ৳${ord.priceBdt} BDT.`;
        orders[i] = {
          ...ord,
          paymentFlag: nextFlag,
          paymentFlagReason: flagReason,
        };
        store.usedTrxIds[trx] = {
          trxId: trx,
          method: orderMethod,
          orderId: ord.id,
          orderNumber: ord.orderNumber,
          userEmail: ord.userEmail,
          amountBdt: matched.amountBdt,
          status: 'flagged_mismatch',
          usedAt: matched.receivedAt || nowIso,
        };
        flaggedOrders.push(ord.orderNumber);
        changed = true;
        appendSecurityLog(store, {
          category: 'suspicious',
          eventType: isUnder ? 'UNDERPAYMENT_FLAGGED' : 'OVERPAYMENT_FLAGGED',
          trxId: trx,
          paymentMethod: orderMethod,
          submittedAmountBdt: ord.priceBdt,
          matchedAmountBdt: matched.amountBdt,
          senderPhone: matched.senderPhone || ord.senderPhone,
          orderNumber: ord.orderNumber,
          userEmail: ord.userEmail,
          reason: flagReason,
          source: matchedSource(source),
          flagged: true,
        });
      }
      continue;
    }

    // Exact verified payment match -> auto-approve Pending order
    const confirmedAt = ord.confirmedAt || nowIso;
    matched.usedByOrderId = ord.orderNumber;
    orders[i] = {
      ...ord,
      status: 'Approved',
      paymentVerified: true,
      paymentFlag: undefined,
      paymentFlagReason: undefined,
      confirmedAt,
    };
    store.usedTrxIds[trx] = {
      trxId: trx,
      method: orderMethod,
      orderId: ord.id,
      orderNumber: ord.orderNumber,
      userEmail: ord.userEmail,
      amountBdt: matched.amountBdt,
      status: 'verified_approved',
      usedAt: confirmedAt,
    };
    approvedOrders.push(ord.orderNumber);
    changed = true;
    appendSecurityLog(store, {
      category: 'successful',
      eventType: 'SERVER_SMS_VERIFIED',
      trxId: trx,
      paymentMethod: orderMethod,
      submittedAmountBdt: ord.priceBdt,
      matchedAmountBdt: matched.amountBdt,
      senderPhone: matched.senderPhone || ord.senderPhone,
      orderNumber: ord.orderNumber,
      userEmail: ord.userEmail,
      reason: `Matched ${matched.source === 'sms_webhook' ? 'SMS webhook' : 'Admin ledger'} receipt (৳${matched.amountBdt} BDT) and approved Order ${ord.orderNumber}.`,
      source: matchedSource(matched.source || source),
      flagged: false,
    });
  }

  return { changed, approvedOrders, flaggedOrders };
}

function matchedSource(src) {
  if (src === 'sms_webhook' || src === 'admin_manual' || src === 'checkout_api' || src === 'orders_api') {
    return src;
  }
  return 'orders_api';
}
