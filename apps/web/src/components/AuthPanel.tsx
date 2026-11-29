import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ContactAlerts } from './ContactAlerts';
import { setDisplayName } from '../contactsClient';
import {
  AuthError,
  getAuthToken,
  me,
  requestCode,
  signOut,
  verifyCode,
  type RequestCodeResult,
} from '../authClient';

type Mode = 'create' | 'signin';

interface AuthPanelProps {
  open: boolean;
  onClose: () => void;
  signedIn: boolean;
  identifier: string | null;
  displayName: string | null;
  onChange: (state: { signedIn: boolean; identifier: string | null; displayName: string | null }) => void;
}

/**
 * Registration and sign-in with a one-time code.
 *
 * There is no password to invent or forget: an account is created the first time a
 * phone number or email is verified, and "Create account" additionally asks for the
 * name trusted contacts will see. Delivery is honest — in development the server
 * echoes the code and the panel shows it; when no channel is configured the panel
 * says so instead of hanging.
 */
export function AuthPanel({ open, onClose, signedIn, identifier, displayName, onChange }: AuthPanelProps) {
  const [mode, setMode] = useState<Mode>('create');
  const [identifierInput, setIdentifierInput] = useState('');
  const [nameInput, setNameInput] = useState('');
  const [code, setCode] = useState('');
  const [pending, setPending] = useState<RequestCodeResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setNotice(null);
    setPending(null);
    setCode('');
    closeRef.current?.focus();

    if (getAuthToken()) {
      me()
        .then((result) =>
          onChange({
            signedIn: result.signedIn,
            identifier: result.user.identifier,
            displayName: result.user.displayName,
          }),
        )
        .catch(() => undefined);
    }
  }, [open, onChange]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, busy, onClose]);

  if (!open) return null;

  const resetFlow = (next: Mode) => {
    setMode(next);
    setPending(null);
    setCode('');
    setError(null);
    setNotice(null);
  };

  const submitIdentifier = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await requestCode(identifierInput.trim());
      setPending(result);
      setNotice(
        result.delivery === 'sms'
          ? 'Code sent. It expires in 10 minutes.'
          : 'Development delivery: use the code shown below.',
      );
    } catch (caught) {
      setError(caught instanceof AuthError ? caught.message : 'Could not request a code.');
    } finally {
      setBusy(false);
    }
  };

  const submitCode = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await verifyCode(identifierInput.trim(), code.trim());
      const trimmedName = nameInput.trim();

      // The name is what an invited contact sees; saving it here means registration
      // finishes in one pass rather than sending people to a second screen.
      if (mode === 'create' && trimmedName.length > 0) {
        try {
          await setDisplayName(trimmedName);
        } catch {
          // Not fatal: the account exists and the name can be set later.
        }
      }

      onChange({ signedIn: true, identifier: result.user.identifier, displayName: trimmedName || null });
      setNotice(
        result.adoptedContacts > 0
          ? `Account ready. ${result.adoptedContacts} trusted ${result.adoptedContacts === 1 ? 'contact was' : 'contacts were'} moved to your account.`
          : 'Account ready.',
      );
      setPending(null);
      setCode('');
    } catch (caught) {
      setError(caught instanceof AuthError ? caught.message : 'Could not verify that code.');
    } finally {
      setBusy(false);
    }
  };

  const doSignOut = async () => {
    setBusy(true);
    setError(null);
    try {
      await signOut();
      onChange({ signedIn: false, identifier: null, displayName: null });
      setNotice('Signed out. This device keeps its own contacts and SOS history.');
    } catch {
      setError('Could not sign out. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const label = displayName?.trim() || identifier;

  return (
    <div className="sos-backdrop" role="presentation" onMouseDown={() => (busy ? undefined : onClose())}>
      <div
        className="sos-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="sos-head">
          <h2 id="auth-title">{signedIn ? 'Your account' : mode === 'create' ? 'Create account' : 'Sign in'}</h2>
          <button ref={closeRef} type="button" className="sos-close" onClick={onClose} aria-label="Close account panel">
            ✕
          </button>
        </div>

        {signedIn ? (
          <>
            <div className="account-summary">
              <span className="account-avatar" aria-hidden="true">
                {(label ?? 'S').slice(0, 1).toUpperCase()}
              </span>
              <div>
                <strong>{label ?? 'Signed in'}</strong>
                <span className="contact-phone">Trusted contacts follow this account to any device.</span>
              </div>
            </div>
            {error && (
              <p className="sos-error" role="alert">
                {error}
              </p>
            )}
            {notice && (
              <p className="sos-help" role="status">
                {notice}
              </p>
            )}
            <ContactAlerts />
            <button type="button" className="contact-remove account-signout" onClick={() => void doSignOut()} disabled={busy}>
              {busy ? 'Signing out…' : 'Sign out'}
            </button>
          </>
        ) : (
          <>
            <div className="auth-tabs" role="tablist" aria-label="Account action">
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'create'}
                className={`auth-tab${mode === 'create' ? ' active' : ''}`}
                onClick={() => resetFlow('create')}
              >
                Create account
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'signin'}
                className={`auth-tab${mode === 'signin' ? ' active' : ''}`}
                onClick={() => resetFlow('signin')}
              >
                Sign in
              </button>
            </div>

            <p className="sos-intro">
              {mode === 'create'
                ? 'Start with the name your trusted contacts will recognise, then your phone number or email. SafePath sends a six-digit code — no password.'
                : 'Enter the phone number or email you registered with. SafePath sends a six-digit code — no password.'}
            </p>

            {error && (
              <p className="sos-error" role="alert">
                {error}
              </p>
            )}

            <form className="contact-form" onSubmit={(event) => void submitIdentifier(event)}>
              {mode === 'create' && (
                <>
                  <label htmlFor="auth-name">Your name</label>
                  <input
                    id="auth-name"
                    value={nameInput}
                    onChange={(event) => setNameInput(event.target.value)}
                    placeholder="Asha R."
                    autoComplete="name"
                    maxLength={60}
                  />
                </>
              )}
              <label htmlFor="auth-identifier">Phone or email</label>
              <input
                id="auth-identifier"
                value={identifierInput}
                onChange={(event) => setIdentifierInput(event.target.value)}
                placeholder="+91 98765 43210"
                autoComplete="username"
                inputMode="email"
                required
              />
              <button
                type="submit"
                className="contact-add"
                disabled={busy || identifierInput.trim().length < 3}
              >
                {busy && !pending ? 'Sending code…' : pending ? 'Send a new code' : 'Send code'}
              </button>
            </form>

            {pending && (
              <form className="contact-form" onSubmit={(event) => void submitCode(event)}>
                <label htmlFor="auth-code">Six-digit code</label>
                <input
                  id="auth-code"
                  value={code}
                  onChange={(event) => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="123456"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  required
                />
                <button type="submit" className="contact-add" disabled={busy || code.length !== 6}>
                  {busy ? 'Checking…' : mode === 'create' ? 'Create my account' : 'Sign in'}
                </button>
              </form>
            )}

            {pending?.devCode && (
              <p className="sos-warning">
                Development code: <strong>{pending.devCode}</strong> — the server echoed it because this is not a
                production build.
              </p>
            )}
            {notice && (
              <p className="sos-help" role="status">
                {notice}
              </p>
            )}
            <p className="sos-legal">
              An account is only needed to keep trusted contacts across phones. Nothing is shared with your contacts
              until you tap SOS.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
