import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cloud,
  Lock,
  Mail,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react';

interface AuthModalProps {
  open: boolean;
  authBusy: boolean;
  authError: string | null;
  pendingVerificationEmail: string | null;
  onClose: () => void;
  onSignInGoogle: () => Promise<void>;
  onSignInEmail: (email: string, password: string) => Promise<boolean>;
  onRegisterEmail: (name: string, email: string, password: string) => Promise<boolean>;
  onResendVerification: () => Promise<void>;
}

export function AuthModal({
  open,
  authBusy,
  authError,
  pendingVerificationEmail,
  onClose,
  onSignInGoogle,
  onSignInEmail,
  onRegisterEmail,
  onResendVerification,
}: AuthModalProps) {
  const [mode, setMode] = useState<'signin' | 'register'>('signin');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setLocalError(null);
    setNotice(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setNotice(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setLocalError('Enter a valid email address.');
      return;
    }
    if (password.length < 6) {
      setLocalError('Password must be at least 6 characters.');
      return;
    }

    if (mode === 'register') {
      if (name.trim().length < 2) {
        setLocalError('Enter your name or store name (at least 2 characters).');
        return;
      }
      const ok = await onRegisterEmail(name.trim(), trimmedEmail, password);
      if (ok) {
        setNotice(
          'Account created. Check your inbox and click the verification link before syncing Cloud Khata.',
        );
      }
    } else {
      const ok = await onSignInEmail(trimmedEmail, password);
      if (ok) {
        onClose();
      }
    }
  };

  const displayError = localError || authError;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/50 p-0 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="dd-auth-modal-title"
    >
      <div className="dd-card-elevated w-full max-w-md rounded-b-none p-5 sm:rounded-2xl sm:p-6">
        <div className="flex items-start justify-between gap-3 border-b border-(--dd-border) pb-3.5">
          <div>
            <div className="inline-flex items-center gap-1.5 rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
              <ShieldCheck className="h-3.5 w-3.5" />
              Isolated Cloud Khata
            </div>
            <h2 id="dd-auth-modal-title" className="dd-heading mt-2 text-lg font-bold text-slate-900">
              {mode === 'signin' ? 'Sign in to Dukaan Dost' : 'Create Shopkeeper Account'}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Sync customers, live stock, and Gemini Live voice billing securely.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sign in dialog"
            className="grid h-10 w-10 place-items-center rounded-xl text-slate-500 hover:bg-slate-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Google One-Tap Primary Option */}
        <div className="mt-4">
          <button
            type="button"
            disabled={authBusy}
            onClick={async () => {
              await onSignInGoogle();
            }}
            className="flex min-h-[46px] w-full items-center justify-center gap-2.5 rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-slate-800 disabled:opacity-60"
          >
            <Cloud className="h-4 w-4 text-emerald-400" />
            {authBusy ? 'Connecting...' : 'Continue with Google'}
          </button>
          <p className="mt-1.5 text-center text-[11px] text-slate-500">
            Instant sign-in &amp; registration with verified Google account
          </p>
        </div>

        <div className="my-4 flex items-center gap-3 text-[11px] font-semibold uppercase text-slate-400">
          <span className="h-px flex-1 bg-(--dd-border)" />
          Or use email
          <span className="h-px flex-1 bg-(--dd-border)" />
        </div>

        {/* Mode Switcher */}
        <div className="grid grid-cols-2 rounded-xl border border-(--dd-border) bg-(--dd-bg) p-1 text-xs font-semibold">
          <button
            type="button"
            onClick={() => {
              setMode('signin');
              setLocalError(null);
            }}
            className={`min-h-[36px] rounded-lg transition-colors ${
              mode === 'signin' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('register');
              setLocalError(null);
            }}
            className={`min-h-[36px] rounded-lg transition-colors ${
              mode === 'register' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            Register
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-3">
          {mode === 'register' && (
            <div>
              <label htmlFor="dd-auth-name" className="block text-xs font-semibold text-slate-700">
                Shopkeeper / Store Name
              </label>
              <input
                id="dd-auth-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Sri Lakshmi Kirana"
                className="mt-1 min-h-[42px] w-full rounded-xl border border-(--dd-border) bg-(--dd-bg) px-3.5 text-sm font-medium text-slate-900"
              />
            </div>
          )}

          <div>
            <label htmlFor="dd-auth-email" className="block text-xs font-semibold text-slate-700">
              Email Address
            </label>
            <div className="relative mt-1">
              <Mail className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                id="dd-auth-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="shopkeeper@example.com"
                className="min-h-[42px] w-full rounded-xl border border-(--dd-border) bg-(--dd-bg) pr-3.5 pl-10 text-sm font-medium text-slate-900"
              />
            </div>
          </div>

          <div>
            <label htmlFor="dd-auth-password" className="block text-xs font-semibold text-slate-700">
              Password
            </label>
            <div className="relative mt-1">
              <Lock className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                id="dd-auth-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="At least 6 characters"
                className="min-h-[42px] w-full rounded-xl border border-(--dd-border) bg-(--dd-bg) pr-3.5 pl-10 text-sm font-medium text-slate-900"
              />
            </div>
          </div>

          {pendingVerificationEmail && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              <p className="font-semibold">
                Email verification required for {pendingVerificationEmail}
              </p>
              <p className="mt-0.5 text-[11px]">
                Click the verification link sent to your inbox, then sign in again to unlock your Cloud Khata.
              </p>
              <button
                type="button"
                disabled={authBusy}
                onClick={() => void onResendVerification()}
                className="mt-2 inline-flex items-center gap-1 text-xs font-bold text-amber-950 underline"
              >
                <Send className="h-3 w-3" />
                Resend verification link
              </button>
            </div>
          )}

          {notice && (
            <div className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-xs font-semibold text-emerald-800">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{notice}</span>
            </div>
          )}

          {displayError && (
            <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-3 py-2.5 text-xs font-semibold text-red-700">
              {displayError}
            </p>
          )}

          <button
            type="submit"
            disabled={authBusy}
            className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-900 transition-colors hover:bg-slate-50 disabled:opacity-60"
          >
            {authBusy
              ? 'Please wait...'
              : mode === 'signin'
                ? 'Sign In with Email'
                : 'Create Account'}
          </button>
        </form>
      </div>
    </div>
  );
}
