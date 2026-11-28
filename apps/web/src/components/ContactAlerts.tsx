import { useEffect, useState } from 'react';
import {
  acknowledgeAlert,
  listContactAlerts,
  listIncomingLinks,
  pushConfig,
  pushEnabledHere,
  respondToLink,
  sendTestPush,
  setDisplayName,
  subscribeToPush,
  type ContactAlert,
  type IncomingLink,
} from '../contactsClient';

function timeOf(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
}

/**
 * The invitee side of trusted contacts: invitations, SOS alerts from people who
 * added you, and the switch that lets this device receive those alerts.
 *
 * Accepting is the only thing that grants access — being a name in someone's
 * contact list is not consent to be watched.
 */
export function ContactAlerts() {
  const [links, setLinks] = useState<IncomingLink[] | null>(null);
  const [alerts, setAlerts] = useState<ContactAlert[]>([]);
  const [pushState, setPushState] = useState<{ enabled: boolean; subscribed: boolean } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [name, setName] = useState('');

  useEffect(() => {
    let cancelled = false;
    Promise.all([listIncomingLinks(), listContactAlerts(), pushConfig().catch(() => ({ enabled: false, publicKey: null }))])
      .then(async ([incoming, active, config]) => {
        if (cancelled) return;
        setLinks(incoming);
        setAlerts(active);
        setPushState({ enabled: config.enabled, subscribed: config.enabled ? await pushEnabledHere() : false });
      })
      .catch(() => {
        if (!cancelled) setLinks([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // A push arriving while this tab is open refreshes the list without a reload.
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type !== 'safepath:push') return;
      void listContactAlerts().then(setAlerts).catch(() => undefined);
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, []);

  const respond = async (id: string, accept: boolean) => {
    setBusy(id);
    setError(null);
    try {
      setLinks(await respondToLink(id, accept));
      setNotice(accept ? 'Linked. They can now reach you here, and only while an SOS is active.' : 'Declined.');
    } catch {
      setError('Could not update that invitation. Try again.');
    } finally {
      setBusy(null);
    }
  };

  const acknowledge = async (alert: ContactAlert) => {
    setBusy(alert.sosId);
    setError(null);
    try {
      await acknowledgeAlert(alert.sosId);
      setAlerts((current) =>
        current.map((item) => (item.sosId === alert.sosId ? { ...item, acknowledged: true } : item)),
      );
      setNotice(`${alert.senderLabel} will see that you have seen the alert.`);
    } catch {
      setError('Could not confirm. Try again.');
    } finally {
      setBusy(null);
    }
  };

  const enablePush = async () => {
    setBusy('push');
    setError(null);
    try {
      const outcome = await subscribeToPush();
      if (outcome === 'subscribed') {
        setPushState({ enabled: true, subscribed: true });
        setNotice('Alerts are on for this device. You will get a notification if someone you are linked to sends an SOS.');
      } else if (outcome === 'denied') {
        setError('This browser blocked notifications. Turn them on in the site settings to receive SOS alerts.');
      } else if (outcome === 'unconfigured') {
        setError('Push alerts are not set up on this SafePath server.');
      } else if (outcome === 'unsupported') {
        setError('This browser cannot receive push alerts. You will still see alerts here when you open SafePath.');
      } else {
        setError('Could not turn on alerts. Try again.');
      }
    } finally {
      setBusy(null);
    }
  };

  const sendTest = async () => {
    setBusy('test');
    setError(null);
    try {
      const result = await sendTestPush();
      setNotice(
        result.sent > 0
          ? `Test alert sent to ${result.sent} ${result.sent === 1 ? 'device' : 'devices'}. If no notification appears, check that notifications are allowed for this browser and that the phone is not in Do Not Disturb.`
          : 'The push service did not accept the test alert. Try again, or turn alerts off and on in this browser.',
      );
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not send a test alert.');
    } finally {
      setBusy(null);
    }
  };

  const saveName = async () => {
    setBusy('name');
    setError(null);
    try {
      const label = await setDisplayName(name.trim() || null);
      setNotice(`People you invite will see “${label}”.`);
    } catch {
      setError('Could not save that name.');
    } finally {
      setBusy(null);
    }
  };

  const pending = (links ?? []).filter((link) => link.status === 'pending');
  const accepted = (links ?? []).filter((link) => link.status === 'accepted');

  return (
    <section className="alerts-section" aria-labelledby="alerts-title">
      <h3 id="alerts-title" className="sos-subhead">
        Alerts from your contacts
      </h3>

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

      {alerts.length > 0 && (
        <ul className="contact-list">
          {alerts.map((alert) => (
            <li key={alert.sosId} className="alert-row">
              <strong>{alert.senderLabel} sent an SOS</strong>
              <span className="contact-phone">
                Started {timeOf(alert.startedAt)} ·{' '}
                {alert.location ? 'location shared' : 'no location shared'}
              </span>
              <div className="alert-actions">
                <a className="alert-link" href={alert.sharePath}>
                  Open location
                </a>
                <button
                  type="button"
                  className="contact-add"
                  onClick={() => void acknowledge(alert)}
                  disabled={busy === alert.sosId || alert.acknowledged}
                >
                  {alert.acknowledged ? 'You have seen this' : "I've seen it"}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {pending.length > 0 && (
        <ul className="contact-list">
          {pending.map((link) => (
            <li key={link.id} className="alert-row">
              <strong>{link.senderLabel}</strong>
              <span className="contact-phone">added you as a trusted contact</span>
              <div className="alert-actions">
                <button
                  type="button"
                  className="contact-add"
                  onClick={() => void respond(link.id, true)}
                  disabled={busy === link.id}
                >
                  Accept
                </button>
                <button
                  type="button"
                  className="contact-remove"
                  onClick={() => void respond(link.id, false)}
                  disabled={busy === link.id}
                >
                  Decline
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {accepted.length > 0 && alerts.length === 0 && (
        <p className="sos-help">
          Linked with {accepted.map((link) => link.senderLabel).join(', ')} — nothing is shared until they send an
          SOS.
        </p>
      )}

      {links === null ? (
        <p className="sos-help">Checking for alerts…</p>
      ) : pending.length === 0 && accepted.length === 0 && alerts.length === 0 ? (
        <p className="sos-help">
          No invitations yet. If someone adds this number as a trusted contact, it appears here for you to accept.
        </p>
      ) : null}

      {pushState?.enabled &&
        (pushState.subscribed ? (
          <>
            <p className="sos-help">Alerts are on for this device.</p>
            <button type="button" className="contact-add" onClick={() => void sendTest()} disabled={busy === 'test'}>
              {busy === 'test' ? 'Sending…' : 'Send a test alert to this phone'}
            </button>
          </>
        ) : (
          <button type="button" className="contact-add" onClick={() => void enablePush()} disabled={busy === 'push'}>
            {busy === 'push' ? 'Turning on…' : 'Enable alerts on this device'}
          </button>
        ))}
      {pushState && !pushState.enabled && (
        <p className="sos-help">Push alerts are not set up on this server, so SOS messages arrive by SMS and share link.</p>
      )}

      <form
        className="contact-form"
        onSubmit={(event) => {
          event.preventDefault();
          void saveName();
        }}
      >
        <label htmlFor="display-name">Name your contacts see</label>
        <input
          id="display-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Asha R."
          autoComplete="given-name"
          maxLength={60}
        />
        <button type="submit" className="contact-add" disabled={busy === 'name'}>
          {busy === 'name' ? 'Saving…' : 'Save name'}
        </button>
      </form>
    </section>
  );
}
