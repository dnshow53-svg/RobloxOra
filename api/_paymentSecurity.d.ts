export const ADMIN_EMAIL: string;
export const ADMIN_PASSWORD_SALT: string;
export const ADMIN_PASSWORD_HASH: string;
export const OFFICIAL_MFS_NUMBER: string;
export const FIREBASE_PROJECT_ID: string;
export const VALID_STATUSES: Set<string>;
export const WEBHOOK_MAX_SKEW_MS: number;
export const NONCE_TTL_MS: number;

export function withPaymentLock<T>(fn: () => Promise<T> | T): Promise<T>;
export function verifyAdminEmail(candidate: string): boolean;
export function verifyAdminPassword(candidate: string): boolean;
export function hashCustomerPassword(plainPassword: string): string;
export function verifyCustomerPassword(candidate: string, storedPassword: string): boolean;
export function sanitizeUserForClient<T extends Record<string, any>>(user: T): Omit<T, 'password'>;
export function createAdminToken(email?: string): string;
export function verifyAdminTokenString(token: string): Record<string, unknown> | null;
export function createCustomerToken(user: { id?: string; email?: string }): string;
export function verifyCustomerTokenString(token: string): { userId: string; email: string; role: string; exp: number } | null;
export function extractBearerToken(req: unknown): string;
export function isAdminRequest(req: unknown): boolean;
export function getCustomerSessionFromRequest(req: unknown): { userId: string; email: string; role: string; exp: number } | null;
export function checkRateLimit(
  bucketKey: string,
  maxAttempts?: number,
  windowMs?: number
): { allowed: boolean; remaining: number; retryAfterSec: number };
export function resetRateLimit(bucketKey: string): void;
export function applySecurityHeaders(res: unknown, isApi?: boolean): void;
export function isSafeImageUrl(rawUrl: string): boolean;
export function isSafeRobloxGroupUrl(rawUrl: string): boolean;
export function hasValidImageMagicBytes(buffer: Buffer, ext: string): boolean;
export function verifyFirebaseGoogleIdToken(idToken: string): Promise<Record<string, unknown> | null>;
export function verifyFirebaseAdminIdToken(idToken: string): Promise<Record<string, unknown> | null>;
export function verifyFirebasePhoneIdToken(idToken: string): Promise<Record<string, unknown> | null>;
export function normalizeAnyPhoneE164(rawPhone: string): string;
export function createEmailOtpChallengeToken(email: string, otpCode: string): string;
export function verifyEmailOtpChallenge(email: string, otpCode: string, challengeToken: string): boolean;
export function createVerifiedEmailProofToken(email: string): string;
export function verifyEmailProofToken(token: string, expectedEmail: string): boolean;
export function recordAdminFailedAttempt(clientKey: string): number;
export function resetAdminFailedAttempts(clientKey: string): void;
export function normalizeMethodName(method: string): 'Nagad' | 'Rocket' | 'bKash';
export function normalizePhoneNumber(rawPhone: string, allowRocketAccount?: boolean): string;
export function phonesMatch(phoneA?: string, phoneB?: string): boolean;
export function amountsMatchExact(amountA: number, amountB: number): boolean;
export function validateSenderPhone(rawPhone: string): { valid: boolean; normalized: string; error?: string };
export function validateMfsTrxId(
  method: string,
  rawTrxId: string
): { valid: boolean; normalized: string; error?: string };
export function parseMfsSmsStrict(
  rawText: string,
  senderHint?: string
): {
  ok: boolean;
  suspicious?: boolean;
  error?: string;
  method?: 'Nagad' | 'Rocket' | 'bKash';
  trxId?: string;
  amountBdt?: number;
  senderPhone?: string;
  receiverPhone?: string;
};
export function getClientIp(req: unknown): string;
export function appendSecurityLog(store: Record<string, any>, logInput: Record<string, any>): Record<string, any>;
export function pruneWebhookNonces(store: Record<string, any>, nowMs?: number): void;
export function verifyWebhookRequest(
  req: unknown,
  rawBody: string,
  store: Record<string, any>
): { ok: boolean; status?: number; category?: string; eventType?: string; error?: string };
export function normalizeSecurityDatabaseFields<T>(store: T): T;
export function hasWelcomeEmailBeenSent(store: Record<string, any>, email: string): boolean;
export function markWelcomeEmailSent(store: Record<string, any>, email: string): void;
export function sanitizeOrderForPublicFeed(order: Record<string, any>): Record<string, any>;
export function getPublicStoreView<T>(
  store: T,
  viewer?: boolean | { isAdmin?: boolean; customerEmail?: string }
): T;
export function findDuplicateTrxRecord(
  store: Record<string, any>,
  normalizedTrxId: string,
  excludeOrderNumber?: string
): { orderNumber: string; status: string } | null;
export function verifyAndProcessCustomerPayment(
  store: Record<string, any>,
  params: Record<string, any>,
  clientIp?: string
): {
  ok: boolean;
  status: number;
  valid: boolean;
  verified: boolean;
  duplicate?: boolean;
  flagged?: boolean;
  flagReason?: string;
  flagMessage?: string;
  normalizedTrxId?: string;
  orderStatus?: 'Pending' | 'Approved';
  matchedPayment?: Record<string, any> | null;
  pkg?: Record<string, any> | null;
  error?: string;
};
export function reconcilePendingOrdersWithPayments(
  store: Record<string, any>,
  source?: string
): {
  changed: boolean;
  approvedOrders: string[];
  flaggedOrders: string[];
};
