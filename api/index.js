import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  ADMIN_EMAIL,
  OFFICIAL_MFS_NUMBER,
  VALID_STATUSES,
  amountsMatchExact,
  appendSecurityLog,
  applySecurityHeaders,
  checkRateLimit,
  createAdminToken,
  createCustomerToken,
  createEmailOtpChallengeToken,
  createVerifiedEmailProofToken,
  findDuplicateTrxRecord,
  getClientIp,
  getCustomerSessionFromRequest,
  getPublicStoreView,
  hasValidImageMagicBytes,
  hasWelcomeEmailBeenSent,
  hashCustomerPassword,
  isAdminRequest,
  isSafeImageUrl,
  isSafeRobloxGroupUrl,
  markWelcomeEmailSent,
  normalizeAnyPhoneE164,
  normalizeMethodName,
  normalizePhoneNumber,
  normalizeSecurityDatabaseFields,
  parseMfsSmsStrict,
  phonesMatch,
  reconcilePendingOrdersWithPayments,
  recordAdminFailedAttempt,
  resetAdminFailedAttempts,
  resetRateLimit,
  sanitizeUserForClient,
  validateMfsTrxId,
  validateSenderPhone,
  verifyAdminEmail,
  verifyAdminPassword,
  verifyAndProcessCustomerPayment,
  verifyCustomerPassword,
  verifyEmailOtpChallenge,
  verifyEmailProofToken,
  verifyFirebaseAdminIdToken,
  verifyFirebaseGoogleIdToken,
  verifyWebhookRequest,
  withPaymentLock,
} from './_paymentSecurity.js';
import { getPersistenceMode, readStoreFromKv, writeStoreToKv } from './_storePersistence.js';
import {
  sendAccountCreatedWelcomeEmail,
  sendGmailOtpVerificationEmail,
} from './_welcomeEmail.js';
import robloxVerifyHandler from './roblox/verify.js';

const STORE_FILE = path.join('/tmp', 'robuxora-store.json');

const LEGACY_REMOVED_PACKAGE_IDS = new Set([
  'pkg-gift-10',
  'pkg-gift-25',
  'pkg-bf-boss',
  'pkg-bf-mastery',
  'pkg-bf-money',
]);

const LEGACY_REMOVED_CATEGORIES = new Set([
  'bloxfruits',
  'mm2',
  'bloxfruit physical fruit',
  'rivals',
  "gift card's",
]);

function isRobuxPkgCategory(category) {
  const clean = typeof category === 'string' ? category.trim().toLowerCase() : '';
  return !clean || clean === 'robux';
}

function isLegacyRemovedPkg(pkg) {
  const id = typeof pkg?.id === 'string' ? pkg.id.trim().toLowerCase() : '';
  if (id && LEGACY_REMOVED_PACKAGE_IDS.has(id)) return true;
  const cat = typeof pkg?.category === 'string' ? pkg.category.trim().toLowerCase() : '';
  if (cat && LEGACY_REMOVED_CATEGORIES.has(cat)) return true;
  return false;
}

const DEFAULT_STORE = {
  schemaVersion: 3,
  packages: [
    {
      id: 'pkg-mc-java',
      robux: 1,
      title: 'Minecraft Java Edition (For Windows)',
      tierLabel: 'PC Windows Edition',
      priceBdt: 2450,
      originalPriceBdt: 2900,
      deliveryNote: 'Windows Digital Key',
      image: '/src/assets/images/minecraft_java_pc_1796462929109.jpg',
      category: 'All Games',
    },
    {
      id: 'pkg-mc-bedrock',
      robux: 1,
      title: 'Minecraft Bedrock Edition (For Mobile)',
      tierLabel: 'Mobile Edition',
      priceBdt: 950,
      originalPriceBdt: 1200,
      deliveryNote: 'Android / iOS Edition',
      image: '/src/assets/images/minecraft_bedrock_mobile_1796462929136.jpg',
      category: 'All Games',
    },
    {
      id: 'pkg-re9-requiem',
      robux: 1,
      title: 'Resident Evil 9 Requiem (For Windows)',
      tierLabel: 'PC Windows Edition',
      priceBdt: 5400,
      originalPriceBdt: 6200,
      deliveryNote: 'Steam / PC Key',
      image: '/src/assets/images/re_requiem_pc_1796462930339.jpg',
      category: 'All Games',
    },
    {
      id: 'pkg-steam-10',
      robux: 1,
      title: 'Steam $10 Dollar',
      tierLabel: 'Steam Wallet',
      priceBdt: 1350,
      originalPriceBdt: 1500,
      deliveryNote: 'Instant $10 USD Code',
      image: '/src/assets/images/steam_wallet_card_1796462930722.jpg',
      category: 'All Games',
    },
    {
      id: 'pkg-steam-20',
      robux: 1,
      title: 'Steam $20 Dollar',
      tierLabel: 'Steam Wallet',
      priceBdt: 2650,
      originalPriceBdt: 2900,
      deliveryNote: 'Instant $20 USD Code',
      image: '/src/assets/images/steam_wallet_card_1796462930722.jpg',
      category: 'All Games',
    },
    {
      id: 'pkg-steam-100',
      robux: 1,
      title: 'Steam $100 Dollar',
      tierLabel: 'Steam Wallet',
      priceBdt: 12900,
      originalPriceBdt: 13800,
      deliveryNote: 'Instant $100 USD Code',
      image: '/src/assets/images/steam_wallet_card_1796462930722.jpg',
      category: 'All Games',
    },
    {
      id: 'pkg-gtav-enhanced',
      robux: 1,
      title: 'GTA V Enhanced (For Windows)',
      tierLabel: 'PC Windows Edition',
      priceBdt: 2200,
      originalPriceBdt: 2800,
      deliveryNote: 'PC Digital Edition',
      image: '/src/assets/images/gta_enhanced_pc_1796462930286.jpg',
      category: 'All Games',
    },
    {
      id: 'pkg-400',
      robux: 400,
      title: '400 Robux',
      tierLabel: 'Starter Vault',
      priceBdt: 590,
      deliveryNote: 'Group Payout',
      image: '/src/assets/images/pkg_starter_vault_1795779453204.jpg',
      category: 'Robux',
    },
    {
      id: 'pkg-800',
      robux: 800,
      title: '800 Robux',
      tierLabel: 'Standard Stack',
      priceBdt: 1180,
      deliveryNote: 'Most Selected',
      image: '/src/assets/images/pkg_starter_vault_1795779453204.jpg',
      category: 'Robux',
    },
    {
      id: 'pkg-1700',
      robux: 1700,
      title: '1,700 Robux',
      tierLabel: 'Titanium Vault',
      priceBdt: 2350,
      deliveryNote: 'Best Value',
      image: '/src/assets/images/pkg_starter_vault_1795779453204.jpg',
      category: 'Robux',
    },
  ],
  deletedPackageIds: [],
  packagesUpdatedAtMs: 0,
  orders: [],
  deletedOrderIds: [],
  users: [],
  groupSettings: {
    groupId: 401717676,
    groupUrl: 'https://www.roblox.com/communities/401717676/Velvet-Visions-Studio#!/about',
    availableRobux: 25400,
    updatedAtMs: 0,
  },
  verifiedPayments: [],
  usedTrxIds: {},
  welcomeEmailSentEmails: {},
  paymentSecurityLogs: [],
  usedWebhookNonces: {},
};

async function readBodyAndRaw(req) {
  if (Buffer.isBuffer(req.body)) {
    const raw = req.body.toString('utf8');
    if (!raw.trim()) return { body: {}, rawBody: raw };
    try {
      return { body: JSON.parse(raw), rawBody: raw };
    } catch {
      return { body: {}, rawBody: raw };
    }
  }
  if (typeof req.body === 'string') {
    if (!req.body.trim()) return { body: {}, rawBody: req.body };
    try {
      return { body: JSON.parse(req.body), rawBody: req.body };
    } catch {
      return { body: {}, rawBody: req.body };
    }
  }
  if (req && typeof req[Symbol.asyncIterator] === 'function' && !req.body) {
    try {
      const chunks = [];
      for await (const chunk of req) {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
      }
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return { body: {}, rawBody: raw };
      return { body: JSON.parse(raw), rawBody: raw };
    } catch {
      return { body: {}, rawBody: '' };
    }
  }
  if (req.body && typeof req.body === 'object') {
    const raw = typeof req.rawBody === 'string' ? req.rawBody : JSON.stringify(req.body);
    return { body: req.body, rawBody: raw };
  }
  return { body: {}, rawBody: '' };
}

function sanitizeAvatarValue(rawAvatar) {
  if (typeof rawAvatar !== 'string') return '';
  const trimmed = rawAvatar.trim();
  if (!trimmed) return '';
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
    return trimmed;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return '';
}

function sanitizeVerificationTimer(raw) {
  if (!raw || typeof raw !== 'object') return undefined;
  return {
    hasClickedGroupLink: Boolean(raw.hasClickedGroupLink),
    isGroupVerified: Boolean(raw.isGroupVerified),
    unlockAtMs:
      typeof raw.unlockAtMs === 'number' && Number.isFinite(raw.unlockAtMs)
        ? Math.max(0, raw.unlockAtMs)
        : 0,
    verifiedAtMs:
      typeof raw.verifiedAtMs === 'number' && Number.isFinite(raw.verifiedAtMs)
        ? Math.max(0, raw.verifiedAtMs)
        : 0,
    robloxUsername:
      typeof raw.robloxUsername === 'string' ? raw.robloxUsername.trim().slice(0, 32) : '',
    robloxUserId:
      typeof raw.robloxUserId === 'number' &&
      Number.isFinite(raw.robloxUserId) &&
      raw.robloxUserId > 0
        ? raw.robloxUserId
        : null,
  };
}

function sanitizeVerifiedRobloxTimers(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out = {};
  for (const [key, val] of Object.entries(raw)) {
    const cleanKey = String(key || '').trim().toLowerCase().slice(0, 32);
    if (!cleanKey) continue;
    const sanitized = sanitizeVerificationTimer(val);
    if (sanitized) out[cleanKey] = sanitized;
  }
  return out;
}

function normalizeStoreObject(parsed) {
  if (!parsed || typeof parsed !== 'object') {
    return structuredClone(DEFAULT_STORE);
  }
  const deletedOrderIds = Array.isArray(parsed.deletedOrderIds)
    ? parsed.deletedOrderIds.filter((id) => typeof id === 'string')
    : [];
  const deletedPackageIds = Array.isArray(parsed.deletedPackageIds)
    ? parsed.deletedPackageIds.filter((id) => typeof id === 'string')
    : [];
  const rawSchemaVersion = typeof parsed.schemaVersion === 'number' ? parsed.schemaVersion : 1;
  let normalizedPackages =
    Array.isArray(parsed.packages) && parsed.packages.length > 0
      ? parsed.packages.map((p) => ({
          ...p,
          priceBdt: Number(p.priceBdt) || 590,
          updatedAtMs:
            typeof p.updatedAtMs === 'number' && Number.isFinite(p.updatedAtMs)
              ? p.updatedAtMs
              : 0,
          image:
            typeof p.image === 'string' && p.image.trim()
              ? p.image.trim()
              : '/src/assets/images/pkg_starter_vault_1795779453204.jpg',
          ...(typeof p.category === 'string' && p.category.trim()
            ? { category: p.category.trim().slice(0, 48) }
            : {}),
          ...(typeof p.originalPriceBdt === 'number' && p.originalPriceBdt > 0
            ? { originalPriceBdt: Number(p.originalPriceBdt) }
            : {}),
        }))
      : structuredClone(DEFAULT_STORE.packages);

  let nextPackagesUpdatedAtMs =
    typeof parsed.packagesUpdatedAtMs === 'number' && Number.isFinite(parsed.packagesUpdatedAtMs)
      ? parsed.packagesUpdatedAtMs
      : 0;

  if (rawSchemaVersion < 3) {
    const deletedSet = new Set(deletedPackageIds);
    normalizedPackages = normalizedPackages.filter((p) => !isLegacyRemovedPkg(p));
    const existingIds = new Set(normalizedPackages.map((p) => p.id));
    for (const def of DEFAULT_STORE.packages) {
      if (!existingIds.has(def.id) && !deletedSet.has(def.id)) {
        normalizedPackages.push(structuredClone(def));
        existingIds.add(def.id);
      }
    }
    if (nextPackagesUpdatedAtMs === 0) {
      nextPackagesUpdatedAtMs = Date.now();
    }
  }

  const normalized = {
    schemaVersion: Math.max(3, rawSchemaVersion),
    packages: normalizedPackages,
    deletedPackageIds,
    packagesUpdatedAtMs: nextPackagesUpdatedAtMs,
    deletedOrderIds,
    orders: Array.isArray(parsed.orders)
      ? parsed.orders
          .filter((o) => !deletedOrderIds.includes(o.id))
          .map((o) => {
            const rawSt = String(o.status || '').trim().toLowerCase();
            const status =
              rawSt === 'waiting'
                ? 'Waiting'
                : rawSt === 'approved'
                ? 'Approved'
                : rawSt === 'completed'
                ? 'Completed'
                : rawSt === 'cancelled' || rawSt === 'canceled'
                ? 'Cancelled'
                : 'Pending';
            return {
              ...o,
              status,
              priceBdt: Number(o.priceBdt) || 0,
              paymentVerified: Boolean(o.paymentVerified),
              senderPhone: typeof o.senderPhone === 'string' ? o.senderPhone : undefined,
              paymentFlag: typeof o.paymentFlag === 'string' ? o.paymentFlag : undefined,
              paymentFlagReason:
                typeof o.paymentFlagReason === 'string' ? o.paymentFlagReason : undefined,
              confirmedAt: typeof o.confirmedAt === 'string' ? o.confirmedAt : undefined,
            };
          })
      : [],
    users: Array.isArray(parsed.users)
      ? parsed.users.map((u) => ({
          ...u,
          avatar: sanitizeAvatarValue(u.avatar),
          verificationTimer: sanitizeVerificationTimer(u.verificationTimer),
          verifiedRobloxTimers: sanitizeVerifiedRobloxTimers(u.verifiedRobloxTimers),
          updatedAtMs: typeof u.updatedAtMs === 'number' ? u.updatedAtMs : 0,
        }))
      : [],
    groupSettings:
      parsed.groupSettings && typeof parsed.groupSettings.groupId === 'number'
        ? {
            ...parsed.groupSettings,
            availableRobux:
              typeof parsed.groupSettings.availableRobux === 'number'
                ? parsed.groupSettings.availableRobux
                : 25400,
            restockTimestamp:
              typeof parsed.groupSettings.restockTimestamp === 'number'
                ? parsed.groupSettings.restockTimestamp
                : undefined,
            updatedAtMs:
              typeof parsed.groupSettings.updatedAtMs === 'number'
                ? parsed.groupSettings.updatedAtMs
                : 0,
          }
        : structuredClone(DEFAULT_STORE.groupSettings),
    verifiedPayments: Array.isArray(parsed.verifiedPayments) ? parsed.verifiedPayments : [],
    usedTrxIds:
      parsed.usedTrxIds && typeof parsed.usedTrxIds === 'object' ? parsed.usedTrxIds : {},
    paymentSecurityLogs: Array.isArray(parsed.paymentSecurityLogs)
      ? parsed.paymentSecurityLogs
      : [],
    usedWebhookNonces:
      parsed.usedWebhookNonces && typeof parsed.usedWebhookNonces === 'object'
        ? parsed.usedWebhookNonces
        : {},
  };
  return normalizeSecurityDatabaseFields(normalized);
}

function ensureStoreFile() {
  try {
    if (!fs.existsSync(STORE_FILE)) {
      const initial = structuredClone(DEFAULT_STORE);
      fs.writeFileSync(STORE_FILE, JSON.stringify(initial, null, 2), 'utf8');
      return initial;
    }
    const raw = fs.readFileSync(STORE_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    const migrated = normalizeStoreObject(parsed);
    if ((parsed.schemaVersion || 1) < 3) {
      writeStoreFile(migrated);
    }
    return migrated;
  } catch {
    return structuredClone(DEFAULT_STORE);
  }
}

function writeStoreFile(store) {
  try {
    const tmpFile = `${STORE_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(store, null, 2), 'utf8');
    fs.renameSync(tmpFile, STORE_FILE);
  } catch {
    // Ignore ephemeral filesystem errors gracefully
  }
}

async function ensureStoreLoaded() {
  const kvStore = await readStoreFromKv();
  if (kvStore && typeof kvStore === 'object') {
    const normalized = normalizeStoreObject(kvStore);
    writeStoreFile(normalized);
    return normalized;
  }
  return ensureStoreFile();
}

async function writeStoreAsync(store) {
  writeStoreFile(store);
  await writeStoreToKv(store);
}

function extractApiParts(req) {
  const rawUrl = String(req.url || '');
  const [rawPathname, rawSearch = ''] = rawUrl.split('?');
  const params = new URLSearchParams(rawSearch);
  const qPath = req.query?.__api_path;
  const rawRewrittenPath =
    typeof qPath === 'string' && qPath.trim()
      ? qPath
      : Array.isArray(qPath) && qPath.length > 0
      ? qPath.join('/')
      : params.get('__api_path') || '';

  const sourcePath = rawRewrittenPath.trim()
    ? rawRewrittenPath.replace(/^\/+/, '').replace(/^api\/?/, '')
    : rawPathname.replace(/^\/api\/?/, '');
  const cleanPath = sourcePath.replace(/\/+$/, '');
  if (!cleanPath || cleanPath === 'index') return [];
  return cleanPath
    .split('/')
    .filter(Boolean)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });
}

export default async function handler(req, res) {
  applySecurityHeaders(res, true);
  const parts = extractApiParts(req);
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  if (parts[0] === 'roblox' && parts[1] === 'verify' && parts.length === 2) {
    return robloxVerifyHandler(req, res);
  }
  const { body, rawBody } = await readBodyAndRaw(req);

  // GET /api/admin/login or /api/admin/session
  if (parts[0] === 'admin' && (parts[1] === 'login' || parts[1] === 'session') && parts.length === 2 && method === 'GET') {
    if (!isAdminRequest(req)) {
      res.status(401).json({ ok: false, error: 'Admin session invalid or expired.' });
      return;
    }
    res.status(200).json({ ok: true, email: ADMIN_EMAIL });
    return;
  }

  let store = await ensureStoreLoaded();

  // POST /api/admin/login (strict exact email + rate limiting)
  if (parts[0] === 'admin' && parts[1] === 'login' && parts.length === 2 && method === 'POST') {
    const clientIp = getClientIp(req);
    const rateBucket = `admin-login:${clientIp}`;
    const rate = checkRateLimit(rateBucket, 5, 15 * 60 * 1000);
    if (!rate.allowed) {
      appendSecurityLog(store, {
        category: 'suspicious',
        eventType: 'ADMIN_LOGIN_RATE_LIMITED',
        reason: `Blocked excessive admin login attempts from ${clientIp}.`,
        source: 'orders_api',
        ip: clientIp,
        flagged: true,
      });
      await writeStoreAsync(store);
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({
        error: `Too many failed login attempts. Wait ${rate.retryAfterSec} seconds and try again.`,
      });
      return;
    }

    const cleanEmail = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (!verifyAdminEmail(cleanEmail) || !verifyAdminPassword(password)) {
      const failedAttempts = recordAdminFailedAttempt(clientIp);
      const dangerAlert = failedAttempts >= 2;
      appendSecurityLog(store, {
        category: 'suspicious',
        eventType: dangerAlert ? 'ADMIN_LOGIN_DANGER_ALERT' : 'ADMIN_LOGIN_FAILED',
        userEmail: cleanEmail || undefined,
        reason: dangerAlert
          ? `DANGER ALERT: ${failedAttempts} consecutive wrong admin password attempts from ${clientIp}.`
          : 'Failed admin sign-in attempt.',
        source: 'orders_api',
        ip: clientIp,
        flagged: true,
      });
      await writeStoreAsync(store);
      res.status(401).json({
        error: 'Invalid Admin email or password.',
        failedAttempts,
        dangerAlert,
      });
      return;
    }
    resetAdminFailedAttempts(clientIp);
    resetRateLimit(rateBucket);
    const token = createAdminToken(ADMIN_EMAIL);
    res.status(200).json({ ok: true, email: ADMIN_EMAIL, token });
    return;
  }

  const adminAuthed = isAdminRequest(req);
  const customerSession = adminAuthed ? null : getCustomerSessionFromRequest(req);

  // POST /api/admin/verify-cloud (requires active password-authenticated admin session)
  if (parts[0] === 'admin' && parts[1] === 'verify-cloud' && parts.length === 2 && method === 'POST') {
    if (!adminAuthed) {
      res.status(401).json({ error: 'Admin password authentication required.' });
      return;
    }
    const idToken = typeof body.firebaseIdToken === 'string' ? body.firebaseIdToken.trim() : '';
    if (!idToken) {
      res.status(400).json({ error: 'Missing Firebase token.' });
      return;
    }
    try {
      const verifiedPayload = await verifyFirebaseAdminIdToken(idToken);
      if (!verifiedPayload) {
        res.status(403).json({ error: 'Connected Google account is not the store owner.' });
        return;
      }
      res.status(200).json({ ok: true, email: ADMIN_EMAIL });
    } catch {
      res.status(401).json({ error: 'Unable to verify Firebase cloud session.' });
    }
    return;
  }

  // POST /api/uploads (Admin only + magic-byte validation)
  if (parts[0] === 'uploads' && parts.length === 1 && method === 'POST') {
    if (!adminAuthed) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    const dataUrl = String(body.dataUrl || '').trim();
    const match = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/i);
    if (!match) {
      res.status(400).json({ error: 'Invalid image format. Please choose a PNG, JPG, or WebP image.' });
      return;
    }
    const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.length > 5 * 1024 * 1024) {
      res.status(400).json({ error: 'Image is too large (max 5MB).' });
      return;
    }
    if (!hasValidImageMagicBytes(buffer, ext)) {
      res.status(400).json({ error: 'Uploaded file signature does not match an authentic image.' });
      return;
    }
    res.status(201).json({ url: dataUrl });
    return;
  }

  // GET /api/store (redacts payment ledger, security logs, passwords, customer PII, and other users' orders)
  if (parts[0] === 'store' && parts.length === 1 && method === 'GET') {
    const reconcileResult = reconcilePendingOrdersWithPayments(store, 'orders_api');
    if (reconcileResult.changed) {
      await writeStoreAsync(store);
    }
    const publicView = getPublicStoreView(store, {
      isAdmin: adminAuthed,
      customerEmail: customerSession?.email || '',
    });
    res.status(200).json(
      adminAuthed
        ? { ...publicView, persistenceMode: getPersistenceMode() }
        : publicView
    );
    return;
  }

  // /api/packages & /api/packages/:id (Admin only)
  if (parts[0] === 'packages') {
    if (!adminAuthed) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    if (parts.length === 1 && method === 'POST') {
      const robux = Number(body.robux);
      const priceBdt = Number(body.priceBdt);
      if (!Number.isFinite(robux) || robux < 0 || !Number.isFinite(priceBdt) || priceBdt <= 0 || !body.id || !body.title) {
        res.status(400).json({ error: 'Invalid package payload' });
        return;
      }
      const rawImg = typeof body.image === 'string' ? body.image.trim() : '';
      if (rawImg && !isSafeImageUrl(rawImg)) {
        res.status(400).json({ error: 'Invalid or unsafe package image URL.' });
        return;
      }
      const cleanImage = rawImg || '/src/assets/images/pkg_starter_vault_1795779453204.jpg';
      const nowMs = Date.now();
      const pkg = {
        id: String(body.id).slice(0, 128),
        robux: Math.min(1000000, Math.round(robux)),
        title: String(body.title).slice(0, 80),
        tierLabel: String(body.tierLabel || 'Custom Bundle').slice(0, 80),
        priceBdt,
        deliveryNote: String(body.deliveryNote || 'Group Payout').slice(0, 80),
        image: cleanImage,
        updatedAtMs:
          typeof body.updatedAtMs === 'number' && Number.isFinite(body.updatedAtMs) && body.updatedAtMs > 0
            ? body.updatedAtMs
            : nowMs,
        ...(typeof body.category === 'string' && body.category.trim()
          ? { category: body.category.trim().slice(0, 48) }
          : {}),
        ...(typeof body.originalPriceBdt === 'number' && body.originalPriceBdt > 0
          ? { originalPriceBdt: Number(body.originalPriceBdt) }
          : {}),
      };
      store.packages = [...store.packages.filter((p) => p.id !== pkg.id), pkg];
      store.deletedPackageIds = (store.deletedPackageIds || []).filter((pid) => pid !== pkg.id);
      store.packagesUpdatedAtMs = nowMs;
      await writeStoreAsync(store);
      res.status(201).json(pkg);
      return;
    }

    if (parts.length === 2) {
      const id = parts[1];
      if (method === 'PATCH') {
        const existing = store.packages.find((p) => p.id === id);
        if (!existing) {
          res.status(404).json({ error: 'Package not found' });
          return;
        }
        if (typeof body.image === 'string' && body.image.trim() && !isSafeImageUrl(body.image.trim())) {
          res.status(400).json({ error: 'Invalid or unsafe package image URL.' });
          return;
        }
        const defaultPkgImg = '/src/assets/images/pkg_starter_vault_1795779453204.jpg';
        const nowMs = Date.now();
        const updated = {
          ...existing,
          robux:
            typeof body.robux === 'number' && Number.isFinite(body.robux) && body.robux >= 0
              ? Math.min(1000000, Math.round(body.robux))
              : existing.robux,
          title:
            typeof body.title === 'string' && body.title.trim()
              ? body.title.trim().slice(0, 80)
              : existing.title,
          tierLabel:
            typeof body.tierLabel === 'string' && body.tierLabel.trim()
              ? body.tierLabel.trim().slice(0, 80)
              : existing.tierLabel,
          priceBdt: Number(body.priceBdt) > 0 ? Number(body.priceBdt) : existing.priceBdt,
          deliveryNote:
            typeof body.deliveryNote === 'string' && body.deliveryNote.trim()
              ? body.deliveryNote.trim().slice(0, 80)
              : existing.deliveryNote,
          image:
            typeof body.image === 'string'
              ? body.image.trim() || existing.image || defaultPkgImg
              : existing.image || defaultPkgImg,
          updatedAtMs: nowMs,
          ...(typeof body.category === 'string' && body.category.trim()
            ? { category: body.category.trim().slice(0, 48) }
            : {}),
          ...(typeof body.originalPriceBdt === 'number' && body.originalPriceBdt > 0
            ? { originalPriceBdt: Number(body.originalPriceBdt) }
            : {}),
        };
        store.packages = store.packages.map((p) => (p.id === id ? updated : p));
        store.packagesUpdatedAtMs = nowMs;
        await writeStoreAsync(store);
        res.status(200).json(updated);
        return;
      }
      if (method === 'DELETE') {
        const nowMs = Date.now();
        store.packages = store.packages.filter((p) => p.id !== id);
        store.deletedPackageIds = Array.from(new Set([...(store.deletedPackageIds || []), id]));
        store.packagesUpdatedAtMs = nowMs;
        await writeStoreAsync(store);
        res.status(200).json({ ok: true });
        return;
      }
    }
  }

  // PUT /api/group-settings (Admin only + https roblox.com URL validation)
  if (parts[0] === 'group-settings' && parts.length === 1 && method === 'PUT') {
    if (!adminAuthed) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    const groupId = Number(body.groupId);
    const groupUrl = typeof body.groupUrl === 'string' ? body.groupUrl.trim() : '';
    const rawRobux = Number(body.availableRobux);
    const availableRobux =
      typeof body.availableRobux === 'number' && Number.isFinite(rawRobux) && rawRobux >= 0
        ? Math.min(1000000000, Math.round(rawRobux))
        : store.groupSettings.availableRobux ?? 25400;
    if (!Number.isInteger(groupId) || groupId <= 0 || !isSafeRobloxGroupUrl(groupUrl)) {
      res.status(400).json({ error: 'Invalid group settings. Group URL must be a valid https://www.roblox.com URL.' });
      return;
    }
    const restockTimestamp =
      typeof body.restockTimestamp === 'number' && Number.isFinite(body.restockTimestamp)
        ? body.restockTimestamp
        : store.groupSettings.restockTimestamp;
    const updatedAtMs =
      typeof body.updatedAtMs === 'number' && Number.isFinite(body.updatedAtMs) && body.updatedAtMs > 0
        ? body.updatedAtMs
        : Date.now();
    store.groupSettings = { groupId, groupUrl, availableRobux, restockTimestamp, updatedAtMs };
    await writeStoreAsync(store);
    res.status(200).json(store.groupSettings);
    return;
  }

  // /api/orders/live (Admin only), /api/orders & /api/orders/:id
  if (parts[0] === 'orders') {
    if (parts.length === 2 && parts[1] === 'live' && method === 'GET') {
      if (!adminAuthed) {
        res.status(401).json({ error: 'Admin authentication required.' });
        return;
      }
      const reconcileResult = reconcilePendingOrdersWithPayments(store, 'orders_api');
      if (reconcileResult.changed) {
        await writeStoreAsync(store);
      }
      res.status(200).json({
        ok: true,
        orders: store.orders,
        deletedOrderIds: store.deletedOrderIds,
        verifiedPayments: store.verifiedPayments || [],
        paymentSecurityLogs: store.paymentSecurityLogs || [],
        serverTimeMs: Date.now(),
      });
      return;
    }
    if (parts.length === 1 && method === 'POST') {
      await withPaymentLock(async () => {
        store = await ensureStoreLoaded();
        if (!body.id || !body.orderNumber || !body.packageTitle || !body.userEmail) {
          res.status(400).json({ error: 'Invalid order payload' });
          return;
        }
        const orderEmail = String(body.userEmail).trim().toLowerCase();
        if (!adminAuthed && (!customerSession || customerSession.email !== orderEmail)) {
          res.status(401).json({ error: 'Customer authentication required to place orders.' });
          return;
        }
        const orderId = String(body.id);
        if (store.deletedOrderIds.includes(orderId)) {
          res.status(200).json({ ok: true, skippedDeleted: true });
          return;
        }
        const existing = store.orders.find((o) => o.id === orderId);
        if (existing) {
          res.status(200).json(existing);
          return;
        }

        const isAdminAction = adminAuthed && Boolean(body.adminAction);
        const requestedStatus =
          body.status && VALID_STATUSES.has(body.status) ? body.status : 'Pending';
        if (
          !isAdminAction &&
          (body.paymentVerified || requestedStatus === 'Approved' || requestedStatus === 'Completed')
        ) {
          appendSecurityLog(store, {
            category: 'suspicious',
            eventType: 'CLIENT_BYPASS_ATTEMPT_BLOCKED',
            trxId: String(body.transactionId || ''),
            paymentMethod: String(body.paymentMethod || ''),
            submittedAmountBdt: Number(body.priceBdt) || 0,
            orderNumber: String(body.orderNumber),
            userEmail: String(body.userEmail),
            reason: 'Blocked attempt to create pre-approved/verified order directly from client API.',
            source: 'orders_api',
            ip: getClientIp(req),
            flagged: true,
          });
          await writeStoreAsync(store);
          res.status(403).json({ error: 'Payments cannot be approved from the client side.' });
          return;
        }

        const effectiveStatus = isAdminAction
          ? requestedStatus
          : requestedStatus === 'Waiting'
          ? 'Waiting'
          : 'Pending';
        const pkg = (store.packages || []).find((p) => p.id === String(body.packageId || ''));
        const authoritativeRobux = pkg ? pkg.robux : Number(body.robuxAmount) || 0;
        const authoritativePriceBdt = pkg ? pkg.priceBdt : Number(body.priceBdt) || 0;
        const liveAvailable = store.groupSettings.availableRobux ?? 25400;

        const isRobuxPkg = pkg ? isRobuxPkgCategory(pkg.category) : authoritativeRobux > 1;
        if (!isAdminAction && isRobuxPkg && effectiveStatus !== 'Waiting' && (liveAvailable <= 0 || authoritativeRobux > liveAvailable)) {
          res.status(409).json({
            error:
              liveAvailable <= 0
                ? 'Robux is currently out of stock (0 available). Orders cannot be placed until restocked.'
                : `Only ${liveAvailable.toLocaleString()} Robux available in stock.`,
          });
          return;
        }

        const cleanTrx =
          typeof body.transactionId === 'string' ? body.transactionId.trim().toUpperCase() : undefined;
        if (cleanTrx && !isAdminAction) {
          const dup = findDuplicateTrxRecord(store, cleanTrx, String(body.orderNumber));
          if (dup) {
            appendSecurityLog(store, {
              category: 'duplicate',
              eventType: 'DUPLICATE_TRXID_BLOCKED',
              trxId: cleanTrx,
              paymentMethod: String(body.paymentMethod || ''),
              submittedAmountBdt: authoritativePriceBdt,
              orderNumber: String(body.orderNumber),
              userEmail: String(body.userEmail),
              reason: `Duplicate TrxID ${cleanTrx} blocked in /api/orders.`,
              source: 'orders_api',
              ip: getClientIp(req),
              flagged: true,
            });
            await writeStoreAsync(store);
            res.status(409).json({
              error: `Duplicate Transaction ID blocked: TrxID ${cleanTrx} has already been used (${dup.orderNumber}).`,
            });
            return;
          }
          store.usedTrxIds[cleanTrx] = {
            trxId: cleanTrx,
            method: normalizeMethodName(String(body.paymentMethod || 'Nagad')),
            orderId,
            orderNumber: String(body.orderNumber),
            userEmail: String(body.userEmail),
            amountBdt: authoritativePriceBdt,
            status: 'reserved_pending',
            usedAt: new Date().toISOString(),
          };
        }

        const nowIso = new Date().toISOString();
        const created = {
          id: orderId,
          orderNumber: String(body.orderNumber),
          userEmail: String(body.userEmail),
          userName: String(body.userName || 'Customer'),
          userPhone: typeof body.userPhone === 'string' ? body.userPhone : '',
          robloxUsername: String(body.robloxUsername || 'Verified Member'),
          robloxUserId: typeof body.robloxUserId === 'number' ? body.robloxUserId : null,
          packageId: pkg ? pkg.id : String(body.packageId || ''),
          packageTitle: pkg ? pkg.title : String(body.packageTitle),
          robuxAmount: authoritativeRobux,
          priceBdt: authoritativePriceBdt,
          paymentMethod: String(body.paymentMethod || 'Nagad'),
          senderPhone: typeof body.senderPhone === 'string' ? body.senderPhone : undefined,
          transactionId: cleanTrx,
          paymentVerified: isAdminAction ? Boolean(body.paymentVerified) : false,
          status: effectiveStatus,
          verifiedAtMs: typeof body.verifiedAtMs === 'number' ? body.verifiedAtMs : undefined,
          unlockAtMs: typeof body.unlockAtMs === 'number' ? body.unlockAtMs : undefined,
          createdAt: String(body.createdAt || nowIso),
          confirmedAt:
            effectiveStatus === 'Approved' || effectiveStatus === 'Completed'
              ? typeof body.confirmedAt === 'string'
                ? body.confirmedAt
                : nowIso
              : undefined,
        };
        store.orders = [created, ...store.orders];
        await writeStoreAsync(store);
        res.status(201).json(created);
      });
      return;
    }

    if (parts.length === 2) {
      const id = parts[1];
      if (method === 'PATCH') {
        await withPaymentLock(async () => {
          store = await ensureStoreLoaded();
          if (body.status !== undefined && !VALID_STATUSES.has(body.status)) {
            res.status(400).json({ error: 'Invalid order status' });
            return;
          }
          const found = store.orders.find((o) => o.id === id);
          if (!found) {
            res.status(404).json({ error: 'Order not found' });
            return;
          }
          const isAdminAction = adminAuthed && Boolean(body.adminAction);
          if (body.adminAction && !adminAuthed) {
            res.status(401).json({ error: 'Admin authentication required.' });
            return;
          }
          if (
            !adminAuthed &&
            (!customerSession || customerSession.email !== found.userEmail.toLowerCase())
          ) {
            res.status(401).json({ error: 'Authentication required to update this order.' });
            return;
          }
          if (
            !isAdminAction &&
            (body.status === 'Approved' ||
              body.status === 'Completed' ||
              body.paymentVerified === true ||
              typeof body.unlockAtMs === 'number')
          ) {
            appendSecurityLog(store, {
              category: 'suspicious',
              eventType: 'CLIENT_STATUS_ESCALATION_BLOCKED',
              trxId: String(found.transactionId || body.transactionId || ''),
              paymentMethod: found.paymentMethod,
              submittedAmountBdt: found.priceBdt,
              orderNumber: found.orderNumber,
              userEmail: found.userEmail,
              reason: `Blocked unauthorized status/verification update attempt (${String(body.status)}).`,
              source: 'orders_api',
              ip: getClientIp(req),
              flagged: true,
            });
            await writeStoreAsync(store);
            res.status(403).json({
              error: 'Unauthorized: only server verification or Admin can approve orders or unlock timers.',
            });
            return;
          }

          const nextStatus = isAdminAction
            ? body.status ?? found.status
            : found.status === 'Waiting' && body.status === 'Cancelled'
            ? 'Cancelled'
            : found.status;
          const selectedPkg =
            typeof body.packageId === 'string' && body.packageId.trim()
              ? (store.packages || []).find((p) => p.id === body.packageId.trim())
              : null;
          const nextRobux = isAdminAction
            ? typeof body.robuxAmount === 'number' && body.robuxAmount > 0
              ? body.robuxAmount
              : found.robuxAmount
            : selectedPkg
            ? selectedPkg.robux
            : found.robuxAmount;
          const nextPriceBdt = isAdminAction
            ? typeof body.priceBdt === 'number' && body.priceBdt > 0
              ? body.priceBdt
              : found.priceBdt
            : selectedPkg
            ? selectedPkg.priceBdt
            : found.priceBdt;

          const nowIso = new Date().toISOString();
          const isConfirmedState = nextStatus === 'Approved' || nextStatus === 'Completed';
          const updated = {
            ...found,
            status: nextStatus,
            paymentMethod:
              isAdminAction && typeof body.paymentMethod === 'string' && body.paymentMethod.trim()
                ? body.paymentMethod.trim()
                : found.paymentMethod,
            transactionId:
              isAdminAction && typeof body.transactionId === 'string'
                ? body.transactionId.trim().toUpperCase()
                : found.transactionId,
            paymentVerified: isAdminAction
              ? typeof body.paymentVerified === 'boolean'
                ? body.paymentVerified
                : isConfirmedState
                ? true
                : found.paymentVerified
              : found.paymentVerified,
            paymentFlag: isConfirmedState ? undefined : found.paymentFlag,
            paymentFlagReason: isConfirmedState ? undefined : found.paymentFlagReason,
            packageId: selectedPkg
              ? selectedPkg.id
              : isAdminAction && typeof body.packageId === 'string' && body.packageId.trim()
              ? body.packageId.trim()
              : found.packageId,
            packageTitle: selectedPkg
              ? selectedPkg.title
              : isAdminAction && typeof body.packageTitle === 'string' && body.packageTitle.trim()
              ? body.packageTitle.trim()
              : found.packageTitle,
            robuxAmount: nextRobux,
            priceBdt: nextPriceBdt,
            userName:
              typeof body.userName === 'string' && body.userName.trim()
                ? body.userName.trim()
                : found.userName,
            userEmail:
              isAdminAction && typeof body.userEmail === 'string' && body.userEmail.trim()
                ? body.userEmail.trim().toLowerCase()
                : found.userEmail,
            userPhone: typeof body.userPhone === 'string' ? body.userPhone : found.userPhone,
            unlockAtMs:
              isAdminAction && typeof body.unlockAtMs === 'number'
                ? body.unlockAtMs
                : found.unlockAtMs,
            confirmedAt: isConfirmedState ? found.confirmedAt || nowIso : found.confirmedAt,
          };

          if (isAdminAction && updated.transactionId && isConfirmedState) {
            store.usedTrxIds[updated.transactionId] = {
              trxId: updated.transactionId,
              method: normalizeMethodName(updated.paymentMethod),
              orderId: updated.id,
              orderNumber: updated.orderNumber,
              userEmail: updated.userEmail,
              amountBdt: updated.priceBdt,
              status: 'verified_approved',
              usedAt: updated.confirmedAt || nowIso,
            };
          }

          store.orders = store.orders.map((o) => (o.id === id ? updated : o));
          await writeStoreAsync(store);
          res.status(200).json(updated);
        });
        return;
      }
      if (method === 'DELETE') {
        if (!adminAuthed) {
          res.status(401).json({ error: 'Admin authentication required.' });
          return;
        }
        if (id && !store.deletedOrderIds.includes(id)) {
          store.deletedOrderIds = [id, ...store.deletedOrderIds].slice(0, 500);
        }
        store.orders = store.orders.filter((o) => o.id !== id);
        await writeStoreAsync(store);
        res.status(200).json({ ok: true, deletedOrderIds: store.deletedOrderIds });
        return;
      }
    }
  }

  // /api/payments/*
  if (parts[0] === 'payments') {
    if (parts[1] === 'security-logs' && parts.length === 2 && method === 'GET') {
      if (!adminAuthed) {
        res.status(401).json({ error: 'Admin authentication required.' });
        return;
      }
      const logs = store.paymentSecurityLogs || [];
      res.status(200).json({
        logs,
        summary: {
          total: logs.length,
          successful: logs.filter((l) => l.category === 'successful').length,
          failed: logs.filter((l) => l.category === 'failed').length,
          duplicate: logs.filter((l) => l.category === 'duplicate').length,
          suspicious: logs.filter((l) => l.category === 'suspicious').length,
        },
      });
      return;
    }

    if (parts[1] === 'ledger' && parts.length === 2) {
      if (!adminAuthed) {
        res.status(401).json({ error: 'Admin authentication required.' });
        return;
      }
      if (method === 'GET') {
        res.status(200).json(store.verifiedPayments);
        return;
      }
      if (method === 'POST') {
        await withPaymentLock(async () => {
          store = await ensureStoreLoaded();
          const rawSmsText = typeof body.rawSms === 'string' ? body.rawSms.trim() : '';
          let payMethod = normalizeMethodName(body.method || 'Nagad');
          let normalizedTrx = '';
          let normalizedSender = '';
          let amountBdt = Number(body.amountBdt);
          let receiverPhone = OFFICIAL_MFS_NUMBER;

          if (rawSmsText) {
            const parsedSms = parseMfsSmsStrict(rawSmsText, typeof body.method === 'string' ? body.method : '');
            if (!parsedSms.ok || !parsedSms.trxId || !parsedSms.amountBdt) {
              appendSecurityLog(store, {
                category: parsedSms.suspicious ? 'suspicious' : 'failed',
                eventType: 'ADMIN_SMS_PARSE_FAILED',
                trxId: parsedSms.trxId || '',
                paymentMethod: parsedSms.method || payMethod,
                matchedAmountBdt: parsedSms.amountBdt,
                senderPhone: parsedSms.senderPhone,
                receiverPhone: parsedSms.receiverPhone || OFFICIAL_MFS_NUMBER,
                reason: parsedSms.error || 'Could not extract Nagad/Rocket TrxID and BDT amount from pasted SMS.',
                source: 'admin_manual',
                ip: getClientIp(req),
                flagged: Boolean(parsedSms.suspicious),
              });
              await writeStoreAsync(store);
              res.status(400).json({
                error:
                  parsedSms.error ||
                  'Could not extract TrxID and BDT amount from SMS. Paste the full Nagad/Rocket SMS receipt.',
              });
              return;
            }
            payMethod = parsedSms.method;
            normalizedTrx = parsedSms.trxId;
            normalizedSender = parsedSms.senderPhone || '';
            amountBdt = parsedSms.amountBdt;
            receiverPhone = parsedSms.receiverPhone || OFFICIAL_MFS_NUMBER;
          } else {
            const check = validateMfsTrxId(payMethod, body.trxId || '');
            const senderCheck = validateSenderPhone(body.senderPhone || '');
            if (!check.valid) {
              res.status(400).json({ error: check.error });
              return;
            }
            if (!senderCheck.valid) {
              res.status(400).json({ error: senderCheck.error });
              return;
            }
            if (!amountBdt || !Number.isFinite(amountBdt) || amountBdt <= 0) {
              res.status(400).json({ error: 'Amount (BDT) must be greater than 0.' });
              return;
            }
            normalizedTrx = check.normalized;
            normalizedSender = senderCheck.normalized;
          }

          const existing = store.verifiedPayments.find((p) => p.trxId === normalizedTrx);
          if (existing) {
            appendSecurityLog(store, {
              category: 'duplicate',
              eventType: 'ADMIN_LEDGER_DUPLICATE_TRXID',
              trxId: normalizedTrx,
              paymentMethod: payMethod,
              submittedAmountBdt: amountBdt,
              matchedAmountBdt: existing.amountBdt,
              senderPhone: normalizedSender || undefined,
              reason: `TrxID ${normalizedTrx} already exists in verified payment ledger.`,
              source: 'admin_manual',
              ip: getClientIp(req),
              flagged: true,
            });
            await writeStoreAsync(store);
            res
              .status(409)
              .json({ error: `TrxID ${normalizedTrx} is already in the payment inbox.` });
            return;
          }
          const entry = {
            id: `pay-${Date.now()}`,
            method: payMethod,
            trxId: normalizedTrx,
            amountBdt,
            senderPhone: normalizedSender || undefined,
            receiverPhone,
            source: 'admin_manual',
            receivedAt: new Date().toISOString(),
          };
          store.verifiedPayments = [entry, ...store.verifiedPayments];

          const reconciled = reconcilePendingOrdersWithPayments(store, 'admin_manual');
          const matchedOrderNow = reconciled.approvedOrders.length > 0 || reconciled.flaggedOrders.length > 0;
          if (!matchedOrderNow) {
            appendSecurityLog(store, {
              category: 'successful',
              eventType: 'ADMIN_LEDGER_RECORDED',
              trxId: entry.trxId,
              paymentMethod: entry.method,
              matchedAmountBdt: entry.amountBdt,
              senderPhone: entry.senderPhone,
              reason: `Admin added verified ${entry.method} payment (৳${entry.amountBdt} BDT) awaiting customer claim.`,
              source: 'admin_manual',
              ip: getClientIp(req),
              flagged: false,
            });
          }

          await writeStoreAsync(store);
          res.status(201).json({
            entry,
            autoApprovedOrder: reconciled.approvedOrders[0] ?? null,
            approvedOrders: reconciled.approvedOrders,
            flaggedOrders: reconciled.flaggedOrders,
            flaggedOrder: reconciled.flaggedOrders[0] ?? null,
          });
        });
        return;
      }
    }

    if (parts[1] === 'ledger' && parts.length === 3 && method === 'DELETE') {
      if (!adminAuthed) {
        res.status(401).json({ error: 'Admin authentication required.' });
        return;
      }
      const id = parts[2];
      store.verifiedPayments = store.verifiedPayments.filter((p) => p.id !== id);
      await writeStoreAsync(store);
      res.status(200).json({ ok: true });
      return;
    }

    if (parts[1] === 'webhook' && parts.length === 2 && method === 'POST') {
      await withPaymentLock(async () => {
        store = await ensureStoreLoaded();
        const clientIp = getClientIp(req);
        const authCheck = verifyWebhookRequest(req, rawBody, store);
        if (!authCheck.ok) {
          appendSecurityLog(store, {
            category: authCheck.category || 'suspicious',
            eventType: authCheck.eventType || 'WEBHOOK_UNAUTHORIZED',
            reason: authCheck.error || 'Unauthorized webhook call.',
            source: 'sms_webhook',
            ip: clientIp,
            flagged: true,
          });
          await writeStoreAsync(store);
          res.status(authCheck.status || 401).json({ error: authCheck.error });
          return;
        }

        const rawText = String(body.message || body.text || body.body || '').trim();
        const senderHint = String(body.sender || body.from || body.method || '');
        let parsed = null;

        if (rawText) {
          const strictParsed = parseMfsSmsStrict(rawText, senderHint);
          if (!strictParsed.ok) {
            appendSecurityLog(store, {
              category: strictParsed.suspicious ? 'suspicious' : 'failed',
              eventType: 'WEBHOOK_FAKE_OR_INVALID_SMS',
              trxId: strictParsed.trxId || '',
              paymentMethod: strictParsed.method || normalizeMethodName(senderHint || 'Nagad'),
              matchedAmountBdt: strictParsed.amountBdt,
              senderPhone: strictParsed.senderPhone,
              receiverPhone: strictParsed.receiverPhone || OFFICIAL_MFS_NUMBER,
              reason: strictParsed.error || 'Rejected invalid SMS format.',
              source: 'sms_webhook',
              ip: clientIp,
              flagged: Boolean(strictParsed.suspicious),
            });
            await writeStoreAsync(store);
            res.status(400).json({ error: strictParsed.error });
            return;
          }
          parsed = {
            method: strictParsed.method,
            trxId: strictParsed.trxId,
            amountBdt: strictParsed.amountBdt,
            senderPhone: strictParsed.senderPhone,
            receiverPhone: strictParsed.receiverPhone || OFFICIAL_MFS_NUMBER,
          };
        } else if (body.trxId && body.amountBdt) {
          const payMethod = normalizeMethodName(body.method || senderHint || 'Nagad');
          const trxCheck = validateMfsTrxId(payMethod, body.trxId);
          const amt = Number(body.amountBdt);
          const rcv = body.receiverPhone
            ? normalizePhoneNumber(body.receiverPhone)
            : OFFICIAL_MFS_NUMBER;
          if (!trxCheck.valid || !Number.isFinite(amt) || amt <= 0 || amt > 500000) {
            appendSecurityLog(store, {
              category: 'suspicious',
              eventType: 'WEBHOOK_INVALID_STRUCTURED_PAYLOAD',
              trxId: String(body.trxId || ''),
              paymentMethod: payMethod,
              matchedAmountBdt: amt || undefined,
              reason: trxCheck.error || 'Invalid structured webhook amount or TrxID.',
              source: 'sms_webhook',
              ip: clientIp,
              flagged: true,
            });
            await writeStoreAsync(store);
            res.status(400).json({ error: trxCheck.error || 'Invalid structured webhook payload.' });
            return;
          }
          if (rcv && normalizePhoneNumber(rcv, true) !== normalizePhoneNumber(OFFICIAL_MFS_NUMBER, true)) {
            appendSecurityLog(store, {
              category: 'suspicious',
              eventType: 'WEBHOOK_RECEIVER_MISMATCH',
              trxId: trxCheck.normalized,
              paymentMethod: payMethod,
              matchedAmountBdt: amt,
              receiverPhone: rcv,
              reason: `Receiver ${rcv} does not match official ${OFFICIAL_MFS_NUMBER}.`,
              source: 'sms_webhook',
              ip: clientIp,
              flagged: true,
            });
            await writeStoreAsync(store);
            res.status(400).json({ error: 'Receiver wallet mismatch.' });
            return;
          }
          parsed = {
            method: payMethod,
            trxId: trxCheck.normalized,
            amountBdt: amt,
            senderPhone: normalizePhoneNumber(body.senderPhone || '', true) || undefined,
            receiverPhone: OFFICIAL_MFS_NUMBER,
          };
        }

        if (!parsed) {
          appendSecurityLog(store, {
            category: 'failed',
            eventType: 'WEBHOOK_EMPTY_PAYLOAD',
            reason: 'Could not extract TrxID and BDT amount from authenticated webhook payload.',
            source: 'sms_webhook',
            ip: clientIp,
          });
          await writeStoreAsync(store);
          res
            .status(400)
            .json({ error: 'Could not extract TrxID and BDT amount from SMS payload.' });
          return;
        }

        const existing = store.verifiedPayments.find((p) => p.trxId === parsed.trxId);
        if (existing) {
          appendSecurityLog(store, {
            category: 'duplicate',
            eventType: 'WEBHOOK_DUPLICATE_TRXID',
            trxId: parsed.trxId,
            paymentMethod: parsed.method,
            matchedAmountBdt: parsed.amountBdt,
            senderPhone: parsed.senderPhone,
            reason: `Duplicate SMS webhook ignored: TrxID ${parsed.trxId} already logged.`,
            source: 'sms_webhook',
            ip: clientIp,
            flagged: true,
          });
          await writeStoreAsync(store);
          res.status(409).json({ ok: false, duplicate: true, error: `Duplicate TrxID ${parsed.trxId}.`, entry: existing });
          return;
        }

        const entry = {
          id: `sms-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          method: parsed.method,
          trxId: parsed.trxId,
          amountBdt: parsed.amountBdt,
          senderPhone: parsed.senderPhone,
          receiverPhone: parsed.receiverPhone || OFFICIAL_MFS_NUMBER,
          source: 'sms_webhook',
          receivedAt: new Date().toISOString(),
        };

        const matchingOrder = store.orders.find(
          (o) =>
            o.status === 'Pending' &&
            (o.transactionId || '').trim().toUpperCase() === entry.trxId &&
            normalizeMethodName(o.paymentMethod) === entry.method
        );
        let autoApprovedOrder = null;
        let flagged = false;
        if (matchingOrder) {
          const senderConflict =
            Boolean(matchingOrder.senderPhone && entry.senderPhone) &&
            !phonesMatch(matchingOrder.senderPhone, entry.senderPhone);
          if (senderConflict) {
            flagged = true;
            const flagReason = `Sender phone mismatch on Order ${matchingOrder.orderNumber}: SMS from ${entry.senderPhone} vs customer ${matchingOrder.senderPhone}.`;
            store.orders = store.orders.map((o) =>
              o.id === matchingOrder.id
                ? { ...o, paymentFlag: 'sender_mismatch', paymentFlagReason: flagReason }
                : o
            );
            appendSecurityLog(store, {
              category: 'suspicious',
              eventType: 'WEBHOOK_SENDER_MISMATCH',
              trxId: entry.trxId,
              paymentMethod: entry.method,
              submittedAmountBdt: matchingOrder.priceBdt,
              matchedAmountBdt: entry.amountBdt,
              senderPhone: `${matchingOrder.senderPhone} vs ${entry.senderPhone}`,
              orderNumber: matchingOrder.orderNumber,
              userEmail: matchingOrder.userEmail,
              reason: flagReason,
              source: 'sms_webhook',
              ip: clientIp,
              flagged: true,
            });
          } else if (!amountsMatchExact(entry.amountBdt, matchingOrder.priceBdt)) {
            flagged = true;
            const isUnder = entry.amountBdt < matchingOrder.priceBdt;
            const flagReason = `Amount mismatch (${isUnder ? 'underpayment' : 'overpayment'}) on Order ${matchingOrder.orderNumber}: SMS ৳${entry.amountBdt} vs expected ৳${matchingOrder.priceBdt} BDT.`;
            store.orders = store.orders.map((o) =>
              o.id === matchingOrder.id
                ? {
                    ...o,
                    paymentFlag: isUnder ? 'underpayment_mismatch' : 'overpayment_mismatch',
                    paymentFlagReason: flagReason,
                  }
                : o
            );
            store.usedTrxIds[entry.trxId] = {
              trxId: entry.trxId,
              method: entry.method,
              orderId: matchingOrder.id,
              orderNumber: matchingOrder.orderNumber,
              userEmail: matchingOrder.userEmail,
              amountBdt: entry.amountBdt,
              status: 'flagged_mismatch',
              usedAt: entry.receivedAt,
            };
            appendSecurityLog(store, {
              category: 'suspicious',
              eventType: isUnder ? 'UNDERPAYMENT_FLAGGED' : 'OVERPAYMENT_FLAGGED',
              trxId: entry.trxId,
              paymentMethod: entry.method,
              submittedAmountBdt: matchingOrder.priceBdt,
              matchedAmountBdt: entry.amountBdt,
              senderPhone: entry.senderPhone,
              orderNumber: matchingOrder.orderNumber,
              userEmail: matchingOrder.userEmail,
              reason: flagReason,
              source: 'sms_webhook',
              ip: clientIp,
              flagged: true,
            });
          } else {
            entry.usedByOrderId = matchingOrder.orderNumber;
            autoApprovedOrder = matchingOrder.orderNumber;
            const confirmedAt = matchingOrder.confirmedAt || new Date().toISOString();
            store.orders = store.orders.map((o) =>
              o.id === matchingOrder.id
                ? {
                    ...o,
                    status: 'Approved',
                    paymentVerified: true,
                    paymentFlag: undefined,
                    paymentFlagReason: undefined,
                    confirmedAt,
                  }
                : o
            );
            store.usedTrxIds[entry.trxId] = {
              trxId: entry.trxId,
              method: entry.method,
              orderId: matchingOrder.id,
              orderNumber: matchingOrder.orderNumber,
              userEmail: matchingOrder.userEmail,
              amountBdt: entry.amountBdt,
              status: 'verified_approved',
              usedAt: confirmedAt,
            };
            appendSecurityLog(store, {
              category: 'successful',
              eventType: 'WEBHOOK_AUTO_APPROVED',
              trxId: entry.trxId,
              paymentMethod: entry.method,
              submittedAmountBdt: matchingOrder.priceBdt,
              matchedAmountBdt: entry.amountBdt,
              senderPhone: entry.senderPhone,
              orderNumber: matchingOrder.orderNumber,
              userEmail: matchingOrder.userEmail,
              reason: `Authenticated SMS webhook verified ৳${entry.amountBdt} BDT and approved Order ${matchingOrder.orderNumber}.`,
              source: 'sms_webhook',
              ip: clientIp,
              flagged: false,
            });
          }
        } else {
          appendSecurityLog(store, {
            category: 'successful',
            eventType: 'WEBHOOK_SMS_RECORDED',
            trxId: entry.trxId,
            paymentMethod: entry.method,
            matchedAmountBdt: entry.amountBdt,
            senderPhone: entry.senderPhone,
            reason: `Authenticated SMS received on ${OFFICIAL_MFS_NUMBER}: ${entry.method} ৳${entry.amountBdt} BDT (${entry.trxId}).`,
            source: 'sms_webhook',
            ip: clientIp,
            flagged: false,
          });
        }
        store.verifiedPayments = [entry, ...store.verifiedPayments];
        await writeStoreAsync(store);
        res.status(201).json({ ok: true, entry, autoApprovedOrder, flagged });
      });
      return;
    }

    if (parts[1] === 'submit-order' && parts.length === 2 && method === 'POST') {
      const clientIp = getClientIp(req);
      const payRate = checkRateLimit(`pay-submit:${clientIp}`, 15, 10 * 60 * 1000);
      if (!payRate.allowed) {
        res.setHeader('Retry-After', String(payRate.retryAfterSec));
        res.status(429).json({
          valid: false,
          verified: false,
          error: `Too many payment submissions. Please wait ${payRate.retryAfterSec} seconds and try again.`,
        });
        return;
      }
      await withPaymentLock(async () => {
        store = await ensureStoreLoaded();
        if (!adminAuthed && !customerSession) {
          res.status(401).json({
            valid: false,
            verified: false,
            error: 'Please sign in to submit payment orders.',
          });
          return;
        }
        const userEmail = String(body.userEmail || '').trim().toLowerCase();
        if (!userEmail || !body.packageId) {
          res.status(400).json({ error: 'Missing required customer email or package selection.' });
          return;
        }
        if (!adminAuthed && customerSession && customerSession.email !== userEmail) {
          res.status(403).json({
            valid: false,
            verified: false,
            error: 'You can only submit payment orders for your own signed-in account.',
          });
          return;
        }
        const persistenceMode = getPersistenceMode();
        let pkg = (store.packages || []).find((p) => p.id === String(body.packageId));
        if (!pkg && persistenceMode === 'ephemeral-tmp') {
          const snap =
            body.packageSnapshot && typeof body.packageSnapshot === 'object'
              ? body.packageSnapshot
              : null;
          const snapRobux = Number(snap?.robuxAmount);
          const snapPrice = Number(snap?.priceBdt);
          const snapTitle = String(snap?.packageTitle || '').trim().slice(0, 80);
          if (
            snap &&
            snapTitle &&
            Number.isFinite(snapRobux) &&
            snapRobux > 0 &&
            snapRobux <= 10000000 &&
            Number.isFinite(snapPrice) &&
            snapPrice > 0 &&
            snapPrice <= 10000000
          ) {
            pkg = {
              id: String(body.packageId).slice(0, 128),
              robux: Math.round(snapRobux),
              title: snapTitle,
              tierLabel: 'Cloud Package',
              priceBdt: Math.round(snapPrice),
              deliveryNote: 'Digital Delivery',
              image: '/src/assets/images/pkg_starter_vault_1795779453204.jpg',
              ...(typeof snap?.category === 'string' && snap.category.trim()
                ? { category: snap.category.trim().slice(0, 48) }
                : {}),
            };
            store.packages = [...(store.packages || []), pkg];
          }
        }
        if (!pkg) {
          res.status(400).json({ error: 'Selected package does not exist.' });
          return;
        }
        const liveAvailable = store.groupSettings.availableRobux ?? 25400;
        const isRobuxPkg = isRobuxPkgCategory(pkg.category);
        const skipStaleEphemeralStockCheck =
          persistenceMode === 'ephemeral-tmp' && (Number(store.groupSettings.updatedAtMs) || 0) === 0;
        if (!adminAuthed && isRobuxPkg && !skipStaleEphemeralStockCheck && (liveAvailable <= 0 || pkg.robux > liveAvailable)) {
          res.status(409).json({
            error:
              liveAvailable <= 0
                ? 'Robux is currently out of stock (0 available). Orders cannot be placed until restocked.'
                : `Only ${liveAvailable.toLocaleString()} Robux available in stock.`,
          });
          return;
        }
        const rawWaitId =
          typeof body.existingWaitingOrderId === 'string' &&
          /^[a-zA-Z0-9_\-]{1,128}$/.test(body.existingWaitingOrderId.trim())
            ? body.existingWaitingOrderId.trim()
            : '';
        const existingWaiting = rawWaitId
          ? store.orders.find(
              (o) =>
                o.id === rawWaitId &&
                o.status === 'Waiting' &&
                o.userEmail.toLowerCase() === userEmail
            )
          : undefined;
        const orderNumber = existingWaiting
          ? existingWaiting.orderNumber
          : String(body.orderNumber || `BM-${Math.floor(1000 + Math.random() * 9000)}`)
              .toUpperCase()
              .replace(/[^A-Z0-9\-]/g, '')
              .slice(0, 32) || `BM-${Math.floor(1000 + Math.random() * 9000)}`;

        const check = verifyAndProcessCustomerPayment(
          store,
          {
            method: body.method || 'Nagad',
            trxId: body.trxId || '',
            senderPhone: body.senderPhone || '',
            packageId: pkg.id,
            expectedAmountBdt: pkg.priceBdt,
            orderNumber,
            userEmail,
          },
          clientIp
        );
        if (!check.ok) {
          await writeStoreAsync(store);
          res.status(check.status).json({
            valid: false,
            verified: false,
            duplicate: Boolean(check.duplicate),
            flagged: Boolean(check.flagged),
            error: check.error,
          });
          return;
        }

        const normalizedTrxId = check.normalizedTrxId;
        const nowIso = new Date().toISOString();
        const normalizedMethod = normalizeMethodName(body.method || 'Nagad');
        const senderNorm = normalizePhoneNumber(body.senderPhone || '');
        if (check.verified && check.matchedPayment) {
          store.verifiedPayments = store.verifiedPayments.map((p) =>
            p.id === check.matchedPayment.id ? { ...p, usedByOrderId: orderNumber } : p
          );
        }
        const orderId = existingWaiting ? existingWaiting.id : rawWaitId || `ord-${Date.now()}`;
        store.usedTrxIds[normalizedTrxId] = {
          trxId: normalizedTrxId,
          method: normalizedMethod,
          orderId,
          orderNumber,
          userEmail,
          amountBdt: pkg.priceBdt,
          status: check.flagged
            ? 'flagged_mismatch'
            : check.verified
            ? 'verified_approved'
            : 'reserved_pending',
          usedAt: nowIso,
        };

        let savedOrder;
        if (existingWaiting) {
          savedOrder = {
            ...existingWaiting,
            packageId: pkg.id,
            packageTitle: pkg.title,
            robuxAmount: pkg.robux,
            priceBdt: pkg.priceBdt,
            paymentMethod: normalizedMethod,
            senderPhone: senderNorm || existingWaiting.senderPhone,
            transactionId: normalizedTrxId,
            paymentVerified: Boolean(check.verified),
            paymentFlag: check.flagged ? check.flagReason : undefined,
            paymentFlagReason: check.flagged ? check.flagMessage : undefined,
            status: check.orderStatus || 'Pending',
            confirmedAt: check.verified
              ? existingWaiting.confirmedAt || nowIso
              : existingWaiting.confirmedAt,
          };
          store.orders = store.orders.map((o) => (o.id === existingWaiting.id ? savedOrder : o));
        } else {
          savedOrder = {
            id: orderId,
            orderNumber,
            userEmail,
            userName: String(body.userName || 'Customer').trim().slice(0, 120),
            userPhone: String(body.userPhone || '').trim().slice(0, 40),
            robloxUsername: String(body.robloxUsername || 'Verified Member').trim().slice(0, 40),
            robloxUserId: typeof body.robloxUserId === 'number' ? body.robloxUserId : null,
            packageId: pkg.id,
            packageTitle: pkg.title,
            robuxAmount: pkg.robux,
            priceBdt: pkg.priceBdt,
            paymentMethod: normalizedMethod,
            senderPhone: senderNorm || undefined,
            transactionId: normalizedTrxId,
            paymentVerified: Boolean(check.verified),
            paymentFlag: check.flagged ? check.flagReason : undefined,
            paymentFlagReason: check.flagged ? check.flagMessage : undefined,
            status: check.orderStatus || 'Pending',
            verifiedAtMs: typeof body.verifiedAtMs === 'number' ? body.verifiedAtMs : undefined,
            unlockAtMs: typeof body.unlockAtMs === 'number' ? body.unlockAtMs : undefined,
            createdAt: nowIso,
            confirmedAt: check.verified ? nowIso : undefined,
          };
          store.orders = [savedOrder, ...store.orders];
        }
        await writeStoreAsync(store);
        res.status(existingWaiting ? 200 : 201).json({
          ok: true,
          valid: true,
          verified: Boolean(check.verified),
          flagged: Boolean(check.flagged),
          flagMessage: check.flagMessage,
          normalizedTrxId,
          status: savedOrder.status,
          order: savedOrder,
        });
      });
      return;
    }

    if (parts[1] === 'verify' && parts.length === 2 && method === 'POST') {
      await withPaymentLock(async () => {
        store = await ensureStoreLoaded();
        const result = verifyAndProcessCustomerPayment(store, body, getClientIp(req));
        if (!result.ok) {
          await writeStoreAsync(store);
          res.status(result.status).json({
            valid: false,
            verified: false,
            duplicate: Boolean(result.duplicate),
            flagged: Boolean(result.flagged),
            error: result.error,
          });
          return;
        }
        if (result.verified && result.matchedPayment && body.orderNumber) {
          store.verifiedPayments = store.verifiedPayments.map((p) =>
            p.id === result.matchedPayment.id ? { ...p, usedByOrderId: body.orderNumber } : p
          );
        }
        await writeStoreAsync(store);
        res.status(200).json({
          valid: true,
          verified: Boolean(result.verified),
          flagged: Boolean(result.flagged),
          flagMessage: result.flagMessage,
          normalizedTrxId: result.normalizedTrxId,
          status: result.orderStatus || 'Pending',
        });
      });
      return;
    }
  }

  // /api/auth/send-email-otp, /api/auth/verify-email-otp, /api/auth/check-google-signup
  if (parts[0] === 'auth') {
    if (parts.length === 2 && parts[1] === 'send-email-otp' && method === 'POST') {
      const clientIp = getClientIp(req);
      const rate = checkRateLimit(`email-otp:${clientIp}`, 8, 15 * 60 * 1000);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSec));
        res.status(429).json({
          error: `Too many verification code requests. Please wait ${rate.retryAfterSec} seconds.`,
        });
        return;
      }
      const cleanEmail = String(body.email || '').trim().toLowerCase();
      const cleanName = String(body.name || 'Friend').trim().slice(0, 120);
      if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        res.status(400).json({ error: 'Please enter a valid Gmail address.' });
        return;
      }
      if (verifyAdminEmail(cleanEmail)) {
        res.status(403).json({ error: 'This email is reserved. Please use a customer Gmail address.' });
        return;
      }
      const existingByEmail = store.users.find((u) => u.email.toLowerCase() === cleanEmail);
      if (existingByEmail) {
        res.status(409).json({ error: 'An account with this Gmail already exists. Please sign in instead.' });
        return;
      }
      const otpCode = String(crypto.randomInt(100000, 1000000));
      const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
      const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'robuxora.vercel.app').split(',')[0].trim();
      const mailResult = await sendGmailOtpVerificationEmail({
        email: cleanEmail,
        name: cleanName,
        code: otpCode,
        originUrl: `${proto}://${host}`,
      });
      if (!mailResult.sent) {
        if (mailResult.skipped) {
          res.status(503).json({
            ok: false,
            code: 'EMAIL_SERVICE_UNCONFIGURED',
            error: 'Gmail code email server is not configured yet.',
          });
          return;
        }
        res.status(502).json({
          ok: false,
          error: mailResult.authFailed
            ? 'Email server login rejected (535). Please check SMTP_USER and update SMTP_PASS with a valid 16-character Google App Password.'
            : 'Could not send verification code to your Gmail right now. Please try again.',
        });
        return;
      }
      const challengeToken = createEmailOtpChallengeToken(cleanEmail, otpCode);
      res.status(200).json({ ok: true, challengeToken, expiresInSec: 600 });
      return;
    }

    if (parts.length === 2 && parts[1] === 'verify-email-otp' && method === 'POST') {
      const clientIp = getClientIp(req);
      const rate = checkRateLimit(`verify-email-otp:${clientIp}`, 12, 15 * 60 * 1000);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSec));
        res.status(429).json({
          ok: false,
          error: `Too many code verification attempts. Please wait ${rate.retryAfterSec} seconds.`,
        });
        return;
      }
      const cleanEmail = String(body.email || '').trim().toLowerCase();
      const cleanOtp = String(body.otp || '').trim().replace(/\s+/g, '');
      const challengeToken = typeof body.challengeToken === 'string' ? body.challengeToken.trim() : '';
      if (!verifyEmailOtpChallenge(cleanEmail, cleanOtp, challengeToken)) {
        res.status(400).json({
          ok: false,
          error: 'Invalid or expired Gmail verification code. Please check your inbox and try again.',
        });
        return;
      }
      const emailVerificationToken = createVerifiedEmailProofToken(cleanEmail);
      res.status(200).json({ ok: true, emailVerificationToken });
      return;
    }

    if (parts.length === 3 && parts[1] === 'forgot-password' && parts[2] === 'send' && method === 'POST') {
      const clientIp = getClientIp(req);
      const rate = checkRateLimit(`forgot-send:${clientIp}`, 8, 15 * 60 * 1000);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSec));
        res.status(429).json({ error: `Too many requests. Please wait ${rate.retryAfterSec} seconds.` });
        return;
      }
      const cleanEmail = String(body.email || '').trim().toLowerCase();
      if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        res.status(400).json({ error: 'Please enter a valid Gmail address.' });
        return;
      }
      const existingUser = store.users.find((u) => u.email.toLowerCase() === cleanEmail);
      if (!existingUser) {
        res.status(404).json({ error: 'No account found with this Gmail address. Please check or create an account.' });
        return;
      }
      const otpCode = String(crypto.randomInt(100000, 1000000));
      const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
      const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'robuxora.vercel.app').split(',')[0].trim();
      const mailResult = await sendGmailOtpVerificationEmail({
        email: cleanEmail,
        name: existingUser.name,
        code: otpCode,
        originUrl: `${proto}://${host}`,
      });
      if (!mailResult.sent) {
        if (mailResult.skipped) {
          res.status(503).json({ ok: false, error: 'Email service unconfigured.' });
          return;
        }
        res.status(502).json({
          ok: false,
          error: mailResult.authFailed
            ? 'Email server login rejected (535). Please check SMTP_USER and update SMTP_PASS with a valid 16-character Google App Password.'
            : 'Could not send verification code right now. Please try again.',
        });
        return;
      }
      const challengeToken = createEmailOtpChallengeToken(cleanEmail, otpCode);
      res.status(200).json({ ok: true, challengeToken, expiresInSec: 600 });
      return;
    }

    if (parts.length === 3 && parts[1] === 'forgot-password' && parts[2] === 'reset' && method === 'POST') {
      const clientIp = getClientIp(req);
      const rate = checkRateLimit(`forgot-reset:${clientIp}`, 10, 15 * 60 * 1000);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSec));
        res.status(429).json({ error: `Too many attempts. Please wait ${rate.retryAfterSec} seconds.` });
        return;
      }
      const cleanEmail = String(body.email || '').trim().toLowerCase();
      const cleanOtp = String(body.otp || '').trim().replace(/\s+/g, '');
      const challengeToken = typeof body.challengeToken === 'string' ? body.challengeToken.trim() : '';
      const newPassword = String(body.newPassword || '');

      if (!cleanEmail || !newPassword || newPassword.length < 4) {
        res.status(400).json({ error: 'Please provide a valid Gmail and new password (minimum 4 characters).' });
        return;
      }
      if (!verifyEmailOtpChallenge(cleanEmail, cleanOtp, challengeToken)) {
        res.status(400).json({ error: 'Invalid or expired verification code. Please request a new code.' });
        return;
      }

      const userIndex = store.users.findIndex((u) => u.email.toLowerCase() === cleanEmail);
      if (userIndex === -1) {
        res.status(404).json({ error: 'User account not found.' });
        return;
      }

      const targetUser = store.users[userIndex];
      const updatedUser = {
        ...targetUser,
        password: hashCustomerPassword(newPassword),
        updatedAtMs: Date.now(),
      };
      store.users = store.users.map((u, i) => (i === userIndex ? updatedUser : u));
      await writeStoreAsync(store);

      res.status(200).json({ ok: true, message: 'Password reset successfully. You can now sign in with your new password.' });
      return;
    }

    if (parts.length === 2 && parts[1] === 'check-google-signup' && method === 'POST') {
      const clientIp = getClientIp(req);
      const rate = checkRateLimit(`google-signup-check:${clientIp}`, 15, 15 * 60 * 1000);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSec));
        res.status(429).json({
          error: `Too many verification requests. Please wait ${rate.retryAfterSec} seconds.`,
        });
        return;
      }
      const idToken = typeof body.firebaseIdToken === 'string' ? body.firebaseIdToken.trim() : '';
      if (!idToken) {
        res.status(400).json({ error: 'Missing Google authentication token.' });
        return;
      }
      let payload = null;
      try {
        payload = await verifyFirebaseGoogleIdToken(idToken);
      } catch {
        res.status(503).json({
          error: 'Google verification service is temporarily unreachable. Please try again.',
        });
        return;
      }
      if (!payload || !payload.email) {
        res.status(401).json({ error: 'Invalid or expired Google session. Please try again.' });
        return;
      }
      const cleanEmail = String(payload.email).trim().toLowerCase();
      if (verifyAdminEmail(cleanEmail)) {
        res.status(403).json({
          error: 'This is the Store Owner Admin account. Please use "Admin Sign In" at the bottom.',
        });
        return;
      }
      const existing = store.users.find((u) => u.email.toLowerCase() === cleanEmail);
      const googleAvatar = sanitizeAvatarValue(
        typeof payload.picture === 'string' ? payload.picture : ''
      );
      const googleName = String(payload.name || cleanEmail.split('@')[0] || 'Customer')
        .trim()
        .slice(0, 120);
      if (existing) {
        const nowIso = new Date().toISOString();
        const updatedUser = {
          ...existing,
          ...(googleAvatar && !existing.avatar ? { avatar: googleAvatar } : {}),
          authMethod: 'google',
          lastSignedInAt: nowIso,
          updatedAtMs: Math.max(existing.updatedAtMs || 0, Date.now()),
        };
        store.users = store.users.map((u) => (u.id === existing.id ? updatedUser : u));
        await writeStoreAsync(store);
        const token = createCustomerToken(updatedUser);
        res.status(200).json({
          ok: true,
          existingUser: true,
          user: sanitizeUserForClient(updatedUser),
          token,
        });
        return;
      }
      res.status(200).json({
        ok: true,
        existingUser: false,
        email: cleanEmail,
        name: googleName,
        avatar: googleAvatar,
      });
      return;
    }
  }

  // /api/users/login, /api/users & /api/users/:id
  if (parts[0] === 'users') {
    if (parts.length === 2 && parts[1] === 'login' && method === 'POST') {
      const clientIp = getClientIp(req);
      const rateBucket = `user-login:${clientIp}`;
      const rate = checkRateLimit(rateBucket, 10, 15 * 60 * 1000);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSec));
        res.status(429).json({
          error: `Too many sign-in attempts. Please wait ${rate.retryAfterSec} seconds.`,
        });
        return;
      }
      const cleanEmail = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      if (!cleanEmail || !password) {
        res.status(400).json({ error: 'Email and password are required.' });
        return;
      }
      const found = store.users.find((u) => u.email.toLowerCase() === cleanEmail);
      if (!found || !verifyCustomerPassword(password, found.password)) {
        res.status(401).json({
          error: 'Invalid Gmail or password. Please check your credentials or create an account.',
        });
        return;
      }
      const nowIso = new Date().toISOString();
      const upgradedUser = {
        ...found,
        ...(!String(found.password || '').startsWith('scrypt$')
          ? { password: hashCustomerPassword(password) }
          : {}),
        authMethod: found.authMethod || 'email',
        lastSignedInAt: nowIso,
        updatedAtMs: Math.max(found.updatedAtMs || 0, Date.now()),
      };
      store.users = store.users.map((u) => (u.id === found.id ? upgradedUser : u));
      await writeStoreAsync(store);
      resetRateLimit(rateBucket);
      const token = createCustomerToken(upgradedUser);
      res.status(200).json({ ok: true, user: sanitizeUserForClient(upgradedUser), token });
      return;
    }

    if (parts.length === 2 && parts[1] === 'google' && method === 'POST') {
      const clientIp = getClientIp(req);
      const rate = checkRateLimit(`user-google:${clientIp}`, 15, 15 * 60 * 1000);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSec));
        res.status(429).json({
          error: `Too many sign-in requests. Please wait ${rate.retryAfterSec} seconds.`,
        });
        return;
      }
      const idToken = typeof body.firebaseIdToken === 'string' ? body.firebaseIdToken.trim() : '';
      const isReturningUserHint = Boolean(body.isReturningUser);
      if (!idToken) {
        res.status(400).json({ error: 'Missing Google authentication token.' });
        return;
      }
      let payload = null;
      try {
        payload = await verifyFirebaseGoogleIdToken(idToken);
      } catch {
        res.status(503).json({ error: 'Google verification service is temporarily unreachable. Please try again.' });
        return;
      }
      if (!payload || !payload.email) {
        res.status(401).json({ error: 'Invalid or expired Google Sign-In session. Please try again.' });
        return;
      }
      const cleanEmail = String(payload.email).trim().toLowerCase();
      if (verifyAdminEmail(cleanEmail)) {
        res.status(403).json({
          error: 'This is the Store Owner Admin account. Please use "Admin Sign In" at the bottom.',
        });
        return;
      }
      let targetUser = store.users.find((u) => u.email.toLowerCase() === cleanEmail);
      const hadExistingUser = Boolean(targetUser);
      const alreadySentWelcome = hasWelcomeEmailBeenSent(store, cleanEmail);
      const shouldSendWelcome =
        !hadExistingUser && !alreadySentWelcome && !isReturningUserHint;
      const googleAvatar = sanitizeAvatarValue(
        typeof payload.picture === 'string' ? payload.picture : ''
      );
      const googleName = String(payload.name || cleanEmail.split('@')[0] || 'Customer')
        .trim()
        .slice(0, 120);
      const nowIso = new Date().toISOString();
      let welcomeSentNow = false;
      if (!targetUser) {
        targetUser = {
          id: `usr-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
          name: googleName || 'Customer',
          email: cleanEmail,
          phone: '',
          password: hashCustomerPassword(crypto.randomBytes(24).toString('hex')),
          avatar: googleAvatar,
          authMethod: 'google',
          emailVerified: true,
          lastSignedInAt: nowIso,
          welcomeEmailSent: false,
          updatedAtMs: Date.now(),
          createdAt: nowIso,
        };
        store.users = [...store.users, targetUser];
        await writeStoreAsync(store);
      } else {
        targetUser = {
          ...targetUser,
          ...(googleAvatar && !targetUser.avatar ? { avatar: googleAvatar } : {}),
          authMethod: 'google',
          emailVerified: true,
          lastSignedInAt: nowIso,
          updatedAtMs: Math.max(targetUser.updatedAtMs || 0, Date.now()),
        };
        store.users = store.users.map((u) => (u.id === targetUser.id ? targetUser : u));
        await writeStoreAsync(store);
      }
      if (shouldSendWelcome) {
        const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
        const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'robuxora.vercel.app').split(',')[0].trim();
        const mailRes = await sendAccountCreatedWelcomeEmail({
          email: cleanEmail,
          name: targetUser.name,
          signupMethod: 'google',
          originUrl: `${proto}://${host}`,
        }).catch(() => ({ sent: false }));
        if (mailRes?.sent) {
          welcomeSentNow = true;
          targetUser = { ...targetUser, welcomeEmailSent: true };
          markWelcomeEmailSent(store, cleanEmail);
          store.users = store.users.map((u) => (u.id === targetUser.id ? targetUser : u));
          await writeStoreAsync(store);
        }
      }
      resetRateLimit(`user-google:${clientIp}`);
      const token = createCustomerToken(targetUser);
      res.status(200).json({
        ok: true,
        user: sanitizeUserForClient(targetUser),
        token,
        welcomeEmailSent: welcomeSentNow,
      });
      return;
    }

    if (parts.length === 1 && method === 'POST') {
      const clientIp = getClientIp(req);
      const rate = checkRateLimit(`user-signup:${clientIp}`, 10, 15 * 60 * 1000);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSec));
        res.status(429).json({
          error: `Too many account requests. Please wait ${rate.retryAfterSec} seconds.`,
        });
        return;
      }
      const cleanEmail = String(body.email || '').trim().toLowerCase();
      const cleanName = String(body.name || '').trim().slice(0, 120);
      const rawPhone = String(body.phone || '').trim().slice(0, 40);
      const normalizedE164Phone = normalizeAnyPhoneE164(rawPhone);
      const password = String(body.password || '');
      if (
        !cleanEmail ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) ||
        !cleanName ||
        !normalizedE164Phone ||
        password.length < 4
      ) {
        res.status(400).json({ error: 'Please provide a valid Gmail, name, phone number, and password (minimum 4 characters).' });
        return;
      }
      if (verifyAdminEmail(cleanEmail)) {
        res.status(403).json({ error: 'This email is reserved. Please use a customer Gmail address.' });
        return;
      }
      const existingByEmail = store.users.find((u) => u.email.toLowerCase() === cleanEmail);
      if (existingByEmail) {
        res.status(409).json({ error: 'An account with this Gmail already exists. Please sign in instead.' });
        return;
      }

      const emailProofToken =
        typeof body.emailVerificationToken === 'string' ? body.emailVerificationToken.trim() : '';
      if (!emailProofToken || !verifyEmailProofToken(emailProofToken, cleanEmail)) {
        res.status(400).json({ error: 'Please verify your Gmail using the 6-digit verification code before creating your account.' });
        return;
      }
      const signupMethod = 'email';

      const rawAvatar = typeof body.avatar === 'string' ? body.avatar.trim() : '';
      if (rawAvatar && !isSafeImageUrl(rawAvatar)) {
        res.status(400).json({ error: 'Invalid avatar image format.' });
        return;
      }
      const cleanAvatar = sanitizeAvatarValue(rawAvatar);
      const cleanTimer = sanitizeVerificationTimer(body.verificationTimer);
      const cleanTimersMap = sanitizeVerifiedRobloxTimers(body.verifiedRobloxTimers);
      const incomingTs =
        typeof body.updatedAtMs === 'number' && Number.isFinite(body.updatedAtMs)
          ? body.updatedAtMs
          : Date.now();
      const shouldSendWelcome = !hasWelcomeEmailBeenSent(store, cleanEmail);
      const createdAtIso = String(body.createdAt || new Date().toISOString());
      let created = {
        id: String(body.id || `usr-${Date.now()}`).slice(0, 128),
        name: cleanName,
        email: cleanEmail,
        phone: normalizedE164Phone,
        password: hashCustomerPassword(password),
        avatar: cleanAvatar,
        authMethod: signupMethod,
        emailVerified: true,
        phoneVerified: false,
        lastSignedInAt: createdAtIso,
        welcomeEmailSent: false,
        verificationTimer: cleanTimer,
        verifiedRobloxTimers: cleanTimersMap,
        updatedAtMs: incomingTs,
        createdAt: createdAtIso,
      };
      store.users = [...store.users, created];
      await writeStoreAsync(store);

      let welcomeSentNow = false;
      if (shouldSendWelcome) {
        const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim();
        const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'robuxora.vercel.app').split(',')[0].trim();
        const mailRes = await sendAccountCreatedWelcomeEmail({
          email: cleanEmail,
          name: created.name,
          signupMethod,
          originUrl: `${proto}://${host}`,
        }).catch(() => ({ sent: false }));
        if (mailRes?.sent) {
          welcomeSentNow = true;
          created = { ...created, welcomeEmailSent: true };
          markWelcomeEmailSent(store, cleanEmail);
          store.users = store.users.map((u) => (u.id === created.id ? created : u));
          await writeStoreAsync(store);
        }
      }
      const token = createCustomerToken(created);
      res.status(201).json({
        ...sanitizeUserForClient(created),
        token,
        welcomeEmailSent: welcomeSentNow,
      });
      return;
    }

    if (parts.length === 2 && method === 'PATCH') {
      if (!adminAuthed && !customerSession) {
        res.status(401).json({ error: 'Sign in required to update your profile.' });
        return;
      }
      const id = parts[1];
      let found = store.users.find((u) => u.id === id);
      if (!found && typeof body.email === 'string' && body.email.trim()) {
        const targetEmail = body.email.trim().toLowerCase();
        found = store.users.find((u) => u.email.toLowerCase() === targetEmail);
      }
      if (!found) {
        res.status(404).json({ error: 'User not found' });
        return;
      }
      if (
        !adminAuthed &&
        customerSession &&
        customerSession.userId !== found.id &&
        customerSession.email !== found.email.toLowerCase()
      ) {
        res.status(403).json({ error: 'You can only update your own customer account.' });
        return;
      }
      const nextEmail =
        typeof body.email === 'string' && body.email.trim()
          ? body.email.trim().toLowerCase()
          : found.email;
      if (verifyAdminEmail(nextEmail)) {
        res.status(403).json({ error: 'This Gmail address is reserved.' });
        return;
      }
      const conflict = store.users.find(
        (u) => u.id !== found.id && u.email.toLowerCase() === nextEmail
      );
      if (conflict) {
        res.status(409).json({ error: 'Email already registered to another user' });
        return;
      }
      if (typeof body.avatar === 'string' && body.avatar.trim() && !isSafeImageUrl(body.avatar.trim())) {
        res.status(400).json({ error: 'Invalid avatar image format.' });
        return;
      }
      const incomingTimer = sanitizeVerificationTimer(body.verificationTimer);
      const incomingTimersMap = sanitizeVerifiedRobloxTimers(body.verifiedRobloxTimers);
      const nextPassword =
        typeof body.password === 'string' && body.password.trim().length >= 4
          ? hashCustomerPassword(body.password)
          : found.password;
      const updated = {
        ...found,
        name:
          typeof body.name === 'string' && body.name.trim()
            ? body.name.trim().slice(0, 120)
            : found.name,
        email: nextEmail,
        phone:
          typeof body.phone === 'string' && body.phone.trim()
            ? body.phone.trim().slice(0, 40)
            : found.phone,
        password: nextPassword,
        avatar:
          typeof body.avatar === 'string'
            ? sanitizeAvatarValue(body.avatar)
            : sanitizeAvatarValue(found.avatar),
        verificationTimer:
          incomingTimer !== undefined ? incomingTimer : found.verificationTimer,
        verifiedRobloxTimers:
          incomingTimersMap !== undefined
            ? incomingTimersMap
            : found.verifiedRobloxTimers,
        updatedAtMs:
          typeof body.updatedAtMs === 'number' && Number.isFinite(body.updatedAtMs)
            ? Math.max(found.updatedAtMs || 0, body.updatedAtMs)
            : Date.now(),
      };
      const prevEmailLower = found.email.toLowerCase();
      store.users = store.users.map((u) => (u.id === found.id ? updated : u));
      if (nextEmail !== prevEmailLower) {
        store.orders = store.orders.map((o) =>
          o.userEmail.toLowerCase() === prevEmailLower
            ? { ...o, userEmail: nextEmail, userName: updated.name, userPhone: updated.phone }
            : o
        );
      }
      await writeStoreAsync(store);
      const rotatedToken =
        !adminAuthed && nextEmail !== prevEmailLower
          ? createCustomerToken(updated)
          : undefined;
      res.status(200).json({
        ...sanitizeUserForClient(updated),
        ...(rotatedToken ? { token: rotatedToken } : {}),
      });
      return;
    }
  }

  res.status(404).json({ error: 'API endpoint not found' });
}
