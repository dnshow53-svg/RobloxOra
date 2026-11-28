# Security Summary

**Reviewed Files**: 15
**Issues Resolved**: 10

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Exposed Admin Credentials in Frontend | `src/components/AuthModal.tsx` | 30 | The owner's Gmail address and admin password fallback were embedded in the client bundle and pre-filled inside the Admin Sign In form. | Critical | Fixed | Removed all hardcoded admin emails and password fallbacks from `src/` and cleared the Admin Sign In email input so visitors never see owner credentials. |
| Publicly Exposed Static Snapshot | `public/robux-shop.html` | 628 | An unreferenced static HTML snapshot in `public/` exposed both the plaintext admin email and plaintext admin password directly over HTTP. | Critical | Fixed | Permanently deleted `public/robux-shop.html` and verified `dist/` contains zero occurrences of owner credentials. |
| Unauthenticated Data Exposure (`GET /api/store`) | `server.ts` | 574 | `GET /api/store` previously returned full customer profiles, passwords, emails, phone numbers, and transaction IDs to anonymous visitors. | Critical | Fixed | Scoped `getPublicStoreView` (`api/_paymentSecurity.js:799`) by viewer role: visitors receive only sanitized Live Feed items (`userName: 'Customer'`, zero PII); customers receive only their own records; admin receives full records. |
| Missing Server-Side Customer Authentication & Plaintext Passwords | `server.ts` | 1796 | Customer sign-in verified passwords in browser memory against a local array loaded from the server, storing plaintext passwords. | Critical | Fixed | Added `POST /api/users/login`, `scrypt` salted password hashing (`hashCustomerPassword`), HMAC-SHA256 Bearer tokens (`createCustomerToken`), and stripped all `password` fields from API responses and `localStorage`. |
| Unprotected Session Forgery in Browser Storage | `src/App.tsx` | 1712 | Client code trusted `{ role: 'admin' }` saved in `localStorage` without verifying a server-signed token, allowing UI spoofing. | High | Fixed | Stored admin Bearer tokens in `sessionStorage`, added `GET /api/admin/session` verification on mount, and required server verification for Firebase Google cloud admin access. |
| Missing Authorization Checks on Write Endpoints | `server.ts` | 1548 | Payment submissions, order updates, and customer profile updates lacked strict ownership checks before modifying records. | High | Fixed | Enforced Bearer token authentication and ownership verification on `/api/payments/submit-order`, `/api/orders`, `/api/orders/:id`, and `/api/users/:id`, blocking non-admin status escalation and email hijacking. |
| Brute-Force Admin Login Exposure | `server.ts` | 507 | `/api/admin/login` and `/api/users/login` had no per-IP request throttling against automated password guessing. | High | Fixed | Added per-IP sliding-window rate limiting (`checkRateLimit` in `api/_paymentSecurity.js:214`) returning `429` with `Retry-After` and logging failed attempts. |
| Weak Email-Only Admin Login Bypass | `api/_paymentSecurity.js` | 32 | Admin email check previously matched loosely or allowed blank/placeholder checks if client omitted email, and accepted a plaintext fallback string. | High | Fixed | Replaced with constant-time SHA-256 comparison (`verifyAdminEmail`) and salted `scrypt` hash verification (`verifyAdminPassword`), removing the plaintext fallback string. |
| Unsafe Image/URL Sinks & SVG XSS Risk | `src/data/packages.ts` | 150 | Arbitrary URLs (`javascript:` or inline `data:image/svg+xml`) could be entered into product images or Roblox community links. | Medium | Fixed | Enforced `sanitizeImageUrl` and `sanitizeGroupUrl` (`https://` Roblox allowlist) in React components and `isSafeImageUrl`/`isSafeRobloxGroupUrl` on the backend. |
| Unrestricted File Upload & Path Confinement | `server.ts` | 453 | `/api/uploads` needed strict authentication, magic-byte image inspection, and path confinement on uploaded assets. | Medium | Fixed | Required valid admin Bearer authentication on `/api/uploads`, verified PNG/JPEG/WEBP/GIF magic bytes (`hasValidImageMagicBytes`), confined served files strictly inside the uploads directory with `nosniff` and sandbox CSP headers. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Admin Credential Privacy | `api/_paymentSecurity.js` | Owner email and password hash live exclusively on the server and `.env` variables; zero occurrences exist in `src/` or compiled `dist/`. |
| Response Hardening Headers | `api/_paymentSecurity.js` | Disables `X-Powered-By` and sets `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and strict sandbox CSP headers on uploads. |
| Payment Integrity & Mutex Lock | `server.ts` | Serializes order and TrxID checks through an async mutex (`withPaymentLock`), derives authoritative Robux/BDT prices from server catalog, and prevents duplicate TrxID reuse. |
| Roblox API Input Validation | `server.ts` | Enforces strict Roblox username format (`^[a-zA-Z0-9_]{3,20}$`), positive integer group IDs, and per-IP rate limiting before calling upstream Roblox APIs. |

## PoC Verification

### Exposed Admin Gmail & Credentials in Client Bundle
#### Summary
| Field | Value |
|---|---|
| Issue Type | Exposed Credentials in Frontend & Static Assets |
| Impact | Critical |
| Affected File | `src/components/AuthModal.tsx:30`, `public/robux-shop.html:628` |
| Test Scenario | Inspect compiled production bundle (`dist/`), root HTML response, and `/robux-shop.html` for any trace of owner Gmail or password strings. |

#### How It Was Fixed
Removed all `ADMIN_EMAIL` exports and password strings from `src/`, switched `AuthModal.tsx` to an empty password/email state verified solely via `POST /api/admin/login`, and deleted the legacy `public/robux-shop.html` snapshot.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Production bundle built via `npm run build` | Client chunks emitted to `dist/` |
| 2 | Pattern scan (`grep -rnE 'dnshow53\|abdullah1029\|ADMIN_EMAIL\|ADMIN_PASSWORD' public src dist`) runs across client code and build output | Zero matches found (`CLEAN_CLIENT_AND_DIST`) |
| 3 | HTTP request to `/` and `/robux-shop.html` on live server (`127.0.0.1:3000`) | Neither route contains owner email or password strings |

#### Conclusion
**Fix Verified** - Visitors viewing the Admin Sign In modal, inspecting browser JavaScript, or requesting public assets can no longer discover the admin Gmail or credentials.

---

### Unauthenticated Customer PII & Order Exposure (`GET /api/store`)
#### Summary
| Field | Value |
|---|---|
| Issue Type | Unauthenticated Sensitive Data Exposure |
| Impact | Critical |
| Affected File | `api/_paymentSecurity.js:799`, `server.ts:574` |
| Test Scenario | Send an unauthenticated `GET /api/store` request and inspect `users` and `orders` in the JSON payload. |

#### How It Was Fixed
`GET /api/store` extracts any Bearer token and passes the viewer context (`'admin'`, `{ role: 'user', email }`, or `false`) into `getPublicStoreView`, stripping all customer accounts and order PII for anonymous visitors while keeping anonymized Live Feed entries intact.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Anonymous `GET /api/store` enters `server.ts:574` | No admin or customer Bearer token detected (`viewer = false`) |
| 2 | `getPublicStoreView(store, false)` runs at `api/_paymentSecurity.js:799` | Sets `users: []` and strips `userEmail`, `userPhone`, `transactionId`, and `senderPhone` from orders |
| 3 | Response serialized to client | HTTP `200` returned with `users.length === 0` and zero PII exposed |

#### Conclusion
**Fix Verified** - Anonymous visitors only receive public storefront packages, stock counts, and anonymized Live Feed cards.

---

### Admin Login Brute-Force & Credential Bypass
#### Summary
| Field | Value |
|---|---|
| Issue Type | Brute-Force Attack & Weak Auth Validation |
| Impact | High |
| Affected File | `server.ts:507`, `api/_paymentSecurity.js:32`, `api/_paymentSecurity.js:214` |
| Test Scenario | Submit 6 consecutive `POST /api/admin/login` requests with invalid credentials (`wrong@example.com` / `wrong`). |

#### How It Was Fixed
Added sliding-window per-IP rate limiting (`5` failed attempts per `15` minutes), exact constant-time SHA-256 owner email matching, salted `scrypt` password hash comparison, and HMAC-SHA256 signed session tokens.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Requests 1–5 arrive at `server.ts:507` | Checked against `verifyAdminEmail` and `verifyAdminPassword` (`api/_paymentSecurity.js:32-41`); rejected with HTTP `401` |
| 2 | Request 6 triggers `checkRateLimit('admin-login:<ip>', 5, 15 * 60 * 1000)` | Limit exceeded |
| 3 | Rate-limit guard returns HTTP `429` with `Retry-After: 900` | Brute-force attempts blocked |

#### Conclusion
**Fix Verified** - Repeated incorrect admin login attempts are throttled per IP and cannot bypass credential verification.

---

### Unauthenticated Payment Submission & Account Escalation
#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Authentication & Privilege Escalation |
| Impact | High |
| Affected File | `server.ts:1548`, `server.ts:1838`, `server.ts:1909` |
| Test Scenario | Send unauthenticated `POST /api/payments/submit-order`, attempt customer signup (`POST /api/users`) using the reserved owner email, and attempt unauthenticated `PATCH /api/users/:id`. |

#### How It Was Fixed
Enforced `getCustomerSessionFromRequest` and `isAdminRequest` authentication at the start of every protected route, blocked customer signup/updates claiming the reserved owner email, and verified session ownership on profile and order modifications.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Unauthenticated `POST /api/payments/submit-order` enters `server.ts:1548` | Blocked immediately at `server.ts:1582` with HTTP `401` |
| 2 | `POST /api/users` with reserved owner email enters `server.ts:1838` | Blocked by `verifyAdminEmail(email)` check with HTTP `403` |
| 3 | Unauthenticated `PATCH /api/users/:id` enters `server.ts:1909` | Blocked by token guard with HTTP `401` |
| 4 | Traversal payload `GET /uploads/%2e%2e%2fpackage.json` tested | Path confinement guard rejects with HTTP `404` |

#### Conclusion
**Fix Verified** - Payment submission, account registration, profile updates, and file endpoints strictly enforce server authentication, ownership boundaries, and path confinement.
