import { useState, type FormEvent } from 'react';
import { Eye, EyeOff, KeyRound, Lock, ShieldCheck, User, UtensilsCrossed, X } from 'lucide-react';
import type { User as FirebaseUser } from 'firebase/auth';
import type { EffectiveRbacSession, RbacAuthStatus } from '../lib/rbacCatalog.ts';

interface StaffAuthViewProps {
  authStatus: RbacAuthStatus | null;
  onAuthenticated: (token: string, session: EffectiveRbacSession) => void;
  onOpenCustomerMenu?: () => void;
  firebaseUser?: FirebaseUser | null;
  onFirebaseSignIn?: () => Promise<void>;
  onFirebaseSignOut?: () => Promise<void>;
}

export function StaffAuthView({
  authStatus,
  onAuthenticated,
  onOpenCustomerMenu,
  firebaseUser,
  onFirebaseSignIn,
  onFirebaseSignOut,
}: StaffAuthViewProps) {
  const needsBootstrap = authStatus !== null && !authStatus.initialized && !authStatus.hasEnvAdminPassword;
  const [mode, setMode] = useState<'login' | 'bootstrap'>(needsBootstrap ? 'bootstrap' : 'login');
  const activeMode = needsBootstrap ? mode : 'login';

  const [username, setUsername] = useState(
    needsBootstrap ? authStatus?.superAdminUsername || 'anas.admin' : '',
  );
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');

    const cleanUsername = username.trim().toLowerCase();
    if (!cleanUsername || !password) {
      setError('Please enter both username and password.');
      return;
    }

    if (activeMode === 'bootstrap') {
      if (password.length < 8) {
        setError('Password must be at least 8 characters long.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
    }

    setBusy(true);
    try {
      const endpoint =
        activeMode === 'bootstrap' ? '/api/rbac/auth/bootstrap' : '/api/rbac/auth/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: cleanUsername, password }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        token?: string;
        session?: EffectiveRbacSession;
        error?: string;
      };
      if (!res.ok || !data.token || !data.session) {
        setError(data.error || 'Authentication failed.');
        return;
      }
      setPassword('');
      setConfirmPassword('');
      onAuthenticated(data.token, data.session);
    } catch {
      setError('Network error. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 flex items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-md space-y-6">
        <div className="flex items-center justify-center gap-3 text-white">
          <div className="w-11 h-11 rounded-2xl bg-violet-600 flex items-center justify-center">
            <UtensilsCrossed className="w-5 h-5" />
          </div>
          <div>
            <p className="text-xl font-bold tracking-tight leading-none">DineFlow</p>
            <p className="text-xs text-slate-400 mt-1">by Fyntric Tech IT Solutions</p>
          </div>
        </div>

        <div className="bg-white rounded-2xl p-6 sm:p-7 shadow-2xl space-y-5">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-violet-700">
              <ShieldCheck className="w-4 h-4" />
              {activeMode === 'bootstrap' ? 'First-Time Admin Setup' : 'Staff & Admin Sign-In'}
            </div>
            <h1 className="text-xl font-bold text-slate-900">
              {activeMode === 'bootstrap'
                ? 'Set Admin Credentials'
                : 'Sign in with your account'}
            </h1>
            <p className="text-xs text-slate-500 leading-relaxed">
              {activeMode === 'bootstrap'
                ? 'Choose the Admin username and password. After signing in, manage all connected branches and assign individual usernames and passwords to each staff member in Permission Management Center.'
                : 'Every team member signs in using their own assigned username and password.'}
            </p>
          </div>

          {error && (
            <div className="px-3.5 py-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs font-medium text-rose-800">
              {error}
            </div>
          )}

          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700" htmlFor="rbac-username">
                Username
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="rbac-username"
                  type="text"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="e.g. priya.mgr"
                  className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-violet-500 focus:border-violet-500"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700" htmlFor="rbac-password">
                {activeMode === 'bootstrap' ? 'Create Password (min 8 chars)' : 'Password'}
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="rbac-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={activeMode === 'bootstrap' ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={activeMode === 'bootstrap' ? 'At least 8 characters' : 'Enter password'}
                  className="w-full pl-9 pr-10 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-violet-500 focus:border-violet-500"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {activeMode === 'bootstrap' && (
              <div className="space-y-1.5">
                <label
                  className="block text-xs font-semibold text-slate-700"
                  htmlFor="rbac-password-confirm"
                >
                  Confirm Password
                </label>
                <div className="relative">
                  <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    id="rbac-password-confirm"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter password"
                    className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-violet-500 focus:border-violet-500"
                  />
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full py-2.5 rounded-xl bg-violet-600 hover:bg-violet-700 disabled:opacity-60 text-white text-sm font-semibold transition-colors"
            >
              {busy
                ? 'Please wait...'
                : activeMode === 'bootstrap'
                  ? 'Save Admin Login & Continue'
                  : 'Sign In'}
            </button>
          </form>

          {needsBootstrap && (
            <div className="text-center">
              <button
                type="button"
                onClick={() => {
                  setError('');
                  setMode((m) => (m === 'bootstrap' ? 'login' : 'bootstrap'));
                }}
                className="text-xs font-medium text-violet-700 hover:underline"
              >
                {activeMode === 'bootstrap'
                  ? 'Already have credentials? Sign in'
                  : 'First time? Set Admin password'}
              </button>
            </div>
          )}

          {onFirebaseSignIn && (
            <div className="pt-3 border-t border-slate-100 space-y-2">
              {firebaseUser ? (
                <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-xs">
                  <span className="text-emerald-900 truncate">
                    Google: <span className="font-semibold">{firebaseUser.email}</span>
                  </span>
                  {onFirebaseSignOut && (
                    <button
                      type="button"
                      onClick={() => void onFirebaseSignOut()}
                      className="text-emerald-700 font-semibold hover:underline shrink-0"
                    >
                      Disconnect
                    </button>
                  )}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setError('');
                    void onFirebaseSignIn().catch((err) => {
                      setError(err instanceof Error ? err.message : 'Google sign-in failed.');
                    });
                  }}
                  className="w-full py-2.5 px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-800 text-xs font-semibold flex items-center justify-center gap-2 transition-colors"
                >
                  Connect Google Account (Firebase)
                </button>
              )}
            </div>
          )}

          {onOpenCustomerMenu && (
            <div className="pt-3 border-t border-slate-100 text-center">
              <button
                type="button"
                onClick={onOpenCustomerMenu}
                className="text-xs font-medium text-slate-600 hover:text-slate-900"
              >
                Open Public Customer QR Menu →
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

interface ChangePasswordModalProps {
  token: string;
  username: string;
  forced?: boolean;
  onClose?: () => void;
  onUpdated: (token: string, session: EffectiveRbacSession) => void;
}

export function ChangePasswordModal({
  token,
  username,
  forced,
  onClose,
  onUpdated,
}: ChangePasswordModalProps) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!currentPassword || newPassword.length < 8) {
      setError('Enter your current password and a new password (min 8 characters).');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('New passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/rbac/auth/change-password', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        token?: string;
        session?: EffectiveRbacSession;
        error?: string;
      };
      if (!res.ok || !data.token || !data.session) {
        setError(data.error || 'Could not update password.');
        return;
      }
      onUpdated(data.token, data.session);
      if (onClose) onClose();
    } catch {
      setError('Network error updating password.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl max-w-sm w-full p-5 space-y-4 shadow-xl">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="text-base font-bold text-slate-900">
              {forced ? 'Password Change Required' : 'Change Password'}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Account: <span className="font-mono font-semibold text-slate-800">@{username}</span>
            </p>
          </div>
          {!forced && onClose && (
            <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-600">
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {forced && (
          <div className="px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
            Your administrator requested that you set a personal password before continuing.
          </div>
        )}

        {error && (
          <div className="px-3 py-2 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
            {error}
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
          <input
            type="password"
            autoComplete="current-password"
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            placeholder="Current password"
            className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
          />
          <input
            type="password"
            autoComplete="new-password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder="New password (min 8 chars)"
            className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
          />
          <input
            type="password"
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder="Confirm new password"
            className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
          />
          <div className="flex justify-end gap-2 pt-1">
            {!forced && onClose && (
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-2 text-xs font-medium border border-slate-200 rounded-lg"
              >
                Cancel
              </button>
            )}
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 text-xs font-semibold bg-violet-600 text-white rounded-lg hover:bg-violet-700 disabled:opacity-60"
            >
              {busy ? 'Saving...' : 'Update Password'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
