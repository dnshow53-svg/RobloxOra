import { initializeApp } from 'firebase/app';
import {
  ConfirmationResult,
  GoogleAuthProvider,
  RecaptchaVerifier,
  User,
  getAuth,
  getRedirectResult,
  onAuthStateChanged,
  signInWithPhoneNumber,
  signInWithPopup,
  signInWithRedirect,
  signOut,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocsFromServer,
  getFirestore,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import {
  GroupSettings,
  OrderRecord,
  PaymentSecurityLog,
  RegisteredUser,
  RobuxPackage,
  VerifiedPaymentRecord,
  normalizeOrderStatus,
} from './data/packages';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'storeSettings', 'group'));
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes('the client is offline')
    ) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
testConnection();

export interface PersistedVerification {
  userId: string;
  packageId: string;
  robloxUsername: string;
  hasClickedGroupLink: boolean;
  hasConfirmedCheckbox: boolean;
  isGroupVerified: boolean;
  unlockAtMs: number;
}

export interface PersistedOrder {
  id: string;
  userId: string;
  orderNumber: string;
  packageId: string;
  packageTitle: string;
  robuxAmount: number;
  priceUsd: number;
  paymentMethod: string;
  robloxUsername: string;
  status: 'queued' | 'completed';
  createdAtMs: number;
}

export interface PublicFeedItem {
  id: string;
  orderNumber: string;
  packageTitle: string;
  priceBdt: number;
  status: 'Pending' | 'Approved' | 'Completed';
  createdAtIso: string;
}

const GOOGLE_AUTH_INTENT_KEY = 'robuxora_google_auth_intent';
const GOOGLE_PENDING_CHECKOUT_KEY = 'robuxora_google_pending_checkout';

export type GoogleAuthIntent = 'customer' | 'admin';

function saveGoogleAuthIntent(intent: GoogleAuthIntent, pendingCheckout = false) {
  try {
    sessionStorage.setItem(GOOGLE_AUTH_INTENT_KEY, intent);
    if (pendingCheckout) {
      sessionStorage.setItem(GOOGLE_PENDING_CHECKOUT_KEY, '1');
    } else {
      sessionStorage.removeItem(GOOGLE_PENDING_CHECKOUT_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

function consumeGoogleAuthIntent(): {
  intent: GoogleAuthIntent | null;
  pendingCheckout: boolean;
} {
  try {
    const rawIntent = sessionStorage.getItem(GOOGLE_AUTH_INTENT_KEY);
    const pendingCheckout = sessionStorage.getItem(GOOGLE_PENDING_CHECKOUT_KEY) === '1';
    sessionStorage.removeItem(GOOGLE_AUTH_INTENT_KEY);
    sessionStorage.removeItem(GOOGLE_PENDING_CHECKOUT_KEY);
    const intent: GoogleAuthIntent | null =
      rawIntent === 'customer' || rawIntent === 'admin' ? rawIntent : null;
    return { intent, pendingCheckout };
  } catch {
    return { intent: null, pendingCheckout: false };
  }
}

async function ensureUserProfileSafe(user: User): Promise<boolean> {
  try {
    return await ensureUserProfile(user);
  } catch (err) {
    console.warn('Non-fatal Firestore user profile sync warning:', err);
    return false;
  }
}

export async function signInWithGoogleAccount(): Promise<User> {
  const credential = await signInWithPopup(auth, googleProvider);
  await ensureUserProfileSafe(credential.user);
  return credential.user;
}

export async function signInCustomerWithGoogle(
  pendingCheckout = false
): Promise<{
  user: User;
  isReturningCloudUser: boolean;
}> {
  googleProvider.setCustomParameters({ prompt: 'select_account' });
  saveGoogleAuthIntent('customer', pendingCheckout);
  try {
    const credential = await signInWithPopup(auth, googleProvider);
    consumeGoogleAuthIntent();
    const createdNewProfile = await ensureUserProfileSafe(credential.user);
    return {
      user: credential.user,
      isReturningCloudUser: !createdNewProfile,
    };
  } catch (error: unknown) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code || '')
        : '';
    if (
      code === 'auth/popup-blocked' ||
      code === 'auth/operation-not-supported-in-this-environment'
    ) {
      await signInWithRedirect(auth, googleProvider);
      const redirectErr = new Error('Redirecting to Google Sign-In...') as Error & {
        code?: string;
      };
      redirectErr.code = 'auth/redirect-initiated';
      throw redirectErr;
    }
    consumeGoogleAuthIntent();
    throw error;
  }
}

export async function verifyGoogleAccountForSignup(): Promise<{
  user: User;
  idToken: string;
}> {
  googleProvider.setCustomParameters({ prompt: 'select_account' });
  const credential = await signInWithPopup(auth, googleProvider);
  const idToken = await credential.user.getIdToken(true);
  return { user: credential.user, idToken };
}

let activePhoneRecaptcha: RecaptchaVerifier | null = null;

export function clearPhoneRecaptcha(): void {
  if (activePhoneRecaptcha) {
    try {
      activePhoneRecaptcha.clear();
    } catch {
      // ignore cleanup error
    }
    activePhoneRecaptcha = null;
  }
}

export async function sendPhoneSmsOtp(
  e164Phone: string,
  containerId: string
): Promise<ConfirmationResult> {
  clearPhoneRecaptcha();
  const containerEl =
    typeof document !== 'undefined' ? document.getElementById(containerId) : null;
  if (containerEl) {
    containerEl.innerHTML = '';
  }
  const verifier = new RecaptchaVerifier(auth, containerId, {
    size: 'invisible',
  });
  activePhoneRecaptcha = verifier;
  try {
    return await signInWithPhoneNumber(auth, e164Phone, verifier);
  } catch (err) {
    clearPhoneRecaptcha();
    throw err;
  }
}

export async function signOutAccount(): Promise<void> {
  await signOut(auth);
}

export async function ensureUserProfile(user: User): Promise<boolean> {
  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  const safeName = (user.displayName || user.email?.split('@')[0] || 'Player')
    .trim()
    .slice(0, 100);

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        userId: user.uid,
        displayName: safeName || 'Player',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return true;
    } else {
      await updateDoc(ref, {
        displayName: safeName || 'Player',
        updatedAt: serverTimestamp(),
      });
      return false;
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
    return false;
  }
}

export async function saveVerificationState(
  userId: string,
  state: Omit<PersistedVerification, 'userId'>
): Promise<void> {
  const path = `users/${userId}/verifications/current`;
  const ref = doc(db, 'users', userId, 'verifications', 'current');
  const sanitizedUsername = state.robloxUsername.trim().slice(0, 32);

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        userId,
        packageId: state.packageId,
        robloxUsername: sanitizedUsername,
        hasClickedGroupLink: state.hasClickedGroupLink,
        hasConfirmedCheckbox: state.hasConfirmedCheckbox,
        isGroupVerified: state.isGroupVerified,
        unlockAtMs: state.unlockAtMs,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        packageId: state.packageId,
        robloxUsername: sanitizedUsername,
        hasClickedGroupLink: state.hasClickedGroupLink,
        hasConfirmedCheckbox: state.hasConfirmedCheckbox,
        isGroupVerified: state.isGroupVerified,
        unlockAtMs: state.unlockAtMs,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export function subscribeVerificationState(
  userId: string,
  onData: (data: PersistedVerification | null) => void,
  onError?: (error: Error) => void
) {
  const path = `users/${userId}/verifications/current`;
  const ref = doc(db, 'users', userId, 'verifications', 'current');

  return onSnapshot(
    ref,
    (snapshot) => {
      if (!snapshot.exists()) {
        onData(null);
        return;
      }
      const d = snapshot.data();
      onData({
        userId: String(d.userId || userId),
        packageId: d.packageId as PersistedVerification['packageId'],
        robloxUsername: String(d.robloxUsername || ''),
        hasClickedGroupLink: Boolean(d.hasClickedGroupLink),
        hasConfirmedCheckbox: Boolean(d.hasConfirmedCheckbox),
        isGroupVerified: Boolean(d.isGroupVerified),
        unlockAtMs: Number(d.unlockAtMs || 0),
      });
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.GET, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
        }
      }
    }
  );
}

export async function createRobuxOrder(
  userId: string,
  order: Omit<PersistedOrder, 'id' | 'userId' | 'status' | 'createdAtMs'>
): Promise<void> {
  const orderId = order.orderNumber.replace(/[^A-Z0-9\-]/g, '');
  const path = `users/${userId}/orders/${orderId}`;
  const ref = doc(db, 'users', userId, 'orders', orderId);

  try {
    await setDoc(ref, {
      userId,
      orderNumber: orderId.slice(0, 32),
      packageId: order.packageId,
      packageTitle: order.packageTitle.slice(0, 40),
      robuxAmount: order.robuxAmount,
      priceUsd: order.priceUsd,
      paymentMethod: order.paymentMethod.slice(0, 64),
      robloxUsername: order.robloxUsername.trim().slice(0, 32),
      status: 'queued',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export function subscribeUserOrders(
  userId: string,
  onData: (orders: PersistedOrder[]) => void,
  onError?: (error: Error) => void
) {
  const path = `users/${userId}/orders`;
  const q = query(
    collection(db, 'users', userId, 'orders'),
    where('userId', '==', userId)
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const items: PersistedOrder[] = snapshot.docs
        .map((docSnap) => {
          const d = docSnap.data();
          const createdAtTs = d.createdAt as { toMillis?: () => number } | null;
          return {
            id: docSnap.id,
            userId: String(d.userId || userId),
            orderNumber: String(d.orderNumber || docSnap.id),
            packageId: d.packageId as PersistedOrder['packageId'],
            packageTitle: String(d.packageTitle || ''),
            robuxAmount: Number(d.robuxAmount || 0),
            priceUsd: Number(d.priceUsd || 0),
            paymentMethod: String(d.paymentMethod || ''),
            robloxUsername: String(d.robloxUsername || ''),
            status: (d.status as PersistedOrder['status']) || 'queued',
            createdAtMs: createdAtTs?.toMillis
              ? createdAtTs.toMillis()
              : Date.now(),
          };
        })
        .sort((a, b) => b.createdAtMs - a.createdAtMs);
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
        }
      }
    }
  );
}

// ---------- RobuxOra Storefront Cloud Persistence (Firestore) ----------

export function isFirebaseAdminConnected(
  user: User | null,
  serverVerifiedAdminEmail?: string | null
): boolean {
  return Boolean(
    user &&
      user.emailVerified &&
      serverVerifiedAdminEmail &&
      user.email?.toLowerCase() === serverVerifiedAdminEmail.toLowerCase()
  );
}

export function subscribeFirebaseAuth(callback: (user: User | null) => void) {
  return onAuthStateChanged(auth, callback);
}

export async function completeGoogleRedirectResult(): Promise<{
  user: User;
  intent: GoogleAuthIntent | null;
  isReturningCloudUser: boolean;
  pendingCheckout: boolean;
} | null> {
  try {
    const result = await getRedirectResult(auth);
    const { intent, pendingCheckout } = consumeGoogleAuthIntent();
    if (result?.user) {
      const createdNewProfile = await ensureUserProfileSafe(result.user);
      return {
        user: result.user,
        intent,
        isReturningCloudUser: !createdNewProfile,
        pendingCheckout,
      };
    }
    return null;
  } catch (error) {
    consumeGoogleAuthIntent();
    console.warn('Google redirect completion check:', error);
    return null;
  }
}

export async function completeAdminGoogleRedirect(): Promise<User | null> {
  const res = await completeGoogleRedirectResult();
  return res?.user ?? null;
}

export async function signInAdminWithGoogle(forceSelect = false): Promise<User> {
  if (forceSelect) {
    googleProvider.setCustomParameters({ prompt: 'select_account' });
  } else {
    googleProvider.setCustomParameters({});
  }
  saveGoogleAuthIntent('admin', false);
  try {
    const credential = await signInWithPopup(auth, googleProvider);
    consumeGoogleAuthIntent();
    await ensureUserProfileSafe(credential.user);
    return credential.user;
  } catch (error: unknown) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code || '')
        : '';
    if (
      code === 'auth/popup-blocked' ||
      code === 'auth/operation-not-supported-in-this-environment'
    ) {
      await signInWithRedirect(auth, googleProvider);
      const redirectErr = new Error('Redirecting to Google Sign-In...') as Error & {
        code?: string;
      };
      redirectErr.code = 'auth/redirect-initiated';
      throw redirectErr;
    }
    consumeGoogleAuthIntent();
    throw error;
  }
}

function sanitizeDocId(rawId: string): string {
  const cleaned = rawId.replace(/[^a-zA-Z0-9_\-]/g, '-').slice(0, 128);
  return cleaned || `id-${Date.now()}`;
}

export function subscribeStorePackages(
  onData: (packages: RobuxPackage[]) => void,
  onError?: (error: Error) => void
) {
  const path = 'packages';
  // Matches allow list: if resource.data.robux > 0;
  const q = query(collection(db, path), where('robux', '>', 0));

  return onSnapshot(
    q,
    (snapshot) => {
      const items: RobuxPackage[] = snapshot.docs
        .map((docSnap) => {
          const d = docSnap.data();
          const ts = d.updatedAt as { toMillis?: () => number } | null;
          return {
            id: String(d.id || docSnap.id),
            robux: Number(d.robux || 0),
            title: String(d.title || ''),
            tierLabel: String(d.tierLabel || 'Custom Bundle'),
            priceBdt: Number(d.priceBdt || 0),
            deliveryNote: String(d.deliveryNote || 'Group Payout'),
            image:
              typeof d.image === 'string' && d.image.trim()
                ? d.image.trim()
                : '/src/assets/images/pkg_starter_vault_1795779453204.jpg',
            updatedAtMs:
              ts && typeof ts.toMillis === 'function'
                ? ts.toMillis()
                : snapshot.metadata.hasPendingWrites
                ? Date.now()
                : 1,
            ...(typeof d.category === 'string' && d.category.trim()
              ? { category: d.category.trim() }
              : {}),
            ...(typeof d.originalPriceBdt === 'number' && d.originalPriceBdt > 0
              ? { originalPriceBdt: Number(d.originalPriceBdt) }
              : {}),
          };
        })
        .filter((p) => p.robux > 0 && p.priceBdt > 0)
        .sort((a, b) => a.robux - b.robux);
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
        }
      }
    }
  );
}

export async function fetchStorePackagesFromServer(): Promise<RobuxPackage[]> {
  const path = 'packages';
  try {
    const q = query(collection(db, path), where('robux', '>', 0));
    const snapshot = await getDocsFromServer(q);
    return snapshot.docs
      .map((docSnap) => {
        const d = docSnap.data();
        const ts = d.updatedAt as { toMillis?: () => number } | null;
        return {
          id: String(d.id || docSnap.id),
          robux: Number(d.robux || 0),
          title: String(d.title || ''),
          tierLabel: String(d.tierLabel || 'Custom Bundle'),
          priceBdt: Number(d.priceBdt || 0),
          deliveryNote: String(d.deliveryNote || 'Group Payout'),
          image:
            typeof d.image === 'string' && d.image.trim()
              ? d.image.trim()
              : '/src/assets/images/pkg_starter_vault_1795779453204.jpg',
          updatedAtMs: ts && typeof ts.toMillis === 'function' ? ts.toMillis() : 1,
          ...(typeof d.category === 'string' && d.category.trim()
            ? { category: d.category.trim() }
            : {}),
          ...(typeof d.originalPriceBdt === 'number' && d.originalPriceBdt > 0
            ? { originalPriceBdt: Number(d.originalPriceBdt) }
            : {}),
        };
      })
      .filter((p) => p.robux > 0 && p.priceBdt > 0)
      .sort((a, b) => a.robux - b.robux);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function upsertStorePackage(pkg: RobuxPackage): Promise<void> {
  const safeId = sanitizeDocId(pkg.id);
  const path = `packages/${safeId}`;
  const ref = doc(db, 'packages', safeId);

  const rawImage =
    typeof pkg.image === 'string' && pkg.image.trim()
      ? pkg.image.trim()
      : '/src/assets/images/pkg_starter_vault_1795779453204.jpg';
  const cleanImage =
    rawImage.length <= 345000
      ? rawImage
      : '/src/assets/images/pkg_starter_vault_1795779453204.jpg';

  const payload: Record<string, unknown> = {
    robux: Math.max(1, Math.min(10000000, Number(pkg.robux) || 1)),
    title: String(pkg.title || `${pkg.robux} Robux`).trim().slice(0, 80),
    tierLabel: String(pkg.tierLabel || 'Custom Bundle').trim().slice(0, 80),
    priceBdt: Math.max(1, Math.min(10000000, Number(pkg.priceBdt) || 1)),
    deliveryNote: String(pkg.deliveryNote || 'Group Payout').trim().slice(0, 80),
    image: cleanImage,
    updatedAt: serverTimestamp(),
  };

  if (typeof pkg.category === 'string' && pkg.category.trim()) {
    payload.category = pkg.category.trim().slice(0, 80);
  }
  if (
    typeof pkg.originalPriceBdt === 'number' &&
    Number.isFinite(pkg.originalPriceBdt) &&
    pkg.originalPriceBdt > 0
  ) {
    payload.originalPriceBdt = Math.min(10000000, Math.round(pkg.originalPriceBdt));
  }

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        id: safeId,
        ...payload,
        createdAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, payload);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function removeStorePackage(packageId: string): Promise<void> {
  const safeId = sanitizeDocId(packageId);
  const path = `packages/${safeId}`;
  try {
    await deleteDoc(doc(db, 'packages', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function fetchStoreSettingsFromServer(): Promise<GroupSettings | null> {
  const path = 'storeSettings/group';
  try {
    const snap = await getDocFromServer(doc(db, 'storeSettings', 'group'));
    if (!snap.exists()) return null;
    const d = snap.data();
    const groupId = Number(d.groupId);
    const groupUrl = String(d.groupUrl || '').trim();
    const availableRobux = Number(d.availableRobux);
    const restockTimestamp = Number(d.restockTimestamp);
    const updatedAtMs =
      d.updatedAt && typeof d.updatedAt.toMillis === 'function'
        ? d.updatedAt.toMillis()
        : 1;
    if (groupId > 0 && groupUrl) {
      return {
        groupId,
        groupUrl,
        availableRobux: !isNaN(availableRobux) && availableRobux >= 0 ? availableRobux : 25400,
        restockTimestamp: !isNaN(restockTimestamp) && restockTimestamp > 0 ? restockTimestamp : undefined,
        updatedAtMs,
      };
    }
    return null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export function subscribeStoreSettings(
  onData: (settings: GroupSettings | null) => void,
  onError?: (error: Error) => void
) {
  const path = 'storeSettings/group';
  const ref = doc(db, 'storeSettings', 'group');

  return onSnapshot(
    ref,
    (snapshot) => {
      if (!snapshot.exists()) {
        onData(null);
        return;
      }
      const d = snapshot.data();
      const groupId = Number(d.groupId);
      const groupUrl = String(d.groupUrl || '').trim();
      const availableRobux = Number(d.availableRobux);
      const restockTimestamp = Number(d.restockTimestamp);
      const updatedAtMs =
        d.updatedAt && typeof d.updatedAt.toMillis === 'function'
          ? d.updatedAt.toMillis()
          : snapshot.metadata.hasPendingWrites
          ? Date.now()
          : 1;
      if (groupId > 0 && groupUrl) {
        onData({
          groupId,
          groupUrl,
          availableRobux: !isNaN(availableRobux) && availableRobux >= 0 ? availableRobux : 25400,
          restockTimestamp: !isNaN(restockTimestamp) && restockTimestamp > 0 ? restockTimestamp : undefined,
          updatedAtMs,
        });
      }
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.GET, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
        }
      }
    }
  );
}

export async function saveStoreGroupSettings(
  settings: GroupSettings
): Promise<void> {
  const path = 'storeSettings/group';
  const ref = doc(db, 'storeSettings', 'group');
  const payload: Record<string, unknown> = {
    groupId: Math.max(1, Number(settings.groupId) || 1),
    groupUrl: String(settings.groupUrl || '').trim().slice(0, 500),
    availableRobux: Math.max(0, Math.min(1000000000, Math.round(Number(settings.availableRobux ?? 25400) || 0))),
    restockTimestamp:
      typeof settings.restockTimestamp === 'number' &&
      Number.isFinite(settings.restockTimestamp) &&
      settings.restockTimestamp >= 0
        ? Math.round(settings.restockTimestamp)
        : 0,
    updatedAt: serverTimestamp(),
  };

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, payload);
    } else {
      await updateDoc(ref, payload);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

function mapStoreOrderDoc(docSnap: { id: string; data: () => Record<string, unknown> }): OrderRecord {
  const d = docSnap.data();
  return {
    id: String(d.id || docSnap.id),
    orderNumber: String(d.orderNumber || 'BM-0000'),
    userEmail: String(d.userEmail || ''),
    userName: String(d.userName || 'Customer'),
    userPhone: String(d.userPhone || ''),
    robloxUsername: String(d.robloxUsername || 'Verified Member'),
    robloxUserId:
      typeof d.robloxUserId === 'number' && d.robloxUserId > 0
        ? d.robloxUserId
        : null,
    packageId: String(d.packageId || ''),
    packageTitle: String(d.packageTitle || ''),
    robuxAmount: Number(d.robuxAmount || 0),
    priceBdt: Number(d.priceBdt || 0),
    paymentMethod: String(d.paymentMethod || 'Nagad'),
    transactionId:
      typeof d.transactionId === 'string' && d.transactionId
        ? d.transactionId
        : undefined,
    senderPhone:
      typeof d.senderPhone === 'string' && d.senderPhone
        ? d.senderPhone
        : undefined,
    paymentVerified: Boolean(d.paymentVerified),
    paymentFlag:
      typeof d.paymentFlag === 'string' && d.paymentFlag
        ? d.paymentFlag
        : undefined,
    paymentFlagReason:
      typeof d.paymentFlagReason === 'string' && d.paymentFlagReason
        ? d.paymentFlagReason
        : undefined,
    confirmedAt:
      typeof d.confirmedAt === 'string' && d.confirmedAt
        ? d.confirmedAt
        : undefined,
    status: normalizeOrderStatus(d.status as string | undefined),
    verifiedAtMs: Number(d.verifiedAtMs || 0) || undefined,
    unlockAtMs: Number(d.unlockAtMs || 0) || undefined,
    createdAt: String(d.createdAtIso || new Date().toISOString()),
  };
}

export async function fetchStoreOrdersFromServer(): Promise<OrderRecord[]> {
  const path = 'storeOrders';
  try {
    const snapshot = await getDocsFromServer(collection(db, path));
    return snapshot.docs
      .map((docSnap) => mapStoreOrderDoc(docSnap))
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export function subscribeStoreOrders(
  onData: (orders: OrderRecord[]) => void,
  onError?: (error: Error) => void
) {
  const path = 'storeOrders';
  const col = collection(db, path);

  return onSnapshot(
    col,
    (snapshot) => {
      const items: OrderRecord[] = snapshot.docs
        .map((docSnap) => mapStoreOrderDoc(docSnap))
        .sort(
          (a, b) =>
            new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
        }
      }
    }
  );
}

export function subscribeCustomerStoreOrders(
  userEmail: string,
  onData: (orders: OrderRecord[]) => void,
  onError?: (error: Error) => void
) {
  const cleanEmail = userEmail.trim().toLowerCase();
  if (!cleanEmail) {
    return () => {};
  }
  const path = 'storeOrders';
  const q = query(collection(db, path), where('userEmail', '==', cleanEmail));

  return onSnapshot(
    q,
    (snapshot) => {
      const items: OrderRecord[] = snapshot.docs
        .map((docSnap) => mapStoreOrderDoc(docSnap))
        .sort(
          (a, b) =>
            new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
        }
      }
    }
  );
}

export function subscribePublicFeed(
  onData: (items: PublicFeedItem[]) => void,
  onError?: (error: Error) => void
) {
  const path = 'publicFeed';
  const q = query(collection(db, path), where('priceBdt', '>', 0));

  return onSnapshot(
    q,
    (snapshot) => {
      const items: PublicFeedItem[] = snapshot.docs
        .map((docSnap) => {
          const d = docSnap.data();
          const rawStatus = String(d.status || 'Pending');
          const status: PublicFeedItem['status'] =
            rawStatus === 'Approved' || rawStatus === 'Completed'
              ? rawStatus
              : 'Pending';
          return {
            id: String(d.id || docSnap.id),
            orderNumber: String(d.orderNumber || 'BM-0000'),
            packageTitle: String(d.packageTitle || 'Robux'),
            priceBdt: Number(d.priceBdt || 0),
            status,
            createdAtIso: String(d.createdAtIso || new Date().toISOString()),
          };
        })
        .filter((item) => item.priceBdt > 0)
        .sort(
          (a, b) =>
            new Date(b.createdAtIso).getTime() - new Date(a.createdAtIso).getTime()
        )
        .slice(0, 8);
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
        }
      }
    }
  );
}

export async function upsertPublicFeedItem(order: OrderRecord): Promise<void> {
  if (
    order.status !== 'Pending' &&
    order.status !== 'Approved' &&
    order.status !== 'Completed'
  ) {
    return;
  }
  const priceNum = Math.round(Number(order.priceBdt) || 0);
  if (priceNum <= 0) return;

  const safeId = sanitizeDocId(order.id);
  const path = `publicFeed/${safeId}`;
  const ref = doc(db, 'publicFeed', safeId);

  const safeOrderNum =
    String(order.orderNumber || 'BM-0000')
      .toUpperCase()
      .replace(/[^A-Z0-9\-]/g, '')
      .slice(0, 32) || 'BM-0000';
  const createdAtIso = String(order.createdAt || new Date().toISOString()).slice(0, 64);

  const updateFields = {
    orderNumber: safeOrderNum.length >= 4 ? safeOrderNum : 'BM-0000',
    packageTitle: (String(order.packageTitle || 'Robux').trim() || 'Robux').slice(0, 80),
    priceBdt: Math.min(10000000, priceNum),
    status: order.status,
    updatedAt: serverTimestamp(),
  };

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        id: safeId,
        ...updateFields,
        createdAtIso: createdAtIso.length >= 10 ? createdAtIso : new Date().toISOString(),
        createdAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, updateFields);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function removePublicFeedItem(feedId: string): Promise<void> {
  const safeId = sanitizeDocId(feedId);
  const path = `publicFeed/${safeId}`;
  try {
    await deleteDoc(doc(db, 'publicFeed', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

function buildFreshPaidOrderDocId(baseId: string): string {
  const suffix = `paid-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 6)}`;
  const normalizedBase =
    baseId.startsWith('wait-') || baseId.startsWith('ord-')
      ? baseId
      : `ord-${baseId}`;
  const maxBaseLen = Math.max(8, 128 - suffix.length - 1);
  return sanitizeDocId(`${normalizedBase.slice(0, maxBaseLen)}-${suffix}`);
}

export async function upsertStoreOrder(
  order: OrderRecord,
  options?: { isAdminMode?: boolean; mode?: 'create' | 'update' }
): Promise<string> {
  const isAdminMode = options?.isAdminMode ?? true;
  // Security rules restrict customer writes to Waiting / Pending / Cancelled with paymentVerified=false and paymentFlag=''
  const effectiveStatus: OrderRecord['status'] = !isAdminMode
    ? order.status === 'Waiting' || order.status === 'Cancelled'
      ? order.status
      : 'Pending'
    : order.status;

  const safeId = sanitizeDocId(order.id);
  const path = `storeOrders/${safeId}`;
  const ref = doc(db, 'storeOrders', safeId);

  const safeOrderNum =
    String(order.orderNumber || 'BM-0000')
      .toUpperCase()
      .replace(/[^A-Z0-9\-]/g, '')
      .slice(0, 32) || 'BM-0000';
  const cleanUserEmail = String(order.userEmail || 'customer@gmail.com')
    .trim()
    .toLowerCase()
    .slice(0, 160);
  const rawCreatedAt = String(order.createdAt || '').trim().slice(0, 64);
  const safeCreatedAtIso =
    rawCreatedAt.length >= 10 ? rawCreatedAt : new Date().toISOString();

  const customerMutableFields = {
    packageId: String(order.packageId || '').slice(0, 128),
    packageTitle: (
      String(order.packageTitle || 'Robux').trim() || 'Robux'
    ).slice(0, 80),
    robuxAmount: Math.max(0, Math.min(10000000, Number(order.robuxAmount) || 0)),
    priceBdt: Math.max(0, Math.min(10000000, Number(order.priceBdt) || 0)),
    paymentMethod: (
      String(order.paymentMethod || 'Nagad').trim() || 'Nagad'
    ).slice(0, 80),
    transactionId: String(order.transactionId || '')
      .trim()
      .toUpperCase()
      .slice(0, 32),
    senderPhone: String(order.senderPhone || '').trim().slice(0, 24),
    status: effectiveStatus,
    updatedAt: serverTimestamp(),
  };

  const mutableFields = {
    ...customerMutableFields,
    orderNumber: safeOrderNum.length >= 4 ? safeOrderNum : 'BM-0000',
    userEmail: cleanUserEmail.includes('@') ? cleanUserEmail : 'customer@gmail.com',
    userName: (String(order.userName || 'Customer').trim() || 'Customer').slice(
      0,
      120
    ),
    userPhone: String(order.userPhone || '').trim().slice(0, 40),
    robloxUsername: String(order.robloxUsername || 'Verified Member')
      .trim()
      .slice(0, 40),
    robloxUserId:
      typeof order.robloxUserId === 'number' && order.robloxUserId >= 0
        ? order.robloxUserId
        : 0,
    paymentVerified: isAdminMode ? Boolean(order.paymentVerified) : false,
    paymentFlag: isAdminMode ? String(order.paymentFlag || '').trim().slice(0, 64) : '',
    paymentFlagReason: isAdminMode
      ? String(order.paymentFlagReason || '').trim().slice(0, 300)
      : '',
    confirmedAt: isAdminMode ? String(order.confirmedAt || '').trim().slice(0, 64) : '',
    verifiedAtMs: Math.max(0, Number(order.verifiedAtMs) || 0),
    unlockAtMs: Math.max(0, Number(order.unlockAtMs) || 0),
  };

  const createPayload = {
    id: safeId,
    ...mutableFields,
    createdAtIso: safeCreatedAtIso,
    createdAt: serverTimestamp(),
  };

  const getFirestoreErrCode = (err: unknown): string =>
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';

  try {
    if (!isAdminMode) {
      const hasVerifiedFirebaseOwner = Boolean(
        auth.currentUser?.emailVerified &&
          auth.currentUser.email?.toLowerCase() === cleanUserEmail
      );

      if (hasVerifiedFirebaseOwner) {
        if (options?.mode === 'create') {
          try {
            await setDoc(ref, createPayload);
            return safeId;
          } catch (err) {
            const code = getFirestoreErrCode(err);
            if (code === 'permission-denied' && effectiveStatus === 'Pending') {
              const freshId = buildFreshPaidOrderDocId(safeId);
              await setDoc(doc(db, 'storeOrders', freshId), {
                ...createPayload,
                id: freshId,
              });
              return freshId;
            }
            throw err;
          }
        }

        const existingSnap = await getDoc(ref).catch(() => null);
        if (!existingSnap || !existingSnap.exists()) {
          await setDoc(ref, createPayload);
          return safeId;
        }
        const existingStatus = String(existingSnap.data()?.status || '');
        if (existingStatus === 'Waiting') {
          await updateDoc(ref, customerMutableFields);
          return safeId;
        }
        if (effectiveStatus === 'Pending') {
          const freshId = buildFreshPaidOrderDocId(safeId);
          await setDoc(doc(db, 'storeOrders', freshId), {
            ...createPayload,
            id: freshId,
          });
          return freshId;
        }
        return safeId;
      }

      // Unauthenticated (Gmail + Password or Phone-OTP-only) customer path:
      // Security rules permit schema-validated CREATE only (no overwrite of existing docs).
      // When converting an existing Waiting placeholder -> Pending payment, write directly under fresh paid doc ID in 1 round trip.
      if (effectiveStatus !== 'Waiting' && effectiveStatus !== 'Pending') {
        return safeId;
      }
      if (effectiveStatus === 'Pending' && options?.mode === 'update') {
        const freshId = buildFreshPaidOrderDocId(safeId);
        await setDoc(doc(db, 'storeOrders', freshId), {
          ...createPayload,
          id: freshId,
        });
        return freshId;
      }
      try {
        await setDoc(ref, createPayload);
        return safeId;
      } catch (err) {
        const code = getFirestoreErrCode(err);
        if (code === 'permission-denied') {
          if (effectiveStatus === 'Pending') {
            const freshId = buildFreshPaidOrderDocId(safeId);
            await setDoc(doc(db, 'storeOrders', freshId), {
              ...createPayload,
              id: freshId,
            });
            return freshId;
          }
          // Waiting placeholder already exists in Cloud DB under this ID
          return safeId;
        }
        throw err;
      }
    }

    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, createPayload);
    } else {
      await updateDoc(ref, mutableFields);
    }
    return safeId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function removeStoreOrder(orderId: string): Promise<void> {
  const safeId = sanitizeDocId(orderId);
  const path = `storeOrders/${safeId}`;
  try {
    await deleteDoc(doc(db, 'storeOrders', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function reserveUniqueTrxIdInFirestore(
  params: {
    trxId: string;
    method: 'Nagad' | 'Rocket' | 'bKash';
    orderId: string;
    orderNumber: string;
    userEmail: string;
    amountBdt: number;
    status: 'reserved_pending' | 'verified_approved' | 'flagged_mismatch';
    usedAt?: string;
  },
  isAdminMode = true
): Promise<void> {
  const cleanTrx = params.trxId.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 32);
  if (cleanTrx.length < 6) return;
  const path = `usedTrxIds/${cleanTrx}`;
  const ref = doc(db, 'usedTrxIds', cleanTrx);

  const usedAt = (params.usedAt || new Date().toISOString()).slice(0, 64);
  const safeUsedAt = usedAt.length >= 10 ? usedAt : new Date().toISOString();
  const safeOrderNum =
    params.orderNumber.toUpperCase().replace(/[^A-Z0-9\-]/g, '').slice(0, 32) || 'BM-0000';
  const normalizedOrderNum = safeOrderNum.length >= 4 ? safeOrderNum : 'BM-0000';
  const safeOrderId = sanitizeDocId(params.orderId);
  const safeUserEmail = params.userEmail.trim().toLowerCase().slice(0, 160);
  const safeAmount = Math.max(1, Math.min(10000000, Number(params.amountBdt) || 1));

  try {
    if (!isAdminMode) {
      await setDoc(ref, {
        trxId: cleanTrx,
        method: params.method,
        orderId: safeOrderId,
        orderNumber: normalizedOrderNum,
        userEmail: safeUserEmail,
        amountBdt: safeAmount,
        status: 'reserved_pending',
        usedAt: safeUsedAt,
        createdAt: serverTimestamp(),
      });
      return;
    }

    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) {
        tx.set(ref, {
          trxId: cleanTrx,
          method: params.method,
          orderId: safeOrderId,
          orderNumber: normalizedOrderNum,
          userEmail: safeUserEmail,
          amountBdt: safeAmount,
          status: params.status,
          usedAt: safeUsedAt,
          createdAt: serverTimestamp(),
        });
      } else {
        const existing = snap.data();
        if (existing.orderId !== safeOrderId) {
          throw new Error(`Duplicate Transaction ID ${cleanTrx} already claimed by Order ${String(existing.orderNumber || '')}.`);
        }
        tx.update(ref, {
          orderId: safeOrderId,
          orderNumber: normalizedOrderNum,
          amountBdt: safeAmount,
          status: params.status,
          usedAt: safeUsedAt,
        });
      }
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function upsertPaymentSecurityLog(log: PaymentSecurityLog): Promise<void> {
  const safeId = sanitizeDocId(log.id);
  const path = `paymentSecurityLogs/${safeId}`;
  const ref = doc(db, 'paymentSecurityLogs', safeId);

  try {
    const snap = await getDoc(ref);
    if (snap.exists()) return;
    const payload: Record<string, unknown> = {
      id: safeId,
      category: log.category,
      eventType: String(log.eventType || 'SECURITY_EVENT').slice(0, 80),
      trxId: String(log.trxId || '').trim().toUpperCase().slice(0, 32),
      paymentMethod: (String(log.paymentMethod || 'Nagad').trim() || 'Nagad').slice(0, 32),
      reason: (String(log.reason || 'Recorded security event').trim() || 'Event').slice(0, 500),
      source: log.source || 'checkout_api',
      flagged: Boolean(log.flagged),
      createdAtIso: String(log.createdAt || new Date().toISOString()).slice(0, 64),
      createdAt: serverTimestamp(),
    };
    if (typeof log.submittedAmountBdt === 'number' && Number.isFinite(log.submittedAmountBdt) && log.submittedAmountBdt >= 0) {
      payload.submittedAmountBdt = Math.min(10000000, log.submittedAmountBdt);
    }
    if (typeof log.matchedAmountBdt === 'number' && Number.isFinite(log.matchedAmountBdt) && log.matchedAmountBdt >= 0) {
      payload.matchedAmountBdt = Math.min(10000000, log.matchedAmountBdt);
    }
    if (log.senderPhone) payload.senderPhone = String(log.senderPhone).slice(0, 40);
    if (log.receiverPhone) payload.receiverPhone = String(log.receiverPhone).slice(0, 40);
    if (log.orderNumber) payload.orderNumber = String(log.orderNumber).slice(0, 32);
    if (log.userEmail) payload.userEmail = String(log.userEmail).slice(0, 160);

    await setDoc(ref, payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export function subscribePaymentSecurityLogs(
  onData: (logs: PaymentSecurityLog[]) => void,
  onError?: (error: Error) => void
) {
  const path = 'paymentSecurityLogs';
  const col = collection(db, path);

  return onSnapshot(
    col,
    (snapshot) => {
      const items: PaymentSecurityLog[] = snapshot.docs
        .map((docSnap) => {
          const d = docSnap.data();
          return {
            id: String(d.id || docSnap.id),
            category: (d.category as PaymentSecurityLog['category']) || 'failed',
            eventType: String(d.eventType || ''),
            trxId: String(d.trxId || ''),
            paymentMethod: String(d.paymentMethod || 'Nagad'),
            submittedAmountBdt:
              typeof d.submittedAmountBdt === 'number' ? d.submittedAmountBdt : undefined,
            matchedAmountBdt:
              typeof d.matchedAmountBdt === 'number' ? d.matchedAmountBdt : undefined,
            senderPhone: typeof d.senderPhone === 'string' && d.senderPhone ? d.senderPhone : undefined,
            receiverPhone: typeof d.receiverPhone === 'string' && d.receiverPhone ? d.receiverPhone : undefined,
            orderNumber: typeof d.orderNumber === 'string' && d.orderNumber ? d.orderNumber : undefined,
            userEmail: typeof d.userEmail === 'string' && d.userEmail ? d.userEmail : undefined,
            reason: String(d.reason || ''),
            source: (d.source as PaymentSecurityLog['source']) || 'checkout_api',
            flagged: Boolean(d.flagged),
            createdAt: String(d.createdAtIso || new Date().toISOString()),
          };
        })
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      onData(items);
    },
      (error) => {
        try {
          handleFirestoreError(error, OperationType.LIST, path);
        } catch (wrapped) {
          if (onError && wrapped instanceof Error) {
            onError(wrapped);
          }
        }
      }
    );
}

function mapVerifiedPaymentDoc(docSnap: {
  id: string;
  data: () => Record<string, unknown>;
}): VerifiedPaymentRecord {
  const d = docSnap.data();
  const rawMethod = String(d.method || 'Nagad').trim();
  const method: VerifiedPaymentRecord['method'] =
    rawMethod === 'Rocket' ? 'Rocket' : rawMethod === 'bKash' ? 'bKash' : 'Nagad';
  const rawSource = String(d.source || 'admin_manual').trim();
  const source: VerifiedPaymentRecord['source'] =
    rawSource === 'sms_webhook' ? 'sms_webhook' : 'admin_manual';
  return {
    id: String(d.id || docSnap.id),
    method,
    trxId: String(d.trxId || '').trim().toUpperCase(),
    amountBdt: Number(d.amountBdt || 0),
    senderPhone:
      typeof d.senderPhone === 'string' && d.senderPhone.trim()
        ? d.senderPhone.trim()
        : undefined,
    receiverPhone: String(d.receiverPhone || '01764088123').trim() || '01764088123',
    source,
    usedByOrderId:
      typeof d.usedByOrderId === 'string' && d.usedByOrderId.trim()
        ? d.usedByOrderId.trim()
        : undefined,
    receivedAt: String(d.receivedAt || new Date().toISOString()),
  };
}

export async function upsertVerifiedPayment(
  entry: VerifiedPaymentRecord
): Promise<void> {
  const cleanTrx = String(entry.trxId || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 32);
  if (cleanTrx.length < 6) return;

  const safeId = sanitizeDocId(entry.id || `pay-${cleanTrx}`);
  const path = `verifiedPayments/${safeId}`;
  const ref = doc(db, 'verifiedPayments', safeId);

  const safeAmount = Math.max(
    1,
    Math.min(10000000, Math.round((Number(entry.amountBdt) || 1) * 100) / 100)
  );
  const safeSender = entry.senderPhone ? String(entry.senderPhone).trim().slice(0, 40) : '';
  const safeReceiver =
    String(entry.receiverPhone || '01764088123').trim().slice(0, 40) || '01764088123';
  const safeUsedBy = entry.usedByOrderId
    ? String(entry.usedByOrderId).trim().slice(0, 32)
    : '';
  const rawReceivedAt = String(entry.receivedAt || new Date().toISOString()).trim().slice(0, 64);
  const safeReceivedAt =
    rawReceivedAt.length >= 10 ? rawReceivedAt : new Date().toISOString();

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, {
        id: safeId,
        method:
          entry.method === 'Rocket'
            ? 'Rocket'
            : entry.method === 'bKash'
            ? 'bKash'
            : 'Nagad',
        trxId: cleanTrx,
        amountBdt: safeAmount,
        ...(safeSender ? { senderPhone: safeSender } : {}),
        receiverPhone: safeReceiver,
        source: entry.source === 'sms_webhook' ? 'sms_webhook' : 'admin_manual',
        ...(safeUsedBy ? { usedByOrderId: safeUsedBy } : {}),
        receivedAt: safeReceivedAt,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const updates: Record<string, unknown> = {
        updatedAt: serverTimestamp(),
      };
      if (safeUsedBy) {
        updates.usedByOrderId = safeUsedBy;
      }
      if (safeSender) {
        updates.senderPhone = safeSender;
      }
      await updateDoc(ref, updates);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function fetchVerifiedPaymentsFromServer(): Promise<VerifiedPaymentRecord[]> {
  const path = 'verifiedPayments';
  try {
    const snapshot = await getDocsFromServer(collection(db, path));
    return snapshot.docs
      .map((docSnap) => mapVerifiedPaymentDoc(docSnap))
      .filter((p) => Boolean(p.trxId) && p.amountBdt > 0)
      .sort(
        (a, b) =>
          new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime()
      );
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export function subscribeVerifiedPayments(
  onData: (payments: VerifiedPaymentRecord[]) => void,
  onError?: (error: Error) => void
) {
  const path = 'verifiedPayments';
  const col = collection(db, path);

  return onSnapshot(
    col,
    (snapshot) => {
      const items: VerifiedPaymentRecord[] = snapshot.docs
        .map((docSnap) => mapVerifiedPaymentDoc(docSnap))
        .filter((p) => Boolean(p.trxId) && p.amountBdt > 0)
        .sort(
          (a, b) =>
            new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime()
        );
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
        }
      }
    }
  );
}

export async function removeVerifiedPaymentFromFirestore(
  paymentId: string
): Promise<void> {
  const safeId = sanitizeDocId(paymentId);
  const path = `verifiedPayments/${safeId}`;
  try {
    await deleteDoc(doc(db, 'verifiedPayments', safeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export function getStoreUserDocId(email: string): string {
  const clean = email.trim().toLowerCase().replace(/[^a-z0-9]/g, '-');
  return sanitizeDocId(`u-${clean || Date.now()}`);
}

function extractRobloxStatusForStoreUser(user: RegisteredUser): {
  robloxUsername?: string;
  robloxVerified?: boolean;
  unlockAtMs?: number;
} {
  if (
    user.verificationTimer?.robloxUsername &&
    user.verificationTimer.robloxUsername.trim()
  ) {
    return {
      robloxUsername: user.verificationTimer.robloxUsername.trim().slice(0, 40),
      robloxVerified: Boolean(user.verificationTimer.isGroupVerified),
      unlockAtMs: Math.max(0, Number(user.verificationTimer.unlockAtMs) || 0),
    };
  }
  if (user.verifiedRobloxTimers) {
    const entries = Object.values(user.verifiedRobloxTimers)
      .filter((t) => t && t.robloxUsername && t.robloxUsername.trim())
      .sort((a, b) => (b.verifiedAtMs || 0) - (a.verifiedAtMs || 0));
    const latestVerified = entries.find((e) => e.isGroupVerified) || entries[0];
    if (latestVerified) {
      return {
        robloxUsername: latestVerified.robloxUsername.trim().slice(0, 40),
        robloxVerified: Boolean(latestVerified.isGroupVerified),
        unlockAtMs: Math.max(0, Number(latestVerified.unlockAtMs) || 0),
      };
    }
  }
  return {};
}

function mapStoreUserDoc(docSnap: {
  id: string;
  data: () => Record<string, unknown>;
}): RegisteredUser {
  const d = docSnap.data();
  const ts = d.updatedAt as { toMillis?: () => number } | null;
  const createdAtIso =
    typeof d.createdAtIso === 'string' && d.createdAtIso.length >= 10
      ? d.createdAtIso
      : new Date().toISOString();
  const lastSignedInIso =
    typeof d.lastSignedInIso === 'string' && d.lastSignedInIso.length >= 10
      ? d.lastSignedInIso
      : createdAtIso;
  const authMethod: 'google' | 'email' =
    d.authMethod === 'google' ? 'google' : 'email';
  const robloxUsername =
    typeof d.robloxUsername === 'string' ? d.robloxUsername.trim() : '';
  const robloxVerified = Boolean(d.robloxVerified);
  const unlockAtMs = Math.max(0, Number(d.unlockAtMs) || 0);

  const verificationTimer =
    robloxUsername
      ? {
          hasClickedGroupLink: true,
          isGroupVerified: robloxVerified,
          unlockAtMs,
          verifiedAtMs:
            unlockAtMs > 15 * 24 * 60 * 60 * 1000
              ? Math.max(1, unlockAtMs - 15 * 24 * 60 * 60 * 1000)
              : ts && typeof ts.toMillis === 'function'
              ? ts.toMillis()
              : Date.now(),
          robloxUsername,
          robloxUserId: null,
        }
      : undefined;

  return {
    id: String(d.id || docSnap.id),
    name: String(d.name || 'Customer'),
    email: String(d.email || '').trim().toLowerCase(),
    phone: String(d.phone || '').trim(),
    password: '',
    avatar: typeof d.avatar === 'string' && d.avatar.trim() ? d.avatar.trim() : '',
    authMethod,
    lastSignedInAt: lastSignedInIso,
    createdAt: createdAtIso,
    updatedAtMs:
      ts && typeof ts.toMillis === 'function'
        ? ts.toMillis()
        : new Date(lastSignedInIso).getTime() || Date.now(),
    ...(verificationTimer ? { verificationTimer } : {}),
  };
}

export async function upsertStoreUser(
  user: RegisteredUser,
  options?: { authMethod?: 'google' | 'email'; isAdminMode?: boolean }
): Promise<void> {
  const cleanEmail = String(user.email || '').trim().toLowerCase().slice(0, 160);
  if (!cleanEmail || cleanEmail.length < 3 || !cleanEmail.includes('@')) return;

  const docId = getStoreUserDocId(cleanEmail);
  const path = `storeUsers/${docId}`;
  const ref = doc(db, 'storeUsers', docId);
  const isAdminMode = options?.isAdminMode ?? false;
  const hasVerifiedFirebaseOwner = Boolean(
    auth.currentUser?.emailVerified &&
      auth.currentUser.email?.toLowerCase() === cleanEmail
  );

  const cleanName = (
    String(user.name || '').trim() || cleanEmail.split('@')[0] || 'Customer'
  ).slice(0, 120);
  const cleanPhone = String(user.phone || '').trim().slice(0, 40);
  const rawAvatar = typeof user.avatar === 'string' ? user.avatar.trim() : '';
  const maxAvatarLen = !isAdminMode && !hasVerifiedFirebaseOwner ? 2048 : 345000;
  const cleanAvatar = rawAvatar.length <= maxAvatarLen ? rawAvatar : '';
  const authMethod: 'google' | 'email' =
    !isAdminMode && !hasVerifiedFirebaseOwner
      ? 'email'
      : options?.authMethod ||
        user.authMethod ||
        (cleanPhone ? 'email' : 'google');
  const rawCreatedAt =
    typeof user.createdAt === 'string' ? user.createdAt.trim().slice(0, 64) : '';
  const createdAtIso =
    rawCreatedAt.length >= 10 ? rawCreatedAt : new Date().toISOString();
  const rawLastSignedIn =
    typeof user.lastSignedInAt === 'string'
      ? user.lastSignedInAt.trim().slice(0, 64)
      : '';
  const lastSignedInIso =
    rawLastSignedIn.length >= 10 ? rawLastSignedIn : new Date().toISOString();
  const robloxInfo = extractRobloxStatusForStoreUser(user);

  const updateFields: Record<string, unknown> = {
    name: cleanName,
    phone: cleanPhone,
    avatar: cleanAvatar,
    authMethod,
    lastSignedInIso,
    updatedAt: serverTimestamp(),
    ...(robloxInfo.robloxUsername
      ? {
          robloxUsername: robloxInfo.robloxUsername,
          robloxVerified: Boolean(robloxInfo.robloxVerified),
          unlockAtMs: robloxInfo.unlockAtMs ?? 0,
        }
      : {}),
  };

  const createPayload: Record<string, unknown> = {
    id: docId,
    name: cleanName,
    email: cleanEmail,
    phone: cleanPhone,
    authMethod,
    createdAtIso,
    lastSignedInIso,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...(cleanAvatar ? { avatar: cleanAvatar } : {}),
    ...(robloxInfo.robloxUsername
      ? {
          robloxUsername: robloxInfo.robloxUsername,
          robloxVerified: Boolean(robloxInfo.robloxVerified),
          unlockAtMs: robloxInfo.unlockAtMs ?? 0,
        }
      : {}),
  };

  try {
    if (!isAdminMode) {
      if (!hasVerifiedFirebaseOwner) {
        try {
          await setDoc(ref, createPayload);
        } catch (err) {
          const code =
            typeof err === 'object' && err !== null && 'code' in err
              ? String((err as { code?: unknown }).code || '')
              : '';
          if (code === 'permission-denied') {
            return;
          }
          throw err;
        }
        return;
      }

      const snap = await getDoc(ref).catch(() => null);
      if (!snap || !snap.exists()) {
        await setDoc(ref, createPayload);
      } else {
        await updateDoc(ref, updateFields);
      }
      return;
    }

    const snap = await getDoc(ref);
    if (!snap.exists()) {
      await setDoc(ref, createPayload);
    } else {
      await updateDoc(ref, updateFields);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function fetchStoreUsersFromServer(): Promise<RegisteredUser[]> {
  const path = 'storeUsers';
  try {
    const snapshot = await getDocsFromServer(collection(db, path));
    return snapshot.docs
      .map((docSnap) => mapStoreUserDoc(docSnap))
      .filter((u) => Boolean(u.email))
      .sort(
        (a, b) =>
          new Date(b.lastSignedInAt || b.createdAt).getTime() -
          new Date(a.lastSignedInAt || a.createdAt).getTime()
      );
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export function subscribeStoreUsers(
  onData: (users: RegisteredUser[]) => void,
  onError?: (error: Error) => void
) {
  const path = 'storeUsers';
  const col = collection(db, path);

  return onSnapshot(
    col,
    (snapshot) => {
      const items: RegisteredUser[] = snapshot.docs
        .map((docSnap) => mapStoreUserDoc(docSnap))
        .filter((u) => Boolean(u.email))
        .sort(
          (a, b) =>
            new Date(b.lastSignedInAt || b.createdAt).getTime() -
            new Date(a.lastSignedInAt || a.createdAt).getTime()
        );
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        if (onError && wrapped instanceof Error) {
          onError(wrapped);
        }
      }
    }
  );
}

