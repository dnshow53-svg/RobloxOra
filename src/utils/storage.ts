import {
  DEFAULT_ROBUX_PACKAGES,
  GroupSettings,
  OrderRecord,
  ROBLOX_GROUP_URL,
  RegisteredUser,
  RobuxPackage,
  SessionState,
  TARGET_GROUP_ID,
  VerificationTimerState,
  isLegacyRemovedPackage,
  normalizeOrderStatus,
} from '../data/packages';

const KEYS = {
  PACKAGES: 'bloxmint_packages_v1',
  CATALOG_V3_MIGRATED: 'robuxora_catalog_v3_migrated',
  USERS: 'bloxmint_users_v1',
  SESSION: 'bloxmint_session_v1',
  CUSTOMER_TOKEN: 'robuxora_user_token_v1',
  ADMIN_TOKEN: 'robuxora_admin_token_v1',
  ORDERS: 'bloxmint_orders_v1',
  GROUP_SETTINGS: 'bloxmint_group_settings_v1',
  TIMER_PREFIX: 'bloxmint_timer_v2_',
};

function safeRead<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeWrite<T>(key: string, value: T): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors gracefully
  }
}

export function loadPackages(): RobuxPackage[] {
  const stored = safeRead<Array<RobuxPackage & { priceUsd?: number }> | null>(
    KEYS.PACKAGES,
    null
  );
  if (!stored || !Array.isArray(stored) || stored.length === 0) {
    safeWrite(KEYS.PACKAGES, DEFAULT_ROBUX_PACKAGES);
    try {
      window.localStorage.setItem(KEYS.CATALOG_V3_MIGRATED, 'true');
    } catch {
      // ignore storage quota errors
    }
    return DEFAULT_ROBUX_PACKAGES;
  }

  let mapped: RobuxPackage[] = stored.map((pkg) => ({
    id: pkg.id,
    robux: pkg.robux,
    title: pkg.title,
    tierLabel: pkg.tierLabel,
    priceBdt: Number(pkg.priceBdt) || Math.round(Number(pkg.priceUsd || 5) * 118),
    deliveryNote: pkg.deliveryNote,
    image:
      typeof pkg.image === 'string' && pkg.image.trim()
        ? pkg.image.trim()
        : '/src/assets/images/pkg_starter_vault_1795779453204.jpg',
    ...(typeof pkg.category === 'string' && pkg.category.trim()
      ? { category: pkg.category.trim() }
      : {}),
    ...(typeof pkg.originalPriceBdt === 'number' && pkg.originalPriceBdt > 0
      ? { originalPriceBdt: Number(pkg.originalPriceBdt) }
      : {}),
    ...(typeof pkg.updatedAtMs === 'number' && Number.isFinite(pkg.updatedAtMs) && pkg.updatedAtMs > 0
      ? { updatedAtMs: pkg.updatedAtMs }
      : {}),
  }));

  let migratedFlag = false;
  try {
    migratedFlag = window.localStorage.getItem(KEYS.CATALOG_V3_MIGRATED) === 'true';
  } catch {
    migratedFlag = false;
  }

  if (!migratedFlag) {
    const deletedArr = safeRead<string[]>('robuxora_deleted_pkg_ids_v1', []);
    const deletedSet = new Set(Array.isArray(deletedArr) ? deletedArr : []);
    const filtered = mapped.filter((pkg) => !isLegacyRemovedPackage(pkg));
    const existingIds = new Set(filtered.map((p) => p.id));
    for (const def of DEFAULT_ROBUX_PACKAGES) {
      if (!existingIds.has(def.id) && !deletedSet.has(def.id)) {
        filtered.push(def);
        existingIds.add(def.id);
      }
    }
    mapped = filtered.sort((a, b) => a.robux - b.robux);
    safeWrite(KEYS.PACKAGES, mapped);
    try {
      window.localStorage.setItem(KEYS.CATALOG_V3_MIGRATED, 'true');
    } catch {
      // ignore storage quota errors
    }
  }

  return mapped;
}

export function savePackages(packages: RobuxPackage[]): void {
  safeWrite(KEYS.PACKAGES, packages);
}

export function loadUsers(): RegisteredUser[] {
  return safeRead<RegisteredUser[]>(KEYS.USERS, []).map((u) => {
    const rest = { ...u };
    delete rest.password;
    return rest;
  });
}

export function saveUsers(users: RegisteredUser[]): void {
  const sanitized = users.map((u) => {
    const rest = { ...u };
    delete rest.password;
    return rest;
  });
  safeWrite(KEYS.USERS, sanitized);
}

export function loadSession(): SessionState {
  const stored = safeRead<SessionState>(KEYS.SESSION, null);
  if (!stored || stored.email === 'guest@robuxora.com') {
    return null;
  }
  return stored;
}

export function saveSession(session: SessionState): void {
  if (session === null) {
    window.localStorage.removeItem(KEYS.SESSION);
  } else {
    safeWrite(KEYS.SESSION, session);
  }
}

export function loadCustomerToken(): string | null {
  try {
    const raw = window.localStorage.getItem(KEYS.CUSTOMER_TOKEN);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

export function saveCustomerToken(token: string | null): void {
  try {
    if (!token) {
      window.localStorage.removeItem(KEYS.CUSTOMER_TOKEN);
    } else {
      window.localStorage.setItem(KEYS.CUSTOMER_TOKEN, token);
    }
  } catch {
    // ignore storage failures
  }
}

export function loadAdminToken(): string | null {
  try {
    const raw = window.sessionStorage.getItem(KEYS.ADMIN_TOKEN);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

export function saveAdminToken(token: string | null): void {
  try {
    if (!token) {
      window.sessionStorage.removeItem(KEYS.ADMIN_TOKEN);
    } else {
      window.sessionStorage.setItem(KEYS.ADMIN_TOKEN, token);
    }
  } catch {
    // ignore storage failures
  }
}

export function loadOrders(): OrderRecord[] {
  const stored = safeRead<Array<OrderRecord & { priceUsd?: number }>>(KEYS.ORDERS, []);
  return stored.map((ord) => ({
    id: ord.id,
    orderNumber: ord.orderNumber,
    userEmail: ord.userEmail,
    userName: ord.userName,
    userPhone: ord.userPhone || '',
    robloxUsername: ord.robloxUsername,
    robloxUserId: typeof ord.robloxUserId === 'number' ? ord.robloxUserId : null,
    packageId: ord.packageId,
    packageTitle: ord.packageTitle,
    robuxAmount: ord.robuxAmount,
    priceBdt: Number(ord.priceBdt) || Math.round(Number(ord.priceUsd || 0) * 118),
    paymentMethod: ord.paymentMethod,
    transactionId: ord.transactionId,
    ...(typeof ord.senderPhone === 'string' && ord.senderPhone
      ? { senderPhone: ord.senderPhone }
      : {}),
    paymentVerified: Boolean(ord.paymentVerified),
    ...(typeof ord.paymentFlag === 'string' && ord.paymentFlag
      ? { paymentFlag: ord.paymentFlag }
      : {}),
    ...(typeof ord.paymentFlagReason === 'string' && ord.paymentFlagReason
      ? { paymentFlagReason: ord.paymentFlagReason }
      : {}),
    status: normalizeOrderStatus(ord.status),
    verifiedAtMs: typeof ord.verifiedAtMs === 'number' ? ord.verifiedAtMs : undefined,
    unlockAtMs: typeof ord.unlockAtMs === 'number' ? ord.unlockAtMs : undefined,
    createdAt: ord.createdAt,
    confirmedAt: typeof ord.confirmedAt === 'string' ? ord.confirmedAt : undefined,
  }));
}

export function saveOrders(orders: OrderRecord[]): void {
  safeWrite(KEYS.ORDERS, orders);
}

export function loadGroupSettings(): GroupSettings {
  const settings = safeRead<GroupSettings>(KEYS.GROUP_SETTINGS, {
    groupId: TARGET_GROUP_ID,
    groupUrl: ROBLOX_GROUP_URL,
    availableRobux: 25400,
    updatedAtMs: 0,
  });
  return {
    ...settings,
    availableRobux: typeof settings.availableRobux === 'number' ? settings.availableRobux : 25400,
    updatedAtMs: typeof settings.updatedAtMs === 'number' ? settings.updatedAtMs : 0,
  };
}

export function saveGroupSettings(settings: GroupSettings): void {
  safeWrite(KEYS.GROUP_SETTINGS, settings);
}

export function getTimerStorageKey(session: SessionState): string {
  const scope = session?.email ? session.email.toLowerCase() : 'guest';
  return `${KEYS.TIMER_PREFIX}${scope}`;
}

export const EMPTY_TIMER_STATE: VerificationTimerState = {
  hasClickedGroupLink: false,
  isGroupVerified: false,
  unlockAtMs: 0,
  verifiedAtMs: 0,
  robloxUsername: '',
  robloxUserId: null,
};

export function loadTimerState(session: SessionState): VerificationTimerState {
  if (!session) return EMPTY_TIMER_STATE;
  return safeRead<VerificationTimerState>(
    getTimerStorageKey(session),
    EMPTY_TIMER_STATE
  );
}

export function saveTimerState(
  session: SessionState,
  state: VerificationTimerState
): void {
  safeWrite(getTimerStorageKey(session), state);
}

const PUSHED_ORDER_IDS_KEY = 'robuxora_pushed_order_ids_v1';

export function loadPushedOrderIds(): Set<string> {
  const arr = safeRead<string[]>(PUSHED_ORDER_IDS_KEY, []);
  return new Set(Array.isArray(arr) ? arr : []);
}

export function markOrderIdPushed(orderId: string): void {
  const set = loadPushedOrderIds();
  set.add(orderId);
  safeWrite(PUSHED_ORDER_IDS_KEY, Array.from(set));
}

export function scanLocalVerifiedTimers(): Array<{
  email: string;
  state: VerificationTimerState;
}> {
  const found: Array<{ email: string; state: VerificationTimerState }> = [];
  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (!key || !key.startsWith(KEYS.TIMER_PREFIX)) continue;
      const scope = key.slice(KEYS.TIMER_PREFIX.length);
      if (!scope || scope === 'guest') continue;
      const raw = window.localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as VerificationTimerState;
      if (parsed && parsed.isGroupVerified && parsed.verifiedAtMs > 0) {
        found.push({ email: scope, state: parsed });
      }
    }
  } catch {
    // ignore storage read errors
  }
  return found;
}

const PUSHED_PACKAGE_IDS_KEY = 'robuxora_pushed_pkg_ids_v1';
const DELETED_PACKAGE_IDS_KEY = 'robuxora_deleted_pkg_ids_v1';

export function loadPushedPackageIds(): Set<string> {
  const arr = safeRead<string[]>(PUSHED_PACKAGE_IDS_KEY, []);
  return new Set(Array.isArray(arr) ? arr : []);
}

export function markPackageIdPushed(pkgId: string): void {
  const set = loadPushedPackageIds();
  set.add(pkgId);
  safeWrite(PUSHED_PACKAGE_IDS_KEY, Array.from(set));
}

export function loadDeletedPackageIds(): Set<string> {
  const arr = safeRead<string[]>(DELETED_PACKAGE_IDS_KEY, []);
  return new Set(Array.isArray(arr) ? arr : []);
}

export function markPackageIdDeleted(pkgId: string): void {
  const set = loadDeletedPackageIds();
  set.add(pkgId);
  safeWrite(DELETED_PACKAGE_IDS_KEY, Array.from(set));
}

export function markPackageIdsDeleted(pkgIds: string[]): void {
  if (!pkgIds.length) return;
  const set = loadDeletedPackageIds();
  let changed = false;
  for (const id of pkgIds) {
    if (!set.has(id)) {
      set.add(id);
      changed = true;
    }
  }
  if (changed) {
    safeWrite(DELETED_PACKAGE_IDS_KEY, Array.from(set));
  }
}

export function clearPackageIdDeleted(pkgId: string): void {
  const set = loadDeletedPackageIds();
  if (set.delete(pkgId)) {
    safeWrite(DELETED_PACKAGE_IDS_KEY, Array.from(set));
  }
}

const DIRTY_PACKAGE_IDS_KEY = 'robuxora_dirty_pkg_ids_v1';
const DIRTY_GROUP_SETTINGS_KEY = 'robuxora_dirty_group_v1';

export function loadDirtyPackageIds(): Set<string> {
  const arr = safeRead<string[]>(DIRTY_PACKAGE_IDS_KEY, []);
  return new Set(Array.isArray(arr) ? arr : []);
}

export function markPackageIdDirty(pkgId: string): void {
  const set = loadDirtyPackageIds();
  set.add(pkgId);
  safeWrite(DIRTY_PACKAGE_IDS_KEY, Array.from(set));
}

export function clearPackageIdDirty(pkgId: string): void {
  const set = loadDirtyPackageIds();
  if (set.delete(pkgId)) {
    safeWrite(DIRTY_PACKAGE_IDS_KEY, Array.from(set));
  }
}

export function isGroupSettingsDirty(): boolean {
  return safeRead<boolean>(DIRTY_GROUP_SETTINGS_KEY, false) === true;
}

export function setGroupSettingsDirty(dirty: boolean): void {
  if (dirty) {
    safeWrite(DIRTY_GROUP_SETTINGS_KEY, true);
  } else {
    try {
      window.localStorage.removeItem(DIRTY_GROUP_SETTINGS_KEY);
    } catch {
      // ignore
    }
  }
}

const DELETED_ORDER_IDS_KEY = 'robuxora_deleted_order_ids_v1';

export function loadDeletedOrderIds(): Set<string> {
  const arr = safeRead<string[]>(DELETED_ORDER_IDS_KEY, []);
  return new Set(Array.isArray(arr) ? arr : []);
}

export function markOrderIdDeleted(orderId: string): void {
  const set = loadDeletedOrderIds();
  set.add(orderId);
  safeWrite(DELETED_ORDER_IDS_KEY, Array.from(set));
}

export function markOrderIdsDeleted(orderIds: string[]): void {
  if (!orderIds.length) return;
  const set = loadDeletedOrderIds();
  let changed = false;
  for (const id of orderIds) {
    if (!set.has(id)) {
      set.add(id);
      changed = true;
    }
  }
  if (changed) {
    safeWrite(DELETED_ORDER_IDS_KEY, Array.from(set));
  }
}

const PENDING_CLOUD_ORDERS_KEY = 'robuxora_pending_cloud_orders_v1';

export function loadPendingCloudOrders(): OrderRecord[] {
  const arr = safeRead<OrderRecord[]>(PENDING_CLOUD_ORDERS_KEY, []);
  if (!Array.isArray(arr)) return [];
  return arr.filter((o) => o && typeof o.id === 'string' && typeof o.userEmail === 'string');
}

export function enqueuePendingCloudOrder(order: OrderRecord): void {
  if (!order?.id) return;
  const current = loadPendingCloudOrders().filter((o) => o.id !== order.id);
  safeWrite(PENDING_CLOUD_ORDERS_KEY, [order, ...current].slice(0, 50));
}

export function dequeuePendingCloudOrder(orderId: string): void {
  if (!orderId) return;
  const current = loadPendingCloudOrders();
  const filtered = current.filter((o) => o.id !== orderId);
  if (filtered.length !== current.length) {
    safeWrite(PENDING_CLOUD_ORDERS_KEY, filtered);
  }
}

