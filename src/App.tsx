import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Clock,
  Headphones,
  LogIn,
  Moon,
  Search,
  Shield,
  ShieldCheck,
  ShoppingBag,
  SlidersHorizontal,
  Sun,
  User,
  X,
} from 'lucide-react';
import type { User as FirebaseUser } from 'firebase/auth';
import {
  AdminMutationResult,
  CLICK_REQUIRED_ERROR,
  DEFAULT_ROBUX_PACKAGES,
  FIFTEEN_DAYS_SECONDS,
  GroupSettings,
  MARKETPLACE_CATEGORIES,
  NOT_JOINED_ERROR,
  OrderRecord,
  OrderStatus,
  PAYMENT_OPTIONS,
  PaymentSecurityLog,
  RegisteredUser,
  RobuxPackage,
  SessionState,
  UNJOINED_WARNING,
  VerificationTimerState,
  VerifiedPaymentRecord,
  calculateUserTotalSpend,
  getUserLoyaltyTier,
  isLegacyRemovedPackage,
  isRobuxCategory,
  normalizeOrderStatus,
  sanitizeImageUrl,
} from './data/packages';
import {
  EMPTY_TIMER_STATE,
  clearPackageIdDeleted,
  clearPackageIdDirty,
  dequeuePendingCloudOrder,
  enqueuePendingCloudOrder,
  isGroupSettingsDirty,
  loadAdminToken,
  loadCustomerToken,
  loadDeletedPackageIds,
  loadDeletedOrderIds,
  loadDirtyPackageIds,
  loadGroupSettings,
  loadOrders,
  loadPackages,
  loadPendingCloudOrders,
  loadPushedOrderIds,
  loadPushedPackageIds,
  loadSession,
  loadTimerState,
  loadUsers,
  markOrderIdDeleted,
  markOrderIdsDeleted,
  markOrderIdPushed,
  markPackageIdDeleted,
  markPackageIdDirty,
  markPackageIdPushed,
  markPackageIdsDeleted,
  saveAdminToken,
  saveCustomerToken,
  saveGroupSettings,
  saveOrders,
  savePackages,
  saveSession,
  saveTimerState,
  saveUsers,
  scanLocalVerifiedTimers,
  setGroupSettingsDirty,
} from './utils/storage';
import {
  PublicFeedItem,
  completeGoogleRedirectResult,
  fetchStoreOrdersFromServer,
  fetchStorePackagesFromServer,
  fetchStoreSettingsFromServer,
  fetchStoreUsersFromServer,
  fetchVerifiedPaymentsFromServer,
  isFirebaseAdminConnected,
  removePublicFeedItem,
  removeStoreOrder,
  removeStorePackage,
  removeVerifiedPaymentFromFirestore,
  reserveUniqueTrxIdInFirestore,
  saveStoreGroupSettings,
  signInAdminWithGoogle,
  subscribeCustomerStoreOrders,
  subscribeFirebaseAuth,
  subscribePaymentSecurityLogs,
  subscribePublicFeed,
  subscribeStoreOrders,
  subscribeStorePackages,
  subscribeStoreSettings,
  subscribeStoreUsers,
  subscribeVerifiedPayments,
  upsertPaymentSecurityLog,
  upsertPublicFeedItem,
  upsertStoreOrder,
  upsertStorePackage,
  upsertStoreUser,
  upsertVerifiedPayment,
} from './firebase';
import { verifyRobloxMembership } from './utils/robloxApi';
import { BrandShardLogo, ResilientImage, RobuxMark } from './components/RobuxIcon';
import { VerificationAndPaymentSection } from './components/VerificationAndPaymentSection';
import type { AuthModalMode } from './components/AuthModal';
import { CustomerOrdersSection } from './components/CustomerOrdersSection';

const VerificationModal = lazy(() =>
  import('./components/VerificationModal').then((m) => ({ default: m.VerificationModal }))
);
const AuthModal = lazy(() =>
  import('./components/AuthModal').then((m) => ({ default: m.AuthModal }))
);
const ProfileModal = lazy(() =>
  import('./components/ProfileModal').then((m) => ({ default: m.ProfileModal }))
);
const AdminDashboard = lazy(() =>
  import('./components/AdminDashboard').then((m) => ({ default: m.AdminDashboard }))
);
import { RestockCountdownCard } from './components/RestockCountdownCard';
import { RobuxBoard } from './components/RobuxBoard';

export const DEFAULT_PRODUCT_IMAGE = '/src/assets/images/pkg_starter_vault_1795779453204.jpg';

function sanitizeImage(url?: string): string {
  return sanitizeImageUrl(url, DEFAULT_PRODUCT_IMAGE);
}

const VAULT_ARTWORKS = [DEFAULT_PRODUCT_IMAGE];

function formatRelativeAgo(isoString: string): string {
  const parsedMs = new Date(isoString).getTime();
  if (Number.isNaN(parsedMs)) return 'just now';
  const diffSec = Math.max(0, Math.floor((Date.now() - parsedMs) / 1000));
  if (diffSec < 90) return 'just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} min`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} hr`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

const ORDER_STATUS_RANK: Record<OrderStatus, number> = {
  Waiting: 1,
  Pending: 2,
  Approved: 3,
  Cancelled: 3,
  Completed: 4,
};

const LIVE_SYNC_CHANNEL_NAME = 'robuxora_live_sync_v1';

type LiveSyncMessage =
  | { type: 'order_upsert'; order: OrderRecord }
  | { type: 'order_deleted'; id: string }
  | { type: 'user_upsert'; user: RegisteredUser };

function broadcastLiveSyncMessage(message: LiveSyncMessage): void {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return;
  try {
    const channel = new BroadcastChannel(LIVE_SYNC_CHANNEL_NAME);
    channel.postMessage(message);
    channel.close();
  } catch {
    // Ignore BroadcastChannel unavailability in restricted WebViews
  }
}

function pickFresherOrder(existingOrder: OrderRecord, candidateOrder: OrderRecord): OrderRecord {
  const existingRank = ORDER_STATUS_RANK[existingOrder.status] ?? 0;
  const candidateRank = ORDER_STATUS_RANK[candidateOrder.status] ?? 0;
  if (candidateRank !== existingRank) {
    return candidateRank > existingRank ? candidateOrder : existingOrder;
  }
  if (Boolean(candidateOrder.transactionId) !== Boolean(existingOrder.transactionId)) {
    return candidateOrder.transactionId ? candidateOrder : existingOrder;
  }
  if (Boolean(candidateOrder.paymentVerified) !== Boolean(existingOrder.paymentVerified)) {
    return candidateOrder.paymentVerified ? candidateOrder : existingOrder;
  }
  const existingTs = new Date(existingOrder.confirmedAt || existingOrder.createdAt).getTime() || 0;
  const candidateTs = new Date(candidateOrder.confirmedAt || candidateOrder.createdAt).getTime() || 0;
  return candidateTs > existingTs ? candidateOrder : existingOrder;
}

function deduplicateSupersededWaitingOrders(
  ordersList: OrderRecord[],
  cleanupCloud: boolean
): OrderRecord[] {
  const paidOrders = ordersList.filter(
    (o) =>
      o.status === 'Pending' ||
      o.status === 'Approved' ||
      o.status === 'Completed'
  );
  if (paidOrders.length === 0) return ordersList;

  const supersededIds = new Set<string>();
  for (const w of ordersList) {
    if (w.status !== 'Waiting') continue;
    const wEmail = w.userEmail.trim().toLowerCase();
    const isSuperseded = paidOrders.some((p) => {
      if (p.id === w.id) return false;
      if (p.id.startsWith(`${w.id}-paid-`) || p.id.startsWith(`${w.id}-p-`)) {
        return true;
      }
      const pEmail = p.userEmail.trim().toLowerCase();
      if (pEmail !== wEmail) return false;
      if (
        typeof w.verifiedAtMs === 'number' &&
        w.verifiedAtMs > 0 &&
        typeof p.verifiedAtMs === 'number' &&
        p.verifiedAtMs === w.verifiedAtMs
      ) {
        return true;
      }
      if (w.orderNumber && p.orderNumber && w.orderNumber === p.orderNumber) {
        return true;
      }
      return false;
    });
    if (isSuperseded) {
      supersededIds.add(w.id);
    }
  }

  if (supersededIds.size === 0) return ordersList;

  if (cleanupCloud) {
    for (const oldWaitId of supersededIds) {
      markOrderIdDeleted(oldWaitId);
      void removeStoreOrder(oldWaitId).catch(() => {});
    }
  }

  return ordersList.filter((o) => !supersededIds.has(o.id));
}

function mergeRegisteredUserRecords(
  a: RegisteredUser,
  b: RegisteredUser
): RegisteredUser {
  const tsA = Math.max(
    a.updatedAtMs || 0,
    new Date(a.lastSignedInAt || a.createdAt || 0).getTime() || 0
  );
  const tsB = Math.max(
    b.updatedAtMs || 0,
    new Date(b.lastSignedInAt || b.createdAt || 0).getTime() || 0
  );
  const primary = tsB >= tsA ? b : a;
  const secondary = primary === b ? a : b;
  const mergedTimersMap =
    a.verifiedRobloxTimers || b.verifiedRobloxTimers
      ? {
          ...(secondary.verifiedRobloxTimers || {}),
          ...(primary.verifiedRobloxTimers || {}),
        }
      : undefined;
  const createdTimeA = new Date(a.createdAt || 0).getTime() || Date.now();
  const createdTimeB = new Date(b.createdAt || 0).getTime() || Date.now();
  const earliestCreatedAt =
    createdTimeA <= createdTimeB ? a.createdAt || b.createdAt : b.createdAt || a.createdAt;
  const lastA = new Date(a.lastSignedInAt || a.createdAt || 0).getTime() || 0;
  const lastB = new Date(b.lastSignedInAt || b.createdAt || 0).getTime() || 0;
  const latestSignedInAt =
    lastB >= lastA
      ? b.lastSignedInAt || b.createdAt || a.lastSignedInAt || a.createdAt
      : a.lastSignedInAt || a.createdAt || b.lastSignedInAt || b.createdAt;

  return {
    ...secondary,
    ...primary,
    id: primary.id || secondary.id,
    name: primary.name || secondary.name,
    email: (primary.email || secondary.email).trim().toLowerCase(),
    phone: primary.phone || secondary.phone || '',
    password: '',
    avatar: primary.avatar || secondary.avatar || '',
    authMethod: primary.authMethod || secondary.authMethod || (primary.phone || secondary.phone ? 'email' : 'google'),
    verificationTimer: primary.verificationTimer || secondary.verificationTimer,
    ...(mergedTimersMap ? { verifiedRobloxTimers: mergedTimersMap } : {}),
    updatedAtMs: Math.max(tsA, tsB),
    createdAt: earliestCreatedAt || new Date().toISOString(),
    lastSignedInAt: latestSignedInAt || earliestCreatedAt || new Date().toISOString(),
  };
}

function normalizeClientBdPhone(rawPhone?: string, allowRocketAccount = false): string {
  if (typeof rawPhone !== 'string') return '';
  let digits = rawPhone.replace(/\D/g, '');
  if (digits.startsWith('880') && digits.length >= 13) {
    digits = `0${digits.slice(3)}`;
  } else if (digits.startsWith('88') && digits.length >= 12) {
    digits = digits.slice(2);
  } else if (digits.startsWith('1') && digits.length === 10) {
    digits = `0${digits}`;
  } else if (allowRocketAccount && digits.startsWith('01') && digits.length === 12) {
    digits = digits.slice(0, 11);
  }
  if (/^01[3-9]\d{8}$/.test(digits)) {
    return digits;
  }
  return '';
}

function clientPhonesMatch(a?: string, b?: string): boolean {
  const normA = normalizeClientBdPhone(a, true);
  const normB = normalizeClientBdPhone(b, true);
  return Boolean(normA && normB && normA === normB);
}

function clientAmountsMatchExact(a?: number, b?: number): boolean {
  const numA = Number(a);
  const numB = Number(b);
  if (!Number.isFinite(numA) || !Number.isFinite(numB) || numA <= 0 || numB <= 0) {
    return false;
  }
  return Math.round(numA * 100) === Math.round(numB * 100);
}

function detectClientWallet(raw?: string): 'Nagad' | 'Rocket' | 'bKash' {
  const lower = String(raw || '').toLowerCase();
  if (lower.includes('rocket')) return 'Rocket';
  if (lower.includes('bkash')) return 'bKash';
  return 'Nagad';
}

function mergeVerifiedPaymentLists(
  primary: VerifiedPaymentRecord[],
  secondary: VerifiedPaymentRecord[],
  deletedIds?: Set<string>
): VerifiedPaymentRecord[] {
  const byKey = new Map<string, VerifiedPaymentRecord>();
  const addEntry = (entry: VerifiedPaymentRecord) => {
    if (!entry || !entry.id) return;
    if (deletedIds?.has(entry.id)) return;
    const cleanTrx = String(entry.trxId || '').trim().toUpperCase();
    const key = cleanTrx || entry.id;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, {
        ...entry,
        trxId: cleanTrx || entry.trxId,
      });
      return;
    }
    byKey.set(key, {
      ...existing,
      ...entry,
      trxId: cleanTrx || existing.trxId,
      senderPhone: entry.senderPhone || existing.senderPhone,
      usedByOrderId: entry.usedByOrderId || existing.usedByOrderId,
    });
  };
  for (const item of secondary) addEntry(item);
  for (const item of primary) addEntry(item);
  return Array.from(byKey.values()).sort(
    (a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime()
  );
}

const FAQ_ITEMS = [
  {
    q: 'How does automatic Roblox group verification work?',
    a: 'After clicking Join Community and entering your Roblox username, RobuxOra checks your real-time Roblox profile and group roles against our official community ID before starting your 15-day hold.',
  },
  {
    q: 'What happens if I leave the Roblox community early?',
    a: 'Whenever you reload the page, open checkout, or submit payment, RobuxOra re-checks your membership automatically. Leaving the group immediately resets your 15-day timer and locks payment.',
  },
  {
    q: 'Do my account, profile edits, packages, orders, and timer stay saved?',
    a: 'Yes. Customer accounts, profile edits, Admin package & group settings, order statuses, and your active 15-day timer sync automatically across devices via cloud storage.',
  },
];

const THEME_STORAGE_KEY = 'robuxora_theme_v1';

export default function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      return localStorage.getItem(THEME_STORAGE_KEY) === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });

  useEffect(() => {
    document.documentElement.classList.toggle('theme-light', theme === 'light');
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // ignore storage failure
    }
  }, [theme]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  };

  const [packages, setPackages] = useState<RobuxPackage[]>(() => loadPackages());
  const [users, setUsers] = useState<RegisteredUser[]>(() => loadUsers());
  const [session, setSession] = useState<SessionState>(() => loadSession());
  const [orders, setOrders] = useState<OrderRecord[]>(() => {
    const deleted = loadDeletedOrderIds();
    return loadOrders().filter((o) => !deleted.has(o.id));
  });
  const [groupSettings, setGroupSettings] = useState<GroupSettings>(() =>
    loadGroupSettings()
  );

  const [selectedPackageId, setSelectedPackageId] = useState<string>(() => {
    const initial = loadPackages();
    return (
      initial.find((p) => p.id === 'pkg-800')?.id ||
      initial.find((p) => isRobuxCategory(p.category))?.id ||
      initial[0]?.id ||
      ''
    );
  });
  const [timerState, setTimerState] = useState<VerificationTimerState>(() => {
    const s = loadSession();
    if (!s) return EMPTY_TIMER_STATE;
    const loaded = loadTimerState(s);
    if (
      loaded.isGroupVerified &&
      loaded.verifiedAtMs > 0 &&
      loaded.unlockAtMs === loaded.verifiedAtMs + 14 * 24 * 60 * 60 * 1000
    ) {
      const migrated = {
        ...loaded,
        unlockAtMs: loaded.verifiedAtMs + FIFTEEN_DAYS_SECONDS * 1000,
      };
      saveTimerState(s, migrated);
      return migrated;
    }
    return loaded;
  });
  const [remainingSeconds, setRemainingSeconds] = useState<number>(() => {
    if (!timerState.isGroupVerified) return 0;
    return Math.max(0, Math.ceil((timerState.unlockAtMs - Date.now()) / 1000));
  });

  // Modals & UI feedback
  const [isCheckoutModalOpen, setIsCheckoutModalOpen] = useState(false);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<AuthModalMode>('signin');
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [pendingCheckoutAfterAuth, setPendingCheckoutAfterAuth] = useState(false);
  const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);

  const [isVerifyingApi, setIsVerifyingApi] = useState(false);
  const [isSubmittingOrder, setIsSubmittingOrder] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [selectedPaymentId, setSelectedPaymentId] = useState<string | null>(null);
  const [verifiedPayments, setVerifiedPayments] = useState<VerifiedPaymentRecord[]>([]);
  const [paymentSecurityLogs, setPaymentSecurityLogs] = useState<PaymentSecurityLog[]>([]);
  const [adminToken, setAdminToken] = useState<string | null>(() => loadAdminToken());
  const [customerToken, setCustomerToken] = useState<string | null>(() => loadCustomerToken());
  const [verifiedCloudAdminEmail, setVerifiedCloudAdminEmail] = useState<string | null>(null);
  const [orderReceipt, setOrderReceipt] = useState<{
    orderId: string;
    method: string;
    transactionId?: string;
    verified?: boolean;
    flagged?: boolean;
    flagMessage?: string;
  } | null>(null);
  const [outOfStockAlert, setOutOfStockAlert] = useState<{
    available: number;
    needed: number;
    packageTitle: string;
  } | null>(null);
  const [dismissedConfirmBannerKey, setDismissedConfirmBannerKey] = useState<string>('');

  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [isSyncingCloud, setIsSyncingCloud] = useState(false);
  const [cloudConnectError, setCloudConnectError] = useState<string | null>(null);
  const [persistenceMode, setPersistenceMode] = useState<
    'redis' | 'ephemeral-tmp' | 'local-disk' | null
  >(null);
  const [publicFeedItems, setPublicFeedItems] = useState<PublicFeedItem[]>([]);
  const [headerAvatarBroken, setHeaderAvatarBroken] = useState(false);
  const [currentView, setCurrentView] = useState<'store' | 'marketplace'>('store');
  const [isHelpMenuOpen, setIsHelpMenuOpen] = useState(false);
  const [marketCategory, setMarketCategory] = useState('All Games');
  const [marketSearch, setMarketSearch] = useState('');
  const [marketSort, setMarketSort] = useState('Default');

  // Global interactive animations on every button & clickable element
  useEffect(() => {
    const handlePointerAction = (e: MouseEvent | PointerEvent | TouchEvent) => {
      const target = e.target as HTMLElement | null;
      const btn = target?.closest('button:not(:disabled), a[href], [role="button"]') as HTMLElement | null;
      if (!btn) return;

      const classList = (btn.className || '') + ' ' + (btn.getAttribute('class') || '');
      const btnText = (btn.textContent || '').trim();
      let shockwaveClass = 'shockwave-amber';
      let rippleBg =
        'radial-gradient(circle, rgba(255, 255, 255, 0.75) 0%, rgba(251, 191, 36, 0.5) 45%, transparent 70%)';

      if (
        classList.includes('red-') ||
        classList.includes('rose-') ||
        classList.includes('Delete') ||
        btnText.includes('Delete') ||
        btnText.includes('Cancel')
      ) {
        shockwaveClass = 'shockwave-red';
        rippleBg =
          'radial-gradient(circle, rgba(255, 255, 255, 0.8) 0%, rgba(248, 113, 113, 0.6) 45%, transparent 70%)';
      } else if (
        classList.includes('emerald-') ||
        classList.includes('green-') ||
        btnText.includes('Approve') ||
        btnText.includes('Complete')
      ) {
        shockwaveClass = 'shockwave-emerald';
        rippleBg =
          'radial-gradient(circle, rgba(255, 255, 255, 0.8) 0%, rgba(52, 211, 153, 0.6) 45%, transparent 70%)';
      } else if (
        classList.includes('zinc-') ||
        classList.includes('bg-[#110F1B]') ||
        classList.includes('bg-[#161422]') ||
        classList.includes('bg-[#0A090F]') ||
        classList.includes('bg-[#1C1928]') ||
        classList.includes('bg-[#131820]') ||
        classList.includes('bg-[#090B0E]') ||
        classList.includes('bg-white/') ||
        classList.includes('border-white')
      ) {
        shockwaveClass = 'shockwave-neutral';
        rippleBg =
          'radial-gradient(circle, rgba(255, 255, 255, 0.7) 0%, rgba(203, 213, 225, 0.45) 45%, transparent 70%)';
      }

      // Trigger energetic spring click pop + exterior shockwave
      btn.classList.remove(
        'is-btn-clicked',
        'shockwave-amber',
        'shockwave-emerald',
        'shockwave-red',
        'shockwave-neutral'
      );
      void btn.offsetWidth;
      btn.classList.add('is-btn-clicked', shockwaveClass);
      window.setTimeout(() => {
        btn.classList.remove(
          'is-btn-clicked',
          'shockwave-amber',
          'shockwave-emerald',
          'shockwave-red',
          'shockwave-neutral'
        );
      }, 440);

      // Spawn expanding ripple from click / touch position
      try {
        const rect = btn.getBoundingClientRect();
        const ripple = document.createElement('span');
        ripple.className = 'btn-dynamic-ripple';
        ripple.style.background = rippleBg;
        const diameter = Math.max(rect.width, rect.height) * 2;

        let clientX = 0;
        let clientY = 0;
        if ('touches' in e && (e as TouchEvent).touches?.length > 0) {
          clientX = (e as TouchEvent).touches[0].clientX;
          clientY = (e as TouchEvent).touches[0].clientY;
        } else if ('clientX' in e && typeof (e as MouseEvent).clientX === 'number') {
          clientX = (e as MouseEvent).clientX;
          clientY = (e as MouseEvent).clientY;
        }

        let x = clientX - rect.left - diameter / 2;
        let y = clientY - rect.top - diameter / 2;
        if (!clientX && !clientY) {
          x = rect.width / 2 - diameter / 2;
          y = rect.height / 2 - diameter / 2;
        }

        ripple.style.width = `${diameter}px`;
        ripple.style.height = `${diameter}px`;
        ripple.style.left = `${x}px`;
        ripple.style.top = `${y}px`;
        btn.appendChild(ripple);

        window.setTimeout(() => {
          ripple.remove();
        }, 580);
      } catch {
        // Safe fallback
      }
    };

    document.addEventListener('pointerdown', handlePointerAction as EventListener, { capture: true });
    return () => document.removeEventListener('pointerdown', handlePointerAction as EventListener, { capture: true });
  }, []);

  const currentUser = useMemo(() => {
    if (!session || session.role !== 'user') return null;
    return (
      users.find((u) => u.email.toLowerCase() === session.email.toLowerCase()) ||
      null
    );
  }, [session, users]);

  useEffect(() => {
    setHeaderAvatarBroken(false);
  }, [currentUser?.avatar]);

  const currentUserSpend = useMemo(() => {
    const userEmail = currentUser ? currentUser.email : session?.email;
    return calculateUserTotalSpend(orders, userEmail);
  }, [orders, currentUser, session]);

  const currentUserTier = useMemo(() => {
    return getUserLoyaltyTier(currentUserSpend);
  }, [currentUserSpend]);

  const isAdmin = session?.role === 'admin';
  const isSignedIn = Boolean(session);
  const isCloudConnected = isFirebaseAdminConnected(firebaseUser, verifiedCloudAdminEmail);

  const robuxPackages = useMemo(() => {
    return packages.filter((p) => !isLegacyRemovedPackage(p) && isRobuxCategory(p.category));
  }, [packages]);

  const selectedPackage = useMemo(() => {
    return (
      packages.find((p) => p.id === selectedPackageId) ||
      robuxPackages[0] ||
      packages[0] ||
      null
    );
  }, [packages, robuxPackages, selectedPackageId]);

  const userOrders = useMemo(() => {
    const targetEmail = currentUser?.email || (session?.role === 'user' ? session.email : '');
    if (!targetEmail) return [];
    return orders.filter(
      (o) => o.userEmail.toLowerCase() === targetEmail.toLowerCase()
    );
  }, [orders, currentUser, session]);

  const confirmedUserOrders = useMemo(() => {
    return userOrders.filter(
      (o) => o.status === 'Approved' || o.status === 'Completed'
    );
  }, [userOrders]);

  const latestConfirmedOrder = confirmedUserOrders[0] || null;
  const confirmedBannerKey = latestConfirmedOrder
    ? `${latestConfirmedOrder.id}:${latestConfirmedOrder.status}`
    : '';

  const liveReceiptOrder = useMemo(() => {
    if (!orderReceipt) return null;
    return (
      orders.find((o) => o.orderNumber === orderReceipt.orderId) || null
    );
  }, [orders, orderReceipt]);

  // Refs for stable async callbacks & race-free server/Firestore synchronization
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const currentUserRef = useRef(currentUser);
  currentUserRef.current = currentUser;
  const selectedPackageRef = useRef(selectedPackage);
  selectedPackageRef.current = selectedPackage;
  const packagesRef = useRef(packages);
  packagesRef.current = packages;
  const ordersRef = useRef(orders);
  ordersRef.current = orders;
  const usersRef = useRef(users);
  usersRef.current = users;
  const groupSettingsRef = useRef(groupSettings);
  groupSettingsRef.current = groupSettings;
  const latestGroupSettingsTsRef = useRef<number>(groupSettings.updatedAtMs ?? 0);
  const cloudSettingsReceivedRef = useRef(false);
  const isCloudConnectedRef = useRef(isCloudConnected);
  isCloudConnectedRef.current = isCloudConnected;
  const firebaseUserRef = useRef<FirebaseUser | null>(null);
  firebaseUserRef.current = firebaseUser;
  const publicFeedItemsRef = useRef<PublicFeedItem[]>([]);
  publicFeedItemsRef.current = publicFeedItems;
  const persistenceModeRef = useRef<'redis' | 'ephemeral-tmp' | 'local-disk' | null>(persistenceMode);
  persistenceModeRef.current = persistenceMode;
  const cloudPackagesCountRef = useRef(0);
  const cloudPackagesMaxTsRef = useRef(0);
  const serverPackagesUpdatedAtRef = useRef(0);
  const inFlightPackageIdsRef = useRef<Set<string>>(new Set());
  const inFlightDeletedPackageIdsRef = useRef<Set<string>>(new Set());
  const inFlightOrderIdsRef = useRef<Set<string>>(new Set());
  const inFlightDeletedOrderIdsRef = useRef<Set<string>>(new Set());
  const inFlightGroupSettingsRef = useRef(false);
  const inFlightUserIdsRef = useRef<Set<string>>(new Set());
  const syncEpochRef = useRef(0);
  const cloudOrderIdsRef = useRef<Set<string>>(new Set());
  const customerCloudOrderIdsRef = useRef<Set<string>>(new Set());
  const handleUserSignInRef = useRef<
    ((user: RegisteredUser, token: string, openCheckoutAfter?: boolean) => void) | null
  >(null);
  const isSwitchingUsernameRef = useRef(false);
  const adminTokenRef = useRef<string | null>(null);
  adminTokenRef.current = adminToken;
  const customerTokenRef = useRef<string | null>(null);
  customerTokenRef.current = customerToken;
  const paymentSecurityLogsRef = useRef(paymentSecurityLogs);
  paymentSecurityLogsRef.current = paymentSecurityLogs;
  const verifiedPaymentsRef = useRef(verifiedPayments);
  verifiedPaymentsRef.current = verifiedPayments;
  const inFlightDeletedPaymentIdsRef = useRef<Set<string>>(new Set());
  const inFlightReconcileOrderIdsRef = useRef<Set<string>>(new Set());
  const isFlushingPendingCloudRef = useRef(false);
  const isRefreshingCloudOrdersRef = useRef(false);
  const isFastSyncingOrdersRef = useRef(false);

  const getAdminAuthHeaders = useCallback((includeJson = true): Record<string, string> => {
    const headers: Record<string, string> = {};
    if (includeJson) {
      headers['Content-Type'] = 'application/json';
    }
    if (adminTokenRef.current) {
      headers.Authorization = `Bearer ${adminTokenRef.current}`;
    }
    return headers;
  }, []);

  const getCustomerAuthHeaders = useCallback((includeJson = true): Record<string, string> => {
    const headers: Record<string, string> = {};
    if (includeJson) {
      headers['Content-Type'] = 'application/json';
    }
    const bearer = adminTokenRef.current || customerTokenRef.current;
    if (bearer) {
      headers.Authorization = `Bearer ${bearer}`;
    }
    return headers;
  }, []);

  const persistUserVerificationTimer = useCallback(
    (
      targetSession: SessionState,
      nextTimer: VerificationTimerState,
      options?: { tombstoneLeftUsername?: string }
    ) => {
      if (!targetSession || targetSession.role !== 'user') return;
      const emailLower = targetSession.email.toLowerCase();
      const matched = usersRef.current.find(
        (u) => u.email.toLowerCase() === emailLower
      );
      if (!matched) return;

      const updatedAtMs = Date.now();
      const nextMap: Record<string, VerificationTimerState> = {
        ...(matched.verifiedRobloxTimers || {}),
      };
      if (matched.verificationTimer?.isGroupVerified && matched.verificationTimer.robloxUsername.trim()) {
        const prevKey = matched.verificationTimer.robloxUsername.trim().toLowerCase();
        if (!nextMap[prevKey]) {
          nextMap[prevKey] = matched.verificationTimer;
        }
      }
      if (options?.tombstoneLeftUsername) {
        const leftKey = options.tombstoneLeftUsername.trim().toLowerCase();
        if (leftKey) {
          nextMap[leftKey] = {
            ...EMPTY_TIMER_STATE,
            hasClickedGroupLink: nextTimer.hasClickedGroupLink,
            robloxUsername: options.tombstoneLeftUsername.trim(),
            robloxUserId: null,
            verifiedAtMs: updatedAtMs,
            unlockAtMs: 0,
            isGroupVerified: false,
          };
        }
      } else if (nextTimer.isGroupVerified && nextTimer.robloxUsername.trim()) {
        const key = nextTimer.robloxUsername.trim().toLowerCase();
        nextMap[key] = nextTimer;
      }

      const updatedUser: RegisteredUser = {
        ...matched,
        verificationTimer: nextTimer,
        verifiedRobloxTimers: nextMap,
        updatedAtMs,
      };

      inFlightUserIdsRef.current.add(updatedUser.id);
      const nextUsers = usersRef.current.map((u) =>
        u.id === updatedUser.id ? updatedUser : u
      );
      setUsers(nextUsers);
      saveUsers(nextUsers);

      void fetch(`/api/users/${encodeURIComponent(updatedUser.id)}`, {
        method: 'PATCH',
        headers: getCustomerAuthHeaders(),
        body: JSON.stringify({
          name: updatedUser.name,
          email: updatedUser.email,
          phone: updatedUser.phone,
          avatar: updatedUser.avatar ?? '',
          verificationTimer: nextTimer,
          verifiedRobloxTimers: nextMap,
          updatedAtMs,
        }),
      })
        .catch(() => {})
        .finally(() => {
          inFlightUserIdsRef.current.delete(updatedUser.id);
        });

      const canWriteCloudUser =
        isCloudConnectedRef.current ||
        Boolean(
          firebaseUserRef.current?.emailVerified &&
            firebaseUserRef.current.email?.toLowerCase() === updatedUser.email.toLowerCase()
        );
      if (canWriteCloudUser) {
        void upsertStoreUser(updatedUser, {
          isAdminMode: isCloudConnectedRef.current,
        }).catch(() => {});
      }
    },
    []
  );

  const savedVerifiedTimers = useMemo(() => {
    if (!session || session.role !== 'user') return [] as VerificationTimerState[];
    const byKey = new Map<string, VerificationTimerState>();
    const tombstoneTimestamps = new Map<string, number>();

    if (currentUser?.verifiedRobloxTimers) {
      for (const [k, entry] of Object.entries(currentUser.verifiedRobloxTimers)) {
        const key = (entry.robloxUsername || k).trim().toLowerCase();
        if (!key) continue;
        if (!entry.isGroupVerified) {
          tombstoneTimestamps.set(key, entry.verifiedAtMs || Date.now());
          continue;
        }
        if (entry.verifiedAtMs > 0) {
          byKey.set(key, entry);
        }
      }
    }

    if (
      currentUser?.verificationTimer?.isGroupVerified &&
      currentUser.verificationTimer.verifiedAtMs > 0 &&
      currentUser.verificationTimer.robloxUsername.trim()
    ) {
      const key = currentUser.verificationTimer.robloxUsername.trim().toLowerCase();
      if (!tombstoneTimestamps.has(key) && !byKey.has(key)) {
        byKey.set(key, currentUser.verificationTimer);
      }
    }

    for (const ord of userOrders) {
      if (
        ord.status === 'Cancelled' ||
        typeof ord.verifiedAtMs !== 'number' ||
        ord.verifiedAtMs <= 0 ||
        typeof ord.unlockAtMs !== 'number' ||
        ord.unlockAtMs <= 0
      ) {
        continue;
      }
      const cleanName = (ord.robloxUsername || '').trim();
      if (
        !cleanName ||
        cleanName === 'Verified Member' ||
        cleanName === 'Admin Test' ||
        cleanName === 'Admin Override'
      ) {
        continue;
      }
      const key = cleanName.toLowerCase();
      const leftAt = tombstoneTimestamps.get(key) || 0;
      if (leftAt > 0 && ord.verifiedAtMs <= leftAt) continue;
      if (!byKey.has(key)) {
        byKey.set(key, {
          hasClickedGroupLink: true,
          isGroupVerified: true,
          verifiedAtMs: ord.verifiedAtMs,
          unlockAtMs: ord.unlockAtMs,
          robloxUsername: cleanName,
          robloxUserId: ord.robloxUserId ?? null,
        });
      }
    }

    return Array.from(byKey.values()).sort((a, b) => a.unlockAtMs - b.unlockAtMs);
  }, [session, currentUser, userOrders]);

  const findSavedTimerForRobloxAccount = useCallback(
    (username: string, userId: number | null): VerificationTimerState | null => {
      const cleanKey = username.trim().toLowerCase();
      if (!cleanKey) return null;

      // If this username was explicitly marked as having left the group, never reuse old timers
      const directMapEntry = currentUser?.verifiedRobloxTimers?.[cleanKey];
      if (directMapEntry && !directMapEntry.isGroupVerified) {
        return null;
      }

      if (currentUser?.verifiedRobloxTimers) {
        for (const entry of Object.values(currentUser.verifiedRobloxTimers)) {
          if (!entry.isGroupVerified || entry.verifiedAtMs <= 0) continue;
          if (
            (userId !== null && entry.robloxUserId === userId) ||
            entry.robloxUsername.trim().toLowerCase() === cleanKey
          ) {
            return entry;
          }
        }
      }

      const activeSaved = currentUser?.verificationTimer;
      if (
        activeSaved?.isGroupVerified &&
        activeSaved.verifiedAtMs > 0 &&
        ((userId !== null && activeSaved.robloxUserId === userId) ||
          activeSaved.robloxUsername.trim().toLowerCase() === cleanKey)
      ) {
        return activeSaved;
      }

      const matchingOrder = userOrders.find((o) => {
        if (
          o.status === 'Cancelled' ||
          typeof o.verifiedAtMs !== 'number' ||
          o.verifiedAtMs <= 0 ||
          typeof o.unlockAtMs !== 'number' ||
          o.unlockAtMs <= 0
        ) {
          return false;
        }
        const leftAt = directMapEntry && !directMapEntry.isGroupVerified ? directMapEntry.verifiedAtMs : 0;
        if (leftAt > 0 && o.verifiedAtMs <= leftAt) return false;
        return (
          (userId !== null && o.robloxUserId === userId) ||
          o.robloxUsername.trim().toLowerCase() === cleanKey
        );
      });

      if (matchingOrder && matchingOrder.verifiedAtMs && matchingOrder.unlockAtMs) {
        return {
          hasClickedGroupLink: true,
          isGroupVerified: true,
          verifiedAtMs: matchingOrder.verifiedAtMs,
          unlockAtMs: matchingOrder.unlockAtMs,
          robloxUsername: matchingOrder.robloxUsername.trim() || username.trim(),
          robloxUserId: matchingOrder.robloxUserId ?? userId,
        };
      }

      return null;
    },
    [currentUser, userOrders]
  );

  const updateTimerState = useCallback(
    (updater: (prev: VerificationTimerState) => VerificationTimerState) => {
      setTimerState((prev) => {
        const next = updater(prev);
        saveTimerState(sessionRef.current, next);
        return next;
      });
    },
    []
  );

  const registerWaitingOrder = useCallback(
    async (
      verifiedState: VerificationTimerState,
      pkgOverride?: RobuxPackage | null
    ) => {
      const activeSession = sessionRef.current;
      const activeUser = currentUserRef.current;
      if (
        !activeSession ||
        !verifiedState.isGroupVerified ||
        !verifiedState.verifiedAtMs
      ) {
        return;
      }
      const pkg =
        pkgOverride || selectedPackageRef.current || packagesRef.current[0];
      if (!pkg) return;

      const userEmail = activeUser ? activeUser.email : activeSession.email;
      const syncFlagKey = `robuxora_wait_sync_v2_${userEmail.toLowerCase()}_${verifiedState.verifiedAtMs}`;
      const existing = loadOrders().find(
        (o) =>
          o.userEmail.toLowerCase() === userEmail.toLowerCase() &&
          o.verifiedAtMs === verifiedState.verifiedAtMs
      );

      const sanitizedEmail = userEmail.toLowerCase().replace(/[^a-z0-9]/g, '');
      const waitingId = `wait-${verifiedState.verifiedAtMs}-${sanitizedEmail}`;
      if (
        loadDeletedOrderIds().has(waitingId) ||
        inFlightDeletedOrderIdsRef.current.has(waitingId)
      ) {
        return;
      }

      const waitingOrder: OrderRecord = existing || {
        id: waitingId,
        orderNumber: `BM-${Math.floor(1000 + Math.random() * 9000)}`,
        userEmail,
        userName: activeUser ? activeUser.name : 'Store Admin',
        userPhone: activeUser ? activeUser.phone : '',
        robloxUsername: verifiedState.robloxUsername.trim() || 'Verified Member',
        robloxUserId: verifiedState.robloxUserId,
        packageId: pkg.id,
        packageTitle: pkg.title,
        robuxAmount: pkg.robux,
        priceBdt: pkg.priceBdt,
        paymentMethod: 'Waiting 15-Day Hold',
        status: 'Waiting',
        verifiedAtMs: verifiedState.verifiedAtMs,
        unlockAtMs: verifiedState.unlockAtMs,
        createdAt: new Date(verifiedState.verifiedAtMs).toISOString(),
      };

      inFlightOrderIdsRef.current.add(waitingOrder.id);
      syncEpochRef.current += 1;
      if (!existing) {
        const nextOrders = [
          waitingOrder,
          ...loadOrders().filter((o) => o.id !== waitingOrder.id),
        ];
        setOrders(nextOrders);
        saveOrders(nextOrders);
        broadcastLiveSyncMessage({ type: 'order_upsert', order: waitingOrder });
      }

      try {
        const [apiOutcome, cloudOutcome] = await Promise.allSettled([
          fetch('/api/orders', {
            method: 'POST',
            headers: getCustomerAuthHeaders(),
            body: JSON.stringify(waitingOrder),
          }),
          upsertStoreOrder(waitingOrder, {
            isAdminMode: isCloudConnectedRef.current,
            mode: existing ? 'update' : 'create',
          }),
        ]);

        if (apiOutcome.status === 'fulfilled' && apiOutcome.value.ok) {
          markOrderIdPushed(waitingOrder.id);
          try {
            localStorage.setItem(syncFlagKey, '1');
          } catch {
            // ignore
          }
        }

        if (cloudOutcome.status === 'fulfilled') {
          dequeuePendingCloudOrder(waitingOrder.id);
          if (cloudOutcome.value) markOrderIdPushed(cloudOutcome.value);
        } else {
          console.warn('Cloud waiting order write warning:', cloudOutcome.reason);
          enqueuePendingCloudOrder(waitingOrder);
        }
      } catch {
        // Offline fallback preserved in localStorage & retry queue
        enqueuePendingCloudOrder(waitingOrder);
      } finally {
        inFlightOrderIdsRef.current.delete(waitingOrder.id);
      }
    },
    [getCustomerAuthHeaders]
  );

  const cancelWaitingOrderForTimer = useCallback(async (verifiedAtMs: number) => {
    const activeSession = sessionRef.current;
    const activeUser = currentUserRef.current;
    if (!activeSession || !verifiedAtMs) return;
    const userEmail = activeUser ? activeUser.email : activeSession.email;
    const matching = loadOrders().find(
      (o) =>
        o.userEmail.toLowerCase() === userEmail.toLowerCase() &&
        o.verifiedAtMs === verifiedAtMs &&
        o.status === 'Waiting'
    );
    if (!matching) return;

    inFlightOrderIdsRef.current.add(matching.id);
    syncEpochRef.current += 1;
    const updatedOrder: OrderRecord = { ...matching, status: 'Cancelled' };
    const nextOrders = loadOrders().map((o) =>
      o.id === matching.id ? updatedOrder : o
    );
    setOrders(nextOrders);
    saveOrders(nextOrders);

    try {
      const patchRes = await fetch(`/api/orders/${encodeURIComponent(matching.id)}`, {
        method: 'PATCH',
        headers: getCustomerAuthHeaders(),
        body: JSON.stringify({ status: 'Cancelled' }),
      });
      if (patchRes.status === 404) {
        const postRes = await fetch('/api/orders', {
          method: 'POST',
          headers: getCustomerAuthHeaders(),
          body: JSON.stringify(updatedOrder),
        });
        if (postRes.ok) markOrderIdPushed(updatedOrder.id);
      }
      await upsertStoreOrder(updatedOrder, {
        isAdminMode: isCloudConnectedRef.current,
        mode: 'update',
      }).catch(() => {});
    } catch {
      // ignore offline
    } finally {
      inFlightOrderIdsRef.current.delete(matching.id);
    }
  }, []);

  // Automatic Unjoin Detection helper
  const isCheckingUnjoinRef = useRef(false);
  const verifyStillMemberInBackground = useCallback(
    async (
      targetState: VerificationTimerState,
      targetGroupId: number
    ): Promise<boolean> => {
      if (!targetState.isGroupVerified || !targetState.robloxUsername.trim()) {
        return false;
      }
      if (
        targetState.robloxUserId === null &&
        targetState.robloxUsername.trim() === 'Admin Override'
      ) {
        return true;
      }
      if (isCheckingUnjoinRef.current) return true;
      isCheckingUnjoinRef.current = true;

      try {
        const outcome = await verifyRobloxMembership(
          targetState.robloxUsername,
          targetGroupId,
          targetState.robloxUserId
        );

        if (outcome.status === 'verified') {
          if (targetState.robloxUserId === null) {
            setTimerState((prev) => {
              if (!prev.isGroupVerified) return prev;
              const updated = { ...prev, robloxUserId: outcome.userId };
              saveTimerState(sessionRef.current, updated);
              persistUserVerificationTimer(sessionRef.current, updated);
              return updated;
            });
          }
          return true;
        }

        if (outcome.status === 'not_joined') {
          void cancelWaitingOrderForTimer(targetState.verifiedAtMs);
          const reset: VerificationTimerState = {
            ...EMPTY_TIMER_STATE,
            hasClickedGroupLink: targetState.hasClickedGroupLink,
            robloxUsername: targetState.robloxUsername,
          };
          setTimerState(reset);
          saveTimerState(sessionRef.current, reset);
          persistUserVerificationTimer(sessionRef.current, reset, {
            tombstoneLeftUsername: targetState.robloxUsername,
          });
          setRemainingSeconds(FIFTEEN_DAYS_SECONDS);
          setSelectedPaymentId(null);
          setOrderReceipt(null);
          setErrorMessage(UNJOINED_WARNING);
          return false;
        }

        return true;
      } finally {
        isCheckingUnjoinRef.current = false;
      }
    },
    [cancelWaitingOrderForTimer, persistUserVerificationTimer]
  );

  // Reload scoped timer when active user identity or target group changes + backfill Waiting order
  const sessionKey = session ? `${session.role}:${session.email.toLowerCase()}` : '';
  useEffect(() => {
    const activeSession = sessionRef.current;
    if (!activeSession) {
      setTimerState({ ...EMPTY_TIMER_STATE });
      setRemainingSeconds(0);
      setErrorMessage(null);
      setOrderReceipt(null);
      return;
    }
    let nextTimer = loadTimerState(activeSession);
    const matchedUser = usersRef.current.find(
      (u) => u.email.toLowerCase() === activeSession.email.toLowerCase()
    );
    const serverTimer = matchedUser?.verificationTimer;

    if (
      !nextTimer.isGroupVerified &&
      serverTimer?.isGroupVerified &&
      serverTimer.verifiedAtMs > 0
    ) {
      nextTimer = { ...serverTimer };
      saveTimerState(activeSession, nextTimer);
    } else if (
      nextTimer.isGroupVerified &&
      serverTimer?.isGroupVerified &&
      serverTimer.verifiedAtMs === nextTimer.verifiedAtMs &&
      serverTimer.unlockAtMs < nextTimer.unlockAtMs
    ) {
      nextTimer = {
        ...nextTimer,
        unlockAtMs: serverTimer.unlockAtMs,
      };
      saveTimerState(activeSession, nextTimer);
    } else if (!nextTimer.isGroupVerified && serverTimer === undefined) {
      const recoverableOrder = ordersRef.current.find(
        (o) =>
          o.userEmail.toLowerCase() === activeSession.email.toLowerCase() &&
          o.status !== 'Cancelled' &&
          typeof o.verifiedAtMs === 'number' &&
          o.verifiedAtMs > 0 &&
          typeof o.unlockAtMs === 'number' &&
          o.unlockAtMs > 0
      );
      if (recoverableOrder && recoverableOrder.verifiedAtMs && recoverableOrder.unlockAtMs) {
        nextTimer = {
          hasClickedGroupLink: true,
          isGroupVerified: true,
          verifiedAtMs: recoverableOrder.verifiedAtMs,
          unlockAtMs: recoverableOrder.unlockAtMs,
          robloxUsername: recoverableOrder.robloxUsername || 'Verified Member',
          robloxUserId: recoverableOrder.robloxUserId ?? null,
        };
        saveTimerState(activeSession, nextTimer);
        persistUserVerificationTimer(activeSession, nextTimer);
      }
    } else if (nextTimer.isGroupVerified && !serverTimer) {
      persistUserVerificationTimer(activeSession, nextTimer);
    }

    if (
      nextTimer.isGroupVerified &&
      nextTimer.verifiedAtMs > 0 &&
      nextTimer.unlockAtMs === nextTimer.verifiedAtMs + 14 * 24 * 60 * 60 * 1000
    ) {
      nextTimer = {
        ...nextTimer,
        unlockAtMs: nextTimer.verifiedAtMs + FIFTEEN_DAYS_SECONDS * 1000,
      };
      saveTimerState(activeSession, nextTimer);
      persistUserVerificationTimer(activeSession, nextTimer);
    }
    setTimerState(nextTimer);
    if (nextTimer.isGroupVerified) {
      setRemainingSeconds(
        Math.max(0, Math.ceil((nextTimer.unlockAtMs - Date.now()) / 1000))
      );
      if (activeSession && nextTimer.verifiedAtMs) {
        const syncFlagKey = `robuxora_wait_sync_v2_${activeSession.email.toLowerCase()}_${nextTimer.verifiedAtMs}`;
        let alreadySynced = false;
        try {
          alreadySynced = localStorage.getItem(syncFlagKey) === '1';
        } catch {
          alreadySynced = false;
        }
        const alreadyHasOrder = ordersRef.current.some(
          (o) =>
            o.userEmail.toLowerCase() === activeSession.email.toLowerCase() &&
            o.verifiedAtMs === nextTimer.verifiedAtMs
        );
        if (!alreadySynced && !alreadyHasOrder && nextTimer.unlockAtMs > Date.now()) {
          void registerWaitingOrder(nextTimer);
        }
      }
      void verifyStillMemberInBackground(nextTimer, groupSettings.groupId);
    } else {
      setRemainingSeconds(0);
    }
    setErrorMessage(null);
    setOrderReceipt(null);
  }, [
    sessionKey,
    groupSettings.groupId,
    verifyStillMemberInBackground,
    registerWaitingOrder,
    persistUserVerificationTimer,
  ]);

  // Continuous live unjoin detection: poll every 15s + re-check immediately on tab visibility/focus
  const timerStateRef = useRef(timerState);
  timerStateRef.current = timerState;
  const groupIdRef = useRef(groupSettings.groupId);
  groupIdRef.current = groupSettings.groupId;

  useEffect(() => {
    if (!session || !timerState.isGroupVerified) return;

    const runCheck = () => {
      const current = timerStateRef.current;
      if (!current.isGroupVerified || !current.robloxUsername.trim()) return;
      void verifyStillMemberInBackground(current, groupIdRef.current);
    };

    const intervalId = window.setInterval(runCheck, 15000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        runCheck();
      }
    };
    window.addEventListener('focus', runCheck);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', runCheck);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [session, timerState.isGroupVerified, verifyStillMemberInBackground]);

  // Live 15-day countdown tick (stable interval without churn)
  useEffect(() => {
    if (!timerState.isGroupVerified || timerState.unlockAtMs <= 0) return;
    const syncTick = () => {
      const next = Math.max(
        0,
        Math.ceil((timerState.unlockAtMs - Date.now()) / 1000)
      );
      setRemainingSeconds(next);
      return next;
    };
    if (syncTick() <= 0) return;
    const interval = window.setInterval(() => {
      if (syncTick() <= 0) {
        window.clearInterval(interval);
      }
    }, 1000);
    return () => window.clearInterval(interval);
  }, [timerState.isGroupVerified, timerState.unlockAtMs]);

  // Cross-device & cross-tab store synchronization
  const isSyncingRef = useRef(false);
  const syncFromServer = useCallback(async () => {
    if (isSyncingRef.current) return;
    isSyncingRef.current = true;
    const startEpoch = syncEpochRef.current;
    try {
      const fetchHeaders: Record<string, string> = {};
      const activeBearer = adminTokenRef.current || customerTokenRef.current;
      if (activeBearer) {
        fetchHeaders.Authorization = `Bearer ${activeBearer}`;
      }
      const res = await fetch('/api/store', { cache: 'no-store', headers: fetchHeaders });
      if (!res.ok) return;
      const serverData = (await res.json()) as {
        packages?: RobuxPackage[];
        deletedPackageIds?: string[];
        packagesUpdatedAtMs?: number;
        orders?: OrderRecord[];
        deletedOrderIds?: string[];
        users?: RegisteredUser[];
        groupSettings?: GroupSettings;
        verifiedPayments?: VerifiedPaymentRecord[];
        paymentSecurityLogs?: PaymentSecurityLog[];
        persistenceMode?: 'redis' | 'ephemeral-tmp' | 'local-disk';
      };

      if (serverData.persistenceMode) {
        setPersistenceMode(serverData.persistenceMode);
        persistenceModeRef.current = serverData.persistenceMode;
      }

      if (Array.isArray(serverData.deletedOrderIds) && serverData.deletedOrderIds.length > 0) {
        markOrderIdsDeleted(serverData.deletedOrderIds);
      }

      if (Array.isArray(serverData.verifiedPayments)) {
        setVerifiedPayments((prev) =>
          mergeVerifiedPaymentLists(
            serverData.verifiedPayments || [],
            prev,
            inFlightDeletedPaymentIdsRef.current
          )
        );
      }

      if (Array.isArray(serverData.paymentSecurityLogs)) {
        setPaymentSecurityLogs(serverData.paymentSecurityLogs);
      }

      const serverUsers = Array.isArray(serverData.users)
        ? serverData.users
        : [];
      const activeSessionEmail = sessionRef.current?.email?.toLowerCase() || '';
      const isAuthedAdmin = sessionRef.current?.role === 'admin' && Boolean(adminTokenRef.current);
      const isAuthedCustomer = sessionRef.current?.role === 'user' && Boolean(customerTokenRef.current);

      const userByEmail = new Map<string, RegisteredUser>();
      for (const su of serverUsers) {
        userByEmail.set(su.email.toLowerCase(), su);
      }

      if (isAuthedAdmin || isAuthedCustomer) {
        const localUsers = loadUsers().filter((lu) =>
          isAuthedAdmin ? true : lu.email.toLowerCase() === activeSessionEmail
        );
        const usersToPushToServer: RegisteredUser[] = [];
        for (const lu of localUsers) {
          const key = lu.email.toLowerCase();
          const su = userByEmail.get(key);
          if (!su) {
            userByEmail.set(key, lu);
            continue;
          }
          const localTs = lu.updatedAtMs || 0;
          const serverTs = su.updatedAtMs || 0;
          const isInFlight =
            inFlightUserIdsRef.current.has(lu.id) ||
            inFlightUserIdsRef.current.has(su.id);
          if (
            isInFlight ||
            localTs > serverTs ||
            (localTs === serverTs &&
              Boolean(lu.avatar) &&
              !lu.avatar?.startsWith('/uploads/') &&
              !su.avatar)
          ) {
            const mergedTimersMap =
              su.verifiedRobloxTimers || lu.verifiedRobloxTimers
                ? {
                    ...(su.verifiedRobloxTimers || {}),
                    ...(lu.verifiedRobloxTimers || {}),
                  }
                : undefined;
            const mergedLocal: RegisteredUser = {
              ...su,
              ...lu,
              id: su.id,
              phone: lu.phone || su.phone || '',
              authMethod: lu.authMethod || su.authMethod,
              verifiedRobloxTimers: mergedTimersMap,
              updatedAtMs: Math.max(localTs, serverTs),
            };
            userByEmail.set(key, mergedLocal);
            if (!isInFlight) {
              usersToPushToServer.push(mergedLocal);
            }
          }
        }

        const latestLocalUsers = loadUsers().filter((llu) =>
          isAuthedAdmin ? true : llu.email.toLowerCase() === activeSessionEmail
        );
        for (const llu of latestLocalUsers) {
          const key = llu.email.toLowerCase();
          const existingMerged = userByEmail.get(key);
          if (
            !existingMerged ||
            inFlightUserIdsRef.current.has(llu.id) ||
            inFlightUserIdsRef.current.has(existingMerged.id) ||
            (llu.updatedAtMs || 0) > (existingMerged.updatedAtMs || 0)
          ) {
            userByEmail.set(key, {
              ...(existingMerged || llu),
              ...llu,
              id: existingMerged?.id || llu.id,
              phone: llu.phone || existingMerged?.phone || '',
              authMethod: llu.authMethod || existingMerged?.authMethod,
            });
          }
        }

        const syncedUsersNow = Array.from(userByEmail.values());
        setUsers(syncedUsersNow);
        saveUsers(syncedUsersNow);

        if (usersToPushToServer.length > 0) {
          void Promise.allSettled(
            usersToPushToServer.map((uPush) =>
              fetch(`/api/users/${encodeURIComponent(uPush.id)}`, {
                method: 'PATCH',
                headers: getCustomerAuthHeaders(),
                body: JSON.stringify({
                  name: uPush.name,
                  email: uPush.email,
                  phone: uPush.phone,
                  avatar: uPush.avatar ?? '',
                  verificationTimer: uPush.verificationTimer,
                  verifiedRobloxTimers: uPush.verifiedRobloxTimers,
                  updatedAtMs: uPush.updatedAtMs ?? Date.now(),
                }),
              })
            )
          );
        }
      }

      const syncedUsers = Array.from(userByEmail.values());
      setUsers(syncedUsers);
      saveUsers(syncedUsers);

      if (isAuthedAdmin && isCloudConnectedRef.current && serverUsers.length > 0) {
        for (const su of serverUsers) {
          void upsertStoreUser(su, { isAdminMode: true }).catch(() => {});
        }
      }

      const deletedOrderIds = loadDeletedOrderIds();
      const rawServerOrders = Array.isArray(serverData.orders)
        ? serverData.orders
        : [];
      const staleDeletedServerIds: string[] = [];
      for (const so of rawServerOrders) {
        if (deletedOrderIds.has(so.id)) {
          staleDeletedServerIds.push(so.id);
        }
      }
      if (staleDeletedServerIds.length > 0) {
        for (const delId of staleDeletedServerIds) {
          if (sessionRef.current?.role === 'admin' && adminTokenRef.current) {
            void fetch(`/api/orders/${encodeURIComponent(delId)}`, {
              method: 'DELETE',
              headers: getAdminAuthHeaders(false),
            }).catch(() => {});
          }
          if (isCloudConnectedRef.current) {
            void removeStoreOrder(delId).catch(() => {});
          }
        }
      }

      const serverOrders = rawServerOrders
        .filter(
          (so) =>
            !deletedOrderIds.has(so.id) &&
            !inFlightDeletedOrderIdsRef.current.has(so.id)
        )
        .map((so) => ({
          ...so,
          status: normalizeOrderStatus(so.status),
          priceBdt: Number(so.priceBdt) || 0,
          robuxAmount: Number(so.robuxAmount) || 0,
          paymentVerified: Boolean(so.paymentVerified),
        }));
      for (const so of serverOrders) {
        markOrderIdPushed(so.id);
      }

      const localOrders = loadOrders().filter(
        (lo) =>
          !deletedOrderIds.has(lo.id) &&
          !inFlightDeletedOrderIdsRef.current.has(lo.id)
      );
      const pushedIds = loadPushedOrderIds();

      // Recover any verified local user timers (only when authenticated) into Waiting orders
      const discoveredWaitingOrders: OrderRecord[] = [];
      const defaultPkg = packagesRef.current[0] || serverData.packages?.[0];
      if (defaultPkg && (isAuthedAdmin || isAuthedCustomer)) {
        for (const item of scanLocalVerifiedTimers()) {
          const emailLower = item.email.toLowerCase();
          if (!isAuthedAdmin && emailLower !== activeSessionEmail) {
            continue;
          }
          const alreadyExists =
            serverOrders.some(
              (so) =>
                so.userEmail.toLowerCase() === emailLower &&
                so.verifiedAtMs === item.state.verifiedAtMs
            ) ||
            localOrders.some(
              (lo) =>
                lo.userEmail.toLowerCase() === emailLower &&
                lo.verifiedAtMs === item.state.verifiedAtMs
            );
          if (alreadyExists) continue;
          const sanitized = emailLower.replace(/[^a-z0-9]/g, '');
          const id = `wait-${item.state.verifiedAtMs}-${sanitized}`;
          if (
            inFlightDeletedOrderIdsRef.current.has(id) ||
            deletedOrderIds.has(id)
          ) {
            continue;
          }
          const matchedUser = syncedUsers.find(
            (u) => u.email.toLowerCase() === emailLower
          );
          discoveredWaitingOrders.push({
            id,
            orderNumber: `BM-${Math.floor(1000 + Math.random() * 9000)}`,
            userEmail: matchedUser ? matchedUser.email : emailLower,
            userName: matchedUser
              ? matchedUser.name
              : sessionRef.current?.role === 'admin' &&
                emailLower === sessionRef.current.email.toLowerCase()
              ? 'Store Admin'
              : emailLower,
            userPhone: matchedUser ? matchedUser.phone : '',
            robloxUsername: item.state.robloxUsername.trim() || 'Verified Member',
            robloxUserId: item.state.robloxUserId,
            packageId: defaultPkg.id,
            packageTitle: defaultPkg.title,
            robuxAmount: defaultPkg.robux,
            priceBdt: defaultPkg.priceBdt,
            paymentMethod: 'Waiting 15-Day Hold',
            status: 'Waiting',
            verifiedAtMs: item.state.verifiedAtMs,
            unlockAtMs: item.state.unlockAtMs,
            createdAt: new Date(item.state.verifiedAtMs).toISOString(),
          });
        }
      }

      // Compute unsent local orders missing from server and render merged orders IMMEDIATELY without waiting on network pushes
      const unsentLocalOrders =
        isAuthedAdmin || isAuthedCustomer
          ? [
              ...discoveredWaitingOrders,
              ...localOrders.filter(
                (lo) =>
                  (isAuthedAdmin || lo.userEmail.toLowerCase() === activeSessionEmail) &&
                  !serverOrders.some((so) => so.id === lo.id) &&
                  (!pushedIds.has(lo.id) || lo.status === 'Waiting') &&
                  !deletedOrderIds.has(lo.id) &&
                  !inFlightDeletedOrderIdsRef.current.has(lo.id)
              ),
            ]
          : [];

      // Merge server orders + unsent local orders + latest local orders immediately before background pushes
      const latestDeletedIds = loadDeletedOrderIds();
      const latestLocalOrders =
        syncEpochRef.current !== startEpoch ? loadOrders() : localOrders;
      const byId = new Map<string, OrderRecord>();
      const mergeCandidate = (candidate: OrderRecord) => {
        if (
          latestDeletedIds.has(candidate.id) ||
          inFlightDeletedOrderIdsRef.current.has(candidate.id)
        ) {
          return;
        }
        const existing = byId.get(candidate.id);
        byId.set(
          candidate.id,
          existing ? pickFresherOrder(existing, candidate) : candidate
        );
      };

      for (const o of serverOrders) {
        mergeCandidate(o);
      }
      for (const uo of unsentLocalOrders) {
        mergeCandidate(uo);
      }
      for (const lo of latestLocalOrders) {
        if (
          inFlightOrderIdsRef.current.has(lo.id) ||
          syncEpochRef.current !== startEpoch ||
          !byId.has(lo.id)
        ) {
          mergeCandidate(lo);
        } else if (
          !latestDeletedIds.has(lo.id) &&
          !inFlightDeletedOrderIdsRef.current.has(lo.id) &&
          byId.has(lo.id)
        ) {
          const currentMerged = byId.get(lo.id)!;
          byId.set(lo.id, pickFresherOrder(lo, currentMerged));
        }
      }
      const sortedOrders = deduplicateSupersededWaitingOrders(
        Array.from(byId.values()).sort(
          (a, b) =>
            new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        ),
        sessionRef.current?.role === 'admin' && isCloudConnectedRef.current
      );
      setOrders(sortedOrders);
      saveOrders(sortedOrders);

      if (unsentLocalOrders.length > 0) {
        void Promise.allSettled(
          unsentLocalOrders.map(async (uo) => {
            const postRes = await fetch('/api/orders', {
              method: 'POST',
              headers: getCustomerAuthHeaders(),
              body: JSON.stringify(uo),
            });
            if (postRes.ok) {
              markOrderIdPushed(uo.id);
            }
          })
        );
      }

      // When Admin has Firestore connected, mirror newly synced customer timers/orders to Firestore
      if (sessionRef.current?.role === 'admin' && isCloudConnectedRef.current) {
        for (const ord of sortedOrders) {
          if (!cloudOrderIdsRef.current.has(ord.id)) {
            void upsertStoreOrder(ord).catch(() => {});
            if (ord.transactionId && ord.status !== 'Waiting' && ord.status !== 'Cancelled') {
              const normMethod: 'Nagad' | 'Rocket' | 'bKash' =
                ord.paymentMethod.toLowerCase().includes('rocket')
                  ? 'Rocket'
                  : ord.paymentMethod.toLowerCase().includes('bkash')
                  ? 'bKash'
                  : 'Nagad';
              void reserveUniqueTrxIdInFirestore({
                trxId: ord.transactionId,
                method: normMethod,
                orderId: ord.id,
                orderNumber: ord.orderNumber,
                userEmail: ord.userEmail,
                amountBdt: ord.priceBdt,
                status: ord.paymentFlag
                  ? 'flagged_mismatch'
                  : ord.paymentVerified || ord.status === 'Approved' || ord.status === 'Completed'
                  ? 'verified_approved'
                  : 'reserved_pending',
                usedAt: ord.confirmedAt || ord.createdAt,
              }).catch(() => {});
            }
          }
        }
      }

      // Sync verified/unlocked 15-day timer state both from server user record and Admin remote unlocks
      const activeSession = sessionRef.current;
      const currentTs = timerStateRef.current;
      if (activeSession) {
        const syncedActiveUser = syncedUsers.find(
          (u) => u.email.toLowerCase() === activeSession.email.toLowerCase()
        );
        const srvTimer = syncedActiveUser?.verificationTimer;

        if (!currentTs.isGroupVerified && !isSwitchingUsernameRef.current) {
          if (srvTimer?.isGroupVerified && srvTimer.verifiedAtMs > 0) {
            setTimerState(srvTimer);
            saveTimerState(activeSession, srvTimer);
            setRemainingSeconds(
              Math.max(0, Math.ceil((srvTimer.unlockAtMs - Date.now()) / 1000))
            );
          } else if (srvTimer === undefined) {
            const recoverableOrder = sortedOrders.find(
              (o) =>
                o.userEmail.toLowerCase() === activeSession.email.toLowerCase() &&
                o.status !== 'Cancelled' &&
                typeof o.verifiedAtMs === 'number' &&
                o.verifiedAtMs > 0 &&
                typeof o.unlockAtMs === 'number' &&
                o.unlockAtMs > 0
            );
            if (recoverableOrder && recoverableOrder.verifiedAtMs && recoverableOrder.unlockAtMs) {
              const recovered: VerificationTimerState = {
                hasClickedGroupLink: true,
                isGroupVerified: true,
                verifiedAtMs: recoverableOrder.verifiedAtMs,
                unlockAtMs: recoverableOrder.unlockAtMs,
                robloxUsername: recoverableOrder.robloxUsername || 'Verified Member',
                robloxUserId: recoverableOrder.robloxUserId ?? null,
              };
              setTimerState(recovered);
              saveTimerState(activeSession, recovered);
              persistUserVerificationTimer(activeSession, recovered);
              setRemainingSeconds(
                Math.max(0, Math.ceil((recovered.unlockAtMs - Date.now()) / 1000))
              );
            }
          }
        } else if (currentTs.verifiedAtMs) {
          const mapTimer =
            syncedActiveUser?.verifiedRobloxTimers?.[
              currentTs.robloxUsername.trim().toLowerCase()
            ];
          const matchedSrv = sortedOrders.find(
            (o) =>
              o.userEmail.toLowerCase() === activeSession.email.toLowerCase() &&
              o.verifiedAtMs === currentTs.verifiedAtMs
          );
          const remoteUnlockMs =
            matchedSrv &&
            typeof matchedSrv.unlockAtMs === 'number' &&
            matchedSrv.unlockAtMs <= Date.now()
              ? matchedSrv.unlockAtMs
              : mapTimer?.isGroupVerified &&
                mapTimer.verifiedAtMs === currentTs.verifiedAtMs &&
                mapTimer.unlockAtMs <= Date.now()
              ? mapTimer.unlockAtMs
              : srvTimer?.isGroupVerified &&
                srvTimer.verifiedAtMs === currentTs.verifiedAtMs &&
                srvTimer.unlockAtMs <= Date.now()
              ? srvTimer.unlockAtMs
              : null;
          if (remoteUnlockMs !== null && currentTs.unlockAtMs > Date.now()) {
            const unlockedState: VerificationTimerState = {
              ...currentTs,
              unlockAtMs: remoteUnlockMs,
            };
            setTimerState(unlockedState);
            saveTimerState(activeSession, unlockedState);
            persistUserVerificationTimer(activeSession, unlockedState);
            setRemainingSeconds(0);
          }
        }
      }

      // Sync packages safely with timestamp & dirty tracking (never resurrect deleted packages from cold device defaults)
      const defaultIds = new Set(DEFAULT_ROBUX_PACKAGES.map((p) => p.id));
      const serverPkgsTs = Number(serverData.packagesUpdatedAtMs) || 0;
      serverPackagesUpdatedAtRef.current = serverPkgsTs;
      if (
        serverPkgsTs > 0 &&
        Array.isArray(serverData.deletedPackageIds) &&
        serverData.deletedPackageIds.length > 0
      ) {
        markPackageIdsDeleted(serverData.deletedPackageIds);
      }
      const dirtyPkgIds = loadDirtyPackageIds();
      const deletedPkgIds = loadDeletedPackageIds();
      const localPackages = loadPackages();
      const serverPackagesRaw = Array.isArray(serverData.packages)
        ? serverData.packages
        : [];

      // If any package was explicitly deleted locally or belongs to legacy removed categories, propagate deletion to server
      if (sessionRef.current?.role === 'admin' && adminTokenRef.current) {
        for (const sp of serverPackagesRaw) {
          if (deletedPkgIds.has(sp.id) || isLegacyRemovedPackage(sp)) {
            await fetch(`/api/packages/${encodeURIComponent(sp.id)}`, {
              method: 'DELETE',
              headers: getAdminAuthHeaders(false),
            }).catch(() => {});
          }
        }
      }

      const serverPackages = serverPackagesRaw.filter(
        (sp) =>
          !deletedPkgIds.has(sp.id) &&
          !inFlightDeletedPackageIdsRef.current.has(sp.id) &&
          !isLegacyRemovedPackage(sp)
      );
      const serverPkgMap = new Map<string, RobuxPackage>();
      for (const sp of serverPackages) {
        serverPkgMap.set(sp.id, sp);
      }

      // Push genuinely dirty/edited or new catalog packages that are missing on server (Admin only)
      const packagesToPush =
        sessionRef.current?.role === 'admin' && adminTokenRef.current
          ? localPackages.filter((lp) => {
              if (
                deletedPkgIds.has(lp.id) ||
                inFlightDeletedPackageIdsRef.current.has(lp.id) ||
                isLegacyRemovedPackage(lp)
              ) {
                return false;
              }
              const onServer = serverPkgMap.get(lp.id);
              if (dirtyPkgIds.has(lp.id)) return true;
              if (!onServer) return !defaultIds.has(lp.id) || !isRobuxCategory(lp.category);
              return (lp.updatedAtMs ?? 0) > (onServer.updatedAtMs ?? 0);
            })
          : [];

      for (const mp of packagesToPush) {
        try {
          const postRes = await fetch('/api/packages', {
            method: 'POST',
            headers: getAdminAuthHeaders(),
            body: JSON.stringify(mp),
          });
          if (postRes.ok) {
            markPackageIdPushed(mp.id);
            clearPackageIdDirty(mp.id);
          }
        } catch {
          // retry next sync
        }
      }

      const currentPersistence = serverData.persistenceMode ?? persistenceModeRef.current;
      const shouldAdoptServerPackages =
        cloudPackagesCountRef.current === 0 ||
        (currentPersistence !== 'ephemeral-tmp' &&
          serverPkgsTs > cloudPackagesMaxTsRef.current);

      if (shouldAdoptServerPackages) {
        const mergedPkgMap = new Map<string, RobuxPackage>();
        for (const sp of serverPackages) {
          mergedPkgMap.set(sp.id, sp);
        }
        for (const def of DEFAULT_ROBUX_PACKAGES) {
          if (
            !isRobuxCategory(def.category) &&
            !mergedPkgMap.has(def.id) &&
            !deletedPkgIds.has(def.id) &&
            !inFlightDeletedPackageIdsRef.current.has(def.id)
          ) {
            mergedPkgMap.set(def.id, def);
          }
        }
        for (const lp of localPackages) {
          if (
            !deletedPkgIds.has(lp.id) &&
            !inFlightDeletedPackageIdsRef.current.has(lp.id) &&
            !isLegacyRemovedPackage(lp) &&
            (dirtyPkgIds.has(lp.id) || inFlightPackageIdsRef.current.has(lp.id))
          ) {
            mergedPkgMap.set(lp.id, lp);
          }
        }
        const mergedPackages = Array.from(mergedPkgMap.values()).sort(
          (a, b) => a.robux - b.robux
        );
        if (mergedPackages.length > 0) {
          setPackages(mergedPackages);
          savePackages(mergedPackages);
        }
      }

      if (
        !inFlightGroupSettingsRef.current &&
        !isGroupSettingsDirty() &&
        serverData.groupSettings &&
        typeof serverData.groupSettings.groupId === 'number' &&
        serverData.groupSettings.groupUrl
      ) {
        const serverTs = serverData.groupSettings.updatedAtMs ?? 0;
        const isStaleDefaultAfterCloud = cloudSettingsReceivedRef.current && serverTs === 0;
        if (!isStaleDefaultAfterCloud && serverTs >= latestGroupSettingsTsRef.current) {
          latestGroupSettingsTsRef.current = serverTs;
          setGroupSettings(serverData.groupSettings);
          saveGroupSettings(serverData.groupSettings);
        }
      }
    } catch {
      // Keep localStorage fallback cleanly if offline
    } finally {
      isSyncingRef.current = false;
    }

    if (!isFlushingPendingCloudRef.current) {
      const queuedCloudOrders = loadPendingCloudOrders();
      if (queuedCloudOrders.length > 0) {
        isFlushingPendingCloudRef.current = true;
        try {
          for (const queued of queuedCloudOrders) {
            try {
              const writtenId = await upsertStoreOrder(queued, {
                isAdminMode: isCloudConnectedRef.current,
                mode: queued.status === 'Waiting' ? 'create' : 'update',
              });
              dequeuePendingCloudOrder(queued.id);
              if (writtenId) markOrderIdPushed(writtenId);
            } catch {
              // Retain in queue for next sync attempt
            }
          }
        } finally {
          isFlushingPendingCloudRef.current = false;
        }
      }
    }
  }, [getAdminAuthHeaders, getCustomerAuthHeaders, persistUserVerificationTimer]);

  const applyLiveOrderUpsert = useCallback((rawOrder: OrderRecord) => {
    if (!rawOrder || !rawOrder.id) return;
    const deleted = loadDeletedOrderIds();
    if (deleted.has(rawOrder.id) || inFlightDeletedOrderIdsRef.current.has(rawOrder.id)) {
      return;
    }
    const normalized: OrderRecord = {
      ...rawOrder,
      status: normalizeOrderStatus(rawOrder.status),
      priceBdt: Number(rawOrder.priceBdt) || 0,
      robuxAmount: Number(rawOrder.robuxAmount) || 0,
      paymentVerified: Boolean(rawOrder.paymentVerified),
    };
    markOrderIdPushed(normalized.id);
    syncEpochRef.current += 1;

    setOrders((prev) => {
      const byId = new Map<string, OrderRecord>();
      for (const ord of prev) {
        if (!deleted.has(ord.id) && !inFlightDeletedOrderIdsRef.current.has(ord.id)) {
          byId.set(ord.id, ord);
        }
      }
      const existing = byId.get(normalized.id);
      byId.set(
        normalized.id,
        existing ? pickFresherOrder(existing, normalized) : normalized
      );
      const next = deduplicateSupersededWaitingOrders(
        Array.from(byId.values()).sort(
          (a, b) =>
            new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        ),
        sessionRef.current?.role === 'admin' && isCloudConnectedRef.current
      );
      ordersRef.current = next;
      saveOrders(next);
      return next;
    });

    if (
      sessionRef.current?.role === 'admin' &&
      isCloudConnectedRef.current &&
      !cloudOrderIdsRef.current.has(normalized.id)
    ) {
      void upsertStoreOrder(normalized).catch(() => {});
    }
  }, []);

  const applyLiveOrderDeleted = useCallback((orderId: string) => {
    if (!orderId) return;
    markOrderIdDeleted(orderId);
    syncEpochRef.current += 1;
    setOrders((prev) => {
      const next = prev.filter((o) => o.id !== orderId);
      ordersRef.current = next;
      saveOrders(next);
      return next;
    });
  }, []);

  const applyLiveUserUpsert = useCallback((rawUser: RegisteredUser) => {
    if (!rawUser || !rawUser.email) return;
    const cleanEmail = rawUser.email.trim().toLowerCase();
    setUsers((prev) => {
      const idx = prev.findIndex(
        (u) => u.id === rawUser.id || u.email.trim().toLowerCase() === cleanEmail
      );
      const next =
        idx >= 0
          ? prev.map((u, i) =>
              i === idx ? mergeRegisteredUserRecords(u, rawUser) : u
            )
          : [rawUser, ...prev];
      usersRef.current = next;
      saveUsers(next);
      return next;
    });
  }, []);

  const syncOrdersFastFromServer = useCallback(async () => {
    if (
      sessionRef.current?.role !== 'admin' ||
      !adminTokenRef.current ||
      isFastSyncingOrdersRef.current
    ) {
      return;
    }
    isFastSyncingOrdersRef.current = true;
    const startEpoch = syncEpochRef.current;
    try {
      const res = await fetch('/api/orders/live', {
        cache: 'no-store',
        headers: getAdminAuthHeaders(false),
      });
      if (!res.ok) return;
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        orders?: OrderRecord[];
        deletedOrderIds?: string[];
        verifiedPayments?: VerifiedPaymentRecord[];
        paymentSecurityLogs?: PaymentSecurityLog[];
      } | null;
      if (!data || !data.ok) return;

      if (Array.isArray(data.deletedOrderIds) && data.deletedOrderIds.length > 0) {
        markOrderIdsDeleted(data.deletedOrderIds);
      }
      if (Array.isArray(data.verifiedPayments)) {
        setVerifiedPayments((prev) =>
          mergeVerifiedPaymentLists(
            data.verifiedPayments || [],
            prev,
            inFlightDeletedPaymentIdsRef.current
          )
        );
      }
      if (Array.isArray(data.paymentSecurityLogs)) {
        setPaymentSecurityLogs(data.paymentSecurityLogs);
      }

      if (Array.isArray(data.orders)) {
        const deletedIds = loadDeletedOrderIds();
        const byId = new Map<string, OrderRecord>();
        const mergeCandidate = (candidate: OrderRecord) => {
          if (
            deletedIds.has(candidate.id) ||
            inFlightDeletedOrderIdsRef.current.has(candidate.id)
          ) {
            return;
          }
          const existing = byId.get(candidate.id);
          byId.set(
            candidate.id,
            existing ? pickFresherOrder(existing, candidate) : candidate
          );
        };

        for (const rawOrd of data.orders) {
          if (
            deletedIds.has(rawOrd.id) ||
            inFlightDeletedOrderIdsRef.current.has(rawOrd.id)
          ) {
            continue;
          }
          const normalized: OrderRecord = {
            ...rawOrd,
            status: normalizeOrderStatus(rawOrd.status),
            priceBdt: Number(rawOrd.priceBdt) || 0,
            robuxAmount: Number(rawOrd.robuxAmount) || 0,
            paymentVerified: Boolean(rawOrd.paymentVerified),
          };
          markOrderIdPushed(normalized.id);
          mergeCandidate(normalized);
        }

        const currentOrders =
          syncEpochRef.current !== startEpoch ? loadOrders() : ordersRef.current;
        for (const lo of currentOrders) {
          if (deletedIds.has(lo.id) || inFlightDeletedOrderIdsRef.current.has(lo.id)) {
            continue;
          }
          if (inFlightOrderIdsRef.current.has(lo.id) || !byId.has(lo.id)) {
            mergeCandidate(lo);
          } else if (byId.has(lo.id)) {
            byId.set(lo.id, pickFresherOrder(lo, byId.get(lo.id)!));
          }
        }

        const sorted = deduplicateSupersededWaitingOrders(
          Array.from(byId.values()).sort(
            (a, b) =>
              new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
          ),
          isCloudConnectedRef.current
        );
        ordersRef.current = sorted;
        setOrders(sorted);
        saveOrders(sorted);
      }
    } catch {
      // Ignore transient offline errors
    } finally {
      isFastSyncingOrdersRef.current = false;
    }
  }, [getAdminAuthHeaders]);

  useEffect(() => {
    void syncFromServer();

    const handleStorageChange = () => {
      const deleted = loadDeletedOrderIds();
      setPackages(loadPackages());
      setOrders(loadOrders().filter((o) => !deleted.has(o.id)));
      setUsers(loadUsers());
      setGroupSettings(loadGroupSettings());
    };

    const handleFocus = () => {
      handleStorageChange();
      if (sessionRef.current?.role === 'admin' && adminTokenRef.current) {
        void syncOrdersFastFromServer();
      }
      void syncFromServer();
    };

    window.addEventListener('storage', handleStorageChange);
    window.addEventListener('focus', handleFocus);
    return () => {
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener('focus', handleFocus);
    };
  }, [syncFromServer, syncOrdersFastFromServer]);

  useEffect(() => {
    if (session) {
      void syncFromServer();
    }
    const poll = window.setInterval(
      () => {
        void syncFromServer();
      },
      isAdmin ? 8000 : session ? 5000 : 10000
    );
    return () => window.clearInterval(poll);
  }, [session, isAdmin, syncFromServer]);

  // Real-time Admin Push Stream (SSE + BroadcastChannel + 2s lightweight /api/orders/live polling)
  useEffect(() => {
    if (!isAdmin || !adminToken) return;

    void syncOrdersFastFromServer();

    // 1. Instant same-browser tab/window channel
    let bc: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        bc = new BroadcastChannel(LIVE_SYNC_CHANNEL_NAME);
        bc.onmessage = (event: MessageEvent<LiveSyncMessage>) => {
          const msg = event.data;
          if (!msg || typeof msg !== 'object') return;
          if (msg.type === 'order_upsert' && msg.order) {
            applyLiveOrderUpsert(msg.order);
          } else if (msg.type === 'order_deleted' && msg.id) {
            applyLiveOrderDeleted(msg.id);
          } else if (msg.type === 'user_upsert' && msg.user) {
            applyLiveUserUpsert(msg.user);
          }
        };
      } catch {
        bc = null;
      }
    }

    // 2. Real-time Express SSE stream authenticated with Bearer header (gracefully skips on serverless)
    let cancelled = false;
    let activeAbort: AbortController | null = null;
    let reconnectTimer: number | null = null;
    let reconnectDelayMs = 1000;

    const dispatchSseEvent = (eventType: string, rawData: string) => {
      if (!rawData) return;
      try {
        const parsed = JSON.parse(rawData) as {
          order?: OrderRecord;
          id?: string;
          deletedOrderIds?: string[];
          entry?: VerifiedPaymentRecord;
          user?: RegisteredUser;
        };
        if (eventType === 'order_upsert' && parsed.order) {
          applyLiveOrderUpsert(parsed.order);
        } else if (eventType === 'order_deleted' && parsed.id) {
          if (Array.isArray(parsed.deletedOrderIds)) {
            markOrderIdsDeleted(parsed.deletedOrderIds);
          }
          applyLiveOrderDeleted(parsed.id);
        } else if (eventType === 'payment_upsert' && parsed.entry) {
          setVerifiedPayments((prev) =>
            mergeVerifiedPaymentLists(
              [parsed.entry!],
              prev,
              inFlightDeletedPaymentIdsRef.current
            )
          );
        } else if (eventType === 'user_upsert' && parsed.user) {
          applyLiveUserUpsert(parsed.user);
        }
      } catch {
        // Ignore malformed SSE payload
      }
    };

    const connectSseStream = async () => {
      if (cancelled || !adminTokenRef.current) return;
      activeAbort = new AbortController();
      try {
        const res = await fetch('/api/admin/events', {
          method: 'GET',
          headers: {
            Accept: 'text/event-stream',
            Authorization: `Bearer ${adminTokenRef.current}`,
          },
          cache: 'no-store',
          signal: activeAbort.signal,
        });
        const contentType = res.headers.get('content-type') || '';
        if (!res.ok || !res.body || !contentType.includes('text/event-stream')) {
          return; // Serverless environment uses 2s fast /api/orders/live + Firestore realtime
        }
        reconnectDelayMs = 1000;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (!cancelled) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
          let sepIdx = buffer.indexOf('\n\n');
          while (sepIdx !== -1) {
            const rawBlock = buffer.slice(0, sepIdx);
            buffer = buffer.slice(sepIdx + 2);
            let eventType = 'message';
            const dataLines: string[] = [];
            for (const line of rawBlock.split('\n')) {
              if (!line || line.startsWith(':')) continue;
              if (line.startsWith('event:')) {
                eventType = line.slice(6).trim();
              } else if (line.startsWith('data:')) {
                dataLines.push(line.slice(5).trim());
              }
            }
            if (dataLines.length > 0) {
              dispatchSseEvent(eventType, dataLines.join('\n'));
            }
            sepIdx = buffer.indexOf('\n\n');
          }
        }
      } catch {
        // Reconnect below unless unmounted
      }
      if (!cancelled) {
        reconnectTimer = window.setTimeout(() => {
          reconnectDelayMs = Math.min(5000, reconnectDelayMs * 2);
          void connectSseStream();
        }, reconnectDelayMs);
      }
    };

    void connectSseStream();

    // 3. Ultra-fast 2s lightweight /api/orders/live sync while Admin tab is active
    const fastPoll = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') {
        void syncOrdersFastFromServer();
      }
    }, 2000);

    const onWakeSync = () => {
      if (document.visibilityState === 'visible') {
        void syncOrdersFastFromServer();
      }
    };
    window.addEventListener('focus', onWakeSync);
    document.addEventListener('visibilitychange', onWakeSync);

    return () => {
      cancelled = true;
      activeAbort?.abort();
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
      }
      window.clearInterval(fastPoll);
      window.removeEventListener('focus', onWakeSync);
      document.removeEventListener('visibilitychange', onWakeSync);
      bc?.close();
    };
  }, [
    isAdmin,
    adminToken,
    syncOrdersFastFromServer,
    applyLiveOrderUpsert,
    applyLiveOrderDeleted,
    applyLiveUserUpsert,
  ]);

  // Cloud Firestore real-time persistence subscriptions (Cloud-first merge, never overwrite newer Cloud state with cold device defaults)
  const syncAllToFirestore = useCallback(async () => {
    if (!isCloudConnectedRef.current) return;
    setIsSyncingCloud(true);
    try {
      const [cloudSettings, cloudPkgs, cloudOrders, cloudUsers, cloudVerifiedPayments] = await Promise.all([
        fetchStoreSettingsFromServer().catch(() => null),
        fetchStorePackagesFromServer().catch(() => [] as RobuxPackage[]),
        fetchStoreOrdersFromServer().catch(() => [] as OrderRecord[]),
        fetchStoreUsersFromServer().catch(() => [] as RegisteredUser[]),
        fetchVerifiedPaymentsFromServer().catch(() => [] as VerifiedPaymentRecord[]),
      ]);

      // 1. Group Settings: push dirty/newer local settings first; otherwise adopt cloud settings
      if (!inFlightGroupSettingsRef.current) {
        const localSettings = groupSettingsRef.current;
        const localTs = localSettings.updatedAtMs ?? 0;
        const cloudTs = cloudSettings?.updatedAtMs ?? 0;
        const dirtyGroup = isGroupSettingsDirty();
        if (dirtyGroup || !cloudSettings || localTs > cloudTs) {
          await saveStoreGroupSettings(localSettings);
          setGroupSettingsDirty(false);
          cloudSettingsReceivedRef.current = true;
          latestGroupSettingsTsRef.current = Math.max(localTs, Date.now());
        } else if (cloudSettings && (localTs === 0 || cloudTs >= localTs)) {
          cloudSettingsReceivedRef.current = true;
          latestGroupSettingsTsRef.current = cloudTs;
          setGroupSettings(cloudSettings);
          saveGroupSettings(cloudSettings);
        }
      }

      // 2. Packages: push dirty/edited/deleted local changes to Cloud first; otherwise adopt Cloud catalog
      const deletedPkgIds = loadDeletedPackageIds();
      const dirtyPkgIds = loadDirtyPackageIds();
      const pushedPkgIds = loadPushedPackageIds();
      const defaultPkgIds = new Set(DEFAULT_ROBUX_PACKAGES.map((p) => p.id));

      if (cloudPkgs.length > 0) {
        for (const cp of cloudPkgs) {
          if (
            deletedPkgIds.has(cp.id) ||
            inFlightDeletedPackageIdsRef.current.has(cp.id) ||
            isLegacyRemovedPackage(cp)
          ) {
            await removeStorePackage(cp.id).catch(() => {});
          }
        }

        const activeCloudPkgs = cloudPkgs.filter(
          (cp) =>
            !deletedPkgIds.has(cp.id) &&
            !inFlightDeletedPackageIdsRef.current.has(cp.id) &&
            !isLegacyRemovedPackage(cp)
        );
        cloudPackagesCountRef.current = activeCloudPkgs.length;
        cloudPackagesMaxTsRef.current = activeCloudPkgs.reduce(
          (max, p) => Math.max(max, p.updatedAtMs ?? 0),
          0
        );

        const mergedPkgMap = new Map<string, RobuxPackage>();
        for (const cp of activeCloudPkgs) {
          mergedPkgMap.set(cp.id, cp);
          markPackageIdPushed(cp.id);
        }

        // Ensure v3 All Games catalog items exist in Cloud unless explicitly deleted
        const allGamesDefaultsToSeed = DEFAULT_ROBUX_PACKAGES.filter(
          (def) =>
            !isRobuxCategory(def.category) &&
            !mergedPkgMap.has(def.id) &&
            !deletedPkgIds.has(def.id) &&
            !inFlightDeletedPackageIdsRef.current.has(def.id)
        );

        const packagesToPushToCloud = [
          ...packagesRef.current.filter((lp) => {
            if (
              deletedPkgIds.has(lp.id) ||
              inFlightDeletedPackageIdsRef.current.has(lp.id) ||
              isLegacyRemovedPackage(lp)
            ) {
              return false;
            }
            const cp = mergedPkgMap.get(lp.id);
            if (dirtyPkgIds.has(lp.id) || inFlightPackageIdsRef.current.has(lp.id)) {
              return true;
            }
            if (!cp) {
              return (!defaultPkgIds.has(lp.id) || !isRobuxCategory(lp.category)) && !pushedPkgIds.has(lp.id);
            }
            return (lp.updatedAtMs ?? 0) > (cp.updatedAtMs ?? 0);
          }),
          ...allGamesDefaultsToSeed.filter(
            (def) => !packagesRef.current.some((lp) => lp.id === def.id)
          ),
        ];

        for (const up of packagesToPushToCloud) {
          mergedPkgMap.set(up.id, up);
          try {
            await upsertStorePackage(up);
            markPackageIdPushed(up.id);
            clearPackageIdDirty(up.id);
          } catch {
            // Keep dirty flag so Admin can retry
          }
        }
        const mergedPkgs = Array.from(mergedPkgMap.values()).sort(
          (a, b) => a.robux - b.robux
        );
        if (mergedPkgs.length > 0) {
          setPackages(mergedPkgs);
          savePackages(mergedPkgs);
        }
      } else {
        for (const pkg of packagesRef.current) {
          if (
            !deletedPkgIds.has(pkg.id) &&
            !inFlightDeletedPackageIdsRef.current.has(pkg.id) &&
            !isLegacyRemovedPackage(pkg)
          ) {
            try {
              await upsertStorePackage(pkg);
              markPackageIdPushed(pkg.id);
              clearPackageIdDirty(pkg.id);
            } catch {
              // Keep dirty flag
            }
          }
        }
      }

      // 3. Orders: merge cloud orders first before pushing local orders missing from cloud
      const deletedOrders = loadDeletedOrderIds();
      const byOrderId = new Map<string, OrderRecord>();
      const seenCloudOrderIds = new Set<string>();
      for (const co of cloudOrders) {
        if (deletedOrders.has(co.id) || inFlightDeletedOrderIdsRef.current.has(co.id)) {
          void removeStoreOrder(co.id).catch(() => {});
          void removePublicFeedItem(co.id).catch(() => {});
          continue;
        }
        seenCloudOrderIds.add(co.id);
        byOrderId.set(co.id, co);
        markOrderIdPushed(co.id);
      }
      cloudOrderIdsRef.current = seenCloudOrderIds;

      const localOrdersToPush: OrderRecord[] = [];
      for (const lo of ordersRef.current) {
        if (deletedOrders.has(lo.id) || inFlightDeletedOrderIdsRef.current.has(lo.id)) {
          continue;
        }
        if (!byOrderId.has(lo.id) || inFlightOrderIdsRef.current.has(lo.id)) {
          byOrderId.set(lo.id, lo);
          localOrdersToPush.push(lo);
        }
      }

      const mergedOrders = deduplicateSupersededWaitingOrders(
        Array.from(byOrderId.values()).sort(
          (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        ),
        true
      );
      setOrders(mergedOrders);
      saveOrders(mergedOrders);

      const activeMergedIds = new Set(mergedOrders.map((o) => o.id));
      for (const ord of localOrdersToPush) {
        if (!activeMergedIds.has(ord.id)) continue;
        await upsertStoreOrder(ord).catch(() => {});
        markOrderIdPushed(ord.id);
      }

      for (const ord of mergedOrders) {
        if (
          ord.status === 'Pending' ||
          ord.status === 'Approved' ||
          ord.status === 'Completed'
        ) {
          await upsertPublicFeedItem(ord).catch(() => {});
        }
        if (ord.transactionId && ord.status !== 'Waiting' && ord.status !== 'Cancelled') {
          const normMethod: 'Nagad' | 'Rocket' | 'bKash' =
            ord.paymentMethod.toLowerCase().includes('rocket')
              ? 'Rocket'
              : ord.paymentMethod.toLowerCase().includes('bkash')
              ? 'bKash'
              : 'Nagad';
          await reserveUniqueTrxIdInFirestore({
            trxId: ord.transactionId,
            method: normMethod,
            orderId: ord.id,
            orderNumber: ord.orderNumber,
            userEmail: ord.userEmail,
            amountBdt: ord.priceBdt,
            status: ord.paymentFlag
              ? 'flagged_mismatch'
              : ord.paymentVerified || ord.status === 'Approved' || ord.status === 'Completed'
              ? 'verified_approved'
              : 'reserved_pending',
            usedAt: ord.confirmedAt || ord.createdAt,
          }).catch(() => {});
        }
      }
      for (const logItem of paymentSecurityLogsRef.current.slice(0, 60)) {
        await upsertPaymentSecurityLog(logItem).catch(() => {});
      }

      // 4. Customer Directory: merge Firestore /storeUsers with API/local users
      const userByEmailMap = new Map<string, RegisteredUser>();
      for (const cu of cloudUsers) {
        const key = cu.email.trim().toLowerCase();
        if (!key) continue;
        userByEmailMap.set(key, cu);
      }
      const usersToPushToCloud: RegisteredUser[] = [];
      for (const lu of usersRef.current) {
        const key = lu.email.trim().toLowerCase();
        if (!key) continue;
        const existingCloud = userByEmailMap.get(key);
        if (!existingCloud) {
          userByEmailMap.set(key, { ...lu, password: '' });
          usersToPushToCloud.push(lu);
        } else {
          const mergedUser = mergeRegisteredUserRecords(existingCloud, lu);
          userByEmailMap.set(key, mergedUser);
          if ((lu.updatedAtMs || 0) > (existingCloud.updatedAtMs || 0)) {
            usersToPushToCloud.push(mergedUser);
          }
        }
      }
      const mergedCloudUsers = Array.from(userByEmailMap.values()).sort(
        (a, b) =>
          new Date(b.lastSignedInAt || b.createdAt).getTime() -
          new Date(a.lastSignedInAt || a.createdAt).getTime()
      );
      if (mergedCloudUsers.length > 0) {
        setUsers(mergedCloudUsers);
        saveUsers(mergedCloudUsers);
      }
      for (const uPush of usersToPushToCloud) {
        await upsertStoreUser(uPush, { isAdminMode: true }).catch(() => {});
      }

      // 5. Verified MFS Payment Receipts Ledger: merge Firestore /verifiedPayments with local/API entries
      const mergedVerified = mergeVerifiedPaymentLists(
        cloudVerifiedPayments,
        verifiedPaymentsRef.current,
        inFlightDeletedPaymentIdsRef.current
      );
      setVerifiedPayments(mergedVerified);
      const cloudVerifiedByKey = new Map(
        cloudVerifiedPayments.map((cp) => [cp.trxId.trim().toUpperCase() || cp.id, cp])
      );
      for (const vp of mergedVerified.slice(0, 120)) {
        const key = vp.trxId.trim().toUpperCase() || vp.id;
        const existingCloudVp = cloudVerifiedByKey.get(key);
        if (
          !existingCloudVp ||
          (vp.usedByOrderId && existingCloudVp.usedByOrderId !== vp.usedByOrderId) ||
          (vp.senderPhone && existingCloudVp.senderPhone !== vp.senderPhone)
        ) {
          await upsertVerifiedPayment(vp).catch(() => {});
        }
      }
    } catch {
      // Handled via handleFirestoreError logs
    } finally {
      setIsSyncingCloud(false);
    }
  }, []);

  const refreshOrdersFromCloud = useCallback(async () => {
    if (!isAdmin || !isCloudConnectedRef.current || isRefreshingCloudOrdersRef.current) {
      return;
    }
    isRefreshingCloudOrdersRef.current = true;
    try {
      const [cloudOrders, cloudUsers, cloudVerifiedPayments] = await Promise.all([
        fetchStoreOrdersFromServer().catch(() => null),
        fetchStoreUsersFromServer().catch(() => null),
        fetchVerifiedPaymentsFromServer().catch(() => null),
      ]);

      if (cloudOrders) {
        syncEpochRef.current += 1;
        const deletedIds = loadDeletedOrderIds();
        const seenCloudIds = new Set<string>();
        const byId = new Map<string, OrderRecord>();
        for (const co of cloudOrders) {
          if (deletedIds.has(co.id) || inFlightDeletedOrderIdsRef.current.has(co.id)) {
            void removeStoreOrder(co.id).catch(() => {});
            void removePublicFeedItem(co.id).catch(() => {});
            continue;
          }
          seenCloudIds.add(co.id);
          byId.set(co.id, co);
          markOrderIdPushed(co.id);
        }
        cloudOrderIdsRef.current = seenCloudIds;
        for (const lo of ordersRef.current) {
          if (deletedIds.has(lo.id) || inFlightDeletedOrderIdsRef.current.has(lo.id)) {
            continue;
          }
          if (inFlightOrderIdsRef.current.has(lo.id) || !byId.has(lo.id)) {
            byId.set(lo.id, lo);
          }
        }
        const mergedOrders = deduplicateSupersededWaitingOrders(
          Array.from(byId.values()).sort(
            (a, b) =>
              new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
          ),
          true
        );
        setOrders(mergedOrders);
        saveOrders(mergedOrders);
      }

      if (cloudUsers) {
        const byEmail = new Map<string, RegisteredUser>();
        for (const cu of cloudUsers) {
          const key = cu.email.trim().toLowerCase();
          if (!key) continue;
          byEmail.set(key, cu);
        }
        for (const lu of usersRef.current) {
          const key = lu.email.trim().toLowerCase();
          if (!key) continue;
          const existing = byEmail.get(key);
          byEmail.set(
            key,
            existing ? mergeRegisteredUserRecords(existing, lu) : { ...lu, password: '' }
          );
        }
        const mergedUsers = Array.from(byEmail.values()).sort(
          (a, b) =>
            new Date(b.lastSignedInAt || b.createdAt).getTime() -
            new Date(a.lastSignedInAt || a.createdAt).getTime()
        );
        if (mergedUsers.length > 0) {
          setUsers(mergedUsers);
          saveUsers(mergedUsers);
        }
      }

      if (cloudVerifiedPayments) {
        setVerifiedPayments((prev) =>
          mergeVerifiedPaymentLists(
            cloudVerifiedPayments,
            prev,
            inFlightDeletedPaymentIdsRef.current
          )
        );
      }
    } finally {
      isRefreshingCloudOrdersRef.current = false;
    }
  }, [isAdmin]);

  useEffect(() => {
    let active = true;
    void (async () => {
      const redirectResult = await completeGoogleRedirectResult();
      if (!active || !redirectResult?.user) return;

      const {
        user: fbUser,
        intent,
        isReturningCloudUser,
        pendingCheckout,
      } = redirectResult;
      const shouldExchangeCustomer =
        intent === 'customer' ||
        (!intent && sessionRef.current?.role !== 'admin');
      if (!shouldExchangeCustomer) return;

      try {
        let firebaseIdToken = await fbUser.getIdToken();
        const exchangeWithServer = async (idToken: string) =>
          fetch('/api/users/google', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              firebaseIdToken: idToken,
              isReturningUser: isReturningCloudUser,
            }),
          });

        let res = await exchangeWithServer(firebaseIdToken);
        if (res.status === 401) {
          firebaseIdToken = await fbUser.getIdToken(true);
          res = await exchangeWithServer(firebaseIdToken);
        }

        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          user?: RegisteredUser;
          token?: string;
          error?: string;
        };
        if (!active) return;

        if (!res.ok || !data.ok || !data.user || !data.token) {
          if (data.error) {
            handleOpenAuth('signin', data.error);
          }
          return;
        }

        handleUserSignInRef.current?.(data.user, data.token, pendingCheckout);
      } catch {
        if (active) {
          handleOpenAuth(
            'signin',
            'Unable to finish Google Sign-In. Please try again.'
          );
        }
      }
    })();

    const unsubAuth = subscribeFirebaseAuth((user) => {
      setFirebaseUser(user);
    });
    return () => {
      active = false;
      unsubAuth();
    };
  }, []);

  useEffect(() => {
    const unsubPkgs = subscribeStorePackages(
      (cloudPackages) => {
        cloudPackagesCountRef.current = cloudPackages.length;
        const cloudMaxTs = cloudPackages.reduce(
          (max, p) => Math.max(max, p.updatedAtMs ?? 0),
          0
        );
        cloudPackagesMaxTsRef.current = cloudMaxTs;
        if (cloudPackages.length === 0) return;

        if (
          persistenceModeRef.current !== 'ephemeral-tmp' &&
          serverPackagesUpdatedAtRef.current > cloudMaxTs
        ) {
          return;
        }

        const deletedIds = loadDeletedPackageIds();
        const dirtyIds = loadDirtyPackageIds();
        const map = new Map<string, RobuxPackage>();
        for (const cp of cloudPackages) {
          if (
            !inFlightDeletedPackageIdsRef.current.has(cp.id) &&
            !deletedIds.has(cp.id) &&
            !isLegacyRemovedPackage(cp)
          ) {
            map.set(cp.id, cp);
            markPackageIdPushed(cp.id);
          }
        }
        for (const def of DEFAULT_ROBUX_PACKAGES) {
          if (
            !isRobuxCategory(def.category) &&
            !map.has(def.id) &&
            !deletedIds.has(def.id) &&
            !inFlightDeletedPackageIdsRef.current.has(def.id)
          ) {
            map.set(def.id, def);
          }
        }
        for (const lp of packagesRef.current) {
          if (
            !inFlightDeletedPackageIdsRef.current.has(lp.id) &&
            !deletedIds.has(lp.id) &&
            !isLegacyRemovedPackage(lp) &&
            (inFlightPackageIdsRef.current.has(lp.id) || dirtyIds.has(lp.id))
          ) {
            map.set(lp.id, lp);
          }
        }
        const next = Array.from(map.values()).sort((a, b) => a.robux - b.robux);
        if (next.length > 0) {
          setPackages(next);
          savePackages(next);
        }
      },
      (err) => {
        console.warn('Cloud package subscription warning:', err.message);
      }
    );

    const unsubSettings = subscribeStoreSettings(
      (cloudSettings) => {
        if (!cloudSettings || inFlightGroupSettingsRef.current || isGroupSettingsDirty()) return;
        cloudSettingsReceivedRef.current = true;
        const cloudTs = cloudSettings.updatedAtMs ?? 0;
        if (cloudTs < latestGroupSettingsTsRef.current) return;
        latestGroupSettingsTsRef.current = cloudTs;
        setGroupSettings(cloudSettings);
        saveGroupSettings(cloudSettings);
      },
      (err) => {
        console.warn('Cloud settings subscription warning:', err.message);
      }
    );

    const unsubPublicFeed = subscribePublicFeed((items) => {
      setPublicFeedItems(items);
    });

    return () => {
      unsubPkgs();
      unsubSettings();
      unsubPublicFeed();
    };
  }, []);

  useEffect(() => {
    if (!isAdmin || !isCloudConnected) return;
    void syncAllToFirestore();

    const unsubOrders = subscribeStoreOrders(
      (cloudOrders) => {
        syncEpochRef.current += 1;
        const deletedIds = loadDeletedOrderIds();
        const seenCloudIds = new Set<string>();
        const byId = new Map<string, OrderRecord>();
        const feedById = new Map(publicFeedItemsRef.current.map((f) => [f.id, f]));
        for (const co of cloudOrders) {
          if (deletedIds.has(co.id) || inFlightDeletedOrderIdsRef.current.has(co.id)) {
            // Purge previously deleted orders from Firestore permanently so they never come back
            void removeStoreOrder(co.id).catch(() => {});
            void removePublicFeedItem(co.id).catch(() => {});
            continue;
          }
          seenCloudIds.add(co.id);
          byId.set(co.id, co);
          markOrderIdPushed(co.id);

          if (
            (co.status === 'Pending' || co.status === 'Approved' || co.status === 'Completed') &&
            co.priceBdt > 0
          ) {
            const existingFeed = feedById.get(co.id);
            if (!existingFeed || existingFeed.status !== co.status) {
              void upsertPublicFeedItem(co).catch(() => {});
            }
          } else if (co.status === 'Cancelled' && feedById.has(co.id)) {
            void removePublicFeedItem(co.id).catch(() => {});
          }
        }
        cloudOrderIdsRef.current = seenCloudIds;
        for (const lo of ordersRef.current) {
          if (deletedIds.has(lo.id) || inFlightDeletedOrderIdsRef.current.has(lo.id)) {
            continue;
          }
          if (inFlightOrderIdsRef.current.has(lo.id) || !byId.has(lo.id)) {
            byId.set(lo.id, lo);
          }
        }
        const merged = deduplicateSupersededWaitingOrders(
          Array.from(byId.values()).sort(
            (a, b) =>
              new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
          ),
          true
        );
        setOrders(merged);
        saveOrders(merged);
      },
      (err) => {
        console.warn('Cloud order subscription warning:', err.message);
        setCloudConnectError(
          err.message || 'Unable to read live orders from Cloud Database.'
        );
      }
    );

    const unsubSecurityLogs = subscribePaymentSecurityLogs(
      (cloudLogs) => {
        setPaymentSecurityLogs((prev) => {
          const byId = new Map<string, PaymentSecurityLog>();
          for (const item of cloudLogs) byId.set(item.id, item);
          for (const item of prev) {
            if (!byId.has(item.id)) byId.set(item.id, item);
          }
          return Array.from(byId.values())
            .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
            .slice(0, 250);
        });
      },
      (err) => {
        console.warn('Cloud security log subscription warning:', err.message);
      }
    );

    const unsubUsers = subscribeStoreUsers(
      (cloudUsers) => {
        const byEmail = new Map<string, RegisteredUser>();
        for (const cu of cloudUsers) {
          const key = cu.email.trim().toLowerCase();
          if (!key) continue;
          byEmail.set(key, cu);
        }
        for (const lu of usersRef.current) {
          const key = lu.email.trim().toLowerCase();
          if (!key) continue;
          const existing = byEmail.get(key);
          byEmail.set(key, existing ? mergeRegisteredUserRecords(existing, lu) : { ...lu, password: '' });
        }
        const merged = Array.from(byEmail.values()).sort(
          (a, b) =>
            new Date(b.lastSignedInAt || b.createdAt).getTime() -
            new Date(a.lastSignedInAt || a.createdAt).getTime()
        );
        setUsers(merged);
        saveUsers(merged);
      },
      (err) => {
        console.warn('Cloud customer directory subscription warning:', err.message);
      }
    );

    const unsubVerifiedPayments = subscribeVerifiedPayments(
      (cloudPayments) => {
        setVerifiedPayments((prev) =>
          mergeVerifiedPaymentLists(
            cloudPayments,
            prev,
            inFlightDeletedPaymentIdsRef.current
          )
        );
      },
      (err) => {
        console.warn('Cloud verified payments subscription warning:', err.message);
      }
    );

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        void refreshOrdersFromCloud();
      }
    };
    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);
    const cloudRefreshPoll = window.setInterval(() => {
      void refreshOrdersFromCloud();
    }, 12000);

    return () => {
      unsubOrders();
      unsubSecurityLogs();
      unsubUsers();
      unsubVerifiedPayments();
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      window.clearInterval(cloudRefreshPoll);
    };
  }, [isAdmin, isCloudConnected, syncAllToFirestore, refreshOrdersFromCloud]);

  // Automatic Admin cross-device reconciliation: match Pending orders with Cloud/SMS verified payments
  useEffect(() => {
    if (!isAdmin || verifiedPayments.length === 0 || orders.length === 0) return;

    const pendingCandidates = orders.filter(
      (ord) =>
        ord.status === 'Pending' &&
        !ord.paymentVerified &&
        !ord.paymentFlag &&
        Boolean(ord.transactionId?.trim()) &&
        !inFlightOrderIdsRef.current.has(ord.id) &&
        !inFlightReconcileOrderIdsRef.current.has(ord.id) &&
        !inFlightDeletedOrderIdsRef.current.has(ord.id)
    );
    if (pendingCandidates.length === 0) return;

    const receiptByTrx = new Map<string, VerifiedPaymentRecord>();
    for (const vp of verifiedPayments) {
      const key = vp.trxId.trim().toUpperCase();
      if (key && !receiptByTrx.has(key)) {
        receiptByTrx.set(key, vp);
      }
    }

    const matches: { order: OrderRecord; receipt: VerifiedPaymentRecord }[] = [];
    for (const ord of pendingCandidates) {
      const cleanTrx = String(ord.transactionId || '').trim().toUpperCase();
      const receipt = receiptByTrx.get(cleanTrx);
      if (!receipt) continue;
      if (receipt.usedByOrderId && receipt.usedByOrderId !== ord.orderNumber) {
        continue;
      }
      matches.push({ order: ord, receipt });
    }
    if (matches.length === 0) return;

    for (const { order, receipt } of matches) {
      inFlightReconcileOrderIdsRef.current.add(order.id);
      void (async () => {
        try {
          const orderMethod = detectClientWallet(order.paymentMethod);
          const methodMatches = orderMethod === receipt.method;
          const amountMatches = clientAmountsMatchExact(receipt.amountBdt, order.priceBdt);
          const senderMismatch =
            Boolean(receipt.senderPhone && order.senderPhone) &&
            !clientPhonesMatch(receipt.senderPhone, order.senderPhone);

          if (!methodMatches || !amountMatches || senderMismatch) {
            const reason = !methodMatches
              ? `Payment method mismatch: Order selected ${orderMethod}, receipt arrived on ${receipt.method}.`
              : senderMismatch
              ? `Sender mismatch: Customer entered ${order.senderPhone}, receipt sent from ${receipt.senderPhone}.`
              : `Amount mismatch: Receipt received ৳${receipt.amountBdt} BDT, order expected ৳${order.priceBdt} BDT.`;
            const flagCode = !methodMatches
              ? 'wrong_payment_method'
              : senderMismatch
              ? 'sender_phone_mismatch'
              : Number(receipt.amountBdt) < Number(order.priceBdt)
              ? 'underpayment_mismatch'
              : 'overpayment_mismatch';

            const flaggedOrder: OrderRecord = {
              ...order,
              paymentVerified: false,
              paymentFlag: flagCode,
              paymentFlagReason: reason,
            };

            setOrders((prev) => {
              const next = prev.map((o) => (o.id === order.id ? flaggedOrder : o));
              saveOrders(next);
              return next;
            });

            await fetch(`/api/orders/${encodeURIComponent(order.id)}`, {
              method: 'PATCH',
              headers: getAdminAuthHeaders(),
              body: JSON.stringify({
                paymentVerified: false,
                paymentFlag: flagCode,
                paymentFlagReason: reason,
                adminAction: true,
              }),
            }).catch(() => {});

            if (isCloudConnectedRef.current) {
              await upsertStoreOrder(flaggedOrder).catch(() => {});
              await reserveUniqueTrxIdInFirestore({
                trxId: receipt.trxId,
                method: receipt.method,
                orderId: flaggedOrder.id,
                orderNumber: flaggedOrder.orderNumber,
                userEmail: flaggedOrder.userEmail,
                amountBdt: flaggedOrder.priceBdt,
                status: 'flagged_mismatch',
                usedAt: flaggedOrder.confirmedAt || flaggedOrder.createdAt,
              }).catch(() => {});
            }
            return;
          }

          const approvedOrder: OrderRecord = {
            ...order,
            status: 'Approved',
            paymentVerified: true,
            paymentFlag: '',
            paymentFlagReason: '',
            senderPhone: order.senderPhone || receipt.senderPhone,
          };
          const linkedReceipt: VerifiedPaymentRecord = {
            ...receipt,
            usedByOrderId: order.orderNumber,
          };

          setOrders((prev) => {
            const next = prev.map((o) => (o.id === order.id ? approvedOrder : o));
            saveOrders(next);
            return next;
          });
          setVerifiedPayments((prev) =>
            prev.map((p) => (p.id === receipt.id ? linkedReceipt : p))
          );

          await fetch(`/api/orders/${encodeURIComponent(order.id)}`, {
            method: 'PATCH',
            headers: getAdminAuthHeaders(),
            body: JSON.stringify({
              status: 'Approved',
              paymentVerified: true,
              paymentFlag: '',
              paymentFlagReason: '',
              adminAction: true,
            }),
          }).catch(() => {});

          if (isCloudConnectedRef.current) {
            await upsertStoreOrder(approvedOrder).catch(() => {});
            await upsertPublicFeedItem(approvedOrder).catch(() => {});
            await upsertVerifiedPayment(linkedReceipt).catch(() => {});
            await reserveUniqueTrxIdInFirestore({
              trxId: receipt.trxId,
              method: receipt.method,
              orderId: approvedOrder.id,
              orderNumber: approvedOrder.orderNumber,
              userEmail: approvedOrder.userEmail,
              amountBdt: approvedOrder.priceBdt,
              status: 'verified_approved',
              usedAt: approvedOrder.confirmedAt || approvedOrder.createdAt,
            }).catch(() => {});
          }
        } finally {
          inFlightReconcileOrderIdsRef.current.delete(order.id);
        }
      })();
    }
  }, [isAdmin, orders, verifiedPayments, getAdminAuthHeaders]);

  useEffect(() => {
    if (
      session?.role !== 'user' ||
      !firebaseUser?.emailVerified ||
      !firebaseUser.email ||
      firebaseUser.email.toLowerCase() !== session.email.toLowerCase()
    ) {
      return;
    }

    const matchedProfile = usersRef.current.find(
      (u) => u.email.toLowerCase() === session.email.trim().toLowerCase()
    );
    if (matchedProfile) {
      void upsertStoreUser(matchedProfile, {
        authMethod: matchedProfile.authMethod || 'google',
        isAdminMode: isCloudConnectedRef.current,
      }).catch(() => {});
    }

    const cleanEmail = session.email.trim().toLowerCase();
    const unsubCustomerOrders = subscribeCustomerStoreOrders(
      session.email,
      (cloudCustomerOrders) => {
        syncEpochRef.current += 1;
        const deletedIds = loadDeletedOrderIds();
        const cloudIds = new Set<string>();
        const byId = new Map<string, OrderRecord>();
        for (const ord of ordersRef.current) {
          if (!deletedIds.has(ord.id) && !inFlightDeletedOrderIdsRef.current.has(ord.id)) {
            byId.set(ord.id, ord);
          }
        }
        for (const co of cloudCustomerOrders) {
          if (deletedIds.has(co.id) || inFlightDeletedOrderIdsRef.current.has(co.id)) {
            continue;
          }
          cloudIds.add(co.id);
          if (!inFlightOrderIdsRef.current.has(co.id)) {
            const existing = byId.get(co.id);
            byId.set(co.id, existing ? pickFresherOrder(existing, co) : co);
          }
          markOrderIdPushed(co.id);
        }
        customerCloudOrderIdsRef.current = cloudIds;
        const merged = Array.from(byId.values()).sort(
          (a, b) =>
            new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );
        setOrders(merged);
        saveOrders(merged);

        for (const ord of merged) {
          if (
            ord.userEmail.trim().toLowerCase() === cleanEmail &&
            !cloudIds.has(ord.id) &&
            !inFlightOrderIdsRef.current.has(ord.id) &&
            !inFlightDeletedOrderIdsRef.current.has(ord.id) &&
            !deletedIds.has(ord.id)
          ) {
            void upsertStoreOrder(ord, {
              isAdminMode: isCloudConnectedRef.current,
              mode: 'create',
            }).catch((err) => {
              console.warn('Customer Cloud order backfill warning:', err);
            });
          }
        }
      },
      (err) => {
        console.warn('Customer Cloud order subscription warning:', err.message);
      }
    );

    return () => {
      unsubCustomerOrders();
    };
  }, [session?.role, session?.email, firebaseUser]);

  // Validate stored admin or customer sessions against server-signed tokens on mount
  useEffect(() => {
    const activeSession = loadSession();
    if (!activeSession) return;

    if (activeSession.role === 'admin') {
      const storedAdminToken = loadAdminToken();
      if (!storedAdminToken) {
        adminTokenRef.current = null;
        setAdminToken(null);
        setSession(null);
        saveSession(null);
        return;
      }
      let cancelled = false;
      void fetch('/api/admin/session', {
        headers: { Authorization: `Bearer ${storedAdminToken}` },
      })
        .then((res) => {
          if (!res.ok && !cancelled) {
            adminTokenRef.current = null;
            setAdminToken(null);
            saveAdminToken(null);
            setSession(null);
            saveSession(null);
          }
        })
        .catch(() => {});
      return () => {
        cancelled = true;
      };
    }

    if (activeSession.role === 'user' && !loadCustomerToken()) {
      customerTokenRef.current = null;
      setCustomerToken(null);
      setSession(null);
      saveSession(null);
    }
  }, []);

  useEffect(() => {
    if (!isAdmin || !adminToken || !firebaseUser || !firebaseUser.emailVerified) {
      setVerifiedCloudAdminEmail(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const firebaseIdToken = await firebaseUser.getIdToken();
        const res = await fetch('/api/admin/verify-cloud', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${adminToken}`,
          },
          body: JSON.stringify({ firebaseIdToken }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          email?: string;
          error?: string;
        };
        if (!res.ok) {
          if (!cancelled) {
            setVerifiedCloudAdminEmail(null);
            setCloudConnectError(
              data.error ||
                `Signed in as ${firebaseUser.email || 'wrong account'}, which does not match the store owner Gmail. Click Switch Google Account.`
            );
          }
          return;
        }
        if (cancelled) return;
        const verifiedEmail =
          (typeof data.email === 'string' && data.email.trim()) ||
          firebaseUser.email ||
          null;
        setCloudConnectError(null);
        setVerifiedCloudAdminEmail(verifiedEmail);
      } catch {
        if (!cancelled) {
          setVerifiedCloudAdminEmail(null);
          setCloudConnectError('Could not verify your Google Cloud session with the server.');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isAdmin, adminToken, firebaseUser]);

  const handleConnectCloud = async (forceSelect = false) => {
    setCloudConnectError(null);
    try {
      await signInAdminWithGoogle(forceSelect);
    } catch (error: unknown) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error
          ? String((error as { code?: unknown }).code || '')
          : '';
      if (code === 'auth/redirect-initiated' || code === 'auth/popup-blocked') {
        return; // Redirect flow automatically triggered
      }
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setCloudConnectError('Google sign-in popup was closed before completing cloud connection.');
        return;
      }
      if (code === 'auth/unauthorized-domain') {
        const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
        setCloudConnectError(
          `Domain "${host}" is not authorized in Firebase Auth yet. Add "${host}" in Firebase Console -> Authentication -> Settings -> Authorized Domains (or configure UPSTASH_REDIS_REST_URL in Vercel).`
        );
        return;
      }
      setCloudConnectError(
        error instanceof Error && error.message
          ? error.message
          : 'Failed to connect Google Cloud account. Please try again.'
      );
    }
  };

  // Auth Handlers
  const handleOpenAuth = (
    mode: AuthModalMode = 'signin',
    notice: string | null = null
  ) => {
    setAuthModalMode(mode);
    setAuthNotice(notice);
    setIsAuthModalOpen(true);
  };

  const promptAdminReauthIfNeeded = (res: Response): boolean => {
    if (res.status === 401) {
      adminTokenRef.current = null;
      setAdminToken(null);
      saveAdminToken(null);
      handleOpenAuth(
        'admin',
        'Admin server authorization expired or is missing. Enter your Admin password to continue.'
      );
      return true;
    }
    return false;
  };

  const handleUserSignIn = (
    user: RegisteredUser,
    token: string,
    openCheckoutAfter = false
  ) => {
    const cleanUser: RegisteredUser = { ...user, password: '' };
    adminTokenRef.current = null;
    setAdminToken(null);
    saveAdminToken(null);
    customerTokenRef.current = token;
    setCustomerToken(token);
    saveCustomerToken(token);

    setUsers((prev) => {
      const exists = prev.some(
        (u) =>
          u.id === cleanUser.id ||
          u.email.toLowerCase() === cleanUser.email.toLowerCase()
      );
      const next = exists
        ? prev.map((u) =>
            u.id === cleanUser.id ||
            u.email.toLowerCase() === cleanUser.email.toLowerCase()
              ? cleanUser
              : u
          )
        : [...prev, cleanUser];
      saveUsers(next);
      return next;
    });

    const nextSession: SessionState = { role: 'user', email: cleanUser.email };
    setSession(nextSession);
    saveSession(nextSession);
    setAuthNotice(null);
    void upsertStoreUser(cleanUser, {
      authMethod: cleanUser.authMethod || 'email',
      isAdminMode: isCloudConnectedRef.current,
    }).catch(() => {});
    broadcastLiveSyncMessage({ type: 'user_upsert', user: cleanUser });
    void syncFromServer();
    if (pendingCheckoutAfterAuth || openCheckoutAfter) {
      setPendingCheckoutAfterAuth(false);
      setIsCheckoutModalOpen(true);
    }
  };
  handleUserSignInRef.current = handleUserSignIn;

  const handleUserSignUp = (newUser: RegisteredUser, token: string) => {
    const stampedNewUser: RegisteredUser = {
      ...newUser,
      password: '',
      authMethod: newUser.authMethod || 'email',
      updatedAtMs: Date.now(),
    };
    adminTokenRef.current = null;
    setAdminToken(null);
    saveAdminToken(null);
    customerTokenRef.current = token;
    setCustomerToken(token);
    saveCustomerToken(token);

    const updatedUsers = [
      ...users.filter(
        (u) =>
          u.id !== stampedNewUser.id &&
          u.email.toLowerCase() !== stampedNewUser.email.toLowerCase()
      ),
      stampedNewUser,
    ];
    setUsers(updatedUsers);
    saveUsers(updatedUsers);
    const nextSession: SessionState = { role: 'user', email: stampedNewUser.email };
    setSession(nextSession);
    saveSession(nextSession);
    setAuthNotice(null);
    void upsertStoreUser(stampedNewUser, {
      authMethod: stampedNewUser.authMethod || 'email',
      isAdminMode: isCloudConnectedRef.current,
    }).catch(() => {});
    broadcastLiveSyncMessage({ type: 'user_upsert', user: stampedNewUser });
    void syncFromServer();
    if (pendingCheckoutAfterAuth) {
      setPendingCheckoutAfterAuth(false);
      setIsCheckoutModalOpen(true);
    }
  };

  const handleAdminSignIn = (email: string, token: string) => {
    customerTokenRef.current = null;
    setCustomerToken(null);
    saveCustomerToken(null);
    adminTokenRef.current = token;
    setAdminToken(token);
    saveAdminToken(token);
    const nextSession: SessionState = { role: 'admin', email };
    setSession(nextSession);
    saveSession(nextSession);
    setAuthNotice(null);
    void syncFromServer();
    if (pendingCheckoutAfterAuth) {
      setPendingCheckoutAfterAuth(false);
      setIsCheckoutModalOpen(true);
    }
  };

  const handleSignOut = () => {
    isSwitchingUsernameRef.current = false;
    adminTokenRef.current = null;
    setAdminToken(null);
    saveAdminToken(null);
    customerTokenRef.current = null;
    setCustomerToken(null);
    saveCustomerToken(null);
    setVerifiedCloudAdminEmail(null);
    setVerifiedPayments([]);
    setPaymentSecurityLogs([]);
    setUsers([]);
    saveUsers([]);
    setSession(null);
    saveSession(null);
    setTimerState({ ...EMPTY_TIMER_STATE });
    setRemainingSeconds(0);
    setIsProfileModalOpen(false);
    setIsCheckoutModalOpen(false);
    setPendingCheckoutAfterAuth(false);
    setSelectedPaymentId(null);
    setOrderReceipt(null);
  };

  const handleSaveProfile = async (
    updated: RegisteredUser
  ): Promise<{ ok: boolean; error?: string }> => {
    const previousEmail = currentUser?.email;
    const stamped: RegisteredUser = {
      ...updated,
      verificationTimer:
        updated.verificationTimer ??
        (timerState.isGroupVerified ? timerState : undefined),
      verifiedRobloxTimers: updated.verifiedRobloxTimers ?? currentUser?.verifiedRobloxTimers,
      updatedAtMs: Date.now(),
    };

    inFlightUserIdsRef.current.add(stamped.id);
    try {
      const payloadBody: Record<string, unknown> = {
        name: stamped.name,
        email: stamped.email,
        phone: stamped.phone,
        avatar: stamped.avatar ?? '',
        verificationTimer: stamped.verificationTimer,
        verifiedRobloxTimers: stamped.verifiedRobloxTimers,
        updatedAtMs: stamped.updatedAtMs,
      };
      if (typeof updated.password === 'string' && updated.password.trim()) {
        payloadBody.password = updated.password.trim();
      }

      const res = await fetch(`/api/users/${encodeURIComponent(stamped.id)}`, {
        method: 'PATCH',
        headers: getCustomerAuthHeaders(),
        body: JSON.stringify(payloadBody),
      });

      const contentType = res.headers.get('content-type') || '';
      const data = contentType.includes('application/json')
        ? ((await res.json().catch(() => ({}))) as RegisteredUser & {
            token?: string;
            error?: string;
          })
        : null;

      if (!res.ok) {
        return {
          ok: false,
          error: data?.error || 'Could not update profile on server. Please try again.',
        };
      }

      const rotatedToken = data?.token;
      if (rotatedToken) {
        customerTokenRef.current = rotatedToken;
        setCustomerToken(rotatedToken);
        saveCustomerToken(rotatedToken);
      }

      const savedUser: RegisteredUser = data
        ? {
            id: data.id || stamped.id,
            name: data.name || stamped.name,
            email: data.email || stamped.email,
            phone: data.phone || stamped.phone,
            password: '',
            avatar: data.avatar ?? stamped.avatar,
            createdAt: data.createdAt || stamped.createdAt,
            verificationTimer: data.verificationTimer ?? stamped.verificationTimer,
            verifiedRobloxTimers:
              data.verifiedRobloxTimers ?? stamped.verifiedRobloxTimers,
            updatedAtMs: data.updatedAtMs ?? stamped.updatedAtMs,
          }
        : { ...stamped, password: '' };

      setUsers((prev) => {
        const next = prev.map((u) =>
          u.id === savedUser.id ||
          (previousEmail && u.email.toLowerCase() === previousEmail.toLowerCase())
            ? savedUser
            : u
        );
        saveUsers(next);
        return next;
      });

      const nextSession: SessionState = { role: 'user', email: savedUser.email };
      if (
        previousEmail &&
        previousEmail.toLowerCase() !== savedUser.email.toLowerCase() &&
        timerState.isGroupVerified
      ) {
        saveTimerState(nextSession, timerState);
      }
      setSession(nextSession);
      saveSession(nextSession);

      if (
        isCloudConnectedRef.current ||
        (firebaseUserRef.current?.emailVerified &&
          firebaseUserRef.current.email?.toLowerCase() === savedUser.email.toLowerCase())
      ) {
        void upsertStoreUser(savedUser, {
          authMethod: savedUser.authMethod,
          isAdminMode: isCloudConnectedRef.current,
        }).catch(() => {});
      }

      const matchingUserOrders = orders.filter(
        (o) =>
          previousEmail &&
          o.userEmail.toLowerCase() === previousEmail.toLowerCase()
      );
      if (matchingUserOrders.length > 0) {
        const nextOrders = orders.map((o) =>
          previousEmail &&
          o.userEmail.toLowerCase() === previousEmail.toLowerCase()
            ? {
                ...o,
                userEmail: savedUser.email,
                userName: savedUser.name,
                userPhone: savedUser.phone,
              }
            : o
        );
        setOrders(nextOrders);
        saveOrders(nextOrders);
        for (const ord of matchingUserOrders) {
          inFlightOrderIdsRef.current.add(ord.id);
          void fetch(`/api/orders/${encodeURIComponent(ord.id)}`, {
            method: 'PATCH',
            headers: getCustomerAuthHeaders(),
            body: JSON.stringify({
              userName: savedUser.name,
              userPhone: savedUser.phone,
            }),
          })
            .catch(() => {})
            .finally(() => {
              inFlightOrderIdsRef.current.delete(ord.id);
            });
        }
      }

      return { ok: true };
    } catch {
      return {
        ok: false,
        error: 'Network error while saving profile changes.',
      };
    } finally {
      inFlightUserIdsRef.current.delete(stamped.id);
    }
  };

  // Admin Handlers (localStorage + authenticated Express /api sync + Firestore Cloud sync)
  const handleAddPackage = async (pkg: RobuxPackage): Promise<AdminMutationResult> => {
    const stamped: RobuxPackage = { ...pkg, updatedAtMs: Date.now() };
    clearPackageIdDeleted(stamped.id);
    markPackageIdDirty(stamped.id);
    inFlightPackageIdsRef.current.add(stamped.id);
    const next = [...packagesRef.current.filter((p) => p.id !== stamped.id), stamped].sort(
      (a, b) => a.robux - b.robux
    );
    setPackages(next);
    savePackages(next);

    let serverSynced = false;
    let cloudSynced = false;
    let errMsg: string | undefined;

    try {
      const res = await fetch('/api/packages', {
        method: 'POST',
        headers: getAdminAuthHeaders(),
        body: JSON.stringify(stamped),
      });
      if (!promptAdminReauthIfNeeded(res) && res.ok) {
        serverSynced = true;
        markPackageIdPushed(stamped.id);
      }
    } catch {
      // preserved in localStorage
    }

    if (isCloudConnectedRef.current) {
      try {
        await upsertStorePackage(stamped);
        cloudSynced = true;
        clearPackageIdDirty(stamped.id);
        cloudPackagesMaxTsRef.current = Math.max(
          cloudPackagesMaxTsRef.current,
          stamped.updatedAtMs ?? Date.now()
        );
      } catch (err) {
        errMsg = err instanceof Error ? err.message : 'Cloud write failed.';
        setCloudConnectError('Failed to save item to Cloud Database. Click Sync All to Cloud to retry.');
      }
    } else if (serverSynced && persistenceModeRef.current !== 'ephemeral-tmp') {
      clearPackageIdDirty(stamped.id);
    }

    inFlightPackageIdsRef.current.delete(stamped.id);
    return {
      ok: true,
      cloudSynced,
      serverSynced,
      localOnly: !cloudSynced && (!serverSynced || persistenceModeRef.current === 'ephemeral-tmp'),
      ...(errMsg ? { error: errMsg } : {}),
    };
  };

  const handleUpdatePackage = async (updatedPkg: RobuxPackage): Promise<AdminMutationResult> => {
    const stamped: RobuxPackage = { ...updatedPkg, updatedAtMs: Date.now() };
    markPackageIdDirty(stamped.id);
    inFlightPackageIdsRef.current.add(stamped.id);
    const next = packagesRef.current.map((p) => (p.id === stamped.id ? stamped : p));
    setPackages(next);
    savePackages(next);

    let serverSynced = false;
    let cloudSynced = false;
    let errMsg: string | undefined;

    try {
      const res = await fetch(`/api/packages/${encodeURIComponent(stamped.id)}`, {
        method: 'PATCH',
        headers: getAdminAuthHeaders(),
        body: JSON.stringify({
          robux: stamped.robux,
          title: stamped.title,
          tierLabel: stamped.tierLabel,
          category: stamped.category,
          originalPriceBdt: stamped.originalPriceBdt,
          priceBdt: stamped.priceBdt,
          deliveryNote: stamped.deliveryNote,
          image: stamped.image,
          updatedAtMs: stamped.updatedAtMs,
        }),
      });
      if (promptAdminReauthIfNeeded(res)) {
        // Re-auth modal triggered
      } else if (res.status === 404) {
        const postRes = await fetch('/api/packages', {
          method: 'POST',
          headers: getAdminAuthHeaders(),
          body: JSON.stringify(stamped),
        });
        if (postRes.ok) {
          serverSynced = true;
          markPackageIdPushed(stamped.id);
        }
      } else if (res.ok) {
        serverSynced = true;
        markPackageIdPushed(stamped.id);
      }
    } catch {
      // preserved in localStorage
    }

    if (isCloudConnectedRef.current) {
      try {
        await upsertStorePackage(stamped);
        cloudSynced = true;
        clearPackageIdDirty(stamped.id);
        cloudPackagesMaxTsRef.current = Math.max(
          cloudPackagesMaxTsRef.current,
          stamped.updatedAtMs ?? Date.now()
        );
      } catch (err) {
        errMsg = err instanceof Error ? err.message : 'Cloud write failed.';
        setCloudConnectError('Failed to save item update to Cloud Database. Click Sync All to Cloud to retry.');
      }
    } else if (serverSynced && persistenceModeRef.current !== 'ephemeral-tmp') {
      clearPackageIdDirty(stamped.id);
    }

    inFlightPackageIdsRef.current.delete(stamped.id);
    return {
      ok: true,
      cloudSynced,
      serverSynced,
      localOnly: !cloudSynced && (!serverSynced || persistenceModeRef.current === 'ephemeral-tmp'),
      ...(errMsg ? { error: errMsg } : {}),
    };
  };

  const handleDeletePackage = async (id: string): Promise<AdminMutationResult> => {
    inFlightDeletedPackageIdsRef.current.add(id);
    markPackageIdDeleted(id);
    clearPackageIdDirty(id);
    const next = packagesRef.current.filter((p) => p.id !== id);
    setPackages(next);
    savePackages(next);
    if (selectedPackageId === id && next.length > 0) {
      setSelectedPackageId(next[0].id);
    }

    let serverSynced = false;
    let cloudSynced = false;
    let errMsg: string | undefined;

    try {
      const res = await fetch(`/api/packages/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: getAdminAuthHeaders(false),
      });
      if (!promptAdminReauthIfNeeded(res) && res.ok) {
        serverSynced = true;
      }
    } catch {
      // preserved in localStorage
    }

    if (isCloudConnectedRef.current) {
      try {
        await removeStorePackage(id);
        cloudSynced = true;
      } catch (err) {
        errMsg = err instanceof Error ? err.message : 'Cloud delete failed.';
        setCloudConnectError('Failed to delete item from Cloud Database. Click Sync All to Cloud to retry.');
      }
    }

    inFlightDeletedPackageIdsRef.current.delete(id);
    return {
      ok: true,
      cloudSynced,
      serverSynced,
      localOnly: !cloudSynced && (!serverSynced || persistenceModeRef.current === 'ephemeral-tmp'),
      ...(errMsg ? { error: errMsg } : {}),
    };
  };

  const handleUpdateOrderStatus = async (
    orderId: string,
    status: OrderStatus
  ): Promise<AdminMutationResult> => {
    inFlightOrderIdsRef.current.add(orderId);
    syncEpochRef.current += 1;
    const isConfirmed = status === 'Approved' || status === 'Completed';
    const existingOrder = ordersRef.current.find((o) => o.id === orderId);
    const optimisticConfirmedAt = isConfirmed
      ? existingOrder?.confirmedAt || new Date().toISOString()
      : existingOrder?.confirmedAt;
    const nextOrder: OrderRecord | null = existingOrder
      ? {
          ...existingOrder,
          status,
          paymentVerified: isConfirmed ? true : existingOrder.paymentVerified,
          paymentFlag: isConfirmed ? undefined : existingOrder.paymentFlag,
          paymentFlagReason: isConfirmed ? undefined : existingOrder.paymentFlagReason,
          confirmedAt: optimisticConfirmedAt,
        }
      : null;
    const next = ordersRef.current.map((o) =>
      o.id === orderId && nextOrder ? nextOrder : o
    );
    setOrders(next);
    saveOrders(next);

    let serverSynced = false;
    let cloudSynced = false;
    let errMsg: string | undefined;

    try {
      const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}`, {
        method: 'PATCH',
        headers: getAdminAuthHeaders(),
        body: JSON.stringify({ status, adminAction: true }),
      });

      let savedPayload: OrderRecord | null = null;
      if (promptAdminReauthIfNeeded(res)) {
        errMsg = 'Admin session expired.';
      } else if (res.status === 404 && nextOrder) {
        const postRes = await fetch('/api/orders', {
          method: 'POST',
          headers: getAdminAuthHeaders(),
          body: JSON.stringify({ ...nextOrder, adminAction: true }),
        });
        if (!promptAdminReauthIfNeeded(postRes) && postRes.ok) {
          serverSynced = true;
          markOrderIdPushed(orderId);
          savedPayload = (await postRes.json().catch(() => null)) as OrderRecord | null;
        }
      } else if (res.ok) {
        serverSynced = true;
        markOrderIdPushed(orderId);
        savedPayload = (await res.json().catch(() => null)) as OrderRecord | null;
      }

      if (savedPayload) {
        const mergedSaved: OrderRecord = {
          ...(nextOrder || savedPayload),
          ...savedPayload,
          status: normalizeOrderStatus(savedPayload.status),
        };
        const syncedOrders = ordersRef.current.map((o) =>
          o.id === orderId ? mergedSaved : o
        );
        setOrders(syncedOrders);
        saveOrders(syncedOrders);
      }

      if (isCloudConnectedRef.current && nextOrder) {
        try {
          await upsertStoreOrder(nextOrder);
          cloudSynced = true;
          if (status === 'Cancelled') {
            await removePublicFeedItem(nextOrder.id).catch(() => {});
          } else if (
            status === 'Pending' ||
            status === 'Approved' ||
            status === 'Completed'
          ) {
            await upsertPublicFeedItem(nextOrder).catch(() => {});
          }
          if (nextOrder.transactionId && isConfirmed) {
            const normMethod: 'Nagad' | 'Rocket' | 'bKash' =
              nextOrder.paymentMethod.toLowerCase().includes('rocket')
                ? 'Rocket'
                : nextOrder.paymentMethod.toLowerCase().includes('bkash')
                ? 'bKash'
                : 'Nagad';
            await reserveUniqueTrxIdInFirestore({
              trxId: nextOrder.transactionId,
              method: normMethod,
              orderId: nextOrder.id,
              orderNumber: nextOrder.orderNumber,
              userEmail: nextOrder.userEmail,
              amountBdt: nextOrder.priceBdt,
              status: 'verified_approved',
              usedAt: optimisticConfirmedAt,
            }).catch(() => {});
          }
        } catch (err) {
          errMsg = err instanceof Error ? err.message : 'Cloud order update failed.';
        }
      }
    } catch {
      // offline fallback preserved
    } finally {
      inFlightOrderIdsRef.current.delete(orderId);
    }

    return {
      ok: true,
      cloudSynced,
      serverSynced,
      localOnly: !cloudSynced && (!serverSynced || persistenceModeRef.current === 'ephemeral-tmp'),
      ...(errMsg ? { error: errMsg } : {}),
    };
  };

  const handleUnlockOrderTimer = async (orderId: string): Promise<AdminMutationResult> => {
    const nowMs = Date.now();
    inFlightOrderIdsRef.current.add(orderId);
    syncEpochRef.current += 1;
    const existingOrder = ordersRef.current.find((o) => o.id === orderId);
    const nextOrder = existingOrder
      ? { ...existingOrder, unlockAtMs: nowMs }
      : null;
    const next = ordersRef.current.map((o) =>
      o.id === orderId ? { ...o, unlockAtMs: nowMs } : o
    );
    setOrders(next);
    saveOrders(next);

    // Also mark that customer's saved verificationTimer unlocked so future orders require no timer
    if (existingOrder?.userEmail) {
      const emailLower = existingOrder.userEmail.toLowerCase();
      const targetUser = usersRef.current.find(
        (u) => u.email.toLowerCase() === emailLower
      );
      if (targetUser) {
        const resolvedUsername =
          existingOrder.robloxUsername || targetUser.verificationTimer?.robloxUsername || 'Verified Member';
        const nextUserTimer: VerificationTimerState = {
          hasClickedGroupLink: true,
          isGroupVerified: true,
          verifiedAtMs: existingOrder.verifiedAtMs || targetUser.verificationTimer?.verifiedAtMs || nowMs,
          unlockAtMs: nowMs,
          robloxUsername: resolvedUsername,
          robloxUserId: existingOrder.robloxUserId ?? targetUser.verificationTimer?.robloxUserId ?? null,
        };
        const nextMap: Record<string, VerificationTimerState> = {
          ...(targetUser.verifiedRobloxTimers || {}),
        };
        if (resolvedUsername.trim()) {
          nextMap[resolvedUsername.trim().toLowerCase()] = nextUserTimer;
        }
        const updatedAtMs = Date.now();
        const updatedUser: RegisteredUser = {
          ...targetUser,
          verificationTimer: nextUserTimer,
          verifiedRobloxTimers: nextMap,
          updatedAtMs,
        };
        const nextUsers = usersRef.current.map((u) =>
          u.id === updatedUser.id ? updatedUser : u
        );
        setUsers(nextUsers);
        saveUsers(nextUsers);
        void fetch(`/api/users/${encodeURIComponent(updatedUser.id)}`, {
          method: 'PATCH',
          headers: getAdminAuthHeaders(),
          body: JSON.stringify({
            name: updatedUser.name,
            email: updatedUser.email,
            phone: updatedUser.phone,
            avatar: updatedUser.avatar ?? '',
            verificationTimer: nextUserTimer,
            verifiedRobloxTimers: nextMap,
            updatedAtMs,
          }),
        }).catch(() => {});
      }
    }

    let serverSynced = false;
    let cloudSynced = false;
    let errMsg: string | undefined;

    try {
      const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}`, {
        method: 'PATCH',
        headers: getAdminAuthHeaders(),
        body: JSON.stringify({ unlockAtMs: nowMs, adminAction: true }),
      });
      if (promptAdminReauthIfNeeded(res)) {
        errMsg = 'Admin session expired.';
      } else if (res.status === 404 && nextOrder) {
        const postRes = await fetch('/api/orders', {
          method: 'POST',
          headers: getAdminAuthHeaders(),
          body: JSON.stringify({ ...nextOrder, adminAction: true }),
        });
        if (postRes.ok) {
          serverSynced = true;
          markOrderIdPushed(orderId);
        }
      } else if (res.ok) {
        serverSynced = true;
        markOrderIdPushed(orderId);
      }
      if (isCloudConnectedRef.current && nextOrder) {
        try {
          await upsertStoreOrder(nextOrder);
          cloudSynced = true;
        } catch (err) {
          errMsg = err instanceof Error ? err.message : 'Cloud update failed.';
        }
      }
    } catch {
      // offline fallback preserved
    } finally {
      inFlightOrderIdsRef.current.delete(orderId);
    }

    return {
      ok: true,
      cloudSynced,
      serverSynced,
      localOnly: !cloudSynced && (!serverSynced || persistenceModeRef.current === 'ephemeral-tmp'),
      ...(errMsg ? { error: errMsg } : {}),
    };
  };

  const handleDeleteOrder = (orderId: string) => {
    inFlightDeletedOrderIdsRef.current.add(orderId);
    syncEpochRef.current += 1;
    markOrderIdDeleted(orderId);
    const next = orders.filter((o) => o.id !== orderId);
    setOrders(next);
    saveOrders(next);
    void fetch(`/api/orders/${encodeURIComponent(orderId)}`, {
      method: 'DELETE',
      headers: getAdminAuthHeaders(false),
    })
      .then((res) => {
        promptAdminReauthIfNeeded(res);
      })
      .catch(() => {})
      .finally(async () => {
        if (isCloudConnectedRef.current) {
          await removeStoreOrder(orderId).catch(() => {});
          await removePublicFeedItem(orderId).catch(() => {});
        }
        inFlightDeletedOrderIdsRef.current.delete(orderId);
      });
  };

  const handleSaveGroupSettings = async (
    settings: GroupSettings
  ): Promise<AdminMutationResult> => {
    const stamped: GroupSettings = {
      ...settings,
      updatedAtMs: Date.now(),
    };
    inFlightGroupSettingsRef.current = true;
    setGroupSettingsDirty(true);
    latestGroupSettingsTsRef.current = stamped.updatedAtMs ?? Date.now();
    setGroupSettings(stamped);
    saveGroupSettings(stamped);

    let serverSynced = false;
    let cloudSynced = false;
    let errMsg: string | undefined;

    try {
      const res = await fetch('/api/group-settings', {
        method: 'PUT',
        headers: getAdminAuthHeaders(),
        body: JSON.stringify(stamped),
      }).catch(() => null);
      if (res) {
        if (!promptAdminReauthIfNeeded(res) && res.ok) {
          serverSynced = true;
        } else if (!res.ok) {
          const errJson = (await res.json().catch(() => ({}))) as { error?: string };
          errMsg = errJson.error || 'Could not save group settings on server.';
        }
      }
      if (isCloudConnectedRef.current) {
        try {
          await saveStoreGroupSettings(stamped);
          cloudSynced = true;
          cloudSettingsReceivedRef.current = true;
          setGroupSettingsDirty(false);
        } catch (err) {
          errMsg = err instanceof Error ? err.message : 'Cloud settings write failed.';
          setCloudConnectError('Failed to sync Group Settings to Cloud Database. Click Sync All to Cloud to retry.');
        }
      } else if (serverSynced && persistenceModeRef.current !== 'ephemeral-tmp') {
        setGroupSettingsDirty(false);
      }
    } finally {
      inFlightGroupSettingsRef.current = false;
    }

    return {
      ok: true,
      cloudSynced,
      serverSynced,
      localOnly: !cloudSynced && (!serverSynced || persistenceModeRef.current === 'ephemeral-tmp'),
      ...(errMsg ? { error: errMsg } : {}),
    };
  };

  const handleAddVerifiedPayment = async (payload: {
    rawSms?: string;
    method?: 'Nagad' | 'Rocket' | 'bKash';
    trxId?: string;
    amountBdt?: number;
    senderPhone?: string;
  }): Promise<{
    ok: boolean;
    error?: string;
    autoApprovedOrder?: string | null;
    approvedOrders?: string[];
    flaggedOrders?: string[];
    flaggedOrder?: string | null;
    entry?: VerifiedPaymentRecord;
  }> => {
    try {
      const res = await fetch('/api/payments/ledger', {
        method: 'POST',
        headers: getAdminAuthHeaders(),
        body: JSON.stringify(payload),
      });
      if (promptAdminReauthIfNeeded(res)) {
        return { ok: false, error: 'Admin password required to record payment ledger entries.' };
      }
      const contentType = res.headers.get('content-type') || '';
      const data = contentType.includes('application/json')
        ? ((await res.json().catch(() => ({}))) as {
            error?: string;
            autoApprovedOrder?: string | null;
            approvedOrders?: string[];
            flaggedOrders?: string[];
            flaggedOrder?: string | null;
            entry?: VerifiedPaymentRecord;
          })
        : {};
      if (!res.ok) {
        return { ok: false, error: data.error || 'Could not save payment record.' };
      }
      if (data.entry) {
        inFlightDeletedPaymentIdsRef.current.delete(data.entry.id);
        setVerifiedPayments((prev) =>
          mergeVerifiedPaymentLists(
            [data.entry!],
            prev,
            inFlightDeletedPaymentIdsRef.current
          )
        );
        if (isCloudConnectedRef.current) {
          await upsertVerifiedPayment(data.entry).catch(() => {});
        }
      }
      await syncFromServer();
      if (isCloudConnectedRef.current && (data.approvedOrders?.length || data.flaggedOrders?.length)) {
        void syncAllToFirestore();
      }
      return {
        ok: true,
        autoApprovedOrder: data.autoApprovedOrder ?? null,
        approvedOrders: data.approvedOrders,
        flaggedOrders: data.flaggedOrders,
        flaggedOrder: data.flaggedOrder ?? null,
        entry: data.entry,
      };
    } catch {
      return { ok: false, error: 'Network error while saving payment record.' };
    }
  };

  const handleDeleteVerifiedPayment = async (id: string) => {
    inFlightDeletedPaymentIdsRef.current.add(id);
    setVerifiedPayments((prev) => prev.filter((p) => p.id !== id));
    try {
      const res = await fetch(`/api/payments/ledger/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: getAdminAuthHeaders(false),
      });
      promptAdminReauthIfNeeded(res);
    } catch {
      // ignore offline
    }
    if (isCloudConnectedRef.current) {
      await removeVerifiedPaymentFromFirestore(id).catch(() => {});
    }
    await syncFromServer();
    inFlightDeletedPaymentIdsRef.current.delete(id);
  };

  // Shop / Real-Time Roblox API Verification / Checkout Handlers
  const requireSignInPrompt = () => {
    handleOpenAuth(
      'signin',
      'Please sign in or create an account to verify your Roblox membership and buy Robux.'
    );
  };

  const handleBuyNow = (pkg: RobuxPackage) => {
    setSelectedPackageId(pkg.id);
    setErrorMessage(null);
    setOrderReceipt(null);

    if (!session) {
      setPendingCheckoutAfterAuth(true);
      requireSignInPrompt();
      return;
    }

    // If customer is currently waiting on a 15-day hold, keep their Waiting order's Robux package up-to-date
    if (isRobuxCategory(pkg.category) && timerState.isGroupVerified && timerState.verifiedAtMs) {
      const userEmail = currentUser ? currentUser.email : session.email;
      const waitingOrd = orders.find(
        (o) =>
          o.userEmail.toLowerCase() === userEmail.toLowerCase() &&
          o.verifiedAtMs === timerState.verifiedAtMs &&
          o.status === 'Waiting'
      );
      if (waitingOrd) {
        const updatedWaiting: OrderRecord = {
          ...waitingOrd,
          packageId: pkg.id,
          packageTitle: pkg.title,
          robuxAmount: pkg.robux,
          priceBdt: pkg.priceBdt,
        };
        const nextOrders = orders.map((o) =>
          o.id === waitingOrd.id ? updatedWaiting : o
        );
        setOrders(nextOrders);
        saveOrders(nextOrders);
        void fetch(`/api/orders/${encodeURIComponent(waitingOrd.id)}`, {
          method: 'PATCH',
          headers: getCustomerAuthHeaders(),
          body: JSON.stringify({
            packageId: pkg.id,
            packageTitle: pkg.title,
            robuxAmount: pkg.robux,
            priceBdt: pkg.priceBdt,
          }),
        }).catch(() => {});
        void upsertStoreOrder(updatedWaiting, {
          isAdminMode: isCloudConnectedRef.current,
          mode: 'update',
        }).catch(() => {});
      }
    }

    setIsCheckoutModalOpen(true);

    if (timerState.isGroupVerified) {
      void verifyStillMemberInBackground(timerState, groupSettings.groupId);
    }
  };

  const handleGroupLinkClick = () => {
    if (!session) {
      requireSignInPrompt();
      return;
    }
    updateTimerState((prev) => ({ ...prev, hasClickedGroupLink: true }));
    if (errorMessage === CLICK_REQUIRED_ERROR) {
      setErrorMessage(null);
    }
  };

  const handleUsernameChange = (value: string) => {
    if (!session) return;
    updateTimerState((prev) => ({
      ...prev,
      robloxUsername: value.slice(0, 32),
      robloxUserId: null,
    }));
  };

  const handleVerifyMembership = async () => {
    if (!session) {
      requireSignInPrompt();
      return;
    }

    if (!timerState.hasClickedGroupLink) {
      setErrorMessage(CLICK_REQUIRED_ERROR);
      return;
    }

    const cleanName = timerState.robloxUsername.trim();
    if (!cleanName) {
      setErrorMessage('Please enter your Roblox username before verifying membership.');
      return;
    }

    setErrorMessage(null);
    setIsVerifyingApi(true);

    const outcome = await verifyRobloxMembership(cleanName, groupSettings.groupId);
    setIsVerifyingApi(false);

    if (outcome.status === 'user_not_found') {
      setErrorMessage(outcome.message);
      return;
    }

    if (outcome.status === 'not_joined') {
      setErrorMessage(NOT_JOINED_ERROR);
      return;
    }

    // If live Roblox CORS proxy is blocked/offline in sandbox, gracefully fall back to simulated verification
    if (outcome.status === 'network_error') {
      if (cleanName.length < 3) {
        setErrorMessage('Please enter a valid Roblox username (at least 3 characters).');
        return;
      }
      const existingCompletedTimer = findSavedTimerForRobloxAccount(cleanName, null);
      const nowMs = Date.now();
      const verifiedAtMs = existingCompletedTimer?.verifiedAtMs || nowMs;
      const unlockAtMs =
        existingCompletedTimer?.unlockAtMs ?? nowMs + FIFTEEN_DAYS_SECONDS * 1000;
      const nextTimer: VerificationTimerState = {
        hasClickedGroupLink: true,
        isGroupVerified: true,
        verifiedAtMs,
        unlockAtMs,
        robloxUsername: existingCompletedTimer?.robloxUsername || cleanName,
        robloxUserId: existingCompletedTimer?.robloxUserId ?? null,
      };
      isSwitchingUsernameRef.current = false;
      setErrorMessage(null);
      setRemainingSeconds(Math.max(0, Math.ceil((unlockAtMs - nowMs) / 1000)));
      setTimerState(nextTimer);
      saveTimerState(session, nextTimer);
      persistUserVerificationTimer(session, nextTimer);
      if (unlockAtMs > nowMs) {
        void registerWaitingOrder(nextTimer, selectedPackage);
      }
      return;
    }

    // Verified Member -> only reuse saved/completed timer if THIS exact Roblox account already verified/completed 15 days;
    // any NEW Roblox username starts a fresh 15-day timer.
    const existingSavedTimer = findSavedTimerForRobloxAccount(
      outcome.username,
      outcome.userId
    );
    const nowMs = Date.now();
    const verifiedAtMs = existingSavedTimer?.verifiedAtMs || nowMs;
    const unlockAtMs =
      existingSavedTimer?.unlockAtMs ?? nowMs + FIFTEEN_DAYS_SECONDS * 1000;
    const nextTimer: VerificationTimerState = {
      hasClickedGroupLink: true,
      isGroupVerified: true,
      verifiedAtMs,
      unlockAtMs,
      robloxUsername: outcome.username,
      robloxUserId: outcome.userId,
    };
    isSwitchingUsernameRef.current = false;
    setErrorMessage(null);
    setRemainingSeconds(Math.max(0, Math.ceil((unlockAtMs - nowMs) / 1000)));
    setTimerState(nextTimer);
    saveTimerState(session, nextTimer);
    persistUserVerificationTimer(session, nextTimer);
    if (unlockAtMs > nowMs) {
      void registerWaitingOrder(nextTimer, selectedPackage);
    }
  };

  const handleSwitchRobloxUsername = () => {
    if (!session) return;
    isSwitchingUsernameRef.current = true;
    const switched: VerificationTimerState = {
      ...EMPTY_TIMER_STATE,
      hasClickedGroupLink: false,
    };
    setTimerState(switched);
    saveTimerState(session, switched);
    setRemainingSeconds(FIFTEEN_DAYS_SECONDS);
    setErrorMessage(null);
    setPaymentError(null);
    setSelectedPaymentId(null);
    setOrderReceipt(null);
  };

  const handleSelectSavedUsername = (saved: VerificationTimerState) => {
    if (!session) return;
    isSwitchingUsernameRef.current = false;
    const nowMs = Date.now();
    setErrorMessage(null);
    setPaymentError(null);
    setSelectedPaymentId(null);
    setOrderReceipt(null);
    setTimerState(saved);
    saveTimerState(session, saved);
    persistUserVerificationTimer(session, saved);
    setRemainingSeconds(Math.max(0, Math.ceil((saved.unlockAtMs - nowMs) / 1000)));
    void verifyStillMemberInBackground(saved, groupSettings.groupId);
  };

  const handleAdminUnlockTimer = () => {
    if (!isAdmin) return;
    const nowMs = Date.now();
    const verifiedAt = timerState.verifiedAtMs || nowMs;
    const unlocked: VerificationTimerState = {
      hasClickedGroupLink: true,
      isGroupVerified: true,
      verifiedAtMs: verifiedAt,
      unlockAtMs: nowMs,
      robloxUsername: timerState.robloxUsername.trim() || 'Admin Override',
      robloxUserId: timerState.robloxUserId,
    };
    setErrorMessage(null);
    setTimerState(unlocked);
    saveTimerState(session, unlocked);
    persistUserVerificationTimer(session, unlocked);
    setRemainingSeconds(0);

    // Also update any matching Waiting order on server
    if (session) {
      const matching = orders.find(
        (o) =>
          o.userEmail.toLowerCase() === session.email.toLowerCase() &&
          o.verifiedAtMs === verifiedAt &&
          o.status === 'Waiting'
      );
      if (matching) {
        void handleUnlockOrderTimer(matching.id);
      }
    }
  };

  const handleStartAnotherOrder = () => {
    setErrorMessage(null);
    setPaymentError(null);
    setSelectedPaymentId(null);
    setOrderReceipt(null);
  };

  const handleCompleteOrder = async (
    transactionId: string,
    senderPhone?: string,
    deliveryAccount?: string
  ) => {
    if (!session) {
      requireSignInPrompt();
      return;
    }

    if (!selectedPackage) {
      setPaymentError('Please select a package first.');
      return;
    }

    if (!selectedPaymentId) {
      setPaymentError('Please select Nagad, Rocket, or bKash before submitting.');
      return;
    }

    const isRobuxItem = isRobuxCategory(selectedPackage.category);

    if (isRobuxItem && !isAdmin && (!timerState.isGroupVerified || remainingSeconds > 0)) {
      setPaymentError('Please complete Roblox group verification and the 15-day countdown first.');
      return;
    }

    // Hard check live Robux stock before submitting Robux payout payments
    let liveAvailable = groupSettings?.availableRobux ?? 25400;
    if (isRobuxItem) {
      try {
        const stockRes = await fetch('/api/store', { cache: 'no-store' });
        if (stockRes.ok) {
          const latestStore = (await stockRes.json()) as { groupSettings?: GroupSettings };
          if (
            latestStore.groupSettings &&
            typeof latestStore.groupSettings.availableRobux === 'number'
          ) {
            const serverTs = latestStore.groupSettings.updatedAtMs ?? 0;
            if (serverTs >= latestGroupSettingsTsRef.current) {
              latestGroupSettingsTsRef.current = serverTs;
              liveAvailable = latestStore.groupSettings.availableRobux;
              setGroupSettings(latestStore.groupSettings);
              saveGroupSettings(latestStore.groupSettings);
            }
          }
        }
      } catch {
        // handled below during atomic server submission
      }

      if (!isAdmin && (liveAvailable <= 0 || selectedPackage.robux > liveAvailable)) {
        setOutOfStockAlert({
          available: Math.max(0, liveAvailable),
          needed: selectedPackage.robux,
          packageTitle: selectedPackage.title,
        });
        return;
      }
    }

    const cleanTrxId = transactionId.trim().toUpperCase();
    if (!cleanTrxId) {
      setPaymentError('Please enter your Transaction ID (TrxID) from your Nagad/Rocket SMS.');
      return;
    }
    const cleanSenderPhone = typeof senderPhone === 'string' ? senderPhone.trim() : '';

    setPaymentError(null);
    setIsSubmittingOrder(true);

    try {
      // Re-verify Roblox community membership automatically before completing Robux payment
      if (isRobuxItem && !isAdmin && timerState.robloxUserId !== null) {
        setIsVerifyingApi(true);
        const stillJoined = await verifyStillMemberInBackground(
          timerState,
          groupSettings.groupId
        );
        setIsVerifyingApi(false);

        if (!stillJoined) {
          return;
        }
      }

      const option = PAYMENT_OPTIONS.find((item) => item.id === selectedPaymentId);
      const methodLabel = option ? option.name : 'Nagad';
      const userEmail = currentUser ? currentUser.email : session.email;

      const existingWaiting = isRobuxItem
        ? orders.find(
            (o) =>
              o.userEmail.toLowerCase() === userEmail.toLowerCase() &&
              o.verifiedAtMs === timerState.verifiedAtMs &&
              o.status === 'Waiting'
          )
        : undefined;

      const orderNumber = existingWaiting
        ? existingWaiting.orderNumber
        : `BM-${Math.floor(1000 + Math.random() * 9000)}`;

      const targetDeliveryAccount = isRobuxItem
        ? timerState.robloxUsername.trim() || (isAdmin ? 'Admin Test' : 'Verified Member')
        : (deliveryAccount?.trim() || userEmail).slice(0, 40);

      // Fail-closed server-side payment verification & atomic unique-TrxID reservation
      const submitRes = await fetch('/api/payments/submit-order', {
        method: 'POST',
        headers: getCustomerAuthHeaders(),
        body: JSON.stringify({
          method: methodLabel,
          trxId: cleanTrxId,
          senderPhone: cleanSenderPhone || undefined,
          packageId: selectedPackage.id,
          packageSnapshot: {
            packageTitle: selectedPackage.title,
            robuxAmount: selectedPackage.robux,
            priceBdt: selectedPackage.priceBdt,
            category: selectedPackage.category || 'Robux',
          },
          expectedAmountBdt: selectedPackage.priceBdt,
          userEmail,
          userName: currentUser ? currentUser.name : 'Store Admin',
          userPhone: currentUser ? currentUser.phone : '',
          robloxUsername: targetDeliveryAccount,
          robloxUserId: isRobuxItem ? timerState.robloxUserId : null,
          existingWaitingOrderId: existingWaiting?.id,
          orderNumber,
          verifiedAtMs: isRobuxItem ? timerState.verifiedAtMs || undefined : undefined,
          unlockAtMs: isRobuxItem ? timerState.unlockAtMs || undefined : undefined,
        }),
      });

      const contentType = submitRes.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        setPaymentError(
          'Server payment verification is required and unavailable right now. No payment can be approved offline.'
        );
        return;
      }

      const submitData = (await submitRes.json().catch(() => ({}))) as {
        ok?: boolean;
        valid?: boolean;
        verified?: boolean;
        flagged?: boolean;
        flagMessage?: string;
        normalizedTrxId?: string;
        status?: OrderStatus;
        order?: OrderRecord;
        error?: string;
      };

      if (!submitRes.ok || !submitData.ok || !submitData.order) {
        setPaymentError(
          submitData.error ||
            'Payment verification failed. Please double-check your TrxID from 01764088123 and try again.'
        );
        return;
      }

      const savedOrder: OrderRecord = {
        ...submitData.order,
        status: normalizeOrderStatus(submitData.order.status),
        priceBdt: Number(submitData.order.priceBdt) || selectedPackage.priceBdt,
        robuxAmount: Number(submitData.order.robuxAmount) || selectedPackage.robux,
        paymentVerified: Boolean(submitData.verified),
      };

      markOrderIdPushed(savedOrder.id);
      syncEpochRef.current += 1;
      const nextOrders = existingWaiting
        ? orders.map((o) => (o.id === existingWaiting.id ? savedOrder : o))
        : [savedOrder, ...orders.filter((o) => o.id !== savedOrder.id)];
      setOrders(nextOrders);
      saveOrders(nextOrders);
      broadcastLiveSyncMessage({ type: 'order_upsert', order: savedOrder });

      setOrderReceipt({
        orderId: savedOrder.orderNumber,
        method: methodLabel,
        transactionId: submitData.normalizedTrxId || savedOrder.transactionId || cleanTrxId,
        verified: Boolean(submitData.verified),
        flagged: Boolean(submitData.flagged),
        flagMessage: submitData.flagMessage,
      });

      const writeMode: 'create' | 'update' =
        existingWaiting && savedOrder.id === existingWaiting.id
          ? 'update'
          : 'create';

      const hasVerifiedFirebaseOwner =
        isCloudConnectedRef.current ||
        Boolean(
          firebaseUserRef.current?.emailVerified &&
            firebaseUserRef.current.email?.toLowerCase() ===
              savedOrder.userEmail.toLowerCase()
        );

      const normMethod: 'Nagad' | 'Rocket' | 'bKash' =
        methodLabel.toLowerCase().includes('rocket')
          ? 'Rocket'
          : methodLabel.toLowerCase().includes('bkash')
          ? 'bKash'
          : 'Nagad';

      const parallelCloudWrites: Promise<unknown>[] = [
        upsertStoreOrder(savedOrder, {
          isAdminMode: isCloudConnectedRef.current,
          mode: writeMode,
        })
          .then((cloudDocId) => {
            dequeuePendingCloudOrder(savedOrder.id);
            if (cloudDocId) markOrderIdPushed(cloudDocId);
          })
          .catch((err) => {
            console.warn('Cloud order write warning:', err);
            enqueuePendingCloudOrder(savedOrder);
          }),
      ];

      if (
        isCloudConnectedRef.current &&
        (savedOrder.status === 'Pending' ||
          savedOrder.status === 'Approved' ||
          savedOrder.status === 'Completed')
      ) {
        parallelCloudWrites.push(upsertPublicFeedItem(savedOrder).catch(() => {}));
      }

      if (hasVerifiedFirebaseOwner) {
        parallelCloudWrites.push(
          reserveUniqueTrxIdInFirestore(
            {
              trxId: submitData.normalizedTrxId || cleanTrxId,
              method: normMethod,
              orderId: savedOrder.id,
              orderNumber: savedOrder.orderNumber,
              userEmail: savedOrder.userEmail,
              amountBdt: savedOrder.priceBdt,
              status: submitData.flagged
                ? 'flagged_mismatch'
                : submitData.verified
                ? 'verified_approved'
                : 'reserved_pending',
              usedAt: savedOrder.confirmedAt || savedOrder.createdAt,
            },
            isCloudConnectedRef.current
          ).catch((err) => {
            console.warn('Cloud TrxID reservation warning:', err);
          })
        );
      }

      void Promise.allSettled(parallelCloudWrites);
      void syncFromServer();
    } catch {
      setPaymentError(
        'Unable to reach server payment verification right now. No payment can be approved without server verification.'
      );
    } finally {
      setIsSubmittingOrder(false);
    }
  };

  return (
    <div
      className={
        isAdmin
          ? 'min-h-screen bg-[#08060A] text-zinc-100 flex flex-col admin-obsidian-shell'
          : 'min-h-screen bg-[#0A090F] text-zinc-100 flex flex-col'
      }
    >
      {/* Top Bar Contract (Customer Storefront Only) */}
      {!isAdmin && (
        <>
      <header className="sticky top-0 z-40 bg-[#0A090F]/85 backdrop-blur-md border-b border-white/[0.06]">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3 sm:gap-8">
          <a
            href="#top"
            className="inline-flex items-center gap-2 font-display text-base sm:text-lg font-bold italic tracking-tight text-white whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#764AF1] rounded"
          >
            <BrandShardLogo className="w-5 h-5 text-white shrink-0" />
            <span>robuxora</span>
          </a>

          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-7 text-xs sm:text-sm font-medium text-zinc-300"
          >
            <button
              type="button"
              onClick={() => setCurrentView('marketplace')}
              className={`inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 ${
                currentView === 'marketplace' ? 'text-white font-semibold' : 'text-zinc-300 hover:text-white'
              }`}
            >
              <ShoppingBag className="w-3.5 h-3.5 text-violet-400 shrink-0" aria-hidden="true" />
              <span>Marketplace</span>
            </button>
            <button
              type="button"
              onClick={() => setCurrentView('store')}
              className={`inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 ${
                currentView === 'store' ? 'text-white font-semibold' : 'text-zinc-300 hover:text-white'
              }`}
            >
              <RobuxMark className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
              <span>Robux Vault</span>
            </button>
            <a
              href="#verification"
              onClick={() => {
                if (currentView !== 'store') {
                  setCurrentView('store');
                  window.setTimeout(() => {
                    document.getElementById('verification')?.scrollIntoView({ behavior: 'smooth' });
                  }, 60);
                }
              }}
              className="inline-flex items-center gap-2 hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-violet-400 shrink-0" aria-hidden="true" />
              <span>Group Verify</span>
            </a>
            {session?.role === 'user' && (
              <a
                href="#my-orders"
                onClick={() => {
                  if (currentView !== 'store') {
                    setCurrentView('store');
                    window.setTimeout(() => {
                      document.getElementById('my-orders')?.scrollIntoView({ behavior: 'smooth' });
                    }, 60);
                  }
                }}
                className="inline-flex items-center gap-2 hover:text-white transition-colors whitespace-nowrap shrink-0"
              >
                <span>My Orders</span>
              </a>
            )}
          </nav>

          <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={
                theme === 'dark'
                  ? 'Switch to White (Light) Mode'
                  : 'Switch to Dark Mode'
              }
              title={
                theme === 'dark'
                  ? 'Switch to White Mode'
                  : 'Switch to Dark Mode'
              }
              className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-white/10 bg-[#171522] text-zinc-200 hover:border-[#764AF1]/60 hover:text-white transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#764AF1]"
            >
              {theme === 'dark' ? (
                <Sun className="w-4 h-4 text-violet-300 shrink-0" aria-hidden="true" />
              ) : (
                <Moon className="w-4 h-4 text-zinc-200 shrink-0" aria-hidden="true" />
              )}
            </button>

            {!session && (
              <button
                type="button"
                onClick={() => handleOpenAuth('signin')}
                className="inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-full bg-[#171522] border border-white/10 px-5 py-2 text-xs font-semibold text-zinc-100 hover:border-[#764AF1]/70 hover:bg-[#764AF1] hover:text-white transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#764AF1]"
              >
                <LogIn className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Sign In</span>
              </button>
            )}

            {currentUser && (
              <button
                type="button"
                onClick={() => setIsProfileModalOpen(true)}
                className="inline-flex min-h-[38px] items-center gap-2 rounded-full bg-[#171522] border border-white/10 px-3.5 py-1.5 text-xs font-semibold text-zinc-100 hover:border-[#764AF1]/70 transition-colors whitespace-nowrap shrink-0"
              >
                {currentUser.avatar && !headerAvatarBroken ? (
                  <img
                    key={currentUser.avatar}
                    src={currentUser.avatar}
                    alt={currentUser.name}
                    onError={() => setHeaderAvatarBroken(true)}
                    className="w-5 h-5 rounded-full object-cover border border-[#764AF1]/70 shrink-0"
                  />
                ) : (
                  <User className="w-3.5 h-3.5 text-violet-300 shrink-0" aria-hidden="true" />
                )}
                <span className="max-w-[110px] truncate">{currentUser.name}</span>
                {currentUserTier.id !== 'starter' && (
                  <span
                    className={`inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-bold border ${currentUserTier.borderClass} ${currentUserTier.bgClass} ${currentUserTier.textClass}`}
                  >
                    {currentUserTier.name}
                  </span>
                )}
              </button>
            )}

            {isAdmin && (
              <a
                href="#admin-dashboard"
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-[#764AF1] px-4 py-2 text-xs font-semibold text-white hover:bg-[#855DF7] transition-colors whitespace-nowrap shrink-0"
              >
                <Shield className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Admin Panel</span>
              </a>
            )}
          </div>
        </div>
      </header>

      {/* Mobile Navigation Bar (visible directly below top bar on mobile viewports) */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden border-b border-white/[0.06] bg-[#0A090F]/85 px-4 py-2.5"
      >
        <div className="max-w-6xl mx-auto flex items-center gap-2 overflow-x-auto">
          <button
            type="button"
            onClick={() => setCurrentView('marketplace')}
            className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              currentView === 'marketplace'
                ? 'bg-[#764AF1] text-white border border-[#8B5CF6]'
                : 'bg-[#171522] text-zinc-100 border border-white/10 hover:border-[#764AF1]/60'
            }`}
          >
            <ShoppingBag className="w-3.5 h-3.5 text-violet-300 shrink-0" aria-hidden="true" />
            <span>Marketplace</span>
          </button>
          <button
            type="button"
            onClick={() => setCurrentView('store')}
            className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              currentView === 'store'
                ? 'bg-[#764AF1] text-white border border-[#8B5CF6]'
                : 'bg-[#171522] text-zinc-300 border border-white/10 hover:text-white'
            }`}
          >
            <RobuxMark className="w-3.5 h-3.5 shrink-0" />
            <span>Robux Vault</span>
          </button>
          <a
            href="#verification"
            onClick={() => {
              if (currentView !== 'store') {
                setCurrentView('store');
                window.setTimeout(() => {
                  document.getElementById('verification')?.scrollIntoView({ behavior: 'smooth' });
                }, 60);
              }
            }}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-[#171522] border border-white/10 px-3.5 py-1.5 text-xs font-medium text-zinc-300 hover:text-white transition-colors whitespace-nowrap shrink-0"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-violet-400 shrink-0" aria-hidden="true" />
            <span>Group Verify</span>
          </a>
          {session?.role === 'user' && (
            <a
              href="#my-orders"
              onClick={() => {
                if (currentView !== 'store') {
                  setCurrentView('store');
                  window.setTimeout(() => {
                    document.getElementById('my-orders')?.scrollIntoView({ behavior: 'smooth' });
                  }, 60);
                }
              }}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-[#171522] border border-white/10 px-3.5 py-1.5 text-xs font-medium text-zinc-300 hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              <span>My Orders</span>
            </a>
          )}
        </div>
      </nav>
        </>
      )}

      <main id="top" className="flex-1">
        {/* LIVE CUSTOMER ORDER CONFIRMATION BANNER */}
        {!isAdmin &&
          session?.role === 'user' &&
          latestConfirmedOrder &&
          confirmedBannerKey !== dismissedConfirmBannerKey && (
            <div className="bg-emerald-500/10 border-b border-emerald-500/30">
              <div className="max-w-6xl mx-auto px-4 sm:px-6 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start sm:items-center gap-2.5 text-xs text-emerald-200">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5 sm:mt-0" aria-hidden="true" />
                  <span>
                    <strong className="text-emerald-300 font-semibold">
                      {latestConfirmedOrder.status === 'Completed'
                        ? `Order #${latestConfirmedOrder.orderNumber} Delivered!`
                        : `Order #${latestConfirmedOrder.orderNumber} Confirmed by Admin!`}
                    </strong>{' '}
                    {latestConfirmedOrder.packageTitle} for{' '}
                    <span className="font-mono text-white">
                      {latestConfirmedOrder.robloxUsername}
                    </span>
                  </span>
                </div>
                <div className="flex items-center gap-2 self-end sm:self-auto shrink-0">
                  <a
                    href="#my-orders"
                    className="inline-flex min-h-[34px] items-center justify-center rounded-full bg-emerald-400 px-3.5 py-1 text-xs font-semibold text-zinc-950 hover:bg-emerald-300 transition-colors whitespace-nowrap"
                  >
                    View Order Status
                  </a>
                  <button
                    type="button"
                    aria-label="Dismiss confirmation banner"
                    onClick={() => setDismissedConfirmBannerKey(confirmedBannerKey)}
                    className="flex h-8 w-8 items-center justify-center rounded-full text-emerald-200/80 hover:bg-emerald-500/20 hover:text-white"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          )}

        {/* ADMIN CONTROL PANEL */}
        {isAdmin && (
          <Suspense fallback={<div className="min-h-screen bg-[#08060A]" />}>
            <AdminDashboard
              packages={packages}
              orders={orders}
              users={users}
              verifiedPayments={verifiedPayments}
              paymentSecurityLogs={paymentSecurityLogs}
              adminToken={adminToken}
              adminEmail={session?.email || null}
              groupSettings={groupSettings}
              isCloudConnected={isCloudConnected}
              connectedCloudEmail={firebaseUser?.email || null}
              cloudConnectError={cloudConnectError}
              isSyncingCloud={isSyncingCloud}
              persistenceMode={persistenceMode}
              onConnectCloud={(force) => void handleConnectCloud(force)}
              onDismissCloudError={() => setCloudConnectError(null)}
              onSyncCloudNow={() => void syncAllToFirestore()}
              onSignOut={handleSignOut}
              onAddPackage={handleAddPackage}
              onUpdatePackage={handleUpdatePackage}
              onDeletePackage={handleDeletePackage}
              onUpdateOrderStatus={(id, st) => handleUpdateOrderStatus(id, st)}
              onUnlockOrderTimer={(id) => handleUnlockOrderTimer(id)}
              onDeleteOrder={handleDeleteOrder}
              onAddVerifiedPayment={handleAddVerifiedPayment}
              onDeleteVerifiedPayment={(id) => void handleDeleteVerifiedPayment(id)}
              onRefreshOrders={() => {
                void syncOrdersFastFromServer();
                void syncFromServer();
                if (isCloudConnectedRef.current) void refreshOrdersFromCloud();
              }}
              onSaveGroupSettings={handleSaveGroupSettings}
            />
          </Suspense>
        )}

        {/* MARKETPLACE VIEW OR STOREFRONT (Hidden when Admin is signed in) */}
        {!isAdmin &&
          (currentView === 'marketplace' ? (
          <div className="max-w-6xl mx-auto px-4 sm:px-6 py-10 space-y-8 animate-in fade-in duration-200">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-white/10 pb-6">
              <div>
                <h1 className="font-display text-3xl font-bold text-white">Marketplace</h1>
                <p className="text-sm text-zinc-400 mt-1">
                  {marketCategory === 'Robux'
                    ? 'Verified Robux packages delivered via Group Payout after your 15-day hold.'
                    : 'PC & Mobile game editions and Steam USD Wallet gift codes.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <div className="relative">
                  <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-400" />
                  <input
                    type="text"
                    value={marketSearch}
                    onChange={(e) => setMarketSearch(e.target.value)}
                    placeholder="Search marketplace..."
                    className="w-full sm:w-64 rounded-xl bg-[#141019] border border-white/15 pl-10 pr-4 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-[#764AF1]"
                  />
                </div>
                <label className="flex items-center gap-2 rounded-xl bg-[#141019] border border-white/15 px-3 py-2 text-xs font-medium text-zinc-300">
                  <SlidersHorizontal className="w-3.5 h-3.5 text-violet-400 shrink-0" aria-hidden="true" />
                  <select
                    aria-label="Sort marketplace items"
                    value={marketSort}
                    onChange={(e) => setMarketSort(e.target.value)}
                    className="bg-transparent text-xs font-medium text-zinc-200 focus:outline-none cursor-pointer"
                  >
                    <option value="Default" className="bg-[#141019]">Sort: Default</option>
                    <option value="Price: Low to High" className="bg-[#141019]">Price: Low to High</option>
                    <option value="Price: High to Low" className="bg-[#141019]">Price: High to Low</option>
                  </select>
                </label>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
              {/* Left Sidebar: Categories */}
              <div className="lg:col-span-3 rounded-2xl bg-[#110E15] border border-white/[0.09] p-5 space-y-3">
                <h3 className="font-display text-sm font-semibold text-white uppercase tracking-wider mb-2">Categories</h3>
                <div className="space-y-1">
                  {MARKETPLACE_CATEGORIES.map((cat) => {
                    const activeCat = marketCategory === 'Robux' ? 'Robux' : 'All Games';
                    const activeItems = packages.filter((p) => !isLegacyRemovedPackage(p));
                    const count =
                      cat === 'All Games'
                        ? activeItems.filter((p) => !isRobuxCategory(p.category)).length
                        : activeItems.filter((p) => isRobuxCategory(p.category)).length;
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setMarketCategory(cat)}
                        className={`w-full text-left rounded-xl px-3.5 py-2.5 text-xs font-medium transition-colors flex items-center justify-between ${
                          activeCat === cat
                            ? 'bg-[#764AF1] text-white font-semibold'
                            : 'text-zinc-300 hover:bg-white/[0.06] hover:text-white'
                        }`}
                      >
                        <span>{cat}</span>
                        <span className="text-[10px] opacity-75 font-mono">{count}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Main Item Grid */}
              <div className="lg:col-span-9 space-y-6">
                {(() => {
                  const activeMarketCat = marketCategory === 'Robux' ? 'Robux' : 'All Games';
                  const filteredMarketPackages = packages
                    .filter((pkg) => {
                      if (isLegacyRemovedPackage(pkg)) return false;
                      if (activeMarketCat === 'Robux') {
                        if (!isRobuxCategory(pkg.category)) return false;
                      } else if (isRobuxCategory(pkg.category)) {
                        return false;
                      }
                      if (marketSearch.trim()) {
                        const q = marketSearch.trim().toLowerCase();
                        return (
                          pkg.title.toLowerCase().includes(q) ||
                          pkg.deliveryNote.toLowerCase().includes(q) ||
                          (pkg.tierLabel || '').toLowerCase().includes(q)
                        );
                      }
                      return true;
                    })
                    .slice()
                    .sort((a, b) => {
                      if (marketSort === 'Price: Low to High') return a.priceBdt - b.priceBdt;
                      if (marketSort === 'Price: High to Low') return b.priceBdt - a.priceBdt;
                      return 0;
                    });

                  if (filteredMarketPackages.length === 0) {
                    return (
                      <div className="rounded-2xl bg-[#130F1A] border border-white/[0.09] p-8 text-center space-y-2">
                        <p className="text-sm font-medium text-zinc-200">
                          No {activeMarketCat === 'Robux' ? 'Robux' : 'All Games'} items found.
                        </p>
                        <p className="text-xs text-zinc-400">
                          Try clearing your search or switching sections on the left.
                        </p>
                      </div>
                    );
                  }

                  return (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                      {filteredMarketPackages.map((pkg) => {
                      const cleanImg = sanitizeImage(pkg.image);
                      const hasDiscount = typeof pkg.originalPriceBdt === 'number' && pkg.originalPriceBdt > pkg.priceBdt;
                      const liveAvailable = groupSettings?.availableRobux ?? 25400;
                      const isRobuxItem = isRobuxCategory(pkg.category);
                      const isPkgOutOfStock = isRobuxItem
                        ? liveAvailable <= 0 || liveAvailable < pkg.robux
                        : false;
                      const steamMatch = pkg.id.startsWith('pkg-steam-')
                        ? pkg.title.match(/\$\d+/)?.[0]
                        : null;
                      return (
                        <div
                          key={pkg.id}
                          className="rounded-2xl bg-[#130F1A] border border-white/[0.09] hover:border-[#764AF1]/50 p-4 flex flex-col justify-between space-y-4 transition-all duration-200 hover:-translate-y-1 shadow-xl group"
                        >
                          <div className="relative aspect-square rounded-xl bg-[#09070B] border border-white/[0.08] overflow-hidden flex items-center justify-center p-4">
                            <span className="absolute top-2.5 left-2.5 z-10 inline-flex items-center gap-1 rounded-full bg-violet-500/20 border border-violet-500/40 px-2.5 py-0.5 text-[10px] font-bold text-violet-300 uppercase">
                              {isRobuxItem ? 'Robux' : 'All Games'}
                            </span>
                            {steamMatch ? (
                              <span className="absolute top-2.5 right-2.5 z-10 inline-flex items-center gap-1 rounded-full bg-sky-500/25 border border-sky-400/50 px-2.5 py-0.5 text-[10px] font-bold text-sky-200 font-mono uppercase">
                                {steamMatch} USD
                              </span>
                            ) : (
                              <span className="absolute top-2.5 right-2.5 z-10 inline-flex items-center gap-1 rounded-full bg-amber-500/20 border border-amber-500/40 px-2.5 py-0.5 text-[10px] font-bold text-amber-300 uppercase">
                                SALE
                              </span>
                            )}
                            {cleanImg ? (
                              <img
                                src={cleanImg}
                                alt={pkg.title}
                                referrerPolicy="no-referrer"
                                className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300 rounded-lg"
                              />
                            ) : (
                              <div className="flex flex-col items-center justify-center text-center space-y-2">
                                <RobuxMark className="w-12 h-12 text-[#764AF1]" />
                                <span className="text-xs font-mono text-zinc-400">{pkg.tierLabel}</span>
                              </div>
                            )}
                          </div>

                          <div className="space-y-1.5">
                            <div className="font-display font-semibold text-sm text-zinc-100">{pkg.title}</div>
                            <div className="flex items-center justify-between gap-2 text-[11px]">
                              <span className="text-zinc-400 truncate">{pkg.deliveryNote}</span>
                              <span
                                className={`font-medium whitespace-nowrap ${
                                  isPkgOutOfStock ? 'text-red-400' : 'text-emerald-400'
                                }`}
                              >
                                {isPkgOutOfStock ? 'Out of Stock' : 'Available'}
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center justify-between pt-2 border-t border-white/[0.07]">
                            <div>
                              {hasDiscount && (
                                <div className="text-[11px] text-zinc-500 line-through font-mono">
                                  ৳{pkg.originalPriceBdt} BDT
                                </div>
                              )}
                              <div className="font-mono font-bold text-sm text-[#E6C7DC]">
                                ৳{pkg.priceBdt} BDT
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setCurrentView('store');
                                handleBuyNow(pkg);
                              }}
                              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full bg-[#764AF1] hover:bg-[#855DF7] px-4 py-1.5 text-xs font-semibold text-white transition-colors"
                            >
                              <ShoppingBag className="w-3.5 h-3.5" />
                              <span>Buy Now</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                    </div>
                  );
                })()}
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-0">
        {/* LIVE ROBUX BOARD AT START OF WEBSITE */}
        <div className="hero-cosmic-canvas">
          <RobuxBoard
            groupSettings={groupSettings}
            packages={robuxPackages}
            onQuickAction={() => {
              const primaryPkg =
                (selectedPackage && isRobuxCategory(selectedPackage.category)
                  ? selectedPackage
                  : robuxPackages[0]) ||
                packages[0] ||
                null;
              if (primaryPkg && (groupSettings?.availableRobux ?? 25400) > 0) {
                handleBuyNow(primaryPkg);
              } else {
                document.getElementById('packages')?.scrollIntoView({ behavior: 'smooth' });
              }
            }}
          />
        </div>

        {/* 1. CURVED COSMIC HERO SECTION */}
        <section className="hero-cosmic-canvas relative overflow-hidden pt-10 pb-20 sm:pt-12 sm:pb-24">
          <div className="max-w-6xl mx-auto px-6 relative z-10">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-center">
              <div className="lg:col-span-6 flex flex-col justify-center space-y-6">
                <h1 className="font-display text-4xl sm:text-5xl lg:text-[3.35rem] font-bold tracking-tight text-white leading-[1.1] text-balance">
                  Meet the <span className="italic font-semibold text-[#8B5CF6]">best</span> Robux marketplace in Roblox
                </h1>

                <p className="text-sm sm:text-base text-zinc-400 leading-relaxed max-w-md">
                  Unforgettable experience of verified Group Payouts, real-time Roblox API checks, and automatic 15-day security holds — with zero account password needed.
                </p>

                <div className="flex flex-wrap items-center gap-6 pt-1">
                  <a
                    href="#packages"
                    className="inline-flex min-h-[46px] items-center justify-center gap-1.5 rounded-full bg-[#764AF1] px-7 py-3 text-sm font-semibold text-white hover:bg-[#855DF7] transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]"
                  >
                    <span>Visit Market</span>
                    <ChevronRight className="w-4 h-4 shrink-0" aria-hidden="true" />
                  </a>

                  <a
                    href="#verification"
                    className="inline-flex min-h-[44px] items-center justify-center text-sm font-medium text-zinc-200 hover:text-white transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6] rounded px-1"
                  >
                    Learn more
                  </a>
                </div>

                <div className="pt-4 border-t border-white/[0.08] flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-400">
                  <span>Velvet Visions Studio</span>
                  <span aria-hidden="true">·</span>
                  <span>Live Roblox API Verification</span>
                  <span aria-hidden="true">·</span>
                  <span>15-Day Security Hold</span>
                </div>
              </div>

              <div className="lg:col-span-6 relative flex items-center justify-center min-h-[300px] sm:min-h-[380px]">
                {/* Geometric angled diamond outline & violet triangle accent behind character */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute w-64 h-64 sm:w-80 sm:h-80 rotate-45 rounded-2xl border border-[#764AF1]/25 bg-gradient-to-br from-[#764AF1]/15 via-transparent to-transparent"
                />
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute right-10 sm:right-16 top-16 w-44 h-44 sm:w-56 sm:h-56 rotate-45 rounded-xl bg-gradient-to-tr from-[#6D28D9]/45 to-[#8B5CF6]/70 blur-[1px]"
                />
                <div className="relative z-10 w-64 sm:w-80 aspect-[3/4] flex items-end justify-center">
                  <ResilientImage
                    src="/src/assets/images/hero_roblox_character_1795779452167.jpg"
                    alt="Stylized Roblox avatar steampunk character in violet vault lighting"
                    title="RobuxOra Verified Vault"
                    className="w-full h-full object-cover rounded-3xl [mask-image:radial-gradient(ellipse_at_center,black_62%,transparent_100%)]"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Sweeping Curved Horizon Divider */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 z-20 overflow-hidden leading-none"
          >
            <svg
              viewBox="0 0 1440 84"
              preserveAspectRatio="none"
              className="w-full h-10 sm:h-16 block"
            >
              <path
                d="M0,12 Q720,96 1440,12 L1440,84 L0,84 Z"
                fill={theme === 'light' ? '#f8f9fc' : '#0A090F'}
              />
              <path
                d="M0,12 Q720,96 1440,12"
                fill="none"
                stroke="rgba(139, 92, 246, 0.38)"
                strokeWidth="1.5"
              />
            </svg>
          </div>
        </section>

        {/* 2. TRENDING NOW / ROBUX PACKAGES SECTION */}
        <section
          id="packages"
          className="pt-8 pb-20"
          aria-labelledby="packages-heading"
        >
          <div className="max-w-6xl mx-auto px-6 space-y-12">
            <div className="text-center max-w-md mx-auto space-y-2.5">
              <h2
                id="packages-heading"
                className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-white"
              >
                Trending Now
              </h2>
              <p className="text-sm text-zinc-400 leading-relaxed">
                Packages gaining popularity right now. Most users select a vault pack to activate their instant group verification.
              </p>
            </div>

            {(groupSettings?.availableRobux ?? 25400) <= 0 && (
              <RestockCountdownCard
                availableRobux={groupSettings?.availableRobux ?? 0}
                restockTimestamp={groupSettings?.restockTimestamp}
              />
            )}

            {robuxPackages.length === 0 ? (
              <div className="rounded-2xl bg-[#110F1B] border border-white/[0.06] p-10 text-center text-sm text-zinc-400">
                No Robux packages are currently listed. Sign in as Admin to add new packages.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                {robuxPackages.map((pkg, idx) => {
                  const isSelected = selectedPackage?.id === pkg.id;
                  const displayArtwork = pkg.image?.trim() || DEFAULT_PRODUCT_IMAGE;
                  return (
                    <article
                      key={pkg.id}
                      className={`group relative flex flex-col rounded-2xl bg-[#110F1B] border p-5 transition-all duration-200 ${
                        isSelected
                          ? 'border-[#764AF1]/80 shadow-xl shadow-[#764AF1]/15'
                          : 'border-white/[0.06] hover:border-[#764AF1]/45'
                      }`}
                    >
                      {/* Clean Centered Header Row */}
                      <div className="flex items-center justify-center gap-2 pb-4 text-sm font-semibold text-zinc-100">
                        <RobuxMark className="w-4 h-4 text-[#8B5CF6] shrink-0" />
                        <span>{pkg.tierLabel || 'Robux Vault'}</span>
                      </div>

                      {/* Inner Item Showcase Box */}
                      <div className="rounded-xl bg-[#161422] border border-white/[0.05] p-3.5 flex flex-col justify-between flex-1">
                        <div className="aspect-square w-full overflow-hidden rounded-lg bg-[#12101B] flex items-center justify-center mb-3.5">
                          <ResilientImage
                            src={displayArtwork}
                            alt={`${pkg.title} vault bundle`}
                            title={pkg.title}
                            className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                          />
                        </div>

                        <div className="space-y-1">
                          <h3 className="font-display text-base font-semibold text-zinc-100 truncate">
                            {pkg.title}
                          </h3>
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-mono font-bold text-zinc-100 tabular-nums">
                              ৳{pkg.priceBdt}.00
                            </span>
                            <span className="text-zinc-400 truncate">
                              {pkg.deliveryNote || 'Group Payout'}
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Centered Rounded Pill Action */}
                      <div className="pt-5 flex justify-center">
                        <button
                          type="button"
                          onClick={() => handleBuyNow(pkg)}
                          className={`inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-full px-6 py-2 text-xs font-semibold transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6] ${
                            isSelected
                              ? 'bg-[#764AF1] text-white border border-[#8B5CF6]'
                              : 'bg-[#181524] border border-white/[0.08] text-zinc-200 hover:bg-[#764AF1] hover:border-[#764AF1] hover:text-white'
                          }`}
                        >
                          <span>Visit Market</span>
                          <ChevronRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </section>

        {/* 3. BUY ROBUX INSTANTLY PROMOTIONAL BANNER + LIVE STOCK STATUS */}
        {(() => {
          const liveAvailable = groupSettings?.availableRobux ?? 25400;
          const isOutOfStock = liveAvailable <= 0;
          const primaryPkg =
            (selectedPackage && isRobuxCategory(selectedPackage.category)
              ? selectedPackage
              : robuxPackages[0]) ||
            packages[0] ||
            null;
          return (
            <section className="py-10">
              <div className="max-w-6xl mx-auto px-6 space-y-4">
                <div
                  className={`relative rounded-3xl bg-gradient-to-r from-[#110F1B] via-[#141120] to-[#1A1626] border overflow-hidden ${
                    isOutOfStock
                      ? 'border-red-500/45 stock-alert-red'
                      : 'border-white/[0.06]'
                  }`}
                >
                  <div className="grid grid-cols-1 lg:grid-cols-12 items-center">
                    <div className="lg:col-span-7 p-7 sm:p-11 space-y-5 relative z-10">
                      <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white leading-tight max-w-md text-balance">
                        Buy Robux instantly. Without any limits.
                      </h2>
                      <p className="text-sm text-zinc-400 leading-relaxed max-w-md">
                        RobuxOra provides verified Robux group-fund delivery directly through our official Roblox community with live stock checks.
                      </p>

                      {/* Clean Real-Time Stock Status Line */}
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                        <span
                          className={`font-mono font-semibold tabular-nums ${
                            isOutOfStock ? 'text-red-400' : 'text-emerald-400'
                          }`}
                        >
                          {liveAvailable.toLocaleString()} Robux Available
                        </span>
                        <span className="text-zinc-600" aria-hidden="true">·</span>
                        <span className="text-zinc-400">
                          {isOutOfStock
                            ? 'Out of Stock — Waiting for Admin Restock'
                            : 'Official Group Funds Active'}
                        </span>
                      </div>

                      <div className="pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            if (primaryPkg) {
                              handleBuyNow(primaryPkg);
                            } else {
                              document
                                .getElementById('packages')
                                ?.scrollIntoView({ behavior: 'smooth' });
                            }
                          }}
                          className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-full bg-[#1C1928] border border-white/10 px-6 py-2.5 text-xs font-semibold text-white hover:bg-[#764AF1] hover:border-[#764AF1] transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]"
                        >
                          <span>Buy Robux</span>
                          <ChevronRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    <div className="lg:col-span-5 relative h-56 sm:h-72 lg:h-full min-h-[240px] flex items-center justify-end overflow-hidden">
                      <ResilientImage
                        src="/src/assets/images/promo_gold_robux_1795779452895.jpg"
                        alt="Gold hexagonal Robux emblem"
                        title="Instant Robux Vault"
                        className="w-full h-full object-cover object-center [mask-image:linear-gradient(to_left,black_55%,transparent_100%)]"
                      />

                      {/* Floating Payout Proof Tags matching reference mockup */}
                      <div className="pointer-events-none absolute bottom-6 left-4 sm:left-8 rounded-full bg-[#181523]/90 backdrop-blur-md border border-white/10 px-3.5 py-2 flex items-center gap-2.5 shadow-xl">
                        <div className="w-7 h-7 rounded-full bg-amber-400/20 border border-amber-400/40 flex items-center justify-center text-amber-300 shrink-0">
                          <RobuxMark className="w-3.5 h-3.5" />
                        </div>
                        <div className="leading-tight">
                          <div className="font-mono text-xs font-bold text-white tabular-nums">
                            +{(primaryPkg?.robux ?? 1700).toLocaleString()} R$
                          </div>
                          <div className="text-[10px] text-zinc-400">
                            {isOutOfStock ? 'Restock pending' : 'Group funds ready'}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {isOutOfStock && (
                  <RestockCountdownCard
                    availableRobux={liveAvailable}
                    restockTimestamp={groupSettings?.restockTimestamp}
                  />
                )}
              </div>
            </section>
          );
        })()}

        {/* 4. LIVE FEED SECTION */}
        <section id="live-feed" className="py-16" aria-labelledby="live-feed-heading">
          <div className="max-w-6xl mx-auto px-6 space-y-10">
            {(() => {
              const liveAvailable = groupSettings?.availableRobux ?? 25400;
              const isGlobalOutOfStock = liveAvailable <= 0;
              const feedMap = new Map<
                string,
                { id: string; packageTitle: string; priceBdt: number; createdAt: string }
              >();
              for (const ord of orders) {
                const st = normalizeOrderStatus(ord.status);
                if ((st === 'Pending' || st === 'Approved' || st === 'Completed') && ord.priceBdt > 0) {
                  feedMap.set(ord.id, {
                    id: ord.id,
                    packageTitle: ord.packageTitle,
                    priceBdt: ord.priceBdt,
                    createdAt: ord.createdAt,
                  });
                }
              }
              for (const fi of publicFeedItems) {
                if (!feedMap.has(fi.id)) {
                  feedMap.set(fi.id, {
                    id: fi.id,
                    packageTitle: fi.packageTitle,
                    priceBdt: fi.priceBdt,
                    createdAt: fi.createdAtIso,
                  });
                }
              }
              const recentOrders = Array.from(feedMap.values())
                .sort(
                  (a, b) =>
                    new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
                )
                .slice(0, 4);

              return (
                <>
                  <div className="text-center max-w-md mx-auto space-y-2.5">
                    <h2
                      id="live-feed-heading"
                      className="font-display text-3xl font-bold tracking-tight text-white"
                    >
                      Live Feed
                    </h2>
                    <p className="text-sm text-zinc-400 leading-relaxed">
                      Here you can view real-time statistics and data on the latest transactions on our platform
                    </p>
                    <div className="flex items-center justify-center gap-2 text-xs pt-1">
                      <span
                        className={`font-mono font-semibold tabular-nums ${
                          isGlobalOutOfStock ? 'text-red-400' : 'text-emerald-400'
                        }`}
                      >
                        {liveAvailable.toLocaleString()} Robux Available
                      </span>
                      <span className="text-zinc-600" aria-hidden="true">·</span>
                      <span className={isGlobalOutOfStock ? 'text-red-300' : 'text-zinc-400'}>
                        {isGlobalOutOfStock ? 'Out of Stock — Restock Pending' : 'Live Stock Ready'}
                      </span>
                    </div>
                  </div>

                  {recentOrders.length > 0 ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                      {recentOrders.map((order, idx) => (
                        <div
                          key={order.id}
                          className="rounded-2xl bg-[#110F1B] border border-white/[0.06] p-4 flex items-center gap-3.5 hover:border-[#764AF1]/40 transition-colors"
                        >
                          <div className="w-12 h-12 rounded-xl bg-[#161422] border border-white/[0.06] overflow-hidden shrink-0">
                            <ResilientImage
                              src={VAULT_ARTWORKS[idx % VAULT_ARTWORKS.length]}
                              alt={order.packageTitle}
                              title={order.packageTitle}
                              className="w-full h-full object-cover"
                            />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="text-sm font-semibold text-zinc-100 truncate">
                              {order.packageTitle}
                            </div>
                            <div className="flex items-center justify-between gap-2 mt-1 text-xs">
                              <span className="font-mono font-semibold text-zinc-300 tabular-nums">
                                ৳{order.priceBdt}.00
                              </span>
                              <span className="text-[11px] text-zinc-500 whitespace-nowrap">
                                {formatRelativeAgo(order.createdAt)}
                              </span>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                      {robuxPackages.slice(0, 4).map((pkg) => {
                        const isPkgOutOfStock = liveAvailable <= 0 || liveAvailable < pkg.robux;
                        return (
                          <button
                            key={pkg.id}
                            type="button"
                            onClick={() => handleBuyNow(pkg)}
                            className={`text-left rounded-2xl bg-[#110F1B] border p-4 flex items-center gap-3.5 transition-colors ${
                              isPkgOutOfStock
                                ? 'border-red-500/20 hover:border-red-500/45'
                                : 'border-white/[0.06] hover:border-[#764AF1]/50'
                            }`}
                          >
                            <div className="w-12 h-12 rounded-xl bg-[#161422] border border-white/[0.06] overflow-hidden shrink-0">
                              <ResilientImage
                                src={pkg.image?.trim() || DEFAULT_PRODUCT_IMAGE}
                                alt={pkg.title}
                                title={pkg.title}
                                className="w-full h-full object-cover"
                              />
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="text-sm font-semibold text-zinc-100 truncate">
                                {pkg.title}
                              </div>
                              <div className="flex items-center justify-between gap-2 mt-1 text-xs">
                                <span className="font-mono font-semibold text-zinc-300 tabular-nums">
                                  ৳{pkg.priceBdt}.00
                                </span>
                                <span
                                  className={`text-[11px] font-medium whitespace-nowrap ${
                                    isPkgOutOfStock ? 'text-red-400' : 'text-emerald-400'
                                  }`}
                                >
                                  {isPkgOutOfStock ? 'Out of Stock' : 'Available'}
                                </span>
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        </section>

        {/* 3. ON-PAGE VERIFICATION, 15-DAY TIMER & PAYMENT SECTION */}
        <VerificationAndPaymentSection
          isSignedIn={isSignedIn}
          isAdmin={isAdmin}
          selectedPackage={selectedPackage}
          groupSettings={groupSettings}
          availableRobux={groupSettings?.availableRobux ?? 25400}
          robloxUsername={timerState.robloxUsername}
          onUsernameChange={handleUsernameChange}
          hasClickedGroupLink={timerState.hasClickedGroupLink}
          isGroupVerified={isSignedIn && timerState.isGroupVerified}
          isVerifyingApi={isVerifyingApi}
          isSubmittingOrder={isSubmittingOrder}
          remainingSeconds={
            isSignedIn && timerState.isGroupVerified
              ? remainingSeconds
              : FIFTEEN_DAYS_SECONDS
          }
          savedVerifiedTimers={savedVerifiedTimers}
          errorMessage={errorMessage}
          paymentError={paymentError}
          selectedPaymentId={selectedPaymentId}
          orderReceipt={orderReceipt}
          liveReceiptOrder={liveReceiptOrder}
          onRequireSignIn={requireSignInPrompt}
          onGroupLinkClick={handleGroupLinkClick}
          onVerifyMembership={handleVerifyMembership}
          onSwitchRobloxUsername={handleSwitchRobloxUsername}
          onSelectSavedUsername={handleSelectSavedUsername}
          onAdminUnlockTimer={handleAdminUnlockTimer}
          onStartAnotherOrder={handleStartAnotherOrder}
          onClearPaymentError={() => setPaymentError(null)}
          onSelectPayment={(id) => {
            setPaymentError(null);
            setSelectedPaymentId(id);
          }}
          onShowOutOfStock={() => {
            if (!selectedPackage) return;
            setOutOfStockAlert({
              available: Math.max(0, groupSettings?.availableRobux ?? 25400),
              needed: selectedPackage.robux,
              packageTitle: selectedPackage.title,
            });
          }}
          onCompleteOrder={(trxId, senderPhone, deliveryAccount) =>
            void handleCompleteOrder(trxId, senderPhone, deliveryAccount)
          }
        />

        {/* LIVE CUSTOMER ORDER STATUS & CONFIRMATION TRACKER */}
        {session?.role === 'user' && (
          <CustomerOrdersSection
            userEmail={currentUser ? currentUser.email : session.email}
            orders={userOrders}
            onRefresh={() => void syncFromServer()}
          />
        )}

        {/* 5. FAQ SECTION */}
        <section
          id="faq"
          className="py-16 border-t border-white/[0.06]"
          aria-labelledby="faq-heading"
        >
          <div className="max-w-6xl mx-auto px-6 space-y-10">
            <div className="text-center max-w-md mx-auto space-y-2">
              <h2
                id="faq-heading"
                className="font-display text-3xl font-bold tracking-tight text-white"
              >
                Frequently Asked Questions
              </h2>
              <p className="text-xs text-zinc-400">
                Payout policy, live group verification, and 15-day hold details
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              {FAQ_ITEMS.map((item, idx) => (
                <div
                  key={item.q}
                  className="rounded-2xl bg-[#110F1B] border border-white/[0.06] p-6 space-y-3"
                >
                  <h3 className="font-display text-base font-semibold text-zinc-100 leading-snug">
                    0{idx + 1}. {item.q}
                  </h3>
                  <p className="text-sm text-zinc-400 leading-relaxed">
                    {item.a}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>
          </div>
        ))}
      </main>

      {/* Footer */}
      {!isAdmin && (
      <footer className="border-t border-white/[0.06] py-10 bg-[#0A090F]">
        <div className="max-w-6xl mx-auto px-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs text-zinc-500">
          <div className="flex flex-wrap items-center gap-2.5">
            <BrandShardLogo className="w-4 h-4 text-zinc-300 shrink-0" />
            <span className="font-display font-bold italic text-zinc-200">
              robuxora
            </span>
            <span aria-hidden="true">·</span>
            <span>Velvet Visions Studio Community Storefront</span>
          </div>

          <div className="flex flex-wrap items-center gap-6">
            <a
              href="#packages"
              className="hover:text-zinc-200 transition-colors whitespace-nowrap"
            >
              Robux Vault
            </a>
            <a
              href="#verification"
              className="hover:text-zinc-200 transition-colors whitespace-nowrap"
            >
              Group Verify
            </a>
            <a
              href="#live-feed"
              className="hover:text-zinc-200 transition-colors whitespace-nowrap"
            >
              Live Feed
            </a>
          </div>
        </div>
      </footer>
      )}

      {/* Checkout & Real-Time API Verification Modal */}
      {!isAdmin && isCheckoutModalOpen && (
        <Suspense fallback={null}>
          <VerificationModal
            isOpen={isCheckoutModalOpen}
            isSignedIn={isSignedIn}
            isAdmin={isAdmin}
            selectedPackage={selectedPackage}
            groupSettings={groupSettings}
            availableRobux={groupSettings?.availableRobux ?? 25400}
            robloxUsername={timerState.robloxUsername}
            onUsernameChange={handleUsernameChange}
            hasClickedGroupLink={timerState.hasClickedGroupLink}
            isGroupVerified={isSignedIn && timerState.isGroupVerified}
            isVerifyingApi={isVerifyingApi}
            isSubmittingOrder={isSubmittingOrder}
            remainingSeconds={
              isSignedIn && timerState.isGroupVerified
                ? remainingSeconds
                : FIFTEEN_DAYS_SECONDS
            }
            savedVerifiedTimers={savedVerifiedTimers}
            errorMessage={errorMessage}
            paymentError={paymentError}
            selectedPaymentId={selectedPaymentId}
            orderReceipt={orderReceipt}
            onClose={() => setIsCheckoutModalOpen(false)}
            onRequireSignIn={requireSignInPrompt}
            onGroupLinkClick={handleGroupLinkClick}
            onVerifyMembership={handleVerifyMembership}
            onSwitchRobloxUsername={handleSwitchRobloxUsername}
            onSelectSavedUsername={handleSelectSavedUsername}
            onAdminUnlockTimer={handleAdminUnlockTimer}
            onClearPaymentError={() => setPaymentError(null)}
            onSelectPayment={(id) => {
              setPaymentError(null);
              setSelectedPaymentId(id);
            }}
            onShowOutOfStock={() => {
              if (!selectedPackage) return;
              setOutOfStockAlert({
                available: Math.max(0, groupSettings?.availableRobux ?? 25400),
                needed: selectedPackage.robux,
                packageTitle: selectedPackage.title,
              });
            }}
            onSubmitOrder={(trxId, senderPhone, deliveryAccount) =>
              void handleCompleteOrder(trxId, senderPhone, deliveryAccount)
            }
          />
        </Suspense>
      )}

      {/* Sign In / Create Account / Admin Sign In Modal */}
      {isAuthModalOpen && (
        <Suspense fallback={null}>
          <AuthModal
            isOpen={isAuthModalOpen}
            initialMode={authModalMode}
            noticeMessage={authNotice}
            pendingCheckoutAfterAuth={pendingCheckoutAfterAuth}
            onClose={() => {
              setIsAuthModalOpen(false);
              setAuthNotice(null);
              setPendingCheckoutAfterAuth(false);
            }}
            onUserSignIn={handleUserSignIn}
            onUserSignUp={handleUserSignUp}
            onAdminSignIn={handleAdminSignIn}
          />
        </Suspense>
      )}

      {/* User Profile & Personal Order History Modal */}
      {!isAdmin && isProfileModalOpen && (
        <Suspense fallback={null}>
          <ProfileModal
            isOpen={isProfileModalOpen}
            user={currentUser}
            existingUsers={users}
            orders={userOrders}
            onClose={() => setIsProfileModalOpen(false)}
            onSaveProfile={handleSaveProfile}
            onSignOut={handleSignOut}
          />
        </Suspense>
      )}

      {/* Robux Out of Stock Popup */}
      {!isAdmin && outOfStockAlert && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="out-of-stock-popup-title"
          onClick={() => setOutOfStockAlert(null)}
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/80 backdrop-blur-sm p-4 animate-in fade-in duration-200"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl bg-[#110F1B] border border-red-500/50 p-6 shadow-2xl space-y-4 stock-alert-red"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-red-500/15 text-red-400 border border-red-500/35">
                  <AlertTriangle className="w-5 h-5 animate-pulse" aria-hidden="true" />
                </div>
                <div>
                  <h4
                    id="out-of-stock-popup-title"
                    className="font-display text-lg font-bold text-red-300"
                  >
                    Robux Out of Stock
                  </h4>
                  <p className="text-xs font-mono text-red-400">
                    {outOfStockAlert.available.toLocaleString()} Robux Available
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close out of stock message"
                onClick={() => setOutOfStockAlert(null)}
                className="flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-lg bg-red-500/10 border border-red-500/30 p-3.5 text-sm text-zinc-200 leading-relaxed">
              {outOfStockAlert.available <= 0 ? (
                <>
                  Sorry, Robux is currently <span className="font-semibold text-red-300">Out of Stock (0 Robux available)</span>. Your order for <span className="font-semibold">{outOfStockAlert.packageTitle}</span> cannot be placed right now. Please wait until Robux is restocked!
                </>
              ) : (
                <>
                  Sorry, only <span className="font-semibold text-red-300">{outOfStockAlert.available.toLocaleString()} Robux</span> is currently in stock, which is not enough for <span className="font-semibold">{outOfStockAlert.packageTitle}</span>. Please wait until Robux is restocked.
                </>
              )}
            </div>

            <button
              type="button"
              onClick={() => setOutOfStockAlert(null)}
              className="w-full min-h-[42px] rounded-lg bg-red-500/20 border border-red-500/40 px-4 py-2 text-sm font-semibold text-red-200 hover:bg-red-500/30 transition-colors"
            >
              Okay, Wait for Restock
            </button>
          </div>
        </div>
      )}

      {/* Need Help? Floating Button & Support Popup */}
      {!isAdmin && (
      <div className="fixed bottom-6 left-6 z-40">
        {isHelpMenuOpen && (
          <div className="absolute bottom-16 left-0 w-64 rounded-2xl bg-[#17131D] border border-white/15 p-3.5 shadow-2xl space-y-2.5 animate-in fade-in slide-in-from-bottom-2 duration-200">
            <div className="flex items-center justify-between border-b border-white/10 pb-2">
              <span className="text-xs font-semibold text-white">Need Help &amp; Support?</span>
              <button
                type="button"
                aria-label="Close help menu"
                onClick={() => setIsHelpMenuOpen(false)}
                className="text-zinc-400 hover:text-white"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <a
              href="https://t.me/01764088123"
              target="_blank"
              rel="noreferrer"
              onClick={() => setIsHelpMenuOpen(false)}
              className="flex items-center gap-3 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] p-2.5 text-xs font-medium text-zinc-200 transition-colors"
            >
              <div className="w-8 h-8 rounded-lg bg-sky-500/20 border border-sky-500/40 flex items-center justify-center text-sky-400 font-bold shrink-0">
                TG
              </div>
              <div>
                <div className="text-white font-semibold">Telegram Support</div>
                <div className="text-[11px] text-zinc-400 font-mono">01764088123</div>
              </div>
            </a>
            <a
              href="https://www.instagram.com/dellerora980?hvrq=MWw1amYwNWIwem90bg=="
              target="_blank"
              rel="noreferrer"
              onClick={() => setIsHelpMenuOpen(false)}
              className="flex items-center gap-3 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] p-2.5 text-xs font-medium text-zinc-200 transition-colors"
            >
              <div className="w-8 h-8 rounded-lg bg-fuchsia-500/20 border border-fuchsia-500/40 flex items-center justify-center text-fuchsia-400 font-bold shrink-0">
                IG
              </div>
              <div>
                <div className="text-white font-semibold">Instagram Profile</div>
                <div className="text-[11px] text-zinc-400 font-mono">@dellerora980</div>
              </div>
            </a>
          </div>
        )}
        <button
          type="button"
          onClick={() => setIsHelpMenuOpen((prev) => !prev)}
          className="inline-flex items-center gap-2 rounded-full bg-[#D946EF] hover:bg-[#C026D3] text-white px-5 py-3 text-sm font-semibold shadow-2xl hover:scale-105 transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
        >
          <Headphones className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>Need Help?</span>
        </button>
      </div>
      )}
    </div>
  );
}
