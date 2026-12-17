import crypto from 'node:crypto';
import express from 'express';
import type { Request, Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
} from './api/_paymentSecurity.js';
import {
  sendAccountCreatedWelcomeEmail,
  sendGmailOtpVerificationEmail,
} from './api/_welcomeEmail.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.join(__dirname, 'data');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const STORE_FILE = path.join(DATA_DIR, 'store.json');

interface StorePackage {
  id: string;
  robux: number;
  title: string;
  tierLabel: string;
  priceBdt: number;
  deliveryNote: string;
  image: string;
  category?: string;
  originalPriceBdt?: number;
  updatedAtMs?: number;
}

type OrderStatus = 'Waiting' | 'Pending' | 'Approved' | 'Completed' | 'Cancelled';

interface StoreOrder {
  id: string;
  orderNumber: string;
  userEmail: string;
  userName: string;
  userPhone?: string;
  robloxUsername: string;
  robloxUserId?: number | null;
  packageId: string;
  packageTitle: string;
  robuxAmount: number;
  priceBdt: number;
  paymentMethod: string;
  senderPhone?: string;
  transactionId?: string;
  paymentVerified?: boolean;
  paymentFlag?: string;
  paymentFlagReason?: string;
  status: OrderStatus;
  verifiedAtMs?: number;
  unlockAtMs?: number;
  createdAt: string;
  confirmedAt?: string;
}

interface VerifiedMfsPayment {
  id: string;
  method: 'Nagad' | 'Rocket' | 'bKash';
  trxId: string;
  amountBdt: number;
  senderPhone?: string;
  receiverPhone: string;
  source: 'sms_webhook' | 'admin_manual';
  usedByOrderId?: string;
  receivedAt: string;
}

interface UsedTrxRecord {
  trxId: string;
  method: 'Nagad' | 'Rocket' | 'bKash';
  orderId: string;
  orderNumber: string;
  userEmail: string;
  amountBdt: number;
  status: 'reserved_pending' | 'verified_approved' | 'flagged_mismatch';
  usedAt: string;
}

interface PaymentSecurityLog {
  id: string;
  category: 'successful' | 'failed' | 'duplicate' | 'suspicious';
  eventType: string;
  trxId: string;
  paymentMethod: string;
  submittedAmountBdt?: number;
  matchedAmountBdt?: number;
  senderPhone?: string;
  receiverPhone?: string;
  orderNumber?: string;
  userEmail?: string;
  reason: string;
  source: string;
  ip?: string;
  flagged: boolean;
  createdAt: string;
}

interface StoreGroupSettings {
  groupId: number;
  groupUrl: string;
  availableRobux: number;
  restockTimestamp?: number;
  updatedAtMs?: number;
}

interface StoreVerificationTimer {
  hasClickedGroupLink: boolean;
  isGroupVerified: boolean;
  unlockAtMs: number;
  verifiedAtMs: number;
  robloxUsername: string;
  robloxUserId: number | null;
}

interface StoreUser {
  id: string;
  name: string;
  email: string;
  phone: string;
  password: string;
  avatar?: string;
  authMethod?: 'google' | 'email';
  emailVerified?: boolean;
  phoneVerified?: boolean;
  lastSignedInAt?: string;
  welcomeEmailSent?: boolean;
  verificationTimer?: StoreVerificationTimer;
  verifiedRobloxTimers?: Record<string, StoreVerificationTimer>;
  updatedAtMs?: number;
  createdAt: string;
}

interface StoreDatabase {
  schemaVersion?: number;
  packages: StorePackage[];
  deletedPackageIds?: string[];
  packagesUpdatedAtMs?: number;
  orders: StoreOrder[];
  deletedOrderIds: string[];
  users: StoreUser[];
  welcomeEmailSentEmails?: Record<string, string>;
  groupSettings: StoreGroupSettings;
  verifiedPayments: VerifiedMfsPayment[];
  usedTrxIds: Record<string, UsedTrxRecord>;
  paymentSecurityLogs: PaymentSecurityLog[];
  usedWebhookNonces: Record<string, number>;
}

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

function isRobuxPkgCategory(category?: string): boolean {
  const clean = typeof category === 'string' ? category.trim().toLowerCase() : '';
  return !clean || clean === 'robux';
}

function isLegacyRemovedPkg(pkg: { id?: string; category?: string }): boolean {
  const id = typeof pkg?.id === 'string' ? pkg.id.trim().toLowerCase() : '';
  if (id && LEGACY_REMOVED_PACKAGE_IDS.has(id)) return true;
  const cat = typeof pkg?.category === 'string' ? pkg.category.trim().toLowerCase() : '';
  if (cat && LEGACY_REMOVED_CATEGORIES.has(cat)) return true;
  return false;
}

const DEFAULT_STORE: StoreDatabase = {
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
    groupUrl:
      'https://www.roblox.com/communities/401717676/Velvet-Visions-Studio#!/about',
    availableRobux: 25400,
    updatedAtMs: 0,
  },
  verifiedPayments: [],
  usedTrxIds: {},
  welcomeEmailSentEmails: {},
  paymentSecurityLogs: [],
  usedWebhookNonces: {},
};

function sanitizeAvatarValue(rawAvatar: unknown): string {
  if (typeof rawAvatar !== 'string') return '';
  const trimmed = rawAvatar.trim();
  if (!trimmed) return '';
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
    return trimmed;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  if (trimmed.startsWith('/uploads/')) {
    try {
      const safeName = path.basename(trimmed);
      const diskPath = path.join(UPLOADS_DIR, safeName);
      if (fs.existsSync(diskPath)) {
        const stat = fs.statSync(diskPath);
        if (stat.isFile() && stat.size > 0 && stat.size <= 350 * 1024) {
          const ext = path.extname(safeName).toLowerCase();
          const mime =
            ext === '.png'
              ? 'image/png'
              : ext === '.webp'
              ? 'image/webp'
              : ext === '.gif'
              ? 'image/gif'
              : 'image/jpeg';
          const b64 = fs.readFileSync(diskPath).toString('base64');
          return `data:${mime};base64,${b64}`;
        }
        return trimmed;
      }
    } catch {
      // Ignore disk errors and clear dead upload path
    }
    return '';
  }
  return '';
}

function sanitizeVerificationTimer(raw: unknown): StoreVerificationTimer | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Partial<StoreVerificationTimer>;
  return {
    hasClickedGroupLink: Boolean(obj.hasClickedGroupLink),
    isGroupVerified: Boolean(obj.isGroupVerified),
    unlockAtMs:
      typeof obj.unlockAtMs === 'number' && Number.isFinite(obj.unlockAtMs)
        ? Math.max(0, obj.unlockAtMs)
        : 0,
    verifiedAtMs:
      typeof obj.verifiedAtMs === 'number' && Number.isFinite(obj.verifiedAtMs)
        ? Math.max(0, obj.verifiedAtMs)
        : 0,
    robloxUsername:
      typeof obj.robloxUsername === 'string' ? obj.robloxUsername.trim().slice(0, 32) : '',
    robloxUserId:
      typeof obj.robloxUserId === 'number' &&
      Number.isFinite(obj.robloxUserId) &&
      obj.robloxUserId > 0
        ? obj.robloxUserId
        : null,
  };
}

function sanitizeVerifiedRobloxTimers(
  raw: unknown
): Record<string, StoreVerificationTimer> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const entries = Object.entries(raw as Record<string, unknown>);
  const out: Record<string, StoreVerificationTimer> = {};
  for (const [key, val] of entries) {
    const cleanKey = String(key || '').trim().toLowerCase().slice(0, 32);
    if (!cleanKey) continue;
    const sanitized = sanitizeVerificationTimer(val);
    if (sanitized) {
      out[cleanKey] = sanitized;
    }
  }
  return out;
}

function ensureStoreFile(): StoreDatabase {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (!fs.existsSync(STORE_FILE)) {
      const initial = structuredClone(DEFAULT_STORE);
      fs.writeFileSync(STORE_FILE, JSON.stringify(initial, null, 2), 'utf8');
      return initial;
    }
    const raw = fs.readFileSync(STORE_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<StoreDatabase>;
    const rawSchemaVersion = typeof parsed.schemaVersion === 'number' ? parsed.schemaVersion : 1;
    const parsedDeletedPkgIds = Array.isArray(parsed.deletedPackageIds)
      ? parsed.deletedPackageIds.filter((id): id is string => typeof id === 'string')
      : [];
    let normalizedPackages: StorePackage[] =
      Array.isArray(parsed.packages) && parsed.packages.length > 0
        ? parsed.packages.map((p) => ({
            ...p,
            robux: Number(p.robux) || 0,
            priceBdt: Number(p.priceBdt) || 590,
            updatedAtMs:
              typeof p.updatedAtMs === 'number' && Number.isFinite(p.updatedAtMs)
                ? p.updatedAtMs
                : 0,
            category:
              typeof p.category === 'string' && p.category.trim()
                ? p.category.trim()
                : 'Robux',
            ...(typeof p.originalPriceBdt === 'number' && p.originalPriceBdt > 0
              ? { originalPriceBdt: Number(p.originalPriceBdt) }
              : {}),
            image:
              typeof p.image === 'string' && p.image.trim()
                ? p.image.trim()
                : '/src/assets/images/pkg_starter_vault_1795779453204.jpg',
          }))
        : structuredClone(DEFAULT_STORE.packages);

    let nextPackagesUpdatedAtMs =
      typeof parsed.packagesUpdatedAtMs === 'number' && Number.isFinite(parsed.packagesUpdatedAtMs)
        ? parsed.packagesUpdatedAtMs
        : 0;

    if (rawSchemaVersion < 3) {
      const deletedSet = new Set(parsedDeletedPkgIds);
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

    const normalized: StoreDatabase = {
      schemaVersion: Math.max(3, rawSchemaVersion),
      packages: normalizedPackages,
      deletedPackageIds: parsedDeletedPkgIds,
      packagesUpdatedAtMs: nextPackagesUpdatedAtMs,
      deletedOrderIds: Array.isArray(parsed.deletedOrderIds)
        ? parsed.deletedOrderIds.filter((id): id is string => typeof id === 'string')
        : [],
      orders: Array.isArray(parsed.orders)
        ? parsed.orders
            .filter(
              (o) =>
                !Array.isArray(parsed.deletedOrderIds) ||
                !parsed.deletedOrderIds.includes(o.id)
            )
            .map((o) => {
              const rawSt = String(o.status || '').trim().toLowerCase();
              const normalizedStatus: OrderStatus =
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
                status: normalizedStatus,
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
      verifiedPayments: Array.isArray(parsed.verifiedPayments)
        ? parsed.verifiedPayments
        : [],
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
    const migrated = normalizeSecurityDatabaseFields(normalized);
    if ((parsed.schemaVersion || 1) < 3) {
      writeStoreFile(migrated);
    }
    return migrated;
  } catch {
    return structuredClone(DEFAULT_STORE);
  }
}

function writeStoreFile(nextStore: StoreDatabase): void {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const tmpFile = `${STORE_FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(nextStore, null, 2), 'utf8');
    fs.renameSync(tmpFile, STORE_FILE);
  } catch {
    // Ignore disk write errors gracefully
  }
}

let store: StoreDatabase = ensureStoreFile();

interface RawBodyRequest extends Request {
  rawBody?: string;
}

export async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  const MAX_ADMIN_SSE_CLIENTS = 50;
  const adminSseClients = new Set<Response>();

  const broadcastAdminEvent = (eventType: string, payload: unknown): void => {
    if (adminSseClients.size === 0) return;
    const message = `event: ${eventType}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const clientRes of Array.from(adminSseClients)) {
      try {
        if (clientRes.writableEnded || clientRes.destroyed) {
          adminSseClients.delete(clientRes);
          continue;
        }
        clientRes.write(message);
      } catch {
        adminSseClients.delete(clientRes);
      }
    }
  };

  app.use((req, res, next) => {
    applySecurityHeaders(res, req.path.startsWith('/api'));
    next();
  });
  app.use(
    express.json({
      limit: '10mb',
      verify: (req, _res, buf) => {
        (req as RawBodyRequest).rawBody = buf.toString('utf8');
      },
    })
  );
  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  }
  app.use('/uploads', (_req, res, next) => {
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  }, express.static(UPLOADS_DIR));
  app.use('/uploads', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'Uploaded file not found' });
  });

  // Product photo upload endpoint (Admin only, magic-byte & path-confined)
  app.post('/api/uploads', (req: Request, res: Response) => {
    if (!isAdminRequest(req)) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    const body = req.body as { dataUrl?: string };
    const dataUrl = String(body.dataUrl || '').trim();
    const match = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/i);
    if (!match) {
      res
        .status(400)
        .json({ error: 'Invalid image format. Please choose a PNG, JPG, or WebP image.' });
      return;
    }
    const extRaw = match[1].toLowerCase();
    const ext = extRaw === 'jpeg' ? 'jpg' : extRaw;
    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.length > 5 * 1024 * 1024) {
      res.status(400).json({ error: 'Image is too large (max 5MB).' });
      return;
    }
    if (!hasValidImageMagicBytes(buffer, ext)) {
      res.status(400).json({ error: 'Uploaded image content does not match its declared image type.' });
      return;
    }
    const filename = `pkg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.${ext}`;
    const resolvedUploadsDir = path.resolve(UPLOADS_DIR);
    const targetPath = path.resolve(resolvedUploadsDir, path.basename(filename));
    if (!targetPath.startsWith(`${resolvedUploadsDir}${path.sep}`)) {
      res.status(400).json({ error: 'Invalid upload path.' });
      return;
    }
    fs.writeFileSync(targetPath, buffer);
    res.status(201).json({ url: `/uploads/${path.basename(targetPath)}` });
  });

  // Verify existing Admin Bearer token on reload
  app.get('/api/admin/login', (req: Request, res: Response) => {
    if (!isAdminRequest(req)) {
      res.status(401).json({ ok: false, error: 'Admin session invalid or expired.' });
      return;
    }
    res.json({ ok: true, email: ADMIN_EMAIL });
  });

  app.get('/api/admin/session', (req: Request, res: Response) => {
    if (!isAdminRequest(req)) {
      res.status(401).json({ ok: false, error: 'Admin session invalid or expired.' });
      return;
    }
    res.json({ ok: true, email: ADMIN_EMAIL });
  });

  // Real-time Server-Sent Events (SSE) push stream for authenticated Admin panel
  app.get('/api/admin/events', (req: Request, res: Response) => {
    if (!isAdminRequest(req)) {
      res.status(401).json({ ok: false, error: 'Admin authentication required.' });
      return;
    }
    if (adminSseClients.size >= MAX_ADMIN_SSE_CLIENTS) {
      res.status(429).json({ error: 'Too many active admin live streams.' });
      return;
    }

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, serverTimeMs: Date.now() })}\n\n`);

    adminSseClients.add(res);
    const heartbeat = setInterval(() => {
      try {
        if (res.writableEnded || res.destroyed) {
          clearInterval(heartbeat);
          adminSseClients.delete(res);
          return;
        }
        res.write(': keepalive\n\n');
      } catch {
        clearInterval(heartbeat);
        adminSseClients.delete(res);
      }
    }, 20000);

    const cleanup = () => {
      clearInterval(heartbeat);
      adminSseClients.delete(res);
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
  });

  // Lightweight Admin-only live orders & payments snapshot (fast polling fallback without heavy catalog/images)
  app.get('/api/orders/live', (req: Request, res: Response) => {
    if (!isAdminRequest(req)) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    store = ensureStoreFile();
    const reconcileResult = reconcilePendingOrdersWithPayments(store, 'orders_api');
    if (reconcileResult.changed) {
      writeStoreFile(store);
    }
    res.json({
      ok: true,
      orders: store.orders,
      deletedOrderIds: store.deletedOrderIds,
      verifiedPayments: store.verifiedPayments || [],
      paymentSecurityLogs: store.paymentSecurityLogs || [],
      serverTimeMs: Date.now(),
    });
  });

  // Admin authentication endpoint (strict exact email + rate-limited + signed Bearer token)
  app.post('/api/admin/login', async (req: Request, res: Response) => {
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
      writeStoreFile(store);
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({
        error: `Too many failed login attempts. Wait ${rate.retryAfterSec} seconds and try again.`,
      });
      return;
    }

    const body = req.body as {
      email?: unknown;
      password?: unknown;
    };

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
      writeStoreFile(store);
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
    res.json({ ok: true, email: ADMIN_EMAIL, token });
  });

  // Verify connected Firebase cloud owner account (requires existing Admin password session)
  app.post('/api/admin/verify-cloud', async (req: Request, res: Response) => {
    if (!isAdminRequest(req)) {
      res.status(401).json({ error: 'Admin password authentication required.' });
      return;
    }
    const body = req.body as { firebaseIdToken?: unknown };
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
      res.json({ ok: true, email: ADMIN_EMAIL });
    } catch {
      res.status(401).json({ error: 'Unable to verify Firebase cloud session.' });
    }
  });

  // Store read endpoint (strict role & owner scoping; redacts customer passwords, PII, and ledgers)
  app.get('/api/store', (req: Request, res: Response) => {
    store = ensureStoreFile();
    const reconcileResult = reconcilePendingOrdersWithPayments(store, 'orders_api');
    if (reconcileResult.changed) {
      writeStoreFile(store);
    }
    const adminAuthed = isAdminRequest(req);
    const customerSession = adminAuthed ? null : getCustomerSessionFromRequest(req);
    const view = getPublicStoreView(store, {
      isAdmin: adminAuthed,
      customerEmail: customerSession?.email || '',
    });
    res.json(
      adminAuthed
        ? { ...view, persistenceMode: 'local-disk' }
        : view
    );
  });

  // Packages CRUD (Admin only)
  app.post('/api/packages', (req: Request, res: Response) => {
    if (!isAdminRequest(req)) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    const body = req.body as Partial<StorePackage & { category?: string; originalPriceBdt?: number }>;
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
    const pkg: StorePackage & { category?: string; originalPriceBdt?: number } = {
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
    writeStoreFile(store);
    res.status(201).json(pkg);
  });

  app.patch('/api/packages/:id', (req: Request, res: Response) => {
    if (!isAdminRequest(req)) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    const id = req.params.id;
    const body = req.body as Partial<StorePackage & { category?: string; originalPriceBdt?: number }>;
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
    const updated: StorePackage = {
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
    writeStoreFile(store);
    res.json(updated);
  });

  app.delete('/api/packages/:id', (req: Request, res: Response) => {
    if (!isAdminRequest(req)) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    const id = req.params.id;
    store.packages = store.packages.filter((p) => p.id !== id);
    store.deletedPackageIds = Array.from(new Set([...(store.deletedPackageIds || []), id]));
    store.packagesUpdatedAtMs = Date.now();
    writeStoreFile(store);
    res.json({ ok: true });
  });

  // Group settings update (Admin only)
  app.put('/api/group-settings', (req: Request, res: Response) => {
    if (!isAdminRequest(req)) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    const body = req.body as Partial<StoreGroupSettings>;
    const groupId = Number(body.groupId);
    const groupUrl = typeof body.groupUrl === 'string' ? body.groupUrl.trim() : '';
    const rawRobux = Number(body.availableRobux);
    const availableRobux =
      typeof body.availableRobux === 'number' &&
      Number.isFinite(rawRobux) &&
      rawRobux >= 0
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
      typeof body.updatedAtMs === 'number' &&
      Number.isFinite(body.updatedAtMs) &&
      body.updatedAtMs > 0
        ? body.updatedAtMs
        : Date.now();
    store.groupSettings = { groupId, groupUrl, availableRobux, restockTimestamp, updatedAtMs };
    writeStoreFile(store);
    res.json(store.groupSettings);
  });

  // Orders CRUD (strictly enforces auth + ownership + no client-side payment verification)
  app.post('/api/orders', async (req: Request, res: Response) => {
    await withPaymentLock(async () => {
      store = ensureStoreFile();
      const adminAuthed = isAdminRequest(req);
      const customerSession = adminAuthed ? null : getCustomerSessionFromRequest(req);
      const body = req.body as Partial<StoreOrder> & { adminAction?: boolean };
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
        res.json({ ok: true, skippedDeleted: true });
        return;
      }
      const existing = store.orders.find((o) => o.id === orderId);
      if (existing) {
        res.json(existing);
        return;
      }

      const isAdminAction = adminAuthed && Boolean(body.adminAction);

      // Non-admins can NEVER directly create Approved/Completed/paymentVerified orders via /api/orders
      const requestedStatus: OrderStatus =
        body.status && VALID_STATUSES.has(body.status) ? body.status : 'Pending';
      const effectiveStatus: OrderStatus = isAdminAction
        ? requestedStatus
        : requestedStatus === 'Waiting'
        ? 'Waiting'
        : 'Pending';
      const effectivePaymentVerified = isAdminAction ? Boolean(body.paymentVerified) : false;

      if (!isAdminAction && (body.paymentVerified || requestedStatus === 'Approved' || requestedStatus === 'Completed')) {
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
        writeStoreFile(store);
        res.status(403).json({ error: 'Payments cannot be approved from the client side.' });
        return;
      }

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
          writeStoreFile(store);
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
      const created: StoreOrder = {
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
        paymentVerified: effectivePaymentVerified,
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
      writeStoreFile(store);
      broadcastAdminEvent('order_upsert', { order: created });
      res.status(201).json(created);
    });
  });

  app.patch('/api/orders/:id', async (req: Request, res: Response) => {
    await withPaymentLock(async () => {
      store = ensureStoreFile();
      const id = req.params.id;
      const body = req.body as Partial<StoreOrder> & { adminAction?: boolean };
      if (body.status !== undefined && !VALID_STATUSES.has(body.status)) {
        res.status(400).json({ error: 'Invalid order status' });
        return;
      }
      const found = store.orders.find((o) => o.id === id);
      if (!found) {
        res.status(404).json({ error: 'Order not found' });
        return;
      }

      const adminAuthed = isAdminRequest(req);
      const customerSession = adminAuthed ? null : getCustomerSessionFromRequest(req);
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
        writeStoreFile(store);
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
          ? (store.packages || []).find((p) => p.id === body.packageId!.trim())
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
      const updated: StoreOrder = {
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
      writeStoreFile(store);
      broadcastAdminEvent('order_upsert', { order: updated });
      res.json(updated);
    });
  });

  app.delete('/api/orders/:id', (req: Request, res: Response) => {
    if (!isAdminRequest(req)) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    const id = String(req.params.id);
    if (id && !store.deletedOrderIds.includes(id)) {
      store.deletedOrderIds = [id, ...store.deletedOrderIds].slice(0, 500);
    }
    store.orders = store.orders.filter((o) => o.id !== id);
    writeStoreFile(store);
    broadcastAdminEvent('order_deleted', { id, deletedOrderIds: store.deletedOrderIds });
    res.json({ ok: true, deletedOrderIds: store.deletedOrderIds });
  });

  // Payment Security Logs (Admin only)
  app.get('/api/payments/security-logs', (req: Request, res: Response) => {
    if (!isAdminRequest(req)) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    store = ensureStoreFile();
    const logs = store.paymentSecurityLogs || [];
    res.json({
      logs,
      summary: {
        total: logs.length,
        successful: logs.filter((l) => l.category === 'successful').length,
        failed: logs.filter((l) => l.category === 'failed').length,
        duplicate: logs.filter((l) => l.category === 'duplicate').length,
        suspicious: logs.filter((l) => l.category === 'suspicious').length,
      },
    });
  });

  // Payment Ledger (Admin only)
  app.get('/api/payments/ledger', (req: Request, res: Response) => {
    if (!isAdminRequest(req)) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    store = ensureStoreFile();
    res.json(store.verifiedPayments);
  });

  app.post('/api/payments/ledger', async (req: Request, res: Response) => {
    if (!isAdminRequest(req)) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    await withPaymentLock(async () => {
      store = ensureStoreFile();
      const body = req.body as {
        rawSms?: string;
        method?: string;
        trxId?: string;
        amountBdt?: number;
        senderPhone?: string;
      };
      const rawSmsText = typeof body.rawSms === 'string' ? body.rawSms.trim() : '';
      let method = normalizeMethodName(body.method || 'Nagad');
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
            paymentMethod: parsedSms.method || method,
            matchedAmountBdt: parsedSms.amountBdt,
            senderPhone: parsedSms.senderPhone,
            receiverPhone: parsedSms.receiverPhone || OFFICIAL_MFS_NUMBER,
            reason: parsedSms.error || 'Could not extract Nagad/Rocket TrxID and BDT amount from pasted SMS.',
            source: 'admin_manual',
            ip: getClientIp(req),
            flagged: Boolean(parsedSms.suspicious),
          });
          writeStoreFile(store);
          res.status(400).json({
            error:
              parsedSms.error ||
              'Could not extract TrxID and BDT amount from SMS. Paste the full Nagad/Rocket SMS receipt.',
          });
          return;
        }
        method = parsedSms.method!;
        normalizedTrx = parsedSms.trxId;
        normalizedSender = parsedSms.senderPhone || '';
        amountBdt = parsedSms.amountBdt;
        receiverPhone = parsedSms.receiverPhone || OFFICIAL_MFS_NUMBER;
      } else {
        const check = validateMfsTrxId(method, body.trxId || '');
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
          paymentMethod: method,
          submittedAmountBdt: amountBdt,
          matchedAmountBdt: existing.amountBdt,
          senderPhone: normalizedSender || undefined,
          reason: `TrxID ${normalizedTrx} already exists in verified payment ledger.`,
          source: 'admin_manual',
          ip: getClientIp(req),
          flagged: true,
        });
        writeStoreFile(store);
        res
          .status(409)
          .json({ error: `TrxID ${normalizedTrx} is already in the payment inbox.` });
        return;
      }

      const entry: VerifiedMfsPayment = {
        id: `pay-${Date.now()}`,
        method,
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

      writeStoreFile(store);
      broadcastAdminEvent('payment_upsert', { entry });
      const touchedNumbers = new Set([
        ...reconciled.approvedOrders,
        ...reconciled.flaggedOrders,
      ]);
      for (const orderNum of touchedNumbers) {
        const updatedOrder = store.orders.find((o) => o.orderNumber === orderNum);
        if (updatedOrder) {
          broadcastAdminEvent('order_upsert', { order: updatedOrder });
        }
      }
      res.status(201).json({
        entry,
        autoApprovedOrder: reconciled.approvedOrders[0] ?? null,
        approvedOrders: reconciled.approvedOrders,
        flaggedOrders: reconciled.flaggedOrders,
        flaggedOrder: reconciled.flaggedOrders[0] ?? null,
      });
    });
  });

  app.delete('/api/payments/ledger/:id', (req: Request, res: Response) => {
    if (!isAdminRequest(req)) {
      res.status(401).json({ error: 'Admin authentication required.' });
      return;
    }
    const id = req.params.id;
    store.verifiedPayments = store.verifiedPayments.filter((p) => p.id !== id);
    writeStoreFile(store);
    res.json({ ok: true });
  });

  // Secure Webhook endpoint for Android SMS Forwarder apps running on 01764088123
  app.post('/api/payments/webhook', async (req: Request, res: Response) => {
    await withPaymentLock(async () => {
      store = ensureStoreFile();
      const rawBody =
        typeof (req as RawBodyRequest).rawBody === 'string'
          ? (req as RawBodyRequest).rawBody!
          : JSON.stringify(req.body || {});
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
        writeStoreFile(store);
        res.status(authCheck.status || 401).json({ error: authCheck.error });
        return;
      }

      const body = req.body as {
        message?: string;
        text?: string;
        body?: string;
        sender?: string;
        from?: string;
        method?: string;
        trxId?: string;
        amountBdt?: number;
        senderPhone?: string;
        receiverPhone?: string;
      };

      const rawText = String(body.message || body.text || body.body || '').trim();
      const senderHint = String(body.sender || body.from || body.method || '');

      let parsed: {
        method: 'Nagad' | 'Rocket' | 'bKash';
        trxId: string;
        amountBdt: number;
        senderPhone?: string;
        receiverPhone?: string;
      } | null = null;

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
          writeStoreFile(store);
          res.status(400).json({ error: strictParsed.error });
          return;
        }
        parsed = {
          method: strictParsed.method!,
          trxId: strictParsed.trxId!,
          amountBdt: strictParsed.amountBdt!,
          senderPhone: strictParsed.senderPhone,
          receiverPhone: strictParsed.receiverPhone || OFFICIAL_MFS_NUMBER,
        };
      } else if (body.trxId && body.amountBdt) {
        const payMethod = normalizeMethodName(body.method || senderHint || 'Nagad');
        const trxCheck = validateMfsTrxId(payMethod, body.trxId);
        const amt = Number(body.amountBdt);
        const rcv = body.receiverPhone ? normalizePhoneNumber(body.receiverPhone) : OFFICIAL_MFS_NUMBER;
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
          writeStoreFile(store);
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
          writeStoreFile(store);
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
        writeStoreFile(store);
        res
          .status(400)
          .json({ error: 'Could not extract TrxID and BDT amount from SMS payload.' });
        return;
      }

      const existing = store.verifiedPayments.find((p) => p.trxId === parsed!.trxId);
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
        writeStoreFile(store);
        res.status(409).json({ ok: false, duplicate: true, error: `Duplicate TrxID ${parsed.trxId}.`, entry: existing });
        return;
      }

      const entry: VerifiedMfsPayment = {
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

      let autoApprovedOrder: string | null = null;
      let flagged = false;
      if (matchingOrder) {
        const senderConflict = Boolean(
          matchingOrder.senderPhone &&
            entry.senderPhone &&
            !phonesMatch(matchingOrder.senderPhone, entry.senderPhone)
        );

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
      writeStoreFile(store);
      broadcastAdminEvent('payment_upsert', { entry });
      if (matchingOrder) {
        const updatedMatchingOrder = store.orders.find((o) => o.id === matchingOrder.id);
        if (updatedMatchingOrder) {
          broadcastAdminEvent('order_upsert', { order: updatedMatchingOrder });
        }
      }
      res.status(201).json({ ok: true, entry, autoApprovedOrder, flagged });
    });
  });

  // Atomic Customer Payment Verification & Order Submission (single transaction inside mutex lock)
  app.post('/api/payments/submit-order', async (req: Request, res: Response) => {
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
      store = ensureStoreFile();
      const body = req.body as {
        method?: string;
        trxId?: string;
        senderPhone?: string;
        packageId?: string;
        packageSnapshot?: {
          packageTitle?: string;
          robuxAmount?: number;
          priceBdt?: number;
          category?: string;
        };
        expectedAmountBdt?: number;
        userEmail?: string;
        userName?: string;
        userPhone?: string;
        robloxUsername?: string;
        robloxUserId?: number | null;
        existingWaitingOrderId?: string;
        orderNumber?: string;
        verifiedAtMs?: number;
        unlockAtMs?: number;
      };

      const adminAuthed = isAdminRequest(req);
      const customerSession = adminAuthed ? null : getCustomerSessionFromRequest(req);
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

      let pkg = (store.packages || []).find((p) => p.id === String(body.packageId));
      if (!pkg && body.packageSnapshot && typeof body.packageSnapshot === 'object') {
        const snap = body.packageSnapshot;
        const snapRobux = Number(snap.robuxAmount);
        const snapPrice = Number(snap.priceBdt);
        const snapTitle = String(snap.packageTitle || '').trim().slice(0, 80);
        if (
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
            ...(typeof snap.category === 'string' && snap.category.trim()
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
      if (!adminAuthed && isRobuxPkg && (liveAvailable <= 0 || pkg.robux > liveAvailable)) {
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
        writeStoreFile(store);
        res.status(check.status).json({
          valid: false,
          verified: false,
          duplicate: Boolean(check.duplicate),
          flagged: Boolean(check.flagged),
          error: check.error,
        });
        return;
      }

      const normalizedTrxId = check.normalizedTrxId!;
      const nowIso = new Date().toISOString();
      const normalizedMethod = normalizeMethodName(body.method || 'Nagad');
      const senderNorm = normalizePhoneNumber(body.senderPhone || '');

      if (check.verified && check.matchedPayment) {
        store.verifiedPayments = store.verifiedPayments.map((p) =>
          p.id === check.matchedPayment!.id ? { ...p, usedByOrderId: orderNumber } : p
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

      let savedOrder: StoreOrder;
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
          confirmedAt: check.verified ? existingWaiting.confirmedAt || nowIso : existingWaiting.confirmedAt,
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

      writeStoreFile(store);
      broadcastAdminEvent('order_upsert', { order: savedOrder });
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
  });

  // Legacy-compatible verification check endpoint (locked & backed by unique TrxID registry + security logs)
  app.post('/api/payments/verify', async (req: Request, res: Response) => {
    await withPaymentLock(async () => {
      store = ensureStoreFile();
      const body = req.body as {
        method?: string;
        trxId?: string;
        senderPhone?: string;
        packageId?: string;
        expectedAmountBdt?: number;
        orderNumber?: string;
        userEmail?: string;
      };
      const result = verifyAndProcessCustomerPayment(store, body, getClientIp(req));
      if (!result.ok) {
        writeStoreFile(store);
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
          p.id === result.matchedPayment!.id ? { ...p, usedByOrderId: body.orderNumber } : p
        );
      }
      writeStoreFile(store);
      res.json({
        valid: true,
        verified: Boolean(result.verified),
        flagged: Boolean(result.flagged),
        flagMessage: result.flagMessage,
        normalizedTrxId: result.normalizedTrxId,
        status: result.orderStatus || 'Pending',
      });
    });
  });

  // Customer Sign In (rate-limited, scrypt-verified, issues signed Bearer token)
  app.post('/api/users/login', (req: Request, res: Response) => {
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

    store = ensureStoreFile();
    const body = req.body as { email?: string; password?: string };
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
    const upgradedUser: StoreUser = {
      ...found,
      ...(!String(found.password || '').startsWith('scrypt$')
        ? { password: hashCustomerPassword(password) }
        : {}),
      authMethod: found.authMethod || 'email',
      lastSignedInAt: nowIso,
      updatedAtMs: Math.max(found.updatedAtMs || 0, Date.now()),
    };
    store.users = store.users.map((u) => (u.id === found.id ? upgradedUser : u));
    writeStoreFile(store);

    resetRateLimit(rateBucket);
    const token = createCustomerToken(upgradedUser);
    res.json({ ok: true, user: sanitizeUserForClient(upgradedUser), token });
  });

  // Gmail Verification OTP Send (for new Sign Up)
  app.post('/api/auth/send-email-otp', async (req: Request, res: Response) => {
    const clientIp = getClientIp(req);
    const rate = checkRateLimit(`email-otp:${clientIp}`, 8, 15 * 60 * 1000);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({
        error: `Too many verification code requests. Please wait ${rate.retryAfterSec} seconds.`,
      });
      return;
    }

    store = ensureStoreFile();
    const body = req.body as { email?: unknown; name?: unknown };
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
    const originUrl = `${req.protocol}://${req.get('host') || 'robuxora.vercel.app'}`;
    const mailResult = await sendGmailOtpVerificationEmail({
      email: cleanEmail,
      name: cleanName,
      code: otpCode,
      originUrl,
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
    res.json({ ok: true, challengeToken, expiresInSec: 600 });
  });

  // Gmail Verification OTP Confirm
  app.post('/api/auth/verify-email-otp', (req: Request, res: Response) => {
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

    const body = req.body as { email?: unknown; otp?: unknown; challengeToken?: unknown };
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
    res.json({ ok: true, emailVerificationToken });
  });

  // Forgot Password: Send OTP code to registered customer email
  app.post('/api/auth/forgot-password/send', async (req: Request, res: Response) => {
    const clientIp = getClientIp(req);
    const rate = checkRateLimit(`forgot-send:${clientIp}`, 8, 15 * 60 * 1000);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({ error: `Too many requests. Please wait ${rate.retryAfterSec} seconds.` });
      return;
    }

    store = ensureStoreFile();
    const body = req.body as { email?: unknown };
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
    const originUrl = `${req.protocol}://${req.get('host') || 'robuxora.vercel.app'}`;
    const mailResult = await sendGmailOtpVerificationEmail({
      email: cleanEmail,
      name: existingUser.name,
      code: otpCode,
      originUrl,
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
    res.json({ ok: true, challengeToken, expiresInSec: 600 });
  });

  // Forgot Password: Verify OTP and set new password
  app.post('/api/auth/forgot-password/reset', (req: Request, res: Response) => {
    const clientIp = getClientIp(req);
    const rate = checkRateLimit(`forgot-reset:${clientIp}`, 10, 15 * 60 * 1000);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({ error: `Too many attempts. Please wait ${rate.retryAfterSec} seconds.` });
      return;
    }

    store = ensureStoreFile();
    const body = req.body as { email?: unknown; otp?: unknown; challengeToken?: unknown; newPassword?: unknown };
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
    const updatedUser: StoreUser = {
      ...targetUser,
      password: hashCustomerPassword(newPassword),
      updatedAtMs: Date.now(),
    };
    store.users = store.users.map((u, i) => (i === userIndex ? updatedUser : u));
    writeStoreFile(store);

    broadcastAdminEvent('user_upsert', { user: sanitizeUserForClient(updatedUser) });
    res.json({ ok: true, message: 'Password reset successfully. You can now sign in with your new password.' });
  });

  // Check Google account during Sign Up (existing user logs straight in with zero welcome email; new user continues to Phone SMS OTP)
  app.post('/api/auth/check-google-signup', async (req: Request, res: Response) => {
    const clientIp = getClientIp(req);
    const rate = checkRateLimit(`google-signup-check:${clientIp}`, 15, 15 * 60 * 1000);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({
        error: `Too many verification requests. Please wait ${rate.retryAfterSec} seconds.`,
      });
      return;
    }

    store = ensureStoreFile();
    const body = req.body as { firebaseIdToken?: unknown };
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
      const updatedUser: StoreUser = {
        ...existing,
        ...(googleAvatar && !existing.avatar ? { avatar: googleAvatar } : {}),
        authMethod: 'google',
        lastSignedInAt: nowIso,
        updatedAtMs: Math.max(existing.updatedAtMs || 0, Date.now()),
      };
      store.users = store.users.map((u) => (u.id === existing.id ? updatedUser : u));
      writeStoreFile(store);
      const safeUser = sanitizeUserForClient(updatedUser);
      broadcastAdminEvent('user_upsert', { user: safeUser });
      const token = createCustomerToken(updatedUser);
      res.json({
        ok: true,
        existingUser: true,
        user: safeUser,
        token,
      });
      return;
    }

    res.json({
      ok: true,
      existingUser: false,
      email: cleanEmail,
      name: googleName,
      avatar: googleAvatar,
    });
  });

  // Customer Google Sign-In
  app.post('/api/users/google', async (req: Request, res: Response) => {
    const clientIp = getClientIp(req);
    const rate = checkRateLimit(`user-google:${clientIp}`, 15, 15 * 60 * 1000);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({
        error: `Too many sign-in requests. Please wait ${rate.retryAfterSec} seconds.`,
      });
      return;
    }

    store = ensureStoreFile();
    const body = req.body as { firebaseIdToken?: unknown; isReturningUser?: unknown };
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
      res.status(503).json({
        error: 'Google verification service is temporarily unreachable. Please try again.',
      });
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
      writeStoreFile(store);
    } else {
      targetUser = {
        ...targetUser,
        ...(googleAvatar && !targetUser.avatar ? { avatar: googleAvatar } : {}),
        authMethod: 'google',
        emailVerified: true,
        lastSignedInAt: nowIso,
        updatedAtMs: Math.max(targetUser.updatedAtMs || 0, Date.now()),
      };
      store.users = store.users.map((u) => (u.id === targetUser!.id ? targetUser! : u));
      writeStoreFile(store);
    }

    if (shouldSendWelcome) {
      const originUrl = `${req.protocol}://${req.get('host') || 'robuxora.vercel.app'}`;
      const mailRes = await sendAccountCreatedWelcomeEmail({
        email: cleanEmail,
        name: targetUser.name,
        signupMethod: 'google',
        originUrl,
      }).catch(() => ({ sent: false }));
      if (mailRes?.sent) {
        welcomeSentNow = true;
        targetUser = { ...targetUser, welcomeEmailSent: true };
        markWelcomeEmailSent(store, cleanEmail);
        store.users = store.users.map((u) => (u.id === targetUser!.id ? targetUser! : u));
        writeStoreFile(store);
      }
    }

    resetRateLimit(`user-google:${clientIp}`);
    const safeTargetUser = sanitizeUserForClient(targetUser);
    broadcastAdminEvent('user_upsert', { user: safeTargetUser });
    const token = createCustomerToken(targetUser);
    res.json({
      ok: true,
      user: safeTargetUser,
      token,
      welcomeEmailSent: welcomeSentNow,
    });
  });

  // Customer Sign Up (requires verified 6-digit Gmail OTP + auto-detected valid phone number; sends Big Congratulations email to new accounts only)
  app.post('/api/users', async (req: Request, res: Response) => {
    const clientIp = getClientIp(req);
    const rate = checkRateLimit(`user-signup:${clientIp}`, 10, 15 * 60 * 1000);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({
        error: `Too many account requests. Please wait ${rate.retryAfterSec} seconds.`,
      });
      return;
    }

    store = ensureStoreFile();
    const body = req.body as Partial<StoreUser> & {
      emailVerificationToken?: unknown;
    };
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

    // Verify 6-digit Gmail OTP Proof
    const emailProofToken =
      typeof body.emailVerificationToken === 'string' ? body.emailVerificationToken.trim() : '';
    if (!emailProofToken || !verifyEmailProofToken(emailProofToken, cleanEmail)) {
      res.status(400).json({ error: 'Please verify your Gmail using the 6-digit verification code before creating your account.' });
      return;
    }

    const signupMethod: 'email' = 'email';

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
    let created: StoreUser = {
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
    writeStoreFile(store);

    let welcomeSentNow = false;
    if (shouldSendWelcome) {
      const originUrl = `${req.protocol}://${req.get('host') || 'robuxora.vercel.app'}`;
      const mailRes = await sendAccountCreatedWelcomeEmail({
        email: cleanEmail,
        name: created.name,
        signupMethod,
        originUrl,
      }).catch(() => ({ sent: false }));
      if (mailRes?.sent) {
        welcomeSentNow = true;
        created = { ...created, welcomeEmailSent: true };
        markWelcomeEmailSent(store, cleanEmail);
        store.users = store.users.map((u) => (u.id === created.id ? created : u));
        writeStoreFile(store);
      }
    }

    const token = createCustomerToken(created);
    const safeCreated = sanitizeUserForClient(created);
    broadcastAdminEvent('user_upsert', { user: safeCreated });
    res.status(201).json({
      ...safeCreated,
      token,
      welcomeEmailSent: welcomeSentNow,
    });
  });

  app.patch('/api/users/:id', (req: Request, res: Response) => {
    const id = req.params.id;
    const body = req.body as Partial<StoreUser>;
    store = ensureStoreFile();

    const adminAuthed = isAdminRequest(req);
    const customerSession = adminAuthed ? null : getCustomerSessionFromRequest(req);
    if (!adminAuthed && !customerSession) {
      res.status(401).json({ error: 'Sign in required to update your profile.' });
      return;
    }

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

    const updated: StoreUser = {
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
        incomingTimersMap !== undefined ? incomingTimersMap : found.verifiedRobloxTimers,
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
    writeStoreFile(store);
    const safeUpdated = sanitizeUserForClient(updated);
    broadcastAdminEvent('user_upsert', { user: safeUpdated });
    const rotatedToken =
      !adminAuthed && nextEmail !== prevEmailLower
        ? createCustomerToken(updated)
        : undefined;
    res.json({
      ...safeUpdated,
      ...(rotatedToken ? { token: rotatedToken } : {}),
    });
  });

  // Server-side Roblox membership verification (strict input & URL safety + rate limit)
  app.post('/api/roblox/verify', async (req: Request, res: Response) => {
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

    const body = req.body as {
      username?: string;
      groupId?: number;
      knownUserId?: number | null;
    };
    const cleanUsername = String(body.username || '').trim();
    const targetGroupId = Number(body.groupId);

    if (
      !/^[a-zA-Z0-9_]{3,20}$/.test(cleanUsername) ||
      !Number.isInteger(targetGroupId) ||
      targetGroupId <= 0
    ) {
      res.status(400).json({ status: 'user_not_found', message: 'Please enter a valid Roblox username (3-20 letters, numbers, or underscores).' });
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
        const userJson = (await userRes.json()) as {
          data?: Array<{ id?: number; name?: string }>;
        };
        const found = userJson?.data?.[0];
        if (!found || typeof found.id !== 'number' || !Number.isInteger(found.id) || found.id <= 0) {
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

      const groupsJson = (await groupsRes.json()) as {
        data?: Array<{ group?: { id?: number } }>;
      };
      if (!groupsJson || !Array.isArray(groupsJson.data)) {
        res.json({
          status: 'network_error',
          message: 'Unexpected response from Roblox group API.',
        });
        return;
      }
      const list = groupsJson.data;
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
  });

  // Catch unmatched /api/* routes with clean JSON 404
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  // Always serve prebuilt static assets when dist/index.html is present; safely fall back during rebuilds
  const distDir = path.join(__dirname, 'dist');
  const distIndex = path.join(distDir, 'index.html');
  if (fs.existsSync(distIndex)) {
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      if (!fs.existsSync(distIndex)) {
        res
          .status(503)
          .set('Retry-After', '1')
          .send(
            '<!doctype html><html><head><meta http-equiv="refresh" content="1"></head><body style="background:#090B0E;color:#fff;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh">Updating app...</body></html>'
          );
        return;
      }
      res.sendFile(distIndex, (err) => {
        if (err && !res.headersSent) {
          res.status(503).set('Retry-After', '1').end();
        }
      });
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`RobuxOra server running on http://0.0.0.0:${port}`);
  });
}

void startServer();
