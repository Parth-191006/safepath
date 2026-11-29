import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  activeSos,
  addContact,
  cancelSos,
  currentPosition,
  deviceStorageAvailable,
  listContacts,
  removeContact,
  sendSos,
  updateSosLocation,
  SosApiError,
  type SosAck,
  type SosNotification,
  type SosResult,
  type SosSession,
  type TrustedContact,
} from '../sosClient';

interface SosPanelProps {
  open: boolean;
  /** `send` is set when the user pressed the SOS button: send as soon as contacts load. */
  intent: 'open' | 'send';
  onClose: () => void;
}

function messageOf(error: unknown): string {
  if (error instanceof SosApiError) return error.message;
  return 'Something went wrong. If you are in danger, call 112.';
}

function formatElapsed(milliseconds: number): string {
  const total = Math.max(0, Math.floor(milliseconds / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/**
 * One-tap SOS plus trusted-contact management.
 *
 * The delivery result is never softened: if no contact actually received a message,
 * the panel says "No alert reached anyone" and offers the emergency number. The API
 * returns `delivered: false` rather than a success with zero recipients.
 */
export function SosPanel({ open, intent, onClose }: SosPanelProps) {
  const [contacts, setContacts] = useState<TrustedContact[] | null>(null);
  const [session, setSession] = useState<SosSession | null>(null);
  const [notifications, setNotifications] = useState<SosNotification[]>([]);
  const [acks, setAcks] = useState<SosAck[]>([]);
  const [result, setResult] = useState<SosResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [locationNote, setLocationNote] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: '', phone: '' });
  const [now, setNow] = useState(() => Date.now());
  const [storageOk] = useState(() => deviceStorageAvailable());
  const [copied, setCopied] = useState(false);

  const closeRef = useRef<HTMLButtonElement | null>(null);
  const loadedRef = useRef(false);
  const autoSentRef = useRef(false);
  const sendRef = useRef<null | (() => void)>(null);

  useEffect(() => {
    if (!open) return;
    loadedRef.current = false;
    autoSentRef.current = false;
    setError(null);
    setResult(null);
    setLocationNote(null);

    let cancelled = false;
    Promise.all([listContacts(), activeSos()])
      .then(([list, active]) => {
        if (cancelled) return;
        setContacts(list);
        setSession(active.session);
        setNotifications(active.notifications);
        setAcks(active.acks);
        loadedRef.current = true;
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        setContacts([]);
        setError(messageOf(caught));
        loadedRef.current = true;
      });

    closeRef.current?.focus();
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !sending) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, sending, onClose]);

  useEffect(() => {
    if (!open || session?.status !== 'active') return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [open, session?.status]);

  // An expired session is settled by the server on the next read. Do that here so
  // the panel leaves the "active" state instead of offering a dead Send button.
  useEffect(() => {
    if (!open || !session || session.status !== 'active') return;
    if (Date.parse(session.expiresAt) > now) return;
    activeSos()
      .then((current) => {
        setSession(current.session);
        setNotifications(current.notifications);
        if (!current.session) setResult(null);
      })
      .catch(() => undefined);
  }, [open, session, now]);

  // Acknowledgements arrive from the contact's own phone, so poll while active.
  useEffect(() => {
    if (!open || session?.status !== 'active') return;
    const timer = window.setInterval(() => {
      void activeSos()
        .then((current) => {
          if (current.session?.status === 'active') setAcks(current.acks);
        })
        .catch(() => undefined);
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [open, session?.status]);

  // While an SOS is running, push a fresh position every 20 seconds so the share
  // link stays useful. Failures are silent here: the session and its last fix remain.
  useEffect(() => {
    if (!open || session?.status !== 'active') return;
    const sessionId = session.id;
    const timer = window.setInterval(() => {
      void currentPosition(3000).then((result) => {
        if (result.status !== 'ok') return;
        void updateSosLocation(sessionId, result.location).catch(() => undefined);
      });
    }, 20_000);
    return () => window.clearInterval(timer);
  }, [open, session?.id, session?.status]);

  const send = async () => {
    if (sending) return;
    setSending(true);
    setError(null);
    setResult(null);
    setNotice(null);

    const position = await currentPosition();
    if (position.status === 'ok') {
      setLocationNote(null);
    } else {
      setLocationNote(
        position.status === 'denied'
          ? 'Location permission was denied. Your contacts will be told it is unavailable.'
          : 'No location fix. Your contacts will be told it is unavailable.',
      );
    }

    try {
      const sent = await sendSos(position.status === 'ok' ? { location: position.location } : {});
      setResult(sent);
      setSession(sent.session);
      setNotifications(sent.notifications);
      setAcks(sent.acks ?? []);
    } catch (caught) {
      setError(messageOf(caught));
      // A concurrent SOS on this device is a state conflict, not a failed send.
      if (caught instanceof SosApiError && caught.code === 'sos_active') {
        activeSos()
          .then((active) => {
            setSession(active.session);
            setNotifications(active.notifications);
          })
          .catch(() => undefined);
      }
    } finally {
      setSending(false);
    }
  };
  sendRef.current = () => {
    void send();
  };

  useEffect(() => {
    if (!open || intent !== 'send' || !loadedRef.current || autoSentRef.current) return;
    if (session || (contacts?.length ?? 0) === 0) return;
    autoSentRef.current = true;
    sendRef.current?.();
  }, [open, intent, session, contacts]);

  if (!open) return null;

  const active = session?.status === 'active';
  const expired = active && Date.parse(session.expiresAt) <= now;
  const shareUrl = session ? `${window.location.origin}/share/${session.token}` : null;
  const canSend = (contacts?.length ?? 0) > 0 && !active && !expired && !sending;
  const firstFailure = notifications.find((notification) => notification.status !== 'sent');

  const submitContact = async (event: FormEvent) => {
    event.preventDefault();
    setAdding(true);
    setError(null);
    try {
      const contact = await addContact({ name: form.name.trim(), phone: form.phone.trim() });
      setContacts((previous) => [...(previous ?? []), contact]);
      setForm({ name: '', phone: '' });
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setAdding(false);
    }
  };

  const deleteContact = async (id: string) => {
    setError(null);
    try {
      await removeContact(id);
      setContacts((previous) => (previous ?? []).filter((contact) => contact.id !== id));
    } catch (caught) {
      setError(messageOf(caught));
    }
  };

  const stopSos = async () => {
    if (!session) return;
    setSending(true);
    setError(null);
    try {
      const stopped = await cancelSos(session.id);
      setSession(stopped.session);
      setNotifications(stopped.notifications);
      setAcks(stopped.acks ?? []);
      setResult(null);
      setNotice('SOS ended. Your shared location has been deleted.');
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="sos-backdrop" role="presentation" onMouseDown={() => (sending ? undefined : onClose())}>
      <div
        className="sos-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sos-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="sos-head">
          <h2 id="sos-title">{active && !expired ? 'SOS active' : 'SOS'}</h2>
          <button ref={closeRef} type="button" className="sos-close" onClick={onClose} aria-label="Close SOS panel">
            ✕
          </button>
        </div>

        {!storageOk && (
          <p className="sos-warning">
            This browser is blocking local storage, so your contacts may disappear when you close the tab. Add them
            again if this screen looks empty.
          </p>
        )}

        {expired && (
          <p className="sos-warning" role="status">
            This SOS has expired and stopped sharing your location. Start a new one if you still need help.
          </p>
        )}

        {(active && !expired) || result ? (
          <>
            {active && !expired && session && (
              <p className="sos-timer" aria-live="off">
                {formatElapsed(now - Date.parse(session.startedAt))}
              </p>
            )}

            {result &&
              (result.delivered ? (
                <div className="sos-banner ok" role="status">
                  Alert sent to {result.summary.delivered} of {result.summary.contacts} trusted contacts.
                </div>
              ) : (
                <div className="sos-banner bad" role="alert">
                  <strong>No alert reached anyone.</strong>
                  <p>
                    {result.summary.channel === 'none'
                      ? 'SMS alerts are not set up on this SafePath server yet.'
                      : 'The alert service did not confirm delivery.'}
                  </p>
                  {firstFailure?.detail && <p className="sos-detail">Technical detail: {firstFailure.detail}</p>}
                  <a className="sos-call" href="tel:112">
                    Call 112 now
                  </a>
                </div>
              ))}

            {notifications.length > 0 && (
              <ul className="sos-notifications">
                {notifications.map((notification) => (
                  <li key={`${notification.contactPhone}-${notification.status}`}>
                    <span className={`dot dot-${notification.status}`} aria-hidden="true" />
                    {notification.contactName}:{' '}
                    {notification.status === 'sent'
                      ? 'alerted'
                      : notification.status === 'skipped'
                        ? `not contacted — ${notification.channel === 'push' ? 'no push subscription' : 'no SMS channel'}`
                        : 'delivery failed'}
                  </li>
                ))}
              </ul>
            )}

            {acks.length > 0 && (
              <ul className="sos-notifications">
                {acks.map((ack) => (
                  <li key={`${ack.contactName}-${ack.at}`}>
                    <span className="dot dot-sent" aria-hidden="true" />
                    {ack.contactName} has seen this —{' '}
                    {new Date(ack.at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
                  </li>
                ))}
              </ul>
            )}

            {locationNote && <p className="sos-note">{locationNote}</p>}

            {active && !expired && shareUrl && (
              <div className="share-box">
                <p className="sos-help">
                  Share this link with someone you trust. It shows your last location until the SOS ends, then it
                  stops and the coordinates are deleted.
                </p>
                <div className="share-row">
                  <input
                    readOnly
                    value={shareUrl}
                    aria-label="Share link"
                    onFocus={(event) => event.currentTarget.select()}
                  />
                  <button
                    type="button"
                    className="contact-add"
                    onClick={() => {
                      navigator.clipboard
                        ?.writeText(shareUrl)
                        .then(() => setCopied(true))
                        .catch(() => setCopied(false));
                    }}
                  >
                    {copied ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </div>
            )}

            {active && !expired ? (
              <button type="button" className="sos-cancel" onClick={() => void stopSos()} disabled={sending}>
                {sending ? 'Ending…' : 'I am safe — end SOS'}
              </button>
            ) : (
              <button type="button" className="sos-send" onClick={() => void send()} disabled={sending || !canSend}>
                {sending ? 'Sending…' : 'Send SOS again'}
              </button>
            )}

            <a className="sos-call secondary" href="tel:112">
              Call 112 instead
            </a>
          </>
        ) : (
          <>
            <p className="sos-intro">
              One tap alerts your trusted contacts with your location. It does not contact the police.
            </p>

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

            <button
              type="button"
              className="sos-send"
              onClick={() => void send()}
              disabled={!canSend}
              aria-describedby="sos-send-help"
            >
              {sending ? 'Sending…' : 'Send SOS now'}
            </button>
            <p id="sos-send-help" className="sos-help">
              {contacts === null
                ? 'Loading your trusted contacts…'
                : contacts.length === 0
                  ? 'Add at least one trusted contact below. Nothing is sent without one.'
                  : `Alerts ${contacts.length} trusted ${contacts.length === 1 ? 'contact' : 'contacts'}.`}
            </p>

            {locationNote && <p className="sos-note">{locationNote}</p>}

            {/* Someone in danger should not have to add a contact first to reach help. */}
            <a className="sos-call secondary" href="tel:112">
              Call 112 now
            </a>

            <h3 className="sos-subhead">Trusted contacts</h3>
            {contacts && contacts.length > 0 && (
              <ul className="contact-list">
                {contacts.map((contact) => (
                  <li key={contact.id} className="contact-row">
                    <span>
                      <strong>{contact.name}</strong>
                      <span className="contact-phone">{contact.phone}</span>
                    </span>
                    <button
                      type="button"
                      className="contact-remove"
                      onClick={() => void deleteContact(contact.id)}
                      aria-label={`Remove ${contact.name}`}
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}

            {contacts !== null && contacts.length < 10 && (
              <form className="contact-form" onSubmit={(event) => void submitContact(event)}>
                <label htmlFor="contact-name">Name</label>
                <input
                  id="contact-name"
                  value={form.name}
                  onChange={(event) => setForm({ ...form, name: event.target.value })}
                  placeholder="Asha"
                  autoComplete="name"
                  required
                />
                <label htmlFor="contact-phone">Phone</label>
                <input
                  id="contact-phone"
                  value={form.phone}
                  onChange={(event) => setForm({ ...form, phone: event.target.value })}
                  placeholder="+91 98765 43210"
                  inputMode="tel"
                  autoComplete="tel"
                  required
                />
                <button type="submit" className="contact-add" disabled={adding || form.name.trim().length === 0 || form.phone.trim().length < 8}>
                  {adding ? 'Adding…' : 'Add contact'}
                </button>
              </form>
            )}
          </>
        )}

        <p className="sos-legal">
          SafePath is a pilot, not an emergency service. If someone is in danger, call 112.
        </p>
      </div>
    </div>
  );
}
