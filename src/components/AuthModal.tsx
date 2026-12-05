import { FormEvent, useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AlertTriangle, Check, Copy, Lock, Shield, UserPlus, X } from 'lucide-react';
import { RegisteredUser } from '../data/packages';
import { signInCustomerWithGoogle } from '../firebase';

export type AuthModalMode = 'signin' | 'signup' | 'admin';

interface AuthModalProps {
  isOpen: boolean;
  initialMode?: AuthModalMode;
  noticeMessage?: string | null;
  pendingCheckoutAfterAuth?: boolean;
  onClose: () => void;
  onUserSignIn: (user: RegisteredUser, token: string) => void;
  onUserSignUp: (newUser: RegisteredUser, token: string) => void;
  onAdminSignIn: (email: string, token: string) => void;
}

export function AuthModal({
  isOpen,
  initialMode = 'signin',
  noticeMessage = null,
  pendingCheckoutAfterAuth = false,
  onClose,
  onUserSignIn,
  onUserSignUp,
  onAdminSignIn,
}: AuthModalProps) {
  const [mode, setMode] = useState<AuthModalMode>(initialMode);
  const [error, setError] = useState<string | null>(null);

  // Sign In fields
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [isSubmittingUserLogin, setIsSubmittingUserLogin] = useState(false);

  // Sign Up fields
  const [regName, setRegName] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPhone, setRegPhone] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [isSubmittingSignUp, setIsSubmittingSignUp] = useState(false);

  // Admin fields
  const [adminEmail, setAdminEmail] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [isSubmittingAdmin, setIsSubmittingAdmin] = useState(false);
  const [isGoogleAuthLoading, setIsGoogleAuthLoading] = useState(false);
  const [unauthorizedHost, setUnauthorizedHost] = useState<string | null>(null);
  const [copiedDomain, setCopiedDomain] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setMode(initialMode);
      setError(null);
      setUnauthorizedHost(null);
      setCopiedDomain(false);
      setAdminEmail('');
      setAdminPassword('');
    } else {
      setLoginPassword('');
      setRegPassword('');
      setAdminEmail('');
      setAdminPassword('');
      setError(null);
      setUnauthorizedHost(null);
      setCopiedDomain(false);
    }
  }, [isOpen, initialMode]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const switchMode = (next: AuthModalMode) => {
    setMode(next);
    setError(null);
    setUnauthorizedHost(null);
    setCopiedDomain(false);
    setAdminEmail('');
    setAdminPassword('');
    setLoginPassword('');
    setRegPassword('');
  };

  const handleUserSignInSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (isSubmittingUserLogin) return;
    const cleanEmail = loginEmail.trim().toLowerCase();
    if (!cleanEmail || !loginPassword) {
      setError('Please enter your Gmail and password.');
      return;
    }
    setIsSubmittingUserLogin(true);
    setError(null);
    try {
      const res = await fetch('/api/users/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: cleanEmail, password: loginPassword }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        user?: RegisteredUser;
        token?: string;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data.user || !data.token) {
        setError(
          data?.error ||
            'Invalid Gmail or password. Please check your credentials or create an account.'
        );
        return;
      }
      setLoginPassword('');
      onUserSignIn(data.user, data.token);
      onClose();
    } catch {
      setError('Unable to reach server to verify your account.');
    } finally {
      setIsSubmittingUserLogin(false);
    }
  };

  const handleSignUpSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (isSubmittingSignUp) return;
    const cleanName = regName.trim();
    const cleanEmail = regEmail.trim().toLowerCase();
    const cleanPhone = regPhone.trim();

    if (!cleanName || !cleanEmail || !cleanPhone || regPassword.length < 4) {
      setError('Please fill in all fields (password minimum 4 characters).');
      return;
    }

    setIsSubmittingSignUp(true);
    setError(null);
    try {
      const newUserPayload: RegisteredUser = {
        id: `usr-${Date.now()}`,
        name: cleanName,
        email: cleanEmail,
        phone: cleanPhone,
        password: regPassword,
        updatedAtMs: Date.now(),
        createdAt: new Date().toISOString(),
      };
      const res = await fetch('/api/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newUserPayload),
      });
      const data = (await res.json().catch(() => null)) as
        | (RegisteredUser & { token?: string; error?: string })
        | null;
      if (!res.ok || !data || !data.email || !data.token) {
        setError(
          data?.error || 'Could not create your account. Please verify your details and try again.'
        );
        return;
      }
      const { token, ...createdUser } = data;
      setRegName('');
      setRegEmail('');
      setRegPhone('');
      setRegPassword('');
      onUserSignUp(createdUser, token);
      onClose();
    } catch {
      setError('Unable to reach server to create your account.');
    } finally {
      setIsSubmittingSignUp(false);
    }
  };

  const handleAdminSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (isSubmittingAdmin) return;
    const cleanEmail = adminEmail.trim().toLowerCase();
    if (!cleanEmail || !adminPassword) {
      setError('Please enter your admin email and password.');
      return;
    }
    setIsSubmittingAdmin(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: cleanEmail, password: adminPassword }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        email?: string;
        token?: string;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || !data?.token) {
        if (data?.error) {
          setError(data.error);
        } else if (res.status === 401) {
          setError('Invalid Admin email or password.');
        } else {
          setError(`Admin verification failed (HTTP ${res.status}).`);
        }
        return;
      }
      setError(null);
      setAdminEmail('');
      setAdminPassword('');
      onAdminSignIn(data.email || cleanEmail, data.token);
      onClose();
    } catch {
      setError('Unable to reach server to verify admin credentials.');
    } finally {
      setIsSubmittingAdmin(false);
    }
  };

  const handleCustomerGoogleSignIn = async () => {
    if (isGoogleAuthLoading || isSubmittingUserLogin || isSubmittingSignUp) return;
    setIsGoogleAuthLoading(true);
    setError(null);
    try {
      const { user: fbUser, isReturningCloudUser } = await signInCustomerWithGoogle(
        pendingCheckoutAfterAuth
      );
      const exchangeGoogleToken = async (forceRefresh: boolean) => {
        const firebaseIdToken = await fbUser.getIdToken(forceRefresh);
        const res = await fetch('/api/users/google', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            firebaseIdToken,
            isReturningUser: isReturningCloudUser,
          }),
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          user?: RegisteredUser;
          token?: string;
          error?: string;
        } | null;
        return { res, data };
      };

      let { res, data } = await exchangeGoogleToken(false);
      if (res.status === 401) {
        ({ res, data } = await exchangeGoogleToken(true));
      }

      if (!res.ok || !data?.ok || !data.user || !data.token) {
        setError(data?.error || `Could not complete Google Sign In (HTTP ${res.status}).`);
        return;
      }
      onUserSignIn(data.user, data.token);
      onClose();
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code || '')
          : '';
      const msg = err instanceof Error ? err.message : '';
      if (code === 'auth/redirect-initiated') {
        return;
      }
      if (
        code === 'auth/popup-closed-by-user' ||
        code === 'auth/cancelled-popup-request' ||
        msg.includes('popup-closed-by-user') ||
        msg.includes('cancelled-popup-request')
      ) {
        setError(null);
        setUnauthorizedHost(null);
      } else if (code === 'auth/unauthorized-domain' || msg.includes('unauthorized-domain')) {
        const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
        setUnauthorizedHost(host);
        setCopiedDomain(false);
        setError(
          `Domain "${host}" is not authorized in Firebase Auth yet. Add it in Firebase Console -> Authentication -> Settings -> Authorized domains (or use your main production domain / Gmail & password below).`
        );
      } else if (
        code === 'auth/operation-not-supported-in-this-environment' ||
        code === 'auth/web-storage-unsupported'
      ) {
        setError(
          'This browser blocks Google Sign-In popups (common inside social in-app browsers). Please open this site in Chrome/Safari or use Gmail & password below.'
        );
      } else if (code === 'auth/network-request-failed' || msg.includes('network-request-failed')) {
        setError('Network error while connecting to Google. Please check your internet connection and try again.');
      } else {
        setError(msg || 'Google Sign In could not be completed. Please try again.');
      }
    } finally {
      setIsGoogleAuthLoading(false);
    }
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
          onClick={onClose}
          role="dialog"
          aria-modal="true"
          aria-labelledby="auth-modal-title"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.97, y: 8 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.97, y: 8 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            className="w-full max-w-md rounded-xl bg-[#110F1B] border border-white/10 shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-4 px-6 py-5 border-b border-white/[0.08]">
              <div>
                <h2
                  id="auth-modal-title"
                  className="font-display text-lg font-semibold text-zinc-100"
                >
                  {mode === 'signin'
                    ? 'Customer Sign In'
                    : mode === 'signup'
                    ? 'Create an Account'
                    : 'Admin Sign In'}
                </h2>
                <p className="text-xs text-zinc-400 mt-0.5">
                  {mode === 'signin'
                    ? 'Sign in with your registered Gmail and password'
                    : mode === 'signup'
                    ? 'Register once to save your orders and 15-day timer'
                    : 'Website owner access to manage packages & orders'}
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close authentication modal"
                className="flex h-10 w-10 items-center justify-center rounded-lg text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-100 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Body */}
            <div className="p-6 space-y-5">
              {noticeMessage && !error && (
                <div
                  role="status"
                  className="flex items-start gap-2.5 rounded-lg bg-[#764AF1]/15 border border-[#764AF1]/35 p-3.5 text-xs font-medium text-violet-200"
                >
                  <Lock className="w-4 h-4 shrink-0 text-violet-300 mt-0.5" aria-hidden="true" />
                  <span>{noticeMessage}</span>
                </div>
              )}

              {error && (
                <div
                  role="alert"
                  className="rounded-lg bg-red-500/10 border border-red-500/30 p-3.5 text-xs font-medium text-red-300 space-y-2.5"
                >
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="w-4 h-4 shrink-0 text-red-400 mt-0.5" aria-hidden="true" />
                    <span className="break-words">{error}</span>
                  </div>
                  {unauthorizedHost && (
                    <div className="pl-6 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          if (typeof navigator !== 'undefined' && navigator.clipboard) {
                            void navigator.clipboard.writeText(unauthorizedHost).then(() => {
                              setCopiedDomain(true);
                              window.setTimeout(() => setCopiedDomain(false), 2000);
                            }).catch(() => {});
                          }
                        }}
                        className="inline-flex items-center gap-1.5 rounded-full bg-red-500/20 hover:bg-red-500/30 border border-red-400/40 px-3 py-1 text-[11px] font-semibold text-red-100 transition-colors"
                      >
                        {copiedDomain ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-300" aria-hidden="true" />
                            <span>Copied!</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Copy Domain</span>
                          </>
                        )}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {mode === 'signin' && (
                <div className="space-y-4">
                  <button
                    type="button"
                    disabled={isGoogleAuthLoading}
                    onClick={() => void handleCustomerGoogleSignIn()}
                    className="w-full min-h-[44px] rounded-full bg-white px-4 py-2.5 text-sm font-semibold text-zinc-900 hover:bg-zinc-100 transition-colors disabled:opacity-60 inline-flex items-center justify-center gap-2.5"
                  >
                    <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                      <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" />
                      <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                      <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                      <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
                    </svg>
                    <span>{isGoogleAuthLoading ? 'Connecting Google...' : 'Continue with Google'}</span>
                  </button>

                  <div className="relative flex items-center py-0.5">
                    <div className="flex-grow border-t border-white/10" />
                    <span className="mx-3 shrink text-[11px] uppercase tracking-wider text-zinc-500">or</span>
                    <div className="flex-grow border-t border-white/10" />
                  </div>

                  <form onSubmit={(e) => void handleUserSignInSubmit(e)} className="space-y-4">
                    <div>
                      <label htmlFor="login-email" className="block text-xs font-medium text-zinc-300 mb-1.5">
                        Gmail
                      </label>
                      <input
                        id="login-email"
                        type="email"
                        required
                        value={loginEmail}
                        onChange={(e) => setLoginEmail(e.target.value)}
                        placeholder="you@gmail.com"
                        className="w-full min-h-[44px] rounded-lg bg-[#0A090F] border border-white/10 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-[#764AF1] focus:ring-1 focus:ring-[#764AF1]"
                      />
                    </div>

                    <div>
                      <label htmlFor="login-password" className="block text-xs font-medium text-zinc-300 mb-1.5">
                        Password
                      </label>
                      <input
                        id="login-password"
                        type="password"
                        required
                        value={loginPassword}
                        onChange={(e) => setLoginPassword(e.target.value)}
                        placeholder="Enter your password"
                        className="w-full min-h-[44px] rounded-lg bg-[#0A090F] border border-white/10 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-[#764AF1] focus:ring-1 focus:ring-[#764AF1]"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={isSubmittingUserLogin}
                      className="w-full min-h-[44px] rounded-full bg-[#764AF1] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#855DF7] transition-colors disabled:opacity-60"
                    >
                      {isSubmittingUserLogin ? 'Signing In...' : 'Sign In'}
                    </button>

                    {/* Directly below Sign In button: Create an Account */}
                    <div className="text-center pt-1">
                      <button
                        type="button"
                        onClick={() => switchMode('signup')}
                        className="inline-flex items-center gap-1.5 text-sm font-medium text-amber-300 hover:text-amber-200 transition-colors"
                      >
                        <UserPlus className="w-4 h-4" aria-hidden="true" />
                        <span>Create an Account</span>
                      </button>
                    </div>
                  </form>
                </div>
              )}

              {mode === 'signup' && (
                <div className="space-y-4">
                  <button
                    type="button"
                    disabled={isGoogleAuthLoading}
                    onClick={() => void handleCustomerGoogleSignIn()}
                    className="w-full min-h-[44px] rounded-full bg-white px-4 py-2.5 text-sm font-semibold text-zinc-900 hover:bg-zinc-100 transition-colors disabled:opacity-60 inline-flex items-center justify-center gap-2.5"
                  >
                    <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                      <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" />
                      <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                      <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                      <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
                    </svg>
                    <span>{isGoogleAuthLoading ? 'Connecting Google...' : 'Continue with Google'}</span>
                  </button>

                  <div className="relative flex items-center py-0.5">
                    <div className="flex-grow border-t border-white/10" />
                    <span className="mx-3 shrink text-[11px] uppercase tracking-wider text-zinc-500">or</span>
                    <div className="flex-grow border-t border-white/10" />
                  </div>

                  <form onSubmit={(e) => void handleSignUpSubmit(e)} className="space-y-4">
                  <div>
                    <label htmlFor="reg-name" className="block text-xs font-medium text-zinc-300 mb-1.5">
                      Full Name
                    </label>
                    <input
                      id="reg-name"
                      type="text"
                      required
                      value={regName}
                      onChange={(e) => setRegName(e.target.value)}
                      placeholder="Alex Johnson"
                      className="w-full min-h-[44px] rounded-lg bg-[#0A090F] border border-white/10 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-[#764AF1] focus:ring-1 focus:ring-[#764AF1]"
                    />
                  </div>

                  <div>
                    <label htmlFor="reg-email" className="block text-xs font-medium text-zinc-300 mb-1.5">
                      Gmail
                    </label>
                    <input
                      id="reg-email"
                      type="email"
                      required
                      value={regEmail}
                      onChange={(e) => setRegEmail(e.target.value)}
                      placeholder="you@gmail.com"
                      className="w-full min-h-[44px] rounded-lg bg-[#0A090F] border border-white/10 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-[#764AF1] focus:ring-1 focus:ring-[#764AF1]"
                    />
                  </div>

                  <div>
                    <label htmlFor="reg-phone" className="block text-xs font-medium text-zinc-300 mb-1.5">
                      Phone Number
                    </label>
                    <input
                      id="reg-phone"
                      type="tel"
                      required
                      value={regPhone}
                      onChange={(e) => setRegPhone(e.target.value)}
                      placeholder="+880 1XXX-XXXXXX"
                      className="w-full min-h-[44px] rounded-lg bg-[#0A090F] border border-white/10 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-[#764AF1] focus:ring-1 focus:ring-[#764AF1]"
                    />
                  </div>

                  <div>
                    <label htmlFor="reg-password" className="block text-xs font-medium text-zinc-300 mb-1.5">
                      Password
                    </label>
                    <input
                      id="reg-password"
                      type="password"
                      required
                      value={regPassword}
                      onChange={(e) => setRegPassword(e.target.value)}
                      placeholder="Minimum 4 characters"
                      className="w-full min-h-[44px] rounded-lg bg-[#0A090F] border border-white/10 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-[#764AF1] focus:ring-1 focus:ring-[#764AF1]"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={isSubmittingSignUp}
                    className="w-full min-h-[44px] rounded-full bg-[#764AF1] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#855DF7] transition-colors disabled:opacity-60"
                  >
                    {isSubmittingSignUp ? 'Creating Account...' : 'Create Account & Sign In'}
                  </button>

                  <div className="text-center pt-1">
                    <button
                      type="button"
                      onClick={() => switchMode('signin')}
                      className="text-xs font-medium text-zinc-400 hover:text-zinc-200 transition-colors"
                    >
                      Already have an account? Sign In
                    </button>
                  </div>
                </form>
                </div>
              )}

              {mode === 'admin' && (
                <div className="space-y-4">
                  <div className="rounded-lg bg-[#161422] border border-amber-400/20 p-3.5 flex items-center gap-2.5 text-xs text-amber-300">
                    <Shield className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>Restricted Website Owner / Admin Login</span>
                  </div>

                  <form onSubmit={(e) => void handleAdminSubmit(e)} autoComplete="off" className="space-y-4">
                    <div>
                      <label htmlFor="admin-email" className="block text-xs font-medium text-zinc-300 mb-1.5">
                        Admin Email
                      </label>
                      <input
                        id="admin-email"
                        name="admin-email"
                        type="email"
                        required
                        value={adminEmail}
                        onChange={(e) => setAdminEmail(e.target.value)}
                        placeholder="Enter admin email"
                        autoComplete="off"
                        className="w-full min-h-[44px] rounded-lg bg-[#0A090F] border border-white/10 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-[#764AF1] focus:ring-1 focus:ring-[#764AF1]"
                      />
                    </div>

                    <div>
                      <label htmlFor="admin-password" className="block text-xs font-medium text-zinc-300 mb-1.5">
                        Admin Password
                      </label>
                      <input
                        id="admin-password"
                        name="admin-password"
                        type="password"
                        required
                        value={adminPassword}
                        onChange={(e) => setAdminPassword(e.target.value)}
                        placeholder="Enter admin password"
                        autoComplete="new-password"
                        className="w-full min-h-[44px] rounded-lg bg-[#0A090F] border border-white/10 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-[#764AF1] focus:ring-1 focus:ring-[#764AF1]"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={isSubmittingAdmin}
                      className="w-full min-h-[44px] rounded-lg bg-zinc-100 px-4 py-2.5 text-sm font-semibold text-zinc-950 hover:bg-white transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
                    >
                      {isSubmittingAdmin ? 'Verifying...' : 'Sign In as Admin'}
                    </button>

                    <div className="text-center pt-1">
                      <button
                        type="button"
                        onClick={() => switchMode('signin')}
                        className="text-xs font-medium text-zinc-400 hover:text-zinc-200 transition-colors"
                      >
                        Back to Customer Sign In
                      </button>
                    </div>
                  </form>
                </div>
              )}
            </div>

            {/* Clearly separated Admin Sign In option at bottom of modal */}
            {mode !== 'admin' && (
              <div className="px-6 py-4 bg-[#161422] border-t border-white/[0.08] flex items-center justify-between gap-3">
                <span className="text-xs text-zinc-500">Store Administrator?</span>
                <button
                  type="button"
                  onClick={() => switchMode('admin')}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-300 hover:text-amber-300 transition-colors"
                >
                  <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Admin Sign In</span>
                </button>
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
