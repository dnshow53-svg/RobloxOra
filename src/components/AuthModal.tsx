import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ClipboardPaste,
  Copy,
  Lock,
  Mail,
  Phone,
  Shield,
  ShieldCheck,
  Sparkles,
  UserPlus,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import { RegisteredUser } from '../data/packages';
import { signInCustomerWithGoogle } from '../firebase';
import { detectAndValidatePhone } from '../utils/phoneDetect';
import { BrandShardLogo } from './RobuxIcon';

export type AuthModalMode = 'signin' | 'signup' | 'admin' | 'forgot';
type SignupStep = 'details' | 'email_otp';
type ForgotStep = 'email' | 'otp' | 'new_password';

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
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  // Sign In fields
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [isSubmittingUserLogin, setIsSubmittingUserLogin] = useState(false);

  // Sign Up & Gmail OTP Verification fields
  const [signupStep, setSignupStep] = useState<SignupStep>('details');
  const [regName, setRegName] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPhone, setRegPhone] = useState('');
  const [regPassword, setRegPassword] = useState('');

  // Gmail 6-digit OTP verification state
  const [emailChallengeToken, setEmailChallengeToken] = useState('');
  const [emailOtpInput, setEmailOtpInput] = useState('');
  const [isSendingEmailOtp, setIsSendingEmailOtp] = useState(false);
  const [isVerifyingEmailOtp, setIsVerifyingEmailOtp] = useState(false);
  const [isSubmittingSignUp, setIsSubmittingSignUp] = useState(false);

  // Forgot Password state
  const [forgotStep, setForgotStep] = useState<ForgotStep>('email');
  const [forgotEmail, setForgotEmail] = useState('');
  const [forgotChallengeToken, setForgotChallengeToken] = useState('');
  const [forgotOtpInput, setForgotOtpInput] = useState('');
  const [forgotNewPassword, setForgotNewPassword] = useState('');
  const [isSubmittingForgot, setIsSubmittingForgot] = useState(false);

  // Admin fields + 2-strike Danger Alarm
  const [adminEmail, setAdminEmail] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [isSubmittingAdmin, setIsSubmittingAdmin] = useState(false);
  const [adminFailedCount, setAdminFailedCount] = useState(0);
  const [isAlarmPlaying, setIsAlarmPlaying] = useState(false);
  const [dangerBanner, setDangerBanner] = useState<string | null>(null);

  const [isGoogleAuthLoading, setIsGoogleAuthLoading] = useState(false);
  const [unauthorizedHost, setUnauthorizedHost] = useState<string | null>(null);
  const [copiedDomain, setCopiedDomain] = useState(false);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const alarmIntervalRef = useRef<number | null>(null);
  const alarmTimeoutRef = useRef<number | null>(null);

  const phoneInfo = useMemo(() => detectAndValidatePhone(regPhone), [regPhone]);

  const stopSecurityAlarm = () => {
    if (alarmIntervalRef.current !== null) {
      window.clearInterval(alarmIntervalRef.current);
      alarmIntervalRef.current = null;
    }
    if (alarmTimeoutRef.current !== null) {
      window.clearTimeout(alarmTimeoutRef.current);
      alarmTimeoutRef.current = null;
    }
    setIsAlarmPlaying(false);
  };

  const unlockAudioContext = () => {
    if (typeof window === 'undefined') return null;
    try {
      const Ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
        audioCtxRef.current = new Ctor();
      }
      if (audioCtxRef.current.state === 'suspended') {
        void audioCtxRef.current.resume().catch(() => {});
      }
      return audioCtxRef.current;
    } catch {
      return null;
    }
  };

  const triggerSecurityAlarm = (attempts: number) => {
    stopSecurityAlarm();
    setDangerBanner(
      `DANGER NOTIFICATION: Wrong Admin password entered ${attempts} times! Unauthorized access attempt has been recorded.`
    );
    setIsAlarmPlaying(true);

    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate([300, 120, 300, 120, 450]);
      } catch {
        // ignore vibration failure
      }
    }

    if (typeof window !== 'undefined' && 'Notification' in window) {
      try {
        if (Notification.permission === 'granted') {
          new Notification('DANGER SECURITY ALERT — RobuxOra Admin', {
            body: `Wrong Admin password entered ${attempts} times!`,
          });
        } else if (Notification.permission === 'default') {
          void Notification.requestPermission().then((perm) => {
            if (perm === 'granted') {
              new Notification('DANGER SECURITY ALERT — RobuxOra Admin', {
                body: `Wrong Admin password entered ${attempts} times!`,
              });
            }
          }).catch(() => {});
        }
      } catch {
        // ignore notification errors
      }
    }

    const ctx = unlockAudioContext();
    if (!ctx) return;

    const playTwoTonePulse = () => {
      try {
        if (ctx.state === 'suspended') {
          void ctx.resume().catch(() => {});
        }
        const now = ctx.currentTime;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(920, now);
        osc.frequency.setValueAtTime(640, now + 0.18);
        osc.frequency.setValueAtTime(920, now + 0.36);

        gain.gain.setValueAtTime(0.001, now);
        gain.gain.exponentialRampToValueAtTime(0.24, now + 0.03);
        gain.gain.setValueAtTime(0.22, now + 0.48);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.56);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.58);
      } catch {
        // ignore audio errors
      }
    };

    playTwoTonePulse();
    alarmIntervalRef.current = window.setInterval(playTwoTonePulse, 680);
    alarmTimeoutRef.current = window.setTimeout(() => {
      stopSecurityAlarm();
    }, 6500);
  };

  useEffect(() => {
    if (isOpen) {
      setMode(initialMode);
      setError(null);
      setStatusNotice(null);
      setUnauthorizedHost(null);
      setCopiedDomain(false);
      setAdminEmail('');
      setAdminPassword('');
    } else {
      stopSecurityAlarm();
      setLoginPassword('');
      setRegPassword('');
      setAdminEmail('');
      setAdminPassword('');
      setError(null);
      setStatusNotice(null);
      setUnauthorizedHost(null);
      setCopiedDomain(false);
      setSignupStep('details');
      setEmailChallengeToken('');
      setEmailOtpInput('');
      setForgotStep('email');
      setForgotEmail('');
      setForgotChallengeToken('');
      setForgotOtpInput('');
      setForgotNewPassword('');
    }
  }, [isOpen, initialMode]);

  useEffect(() => {
    return () => {
      stopSecurityAlarm();
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [isOpen, onClose]);

  const switchMode = (next: AuthModalMode) => {
    stopSecurityAlarm();
    setMode(next);
    setError(null);
    setStatusNotice(null);
    setUnauthorizedHost(null);
    setCopiedDomain(false);
    setAdminEmail('');
    setAdminPassword('');
    setLoginPassword('');
    setRegPassword('');
    setSignupStep('details');
    setEmailChallengeToken('');
    setEmailOtpInput('');
    setForgotStep('email');
    setForgotEmail('');
    setForgotChallengeToken('');
    setForgotOtpInput('');
    setForgotNewPassword('');
  };

  const handleSendForgotOtp = async (e: FormEvent) => {
    e.preventDefault();
    if (isSubmittingForgot) return;
    const cleanEmail = forgotEmail.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError('Please enter a valid Gmail address.');
      return;
    }

    setIsSubmittingForgot(true);
    setError(null);
    setStatusNotice(null);
    try {
      const res = await fetch('/api/auth/forgot-password/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: cleanEmail }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        challengeToken?: string;
        error?: string;
      } | null;

      if (!res.ok || !data?.ok || !data.challengeToken) {
        setError(data?.error || 'Could not send verification code. Please check your email and try again.');
        return;
      }

      setForgotChallengeToken(data.challengeToken);
      setForgotStep('otp');
      setStatusNotice(`Verification code sent to ${cleanEmail}. Enter the 6-digit code below.`);
    } catch {
      setError('Unable to reach server for password recovery.');
    } finally {
      setIsSubmittingForgot(false);
    }
  };

  const handleVerifyForgotOtpAndShowNewPassword = (e: FormEvent) => {
    e.preventDefault();
    if (forgotOtpInput.replace(/[^\d]/g, '').slice(0, 6).length !== 6) {
      setError('Please enter the valid 6-digit code.');
      return;
    }
    setError(null);
    setStatusNotice('Code confirmed! Now set your new password below.');
    setForgotStep('new_password');
  };

  const handleResetPasswordSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (isSubmittingForgot) return;
    const cleanEmail = forgotEmail.trim().toLowerCase();
    const cleanOtp = forgotOtpInput.replace(/[^\d]/g, '').slice(0, 6);
    if (forgotNewPassword.length < 4) {
      setError('New password must be at least 4 characters.');
      return;
    }

    setIsSubmittingForgot(true);
    setError(null);
    try {
      const res = await fetch('/api/auth/forgot-password/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: cleanEmail,
          otp: cleanOtp,
          challengeToken: forgotChallengeToken,
          newPassword: forgotNewPassword,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
        error?: string;
      } | null;

      if (!res.ok || !data?.ok) {
        setError(data?.error || 'Could not reset password. Please try again.');
        return;
      }

      setStatusNotice(data.message || 'Password reset successfully! You can now sign in.');
      setLoginEmail(cleanEmail);
      switchMode('signin');
    } catch {
      setError('Unable to reach server to update password.');
    } finally {
      setIsSubmittingForgot(false);
    }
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

  // Step 1: Validate details + detected phone number -> Send 6-digit Gmail OTP
  const handleSendGmailOtp = async (e: FormEvent) => {
    e.preventDefault();
    if (isSendingEmailOtp || isVerifyingEmailOtp || isSubmittingSignUp) return;

    const cleanName = regName.trim();
    const cleanEmail = regEmail.trim().toLowerCase();

    if (!cleanName) {
      setError('Please enter your Full Name.');
      return;
    }
    if (!phoneInfo.valid || !phoneInfo.e164) {
      setError(phoneInfo.error || 'Please enter a valid mobile phone number.');
      return;
    }
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError('Please enter a valid Gmail address.');
      return;
    }
    if (regPassword.length < 4) {
      setError('Password must be at least 4 characters.');
      return;
    }

    setIsSendingEmailOtp(true);
    setError(null);
    setStatusNotice(null);
    try {
      const res = await fetch('/api/auth/send-email-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: cleanEmail, name: cleanName }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        challengeToken?: string;
        code?: string;
        error?: string;
      } | null;

      if (!res.ok || !data?.ok || !data.challengeToken) {
        setError(data?.error || 'Could not send Gmail verification code right now. Please try again.');
        return;
      }

      setEmailChallengeToken(data.challengeToken);
      setSignupStep('email_otp');
      setStatusNotice(
        `Verification code sent to ${cleanEmail}. Check your Gmail inbox and enter the 6-digit code below.`
      );
    } catch {
      setError('Unable to reach server for Gmail verification.');
    } finally {
      setIsSendingEmailOtp(false);
    }
  };

  // Step 2: Confirm 6-digit Gmail OTP & immediately create account
  const handleConfirmGmailOtpAndCreateAccount = async (e: FormEvent) => {
    e.preventDefault();
    if (isVerifyingEmailOtp || isSubmittingSignUp) return;
    const cleanEmail = regEmail.trim().toLowerCase();
    const cleanCode = emailOtpInput.replace(/[^\d]/g, '').slice(0, 6);
    if (cleanCode.length !== 6) {
      setError('Please enter the 6-digit verification code sent to your Gmail.');
      return;
    }
    if (!phoneInfo.valid || !phoneInfo.e164) {
      setError(phoneInfo.error || 'Please enter a valid mobile phone number.');
      setSignupStep('details');
      return;
    }

    setIsVerifyingEmailOtp(true);
    setError(null);
    try {
      const verifyRes = await fetch('/api/auth/verify-email-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: cleanEmail,
          otp: cleanCode,
          challengeToken: emailChallengeToken,
        }),
      });
      const verifyData = (await verifyRes.json().catch(() => null)) as {
        ok?: boolean;
        emailVerificationToken?: string;
        error?: string;
      } | null;

      if (!verifyRes.ok || !verifyData?.ok || !verifyData.emailVerificationToken) {
        setError(verifyData?.error || 'Invalid or expired Gmail verification code.');
        return;
      }

      setIsSubmittingSignUp(true);
      const newUserPayload = {
        id: `usr-${Date.now()}`,
        name: regName.trim(),
        email: cleanEmail,
        phone: phoneInfo.e164,
        password: regPassword,
        emailVerificationToken: verifyData.emailVerificationToken,
        updatedAtMs: Date.now(),
        createdAt: new Date().toISOString(),
      };

      const res = await fetch('/api/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newUserPayload),
      });
      const data = (await res.json().catch(() => null)) as
        | (RegisteredUser & { token?: string; error?: string; welcomeEmailSent?: boolean })
        | null;
      if (!res.ok || !data || !data.email || !data.token) {
        setError(
          data?.error || 'Could not create your account. Please verify your details and try again.'
        );
        return;
      }

      const { token, welcomeEmailSent: _welcomeEmailSent, ...createdUser } = data;
      setRegName('');
      setRegEmail('');
      setRegPhone('');
      setRegPassword('');
      setEmailChallengeToken('');
      setEmailOtpInput('');
      setSignupStep('details');
      onUserSignUp(createdUser, token);
      onClose();
    } catch {
      setError('Unable to reach server to complete your account creation.');
    } finally {
      setIsVerifyingEmailOtp(false);
      setIsSubmittingSignUp(false);
    }
  };

  const handlePasteEmailOtp = async () => {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return;
    try {
      const clipText = await navigator.clipboard.readText();
      const match = clipText.match(/\d{6}/) || clipText.replace(/[^\d]/g, '').match(/\d{6}/);
      if (match && match[0]) {
        setEmailOtpInput(match[0]);
        setError(null);
      }
    } catch {
      // ignore clipboard permission denied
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

    // Unlock audio context synchronously inside user gesture before await fetch
    unlockAudioContext();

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
        failedAttempts?: number;
        dangerAlert?: boolean;
      } | null;

      if (!res.ok || !data?.ok || !data?.token) {
        const nextAttempts = Math.max(adminFailedCount + 1, Number(data?.failedAttempts || 0));
        setAdminFailedCount(nextAttempts);

        if (nextAttempts >= 2 || data?.dangerAlert) {
          triggerSecurityAlarm(nextAttempts);
        }

        if (data?.error) {
          setError(data.error);
        } else if (res.status === 401) {
          setError('Invalid Admin email or password.');
        } else {
          setError(`Admin verification failed (HTTP ${res.status}).`);
        }
        return;
      }

      stopSecurityAlarm();
      setAdminFailedCount(0);
      setDangerBanner(null);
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
          transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
          className="fixed inset-0 z-50 min-h-[100dvh] w-full bg-[#0A090F] overflow-y-auto flex flex-col"
          role="dialog"
          aria-modal="true"
          aria-labelledby="auth-modal-title"
        >
          {/* Top Full-Screen Header Bar */}
          <header className="sticky top-0 z-20 bg-[#0A090F]/90 backdrop-blur-md border-b border-white/[0.08]">
            <div className="max-w-7xl mx-auto px-5 sm:px-8 h-16 flex items-center justify-between gap-4">
              <div className="inline-flex items-center gap-2.5 font-display text-lg font-bold italic tracking-tight text-white whitespace-nowrap shrink-0">
                <BrandShardLogo className="w-5 h-5 text-[#8B5CF6] shrink-0" />
                <span>robuxora</span>
              </div>

              <button
                type="button"
                onClick={onClose}
                aria-label="Close authentication view and return to store"
                className="inline-flex min-h-[40px] items-center justify-center gap-2 rounded-full bg-[#171522] border border-white/10 px-4 py-2 text-xs font-semibold text-zinc-200 hover:border-[#764AF1]/60 hover:text-white transition-colors whitespace-nowrap shrink-0"
              >
                <ArrowLeft className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>Back to Store</span>
                <X className="w-3.5 h-3.5 shrink-0 hidden sm:inline" aria-hidden="true" />
              </button>
            </div>
          </header>

          {/* Full-Screen 2-Column Responsive Canvas */}
          <div className="flex-1 grid grid-cols-1 lg:grid-cols-12">
            {/* Left Atmospheric Brand Showcase (Desktop) */}
            <aside className="admin-obsidian-shell hidden lg:flex lg:col-span-5 relative overflow-hidden flex-col justify-between p-10 xl:p-14 border-r border-white/[0.08] bg-[#09070B]">
              <img
                src="/src/assets/images/promo_gold_robux_1795779452895.jpg"
                alt="RobuxOra Verified Vault showcase"
                className="absolute inset-0 w-full h-full object-cover opacity-30 pointer-events-none select-none"
              />
              <div
                aria-hidden="true"
                className="absolute inset-0 bg-gradient-to-b from-[#09070B]/90 via-[#09070B]/70 to-[#09070B]/95 pointer-events-none"
              />

              <div className="relative z-10 space-y-4">
                <div className="text-xs font-medium tracking-[0.16em] uppercase text-[#C9A7BF]">
                  Velvet Visions Studio
                </div>
                <div className="h-px w-12 bg-white/20" />
              </div>

              <div className="relative z-10 space-y-8 my-auto py-10">
                <div className="space-y-4">
                  <h2 className="font-display text-3xl xl:text-4xl font-bold tracking-tight text-zinc-100 leading-[1.15] text-balance">
                    {mode === 'admin'
                      ? 'Store Owner Control Center'
                      : mode === 'signup'
                      ? 'Verified Gmail & Phone Protection'
                      : 'Welcome back to your Robux Vault'}
                  </h2>
                  <p className="text-sm text-zinc-300 leading-relaxed max-w-md">
                    {mode === 'admin'
                      ? 'Restricted access protected with failed-attempt security alerts and alarm triggers.'
                      : 'Enter your mobile number for smart detection and verify your 6-digit Gmail OTP once to create a protected account.'}
                  </p>
                </div>

                <div className="border-t border-white/[0.12] pt-6 space-y-5">
                  <div className="flex items-start gap-3.5">
                    <ShieldCheck className="w-4 h-4 text-[#8B5CF6] shrink-0 mt-0.5" aria-hidden="true" />
                    <div>
                      <div className="text-sm font-semibold text-zinc-100">Smart Phone Detection + Gmail OTP</div>
                      <p className="text-xs text-zinc-400 mt-0.5">
                        Auto-detects valid mobile numbers and confirms ownership with a 6-digit Gmail verification code.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-start gap-3.5">
                    <Zap className="w-4 h-4 text-[#8B5CF6] shrink-0 mt-0.5" aria-hidden="true" />
                    <div>
                      <div className="text-sm font-semibold text-zinc-100">Cross-Device Timer &amp; Orders</div>
                      <p className="text-xs text-zinc-400 mt-0.5">
                        Your verification status and order receipts sync instantly everywhere.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-start gap-3.5">
                    <Sparkles className="w-4 h-4 text-[#8B5CF6] shrink-0 mt-0.5" aria-hidden="true" />
                    <div>
                      <div className="text-sm font-semibold text-zinc-100">Verified bKash, Nagad &amp; Rocket</div>
                      <p className="text-xs text-zinc-400 mt-0.5">
                        Server-checked TrxID confirmation with transparent status updates.
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              <div className="relative z-10 text-xs text-zinc-400 flex items-center justify-between border-t border-white/[0.1] pt-5">
                <span>RobuxOra Verified Vault</span>
                <span className="font-mono">robuxora.store</span>
              </div>
            </aside>

            {/* Right Interactive Auth Workspace */}
            <div className="lg:col-span-7 flex flex-col justify-between bg-[#0A090F]">
              <div className="flex-1 flex items-center justify-center px-5 py-8 sm:px-10 sm:py-12">
                <div className="w-full max-w-lg space-y-6">
                  {/* Heading & Subtitle */}
                  <div className="space-y-2">
                    <h1
                      id="auth-modal-title"
                      className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-white"
                    >
                      {mode === 'signin'
                        ? 'Customer Sign In'
                        : mode === 'signup'
                        ? signupStep === 'email_otp'
                          ? 'Verify Your Gmail Code'
                          : 'Create your Account'
                        : 'Admin Sign In'}
                    </h1>
                    <p className="text-sm text-zinc-400">
                      {mode === 'signin'
                        ? 'Returning customers sign in directly — no extra OTP or duplicate welcome emails.'
                        : mode === 'signup'
                        ? signupStep === 'email_otp'
                          ? 'Enter the 6-digit verification code sent to your Gmail to create your account.'
                          : 'Enter your details and verify your Gmail once to create your RobuxOra account.'
                        : 'Website owner access to manage packages, customers & orders.'}
                    </p>
                  </div>

                  {/* Full-Screen Mode Switcher for Customers */}
                  {mode !== 'admin' && (
                    <div
                      role="tablist"
                      aria-label="Account mode"
                      className="grid grid-cols-2 rounded-xl bg-[#110F1B] border border-white/10 p-1.5 gap-1.5"
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={mode === 'signin'}
                        onClick={() => switchMode('signin')}
                        className={`min-h-[42px] rounded-lg px-4 py-2 text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap ${
                          mode === 'signin'
                            ? 'bg-[#764AF1] text-white shadow-sm'
                            : 'text-zinc-400 hover:text-zinc-100'
                        }`}
                      >
                        Sign In
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={mode === 'signup'}
                        onClick={() => switchMode('signup')}
                        className={`min-h-[42px] rounded-lg px-4 py-2 text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap ${
                          mode === 'signup'
                            ? 'bg-[#764AF1] text-white shadow-sm'
                            : 'text-zinc-400 hover:text-zinc-100'
                        }`}
                      >
                        Create Account
                      </button>
                    </div>
                  )}

                  {/* Admin 2-Strike Danger Security Notification + Alarm Control */}
                  {mode === 'admin' && dangerBanner && (
                    <div
                      role="alert"
                      aria-live="assertive"
                      className="rounded-xl bg-red-500/20 border-2 border-red-500 p-4 space-y-3 shadow-[0_0_28px_rgba(239,68,68,0.3)]"
                    >
                      <div className="flex items-start gap-3">
                        <AlertOctagon className="w-5 h-5 text-red-400 shrink-0 mt-0.5 animate-pulse" aria-hidden="true" />
                        <div className="space-y-1 flex-1">
                          <div className="text-xs font-bold uppercase tracking-wider text-red-300 flex items-center gap-2">
                            <Volume2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span>Danger Security Notification</span>
                          </div>
                          <p className="text-xs sm:text-sm font-semibold text-red-200 leading-relaxed">
                            {dangerBanner}
                          </p>
                        </div>
                      </div>
                      {isAlarmPlaying && (
                        <div className="flex justify-end">
                          <button
                            type="button"
                            onClick={stopSecurityAlarm}
                            className="inline-flex items-center gap-1.5 rounded-full bg-red-600 hover:bg-red-500 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors"
                          >
                            <VolumeX className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Stop Alarm Sound</span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {noticeMessage && !error && !statusNotice && (
                    <div
                      role="status"
                      className="flex items-start gap-2.5 rounded-xl bg-[#764AF1]/15 border border-[#764AF1]/35 p-4 text-xs sm:text-sm font-medium text-violet-200"
                    >
                      <Lock className="w-4 h-4 shrink-0 text-violet-300 mt-0.5" aria-hidden="true" />
                      <span>{noticeMessage}</span>
                    </div>
                  )}

                  {statusNotice && !error && (
                    <div
                      role="status"
                      className="flex items-start gap-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/35 p-4 text-xs sm:text-sm font-medium text-emerald-300"
                    >
                      <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400 mt-0.5" aria-hidden="true" />
                      <span>{statusNotice}</span>
                    </div>
                  )}

                  {error && (
                    <div
                      role="alert"
                      className="rounded-xl bg-red-500/10 border border-red-500/30 p-4 text-xs sm:text-sm font-medium text-red-300 space-y-2.5"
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
                            className="inline-flex items-center gap-1.5 rounded-full bg-red-500/20 hover:bg-red-500/30 border border-red-400/40 px-3 py-1.5 text-xs font-semibold text-red-100 transition-colors"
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

                  {/* SIGN IN PANEL (Returning customers sign straight in without welcome emails) */}
                  {mode === 'signin' && (
                    <div className="rounded-2xl bg-[#110F1B] border border-white/10 p-6 sm:p-8 space-y-5 shadow-xl">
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
                            className="w-full min-h-[48px] rounded-xl bg-[#0A090F] border border-white/10 px-4 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-[#764AF1] focus:ring-1 focus:ring-[#764AF1]"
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
                            className="w-full min-h-[48px] rounded-xl bg-[#0A090F] border border-white/10 px-4 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-[#764AF1] focus:ring-1 focus:ring-[#764AF1]"
                          />
                        </div>

                        <button
                          type="submit"
                          disabled={isSubmittingUserLogin}
                          className="w-full min-h-[48px] rounded-full bg-[#764AF1] px-5 py-3 text-sm font-semibold text-white hover:bg-[#855DF7] transition-colors disabled:opacity-60"
                        >
                          {isSubmittingUserLogin ? 'Signing In...' : 'Sign In'}
                        </button>

                        <div className="flex items-center justify-between text-xs pt-1">
                          <button
                            type="button"
                            onClick={() => switchMode('forgot')}
                            className="font-medium text-violet-300 hover:text-violet-200 transition-colors"
                          >
                            Forgot Password?
                          </button>
                          <button
                            type="button"
                            onClick={() => switchMode('signup')}
                            className="inline-flex items-center gap-1.5 font-medium text-amber-300 hover:text-amber-200 transition-colors"
                          >
                            <UserPlus className="w-4 h-4 shrink-0" aria-hidden="true" />
                            <span>Create an Account</span>
                          </button>
                        </div>
                      </form>
                    </div>
                  )}

                  {/* FORGOT PASSWORD PANEL */}
                  {mode === 'forgot' && (
                    <div className="rounded-2xl bg-[#110F1B] border border-white/10 p-6 sm:p-8 space-y-5 shadow-xl">
                      {forgotStep === 'email' && (
                        <form onSubmit={(e) => void handleSendForgotOtp(e)} className="space-y-4">
                          <div>
                            <label htmlFor="forgot-email" className="block text-xs font-medium text-zinc-300 mb-1.5">
                              Enter your registered Gmail
                            </label>
                            <input
                              id="forgot-email"
                              type="email"
                              required
                              value={forgotEmail}
                              onChange={(e) => setForgotEmail(e.target.value)}
                              placeholder="you@gmail.com"
                              className="w-full min-h-[48px] rounded-xl bg-[#0A090F] border border-white/10 px-4 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-[#764AF1] focus:ring-1 focus:ring-[#764AF1]"
                            />
                          </div>
                          <button
                            type="submit"
                            disabled={isSubmittingForgot}
                            className="w-full min-h-[48px] rounded-full bg-[#764AF1] px-5 py-3 text-sm font-semibold text-white hover:bg-[#855DF7] transition-colors disabled:opacity-60"
                          >
                            {isSubmittingForgot ? 'Sending Code...' : 'Send Verification Code'}
                          </button>
                          <div className="text-center pt-1">
                            <button
                              type="button"
                              onClick={() => switchMode('signin')}
                              className="text-xs font-medium text-zinc-400 hover:text-zinc-200 transition-colors"
                            >
                              Remember your password? Sign In
                            </button>
                          </div>
                        </form>
                      )}

                      {forgotStep === 'otp' && (
                        <form onSubmit={(e) => handleVerifyForgotOtpAndShowNewPassword(e)} className="space-y-5">
                          <div className="rounded-xl bg-[#161422] border border-white/10 p-4 space-y-1.5">
                            <div className="text-xs font-semibold text-zinc-200">
                              Verification Code Sent
                            </div>
                            <p className="text-xs text-zinc-400">
                              Enter the 6-digit code sent to <span className="font-mono text-zinc-200">{forgotEmail}</span>.
                            </p>
                          </div>
                          <div>
                            <div className="flex items-center justify-between mb-1.5">
                              <label htmlFor="forgot-otp-code" className="block text-xs font-medium text-zinc-300">
                                6-Digit Code
                              </label>
                            </div>
                            <input
                              id="forgot-otp-code"
                              type="text"
                              inputMode="numeric"
                              autoComplete="one-time-code"
                              maxLength={6}
                              required
                              value={forgotOtpInput}
                              onChange={(e) =>
                                setForgotOtpInput(e.target.value.replace(/[^\d]/g, '').slice(0, 6))
                              }
                              placeholder="Enter 6-digit code"
                              className="w-full min-h-[50px] rounded-xl bg-[#0A090F] border border-white/15 px-4 py-2.5 text-center font-mono text-lg tracking-[0.35em] text-zinc-100 placeholder:text-zinc-500 placeholder:tracking-normal placeholder:text-sm focus:outline-none focus:border-[#764AF1] focus:ring-1 focus:ring-[#764AF1]"
                            />
                          </div>
                          <button
                            type="submit"
                            className="w-full min-h-[48px] rounded-full bg-[#764AF1] px-5 py-3 text-sm font-semibold text-white hover:bg-[#855DF7] transition-colors"
                          >
                            Verify Code &amp; Continue
                          </button>
                          <div className="flex items-center justify-between text-xs pt-1">
                            <button
                              type="button"
                              onClick={() => setForgotStep('email')}
                              className="text-zinc-400 hover:text-zinc-200"
                            >
                              Change Email
                            </button>
                            <button
                              type="button"
                              disabled={isSubmittingForgot}
                              onClick={(e) => void handleSendForgotOtp(e)}
                              className="font-semibold text-violet-300 hover:text-violet-200 disabled:opacity-50"
                            >
                              Resend Code
                            </button>
                          </div>
                        </form>
                      )}

                      {forgotStep === 'new_password' && (
                        <form onSubmit={(e) => void handleResetPasswordSubmit(e)} className="space-y-4">
                          <div className="rounded-xl bg-[#161422] border border-emerald-500/30 p-4 space-y-1.5">
                            <div className="text-xs font-semibold text-emerald-400">
                              Gmail Verified Successfully
                            </div>
                            <p className="text-xs text-zinc-400">
                              Now enter your new password for <span className="font-mono text-zinc-200">{forgotEmail}</span>.
                            </p>
                          </div>
                          <div>
                            <label htmlFor="forgot-new-password" className="block text-xs font-medium text-zinc-300 mb-1.5">
                              New Password
                            </label>
                            <input
                              id="forgot-new-password"
                              type="password"
                              required
                              value={forgotNewPassword}
                              onChange={(e) => setForgotNewPassword(e.target.value)}
                              placeholder="Minimum 4 characters"
                              className="w-full min-h-[48px] rounded-xl bg-[#0A090F] border border-white/10 px-4 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-[#764AF1] focus:ring-1 focus:ring-[#764AF1]"
                            />
                          </div>
                          <button
                            type="submit"
                            disabled={isSubmittingForgot}
                            className="w-full min-h-[48px] rounded-full bg-[#764AF1] px-5 py-3 text-sm font-semibold text-white hover:bg-[#855DF7] transition-colors disabled:opacity-60"
                          >
                            {isSubmittingForgot ? 'Updating Password...' : 'Reset &amp; Set New Password'}
                          </button>
                          <div className="text-center pt-1">
                            <button
                              type="button"
                              onClick={() => switchMode('signin')}
                              className="text-xs font-medium text-zinc-400 hover:text-zinc-200 transition-colors"
                            >
                              Back to Sign In
                            </button>
                          </div>
                        </form>
                      )}
                    </div>
                  )}

                  {/* SIGN UP PANEL: Step 1 (Details & Smart Phone Detection) -> Step 2 (6-Digit Gmail OTP) */}
                  {mode === 'signup' && (
                    <div className="rounded-2xl bg-[#110F1B] border border-white/10 p-6 sm:p-8 space-y-5 shadow-xl">
                      {/* Step Progress Strip */}
                      <div className="flex items-center justify-between gap-2 pb-3 border-b border-white/[0.08] text-xs font-medium">
                        <span
                          className={`inline-flex items-center gap-1.5 ${
                            signupStep === 'email_otp'
                              ? 'text-emerald-400'
                              : 'text-violet-300 font-semibold'
                          }`}
                        >
                          {signupStep === 'email_otp' ? (
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          ) : (
                            <Phone className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          )}
                          <span>1. Details &amp; Phone</span>
                        </span>
                        <span className="h-px flex-1 bg-white/10" aria-hidden="true" />
                        <span
                          className={`inline-flex items-center gap-1.5 ${
                            signupStep === 'email_otp'
                              ? 'text-violet-300 font-semibold'
                              : 'text-zinc-500'
                          }`}
                        >
                          <Mail className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span>2. Gmail OTP</span>
                        </span>
                      </div>

                      {/* STEP 1: Account Details + Smart Phone Detection */}
                      {signupStep === 'details' && (
                        <form onSubmit={(e) => void handleSendGmailOtp(e)} className="space-y-4">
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
                              className="w-full min-h-[48px] rounded-xl bg-[#0A090F] border border-white/10 px-4 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-[#764AF1] focus:ring-1 focus:ring-[#764AF1]"
                            />
                          </div>

                          {/* Phone Number with Real-Time Detection */}
                          <div>
                            <label htmlFor="reg-phone" className="block text-xs font-medium text-zinc-300 mb-1.5">
                              Phone Number
                            </label>
                            <div className="relative">
                              <Phone
                                className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                                aria-hidden="true"
                              />
                              <input
                                id="reg-phone"
                                type="tel"
                                required
                                value={regPhone}
                                onChange={(e) => setRegPhone(e.target.value)}
                                placeholder="017XXXXXXXX or +88017XXXXXXXX"
                                className="w-full min-h-[48px] rounded-xl bg-[#0A090F] border border-white/10 pl-10 pr-4 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-[#764AF1] focus:ring-1 focus:ring-[#764AF1]"
                              />
                            </div>
                            {regPhone.trim().length > 0 && (
                              <div
                                className={`mt-1.5 flex items-center gap-1.5 text-xs ${
                                  phoneInfo.valid ? 'text-emerald-400' : 'text-amber-300'
                                }`}
                              >
                                {phoneInfo.valid ? (
                                  <>
                                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                    <span>
                                      Detected: {phoneInfo.e164} ({phoneInfo.countryName}
                                      {phoneInfo.carrier ? ` · ${phoneInfo.carrier}` : ''}) — Valid
                                    </span>
                                  </>
                                ) : (
                                  <>
                                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                    <span>{phoneInfo.error}</span>
                                  </>
                                )}
                              </div>
                            )}
                          </div>

                          <div>
                            <label htmlFor="reg-email" className="block text-xs font-medium text-zinc-300 mb-1.5">
                              Gmail (6-digit OTP code will be sent here)
                            </label>
                            <input
                              id="reg-email"
                              type="email"
                              required
                              value={regEmail}
                              onChange={(e) => setRegEmail(e.target.value)}
                              placeholder="you@gmail.com"
                              className="w-full min-h-[48px] rounded-xl bg-[#0A090F] border border-white/10 px-4 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-[#764AF1] focus:ring-1 focus:ring-[#764AF1]"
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
                              className="w-full min-h-[48px] rounded-xl bg-[#0A090F] border border-white/10 px-4 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-[#764AF1] focus:ring-1 focus:ring-[#764AF1]"
                            />
                          </div>

                          <button
                            type="submit"
                            disabled={isSendingEmailOtp}
                            className="w-full min-h-[48px] rounded-full bg-[#764AF1] px-5 py-3 text-sm font-semibold text-white hover:bg-[#855DF7] transition-colors disabled:opacity-60"
                          >
                            {isSendingEmailOtp ? 'Sending Gmail Code...' : 'Send Gmail Verification Code'}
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
                      )}

                      {/* STEP 2: Gmail 6-Digit Verification Code -> Create Account */}
                      {signupStep === 'email_otp' && (
                        <form onSubmit={(e) => void handleConfirmGmailOtpAndCreateAccount(e)} className="space-y-5">
                          <div className="rounded-xl bg-[#161422] border border-white/10 p-4 space-y-1.5">
                            <div className="text-xs font-semibold text-zinc-200">
                              Gmail Verification Code Sent
                            </div>
                            <p className="text-xs text-zinc-400">
                              Check your inbox for <span className="font-mono text-zinc-200">{regEmail}</span> and enter the 6-digit code below.
                            </p>
                            {phoneInfo.valid && phoneInfo.e164 && (
                              <div className="text-[11px] text-emerald-400 pt-0.5">
                                Phone number detected: <span className="font-mono">{phoneInfo.e164}</span>
                              </div>
                            )}
                          </div>

                          <div>
                            <div className="flex items-center justify-between mb-1.5">
                              <label htmlFor="email-otp-code" className="block text-xs font-medium text-zinc-300">
                                6-Digit Gmail Code
                              </label>
                              <button
                                type="button"
                                onClick={() => void handlePasteEmailOtp()}
                                className="inline-flex items-center gap-1 text-xs font-semibold text-violet-300 hover:text-violet-200"
                              >
                                <ClipboardPaste className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>Paste Code</span>
                              </button>
                            </div>
                            <input
                              id="email-otp-code"
                              type="text"
                              inputMode="numeric"
                              autoComplete="one-time-code"
                              maxLength={6}
                              required
                              value={emailOtpInput}
                              onChange={(e) =>
                                setEmailOtpInput(e.target.value.replace(/[^\d]/g, '').slice(0, 6))
                              }
                              placeholder="Enter 6-digit code"
                              className="w-full min-h-[50px] rounded-xl bg-[#0A090F] border border-white/15 px-4 py-2.5 text-center font-mono text-lg tracking-[0.35em] text-zinc-100 placeholder:text-zinc-500 placeholder:tracking-normal placeholder:text-sm focus:outline-none focus:border-[#764AF1] focus:ring-1 focus:ring-[#764AF1]"
                            />
                          </div>

                          <button
                            type="submit"
                            disabled={isVerifyingEmailOtp || isSubmittingSignUp}
                            className="w-full min-h-[48px] rounded-full bg-[#764AF1] px-5 py-3 text-sm font-semibold text-white hover:bg-[#855DF7] transition-colors disabled:opacity-60"
                          >
                            {isSubmittingSignUp
                              ? 'Creating Account...'
                              : isVerifyingEmailOtp
                              ? 'Verifying Gmail Code...'
                              : 'Verify Gmail & Create Account'}
                          </button>

                          <div className="flex items-center justify-between text-xs pt-1">
                            <button
                              type="button"
                              onClick={() => {
                                setSignupStep('details');
                                setError(null);
                                setStatusNotice(null);
                              }}
                              className="text-zinc-400 hover:text-zinc-200"
                            >
                              Back to Details
                            </button>
                            <button
                              type="button"
                              disabled={isSendingEmailOtp}
                              onClick={(e) => void handleSendGmailOtp(e)}
                              className="font-semibold text-violet-300 hover:text-violet-200 disabled:opacity-50"
                            >
                              {isSendingEmailOtp ? 'Resending...' : 'Resend Gmail Code'}
                            </button>
                          </div>
                        </form>
                      )}
                    </div>
                  )}

                  {/* ADMIN SIGN IN PANEL */}
                  {mode === 'admin' && (
                    <div className="rounded-2xl bg-[#110F1B] border border-white/10 p-6 sm:p-8 space-y-5 shadow-xl">
                      <div className="rounded-xl bg-[#161422] border border-amber-400/25 p-3.5 flex items-center justify-between gap-2.5 text-xs font-medium text-amber-300">
                        <span className="inline-flex items-center gap-2">
                          <Shield className="w-4 h-4 shrink-0" aria-hidden="true" />
                          <span>Restricted Website Owner / Admin Login</span>
                        </span>
                        {adminFailedCount > 0 && (
                          <span className="font-mono text-red-400">
                            Failed: {adminFailedCount}
                          </span>
                        )}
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
                            className="w-full min-h-[48px] rounded-xl bg-[#0A090F] border border-white/10 px-4 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-[#764AF1] focus:ring-1 focus:ring-[#764AF1]"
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
                            className="w-full min-h-[48px] rounded-xl bg-[#0A090F] border border-white/10 px-4 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-[#764AF1] focus:ring-1 focus:ring-[#764AF1]"
                          />
                        </div>

                        <button
                          type="submit"
                          disabled={isSubmittingAdmin}
                          className="w-full min-h-[48px] rounded-full bg-zinc-100 px-5 py-3 text-sm font-semibold text-zinc-950 hover:bg-white transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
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
              </div>

              {/* Quiet Admin Sign In Footer Bar */}
              {mode !== 'admin' && (
                <div className="px-5 sm:px-10 py-4 bg-[#161422] border-t border-white/[0.08] flex items-center justify-between gap-3">
                  <span className="text-xs text-zinc-400">Store Administrator?</span>
                  <button
                    type="button"
                    onClick={() => switchMode('admin')}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-200 hover:text-amber-300 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>Admin Sign In</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
