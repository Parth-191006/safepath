import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ContactAlerts } from './ContactAlerts';
import {
  AuthError,
  getAuthToken,
  me,
  requestCode,
  signOut,
  verifyCode,
  type RequestCodeResult,
} from '../authClient';

interface AuthPanelProps {
  open: boolean;
  onClose: () => void;
  signedIn: boolean;
  identifier: string | null;
  onChange: (state: { signedIn: boolean; identifier: string | null }) => void;
}

/**
 * Sign-in with a one-time code.
 *
 * The flow is honest about delivery: in development the server echoes the code and
 * the panel shows it in a clearly marked dev note; in production the code only
 * arrives by SMS, and a server that cannot send one reports that instead of hanging.
 */
export function AuthPanel({ open, onClose, signedIn, identifier, onChange }: AuthPanelProps) {
  const [identifierInput, setIdentifierInput] = useState('');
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
        .then((result) => onChange({ signedIn: result.signedIn, identifier: result.user.identifier }))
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
      onChange({ signedIn: true, identifier: result.user.identifier });
      setNotice(
        result.adoptedContacts > 0
          ? `Signed in. ${result.adoptedContacts} trusted ${result.adoptedContacts === 1 ? 'contact was' : 'contacts were'} moved to your account.`
          : 'Signed in.',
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
      onChange({ signedIn: false, identifier: null });
      setNotice('Signed out. This device keeps its own contacts and SOS history.');
    } catch {
      setError('Could not sign out. Try again.');
    } finally {
      setBusy(false);
    }
  };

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
          <h2 id="auth-title">{signedIn ? 'Your account' : 'Sign in'}</h2>
          <button ref={closeRef} type="button" className="sos-close" onClick={onClose} aria-label="Close sign-in panel">
            ✕
          </button>
        </div>

        {signedIn ? (
          <>
            <p className="sos-intro">Signed in as {identifier ?? 'this account'}.</p>
            <p className="sos-help">
              Your trusted contacts and SOS sessions follow this account to any device. Signing out leaves this
              device with its own contacts.
            </p>
            {error && (
              <p className="sos-error" role="alert">
                {error}
              </p>
            )}
            {notice && <p className="sos-help" role="status">{notice}</p>}
            <ContactAlerts />
            <button type="button" className="contact-add" onClick={() => void doSignOut()} disabled={busy}>
              {busy ? 'Signing out…' : 'Sign out'}
            </button>
          </>
        ) : (
          <>
            <p className="sos-intro">
              Sign in with a phone number or email so your trusted contacts survive clearing your browser and work
              on another phone. SafePath sends a six-digit code — there is no password to remember.
            </p>

            {error && (
              <p className="sos-error" role="alert">
                {error}
              </p>
            )}

            <form className="contact-form" onSubmit={(event) => void submitIdentifier(event)}>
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
              <button type="submit" className="contact-add" disabled={busy || identifierInput.trim().length < 3}>
                {busy && !pending ? 'Sending…' : 'Send code'}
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
                  {busy ? 'Checking…' : 'Verify'}
                </button>
              </form>
            )}

            {pending?.devCode && (
              <p className="sos-warning">
                Development code: <strong>{pending.devCode}</strong> — the server echoed it because this is not a
                production build.
              </p>
            )}
            {notice && <p className="sos-help" role="status">{notice}</p>}
            <p className="sos-legal">
              Sign-in is a pilot feature. Nothing is shared with your contacts until you tap SOS.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
