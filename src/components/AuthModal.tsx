import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { ConfirmationResult } from 'firebase/auth';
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
  MessageSquare,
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
import {
  clearPhoneRecaptcha,
  sendPhoneSmsOtp,
  signInCustomerWithGoogle,
  verifyGoogleAccountForSignup,
} from '../firebase';
import { detectAndValidatePhone } from '../utils/phoneDetect';
import { BrandShardLogo } from './RobuxIcon';

export type AuthModalMode = 'signin' | 'signup' | 'admin';
type SignupStep = 'details' | 'email_otp' | 'phone_otp';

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

  // Sign Up & Multi-Step Verification fields
  const [signupStep, setSignupStep] = useState<SignupStep>('details');
  const [regName, setRegName] = useState('');
  const [regEmail, setRegEmail] = useState('');
  const [regPhone, setRegPhone] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regAvatar, setRegAvatar] = useState('');

  // Step 1: Gmail verification state
  const [emailChallengeToken, setEmailChallengeToken] = useState('');
  const [emailOtpInput, setEmailOtpInput] = useState('');
  const [emailVerificationToken, setEmailVerificationToken] = useState('');
  const [googleEmailIdToken, setGoogleEmailIdToken] = useState('');
  const [isEmailVerified, setIsEmailVerified] = useState(false);
  const [isSendingEmailOtp, setIsSendingEmailOtp] = useState(false);
  const [isVerifyingEmailOtp, setIsVerifyingEmailOtp] = useState(false);

  // Step 2: Phone SMS OTP state (Messages app copy & paste)
  const [phoneConfirmation, setPhoneConfirmation] = useState<ConfirmationResult | null>(null);
  const [smsOtpInput, setSmsOtpInput] = useState('');
  const [isSendingSmsOtp, setIsSendingSmsOtp] = useState(false);
  const [smsCooldownSec, setSmsCooldownSec] = useState(0);
  const [isSubmittingSignUp, setIsSubmittingSignUp] = useState(false);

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
    if (smsCooldownSec <= 0) return;
    const t = window.setTimeout(() => setSmsCooldownSec((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [smsCooldownSec]);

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
      clearPhoneRecaptcha();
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
      setEmailVerificationToken('');
      setGoogleEmailIdToken('');
      setIsEmailVerified(false);
      setPhoneConfirmation(null);
      setSmsOtpInput('');
      setSmsCooldownSec(0);
    }
  }, [isOpen, initialMode]);

  useEffect(() => {
    return () => {
      stopSecurityAlarm();
      clearPhoneRecaptcha();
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
    clearPhoneRecaptcha();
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
    setEmailVerificationToken('');
    setGoogleEmailIdToken('');
    setIsEmailVerified(false);
    setPhoneConfirmation(null);
    setSmsOtpInput('');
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

  const formatFirebasePhoneError = (err: unknown): string => {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code || '')
        : '';
    const msg = err instanceof Error ? err.message : '';
    if (code === 'auth/operation-not-allowed' || msg.includes('operation-not-allowed')) {
      return 'Phone SMS OTP is not enabled yet in Firebase Console. Enable Authentication -> Sign-in method -> Phone -> Save.';
    }
    if (code === 'auth/billing-not-enabled' || msg.includes('billing-not-enabled')) {
      return 'Firebase requires Blaze plan (or Phone Test numbers in Firebase Console -> Authentication -> Sign-in method -> Phone) to send real SMS OTPs.';
    }
    if (code === 'auth/unauthorized-domain' || msg.includes('unauthorized-domain')) {
      const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
      setUnauthorizedHost(host);
      setCopiedDomain(false);
      return `Domain "${host}" is not authorized in Firebase Auth -> Settings -> Authorized domains yet.`;
    }
    if (code === 'auth/too-many-requests') {
      return 'Too many SMS OTP attempts for this phone number. Please wait a few minutes and try again.';
    }
    if (code === 'auth/invalid-phone-number') {
      return 'Invalid mobile phone number format. Please check your number and try again.';
    }
    if (code === 'auth/invalid-verification-code') {
      return 'Wrong SMS OTP code. Please open your Messages app, copy the exact 6-digit code, and paste it here.';
    }
    if (code === 'auth/code-expired') {
      return 'This SMS OTP expired. Please click Resend SMS OTP.';
    }
    return msg || 'Could not send or verify SMS OTP right now. Please try again.';
  };

  const startPhoneVerificationStep = async (targetE164: string) => {
    if (isSendingSmsOtp) return;
    setIsSendingSmsOtp(true);
    setError(null);
    setStatusNotice(null);
    setSignupStep('phone_otp');
    try {
      const confirmation = await sendPhoneSmsOtp(targetE164, 'phone-recaptcha-container');
      setPhoneConfirmation(confirmation);
      setSmsCooldownSec(60);
      setStatusNotice(
        `SMS OTP sent to ${targetE164}. Open your phone's Messages app, copy the 6-digit code, and paste it below.`
      );
    } catch (err) {
      setError(formatFirebasePhoneError(err));
    } finally {
      setIsSendingSmsOtp(false);
    }
  };

  // Step 1A: Send Gmail Verification Code (if SMTP configured) or advance straight to Phone SMS OTP if Gmail already verified via Google
  const handleSendGmailOtpOrAdvance = async (e: FormEvent) => {
    e.preventDefault();
    if (isSendingEmailOtp || isVerifyingEmailOtp || isSendingSmsOtp) return;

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

    // If Gmail was already verified via Google or Email OTP, start Phone Verification immediately!
    if (isEmailVerified && (emailVerificationToken || googleEmailIdToken)) {
      await startPhoneVerificationStep(phoneInfo.e164);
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
        setError(
          data?.error ||
            'Could not send Gmail verification code right now. Try "Verify Gmail with Google" below.'
        );
        return;
      }

      setEmailChallengeToken(data.challengeToken);
      setSignupStep('email_otp');
      setStatusNotice(
        `Verification code sent to ${cleanEmail}. Check your Gmail inbox, then enter the 6-digit code to start Phone Verification.`
      );
    } catch {
      setError('Unable to reach server for Gmail verification.');
    } finally {
      setIsSendingEmailOtp(false);
    }
  };

  // Step 1B: Confirm 6-digit Gmail OTP -> Automatically starts Step 2 Phone SMS Verification!
  const handleConfirmGmailOtp = async (e: FormEvent) => {
    e.preventDefault();
    if (isVerifyingEmailOtp || isSendingSmsOtp) return;
    const cleanEmail = regEmail.trim().toLowerCase();
    const cleanCode = emailOtpInput.replace(/[^\d]/g, '').slice(0, 6);
    if (cleanCode.length !== 6) {
      setError('Please enter the 6-digit verification code sent to your Gmail.');
      return;
    }

    setIsVerifyingEmailOtp(true);
    setError(null);
    try {
      const res = await fetch('/api/auth/verify-email-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: cleanEmail,
          otp: cleanCode,
          challengeToken: emailChallengeToken,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        emailVerificationToken?: string;
        error?: string;
      } | null;

      if (!res.ok || !data?.ok || !data.emailVerificationToken) {
        setError(data?.error || 'Invalid or expired Gmail verification code.');
        return;
      }

      setEmailVerificationToken(data.emailVerificationToken);
      setIsEmailVerified(true);

      // Gmail verified -> immediately start Phone Verification!
      if (!phoneInfo.valid || !phoneInfo.e164) {
        setSignupStep('details');
        setStatusNotice('Gmail verified! Enter a valid mobile number to start Phone Verification.');
        return;
      }
      await startPhoneVerificationStep(phoneInfo.e164);
    } catch {
      setError('Unable to reach server to confirm your Gmail code.');
    } finally {
      setIsVerifyingEmailOtp(false);
    }
  };

  // Step 1C: Verify Gmail instantly using Google Popup during Create Account
  const handleVerifyGoogleForSignup = async () => {
    if (isGoogleAuthLoading || isSendingEmailOtp || isSendingSmsOtp) return;
    setIsGoogleAuthLoading(true);
    setError(null);
    setStatusNotice(null);
    try {
      const { idToken } = await verifyGoogleAccountForSignup();
      const res = await fetch('/api/auth/check-google-signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ firebaseIdToken: idToken }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        existingUser?: boolean;
        user?: RegisteredUser;
        token?: string;
        email?: string;
        name?: string;
        avatar?: string;
        error?: string;
      } | null;

      if (!res.ok || !data?.ok) {
        setError(data?.error || 'Could not verify your Google account.');
        return;
      }

      // If this Gmail ALREADY has an account -> sign in cleanly with ZERO welcome email!
      if (data.existingUser && data.user && data.token) {
        onUserSignIn(data.user, data.token);
        onClose();
        return;
      }

      const verifiedEmail = String(data.email || '').trim().toLowerCase();
      const suggestedName = String(data.name || '').trim();
      setRegEmail(verifiedEmail);
      if (!regName.trim() && suggestedName) {
        setRegName(suggestedName);
      }
      if (data.avatar) {
        setRegAvatar(data.avatar);
      }
      setGoogleEmailIdToken(idToken);
      setIsEmailVerified(true);

      // If Name + valid Phone + Password are already filled, immediately start Phone SMS OTP!
      if (
        (regName.trim() || suggestedName) &&
        phoneInfo.valid &&
        phoneInfo.e164 &&
        regPassword.length >= 4
      ) {
        await startPhoneVerificationStep(phoneInfo.e164);
      } else {
        setSignupStep('details');
        setStatusNotice(
          `Gmail (${verifiedEmail}) verified! Now enter your Phone Number & Password below to receive your SMS OTP.`
        );
      }
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code || '')
          : '';
      const msg = err instanceof Error ? err.message : '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setError(null);
      } else if (code === 'auth/unauthorized-domain' || msg.includes('unauthorized-domain')) {
        const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
        setUnauthorizedHost(host);
        setCopiedDomain(false);
        setError(
          `Domain "${host}" is not authorized in Firebase Auth yet. Add it in Firebase Console -> Authentication -> Settings -> Authorized domains.`
        );
      } else {
        setError(msg || 'Could not complete Google verification. Please try again.');
      }
    } finally {
      setIsGoogleAuthLoading(false);
    }
  };

  // Step 2: Confirm SMS OTP from Phone Messages App & Complete Account Creation
  const handleVerifyPhoneOtpAndCreateAccount = async (e: FormEvent) => {
    e.preventDefault();
    if (isSubmittingSignUp || isSendingSmsOtp) return;

    const cleanCode = smsOtpInput.replace(/[^\d]/g, '').slice(0, 6);
    if (cleanCode.length !== 6) {
      setError('Please copy the 6-digit OTP from your phone Messages app and paste it here.');
      return;
    }
    if (!phoneConfirmation) {
      setError('No active SMS verification session found. Click Resend SMS OTP.');
      return;
    }
    if (!phoneInfo.valid || !phoneInfo.e164) {
      setError('Invalid phone number.');
      return;
    }

    setIsSubmittingSignUp(true);
    setError(null);
    try {
      const phoneCredential = await phoneConfirmation.confirm(cleanCode);
      const phoneFirebaseIdToken = await phoneCredential.user.getIdToken(true);

      const newUserPayload = {
        id: `usr-${Date.now()}`,
        name: regName.trim(),
        email: regEmail.trim().toLowerCase(),
        phone: phoneInfo.e164,
        password: regPassword,
        ...(regAvatar ? { avatar: regAvatar } : {}),
        emailVerificationToken,
        googleEmailIdToken,
        phoneFirebaseIdToken,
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
      clearPhoneRecaptcha();
      setRegName('');
      setRegEmail('');
      setRegPhone('');
      setRegPassword('');
      setRegAvatar('');
      setEmailChallengeToken('');
      setEmailOtpInput('');
      setEmailVerificationToken('');
      setGoogleEmailIdToken('');
      setIsEmailVerified(false);
      setPhoneConfirmation(null);
      setSmsOtpInput('');
      setSignupStep('details');
      onUserSignUp(createdUser, token);
      onClose();
    } catch (err) {
      setError(formatFirebasePhoneError(err));
    } finally {
      setIsSubmittingSignUp(false);
    }
  };

  const handlePasteSmsOtp = async () => {
    if (typeof navigator === 'undefined' || !navigator.clipboard) {
      setError('Clipboard paste is unavailable in this browser. Please type the 6-digit code manually.');
      return;
    }
    try {
      const clipText = await navigator.clipboard.readText();
      const digitsMatch = clipText.match(/\d{6}/) || clipText.replace(/[^\d]/g, '').match(/\d{6}/);
      if (digitsMatch && digitsMatch[0]) {
        setSmsOtpInput(digitsMatch[0]);
        setError(null);
      } else {
        const cleaned = clipText.replace(/[^\d]/g, '').slice(0, 6);
        if (cleaned) {
          setSmsOtpInput(cleaned);
          setError(null);
        } else {
          setError('No 6-digit OTP found in your clipboard. Copy the code from Messages app first.');
        }
      }
    } catch {
      setError('Allow clipboard access or tap inside the OTP box and choose Paste.');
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
                      : 'Verify your Gmail and phone OTP once to create a protected account and receive your Big Congratulations welcome confirmation.'}
                  </p>
                </div>

                <div className="border-t border-white/[0.12] pt-6 space-y-5">
                  <div className="flex items-start gap-3.5">
                    <ShieldCheck className="w-4 h-4 text-[#8B5CF6] shrink-0 mt-0.5" aria-hidden="true" />
                    <div>
                      <div className="text-sm font-semibold text-zinc-100">Gmail + Mobile OTP Verification</div>
                      <p className="text-xs text-zinc-400 mt-0.5">
                        Auto-detects valid numbers and confirms via real SMS OTP in your Messages app.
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
                        ? signupStep === 'phone_otp'
                          ? 'Phone SMS Verification'
                          : signupStep === 'email_otp'
                          ? 'Verify Your Gmail Code'
                          : 'Create your Account'
                        : 'Admin Sign In'}
                    </h1>
                    <p className="text-sm text-zinc-400">
                      {mode === 'signin'
                        ? 'Returning customers sign in directly — no extra OTP or duplicate welcome emails.'
                        : mode === 'signup'
                        ? signupStep === 'phone_otp'
                          ? 'Open your Messages app, copy the 6-digit OTP code, and paste it below to finish.'
                          : signupStep === 'email_otp'
                          ? 'Enter the 6-digit code sent to your Gmail. Phone SMS verification starts right after.'
                          : 'Verify your Gmail and phone number once to create your RobuxOra account.'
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
                      <button
                        type="button"
                        disabled={isGoogleAuthLoading}
                        onClick={() => void handleCustomerGoogleSignIn()}
                        className="w-full min-h-[48px] rounded-full bg-white border border-zinc-200 px-5 py-3 text-sm font-semibold text-zinc-900 hover:bg-zinc-100 transition-colors disabled:opacity-60 inline-flex items-center justify-center gap-2.5"
                      >
                        <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                          <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" />
                          <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                          <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                          <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
                        </svg>
                        <span>{isGoogleAuthLoading ? 'Connecting Google...' : 'Continue with Google'}</span>
                      </button>

                      <div className="relative flex items-center py-1">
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

                        <div className="text-center pt-1">
                          <button
                            type="button"
                            onClick={() => switchMode('signup')}
                            className="inline-flex items-center gap-1.5 text-sm font-medium text-amber-300 hover:text-amber-200 transition-colors"
                          >
                            <UserPlus className="w-4 h-4 shrink-0" aria-hidden="true" />
                            <span>New customer? Create an Account</span>
                          </button>
                        </div>
                      </form>
                    </div>
                  )}

                  {/* SIGN UP PANEL: Step 1 (Details & Phone Detect + Gmail Verify) -> Step 2 (Phone SMS OTP) */}
                  {mode === 'signup' && (
                    <div className="rounded-2xl bg-[#110F1B] border border-white/10 p-6 sm:p-8 space-y-5 shadow-xl">
                      {/* Step Progress Strip */}
                      <div className="flex items-center justify-between gap-2 pb-3 border-b border-white/[0.08] text-xs font-medium">
                        <span
                          className={`inline-flex items-center gap-1.5 ${
                            isEmailVerified
                              ? 'text-emerald-400'
                              : 'text-violet-300 font-semibold'
                          }`}
                        >
                          {isEmailVerified ? (
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          ) : (
                            <Mail className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          )}
                          <span>1. Gmail &amp; Details</span>
                        </span>
                        <span className="h-px flex-1 bg-white/10" aria-hidden="true" />
                        <span
                          className={`inline-flex items-center gap-1.5 ${
                            signupStep === 'phone_otp'
                              ? 'text-violet-300 font-semibold'
                              : 'text-zinc-500'
                          }`}
                        >
                          <MessageSquare className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                          <span>2. Phone SMS OTP</span>
                        </span>
                      </div>

                      {/* STEP 1A: Account Details + Phone Detection + Gmail Verify */}
                      {signupStep === 'details' && (
                        <div className="space-y-4">
                          <button
                            type="button"
                            disabled={isGoogleAuthLoading || isSendingEmailOtp}
                            onClick={() => void handleVerifyGoogleForSignup()}
                            className="w-full min-h-[48px] rounded-full bg-white border border-zinc-200 px-5 py-3 text-sm font-semibold text-zinc-900 hover:bg-zinc-100 transition-colors disabled:opacity-60 inline-flex items-center justify-center gap-2.5"
                          >
                            <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                              <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" />
                              <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                              <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                              <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
                            </svg>
                            <span>
                              {isGoogleAuthLoading
                                ? 'Verifying Google...'
                                : isEmailVerified
                                ? 'Gmail Verified with Google'
                                : 'Verify Gmail with Google'}
                            </span>
                          </button>

                          <div className="relative flex items-center py-0.5">
                            <div className="flex-grow border-t border-white/10" />
                            <span className="mx-3 shrink text-[11px] uppercase tracking-wider text-zinc-500">
                              or enter details below
                            </span>
                            <div className="flex-grow border-t border-white/10" />
                          </div>

                          <form onSubmit={(e) => void handleSendGmailOtpOrAdvance(e)} className="space-y-4">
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
                                Phone Number (SMS OTP will be sent here)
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
                              <div className="flex items-center justify-between mb-1.5">
                                <label htmlFor="reg-email" className="block text-xs font-medium text-zinc-300">
                                  Gmail
                                </label>
                                {isEmailVerified && (
                                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-400">
                                    <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                                    Verified
                                  </span>
                                )}
                              </div>
                              <input
                                id="reg-email"
                                type="email"
                                required
                                readOnly={isEmailVerified}
                                value={regEmail}
                                onChange={(e) => {
                                  setRegEmail(e.target.value);
                                  if (isEmailVerified) {
                                    setIsEmailVerified(false);
                                    setEmailVerificationToken('');
                                    setGoogleEmailIdToken('');
                                  }
                                }}
                                placeholder="you@gmail.com"
                                className={`w-full min-h-[48px] rounded-xl bg-[#0A090F] border px-4 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-[#764AF1] focus:ring-1 focus:ring-[#764AF1] ${
                                  isEmailVerified ? 'border-emerald-500/45 opacity-90' : 'border-white/10'
                                }`}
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
                              disabled={isSendingEmailOtp || isSendingSmsOtp}
                              className="w-full min-h-[48px] rounded-full bg-[#764AF1] px-5 py-3 text-sm font-semibold text-white hover:bg-[#855DF7] transition-colors disabled:opacity-60"
                            >
                              {isSendingEmailOtp
                                ? 'Sending Gmail Code...'
                                : isSendingSmsOtp
                                ? 'Sending Phone SMS OTP...'
                                : isEmailVerified
                                ? 'Send Phone SMS OTP'
                                : 'Verify Gmail & Start Phone OTP'}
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

                      {/* STEP 1B: Gmail 6-Digit Verification Code */}
                      {signupStep === 'email_otp' && (
                        <form onSubmit={(e) => void handleConfirmGmailOtp(e)} className="space-y-5">
                          <div className="rounded-xl bg-[#161422] border border-white/10 p-4 space-y-1.5">
                            <div className="text-xs font-semibold text-zinc-200">
                              Gmail Verification Code Sent
                            </div>
                            <p className="text-xs text-zinc-400">
                              Check your inbox for <span className="font-mono text-zinc-200">{regEmail}</span> and enter the 6-digit code below.
                            </p>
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
                            disabled={isVerifyingEmailOtp || isSendingSmsOtp}
                            className="w-full min-h-[48px] rounded-full bg-[#764AF1] px-5 py-3 text-sm font-semibold text-white hover:bg-[#855DF7] transition-colors disabled:opacity-60"
                          >
                            {isVerifyingEmailOtp
                              ? 'Confirming Gmail Code...'
                              : isSendingSmsOtp
                              ? 'Starting Phone Verification...'
                              : 'Confirm Gmail & Send Phone OTP'}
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
                              onClick={(e) => void handleSendGmailOtpOrAdvance(e)}
                              className="font-semibold text-violet-300 hover:text-violet-200 disabled:opacity-50"
                            >
                              {isSendingEmailOtp ? 'Resending...' : 'Resend Gmail Code'}
                            </button>
                          </div>
                        </form>
                      )}

                      {/* STEP 2: Real Phone SMS OTP (Open Messages app -> Copy -> Paste -> Create Account) */}
                      {signupStep === 'phone_otp' && (
                        <form
                          onSubmit={(e) => void handleVerifyPhoneOtpAndCreateAccount(e)}
                          className="space-y-5"
                        >
                          <div className="rounded-xl bg-[#161422] border border-emerald-500/30 p-4 space-y-2">
                            <div className="flex items-center gap-2 text-xs font-semibold text-emerald-400">
                              <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                              <span>Gmail Verified ({regEmail})</span>
                            </div>
                            <div className="text-xs text-zinc-300 leading-relaxed">
                              SMS OTP destination:{' '}
                              <span className="font-mono font-semibold text-zinc-100">
                                {phoneInfo.e164}
                              </span>{' '}
                              ({phoneInfo.countryName}
                              {phoneInfo.carrier ? ` · ${phoneInfo.carrier}` : ''})
                            </div>
                            <p className="text-xs text-zinc-400 leading-relaxed">
                              Open your phone&apos;s <strong className="text-zinc-200">Messages</strong> app, copy the 6-digit OTP code we sent, and paste it below to create your account.
                            </p>
                          </div>

                          <div>
                            <div className="flex items-center justify-between mb-1.5">
                              <label htmlFor="sms-otp-code" className="block text-xs font-medium text-zinc-300">
                                Phone SMS OTP Code
                              </label>
                              <button
                                type="button"
                                onClick={() => void handlePasteSmsOtp()}
                                className="inline-flex items-center gap-1.5 text-xs font-semibold text-violet-300 hover:text-violet-200"
                              >
                                <ClipboardPaste className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>Paste from Messages</span>
                              </button>
                            </div>
                            <input
                              id="sms-otp-code"
                              type="text"
                              inputMode="numeric"
                              autoComplete="one-time-code"
                              maxLength={6}
                              required
                              value={smsOtpInput}
                              onChange={(e) =>
                                setSmsOtpInput(e.target.value.replace(/[^\d]/g, '').slice(0, 6))
                              }
                              placeholder="Paste 6-digit SMS OTP"
                              className="w-full min-h-[52px] rounded-xl bg-[#0A090F] border border-white/15 px-4 py-2.5 text-center font-mono text-xl tracking-[0.35em] text-zinc-100 placeholder:text-zinc-500 placeholder:tracking-normal placeholder:text-sm focus:outline-none focus:border-[#764AF1] focus:ring-1 focus:ring-[#764AF1]"
                            />
                          </div>

                          <button
                            type="submit"
                            disabled={isSubmittingSignUp || isSendingSmsOtp}
                            className="w-full min-h-[48px] rounded-full bg-[#764AF1] px-5 py-3 text-sm font-semibold text-white hover:bg-[#855DF7] transition-colors disabled:opacity-60"
                          >
                            {isSendingSmsOtp
                              ? 'Sending SMS OTP to Phone...'
                              : isSubmittingSignUp
                              ? 'Verifying OTP & Creating Account...'
                              : 'Verify OTP & Create Account'}
                          </button>

                          <div className="flex items-center justify-between gap-3 text-xs pt-1">
                            <button
                              type="button"
                              onClick={() => {
                                clearPhoneRecaptcha();
                                setPhoneConfirmation(null);
                                setSmsOtpInput('');
                                setSignupStep('details');
                                setError(null);
                                setStatusNotice(null);
                              }}
                              className="text-zinc-400 hover:text-zinc-200"
                            >
                              Edit Phone Number
                            </button>

                            <button
                              type="button"
                              disabled={smsCooldownSec > 0 || isSendingSmsOtp}
                              onClick={() => {
                                if (phoneInfo.valid && phoneInfo.e164) {
                                  void startPhoneVerificationStep(phoneInfo.e164);
                                }
                              }}
                              className="font-semibold text-violet-300 hover:text-violet-200 disabled:opacity-50"
                            >
                              {isSendingSmsOtp
                                ? 'Sending SMS...'
                                : smsCooldownSec > 0
                                ? `Resend OTP in ${smsCooldownSec}s`
                                : 'Resend SMS OTP'}
                            </button>
                          </div>
                        </form>
                      )}

                      {/* Invisible/Challenge Recaptcha Anchor for Firebase Phone Auth */}
                      <div id="phone-recaptcha-container" className="flex justify-center pt-1" />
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
