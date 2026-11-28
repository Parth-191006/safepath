import { createHash, randomUUID } from 'node:crypto';
import type { Database } from './database';

export type LinkStatus = 'pending' | 'accepted' | 'declined' | 'revoked';

export interface ContactLink {
  id: string;
  contactId: string;
  senderUserId: string;
  inviteeUserId: string | null;
  status: LinkStatus;
  createdAt: string;
  respondedAt: string | null;
}

export interface IncomingLink {
  id: string;
  status: LinkStatus;
  senderLabel: string;
  createdAt: string;
}

interface LinkRow {
  id: string;
  contact_id: string;
  sender_user_id: string;
  invitee_user_id: string | null;
  phone_key: string;
  status: string;
  created_at: string;
  responded_at: string | null;
}

/**
 * Canonical form of a phone number for matching accounts to contacts: digits only,
 * so `+91 98765 43210`, `0091-98765-43210` and `919876543210` agree. Stored as a
 * hash — the link table never needs the number itself.
 */
export function phoneKey(phone: string): string {
  return createHash('sha256').update(phone.replace(/\D/g, '')).digest('hex');
}

/** Candidate stored forms for an account that owns this number. */
function phoneForms(phone: string): string[] {
  const digits = phone.replace(/\D/g, '');
  return [...new Set([phone, digits, `+${digits}`])];
}

/** `+919876543210` → `+91 •••••• 3210`; `asha@example.com` → `a•••@example.com`. */
export function maskIdentifier(identifier: string | null): string {
  if (!identifier) return 'A SafePath user';
  if (identifier.includes('@')) {
    const [local, domain] = identifier.split('@');
    return `${local.slice(0, 1)}•••@${domain}`;
  }
  const digits = identifier.replace(/\D/g, '');
  const tail = digits.slice(-4);
  const prefix = digits.length > 10 ? `+${digits.slice(0, digits.length - 10)}` : '';
  return `${prefix} •••••• ${tail}`.trim();
}

export class SqliteContactLinkRepository {
  constructor(private readonly db: Database) {}

  /**
   * Creates the invitation for a freshly added contact. `blocked` means the invitee
   * declined an earlier invite from this sender, so nothing new is sent.
   */
  createForContact(input: { contactId: string; senderUserId: string; phone: string; now: Date }): ContactLink {
    const key = phoneKey(input.phone);
    const blocked = this.db
      .prepare('SELECT 1 AS hit FROM contact_link_blocks WHERE sender_user_id = ? AND phone_key = ?')
      .get(input.senderUserId, key) as { hit: number } | undefined;

    const invitee = this.findAccountForPhone(input.phone);
    const status: LinkStatus = blocked ? 'declined' : 'pending';
    const link: ContactLink = {
      id: `lnk_${randomUUID()}`,
      contactId: input.contactId,
      senderUserId: input.senderUserId,
      inviteeUserId: invitee,
      status,
      createdAt: input.now.toISOString(),
      respondedAt: blocked ? input.now.toISOString() : null,
    };
    this.db
      .prepare(
        `INSERT INTO contact_links (id, contact_id, sender_user_id, invitee_user_id, phone_key, status, created_at, responded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        link.id,
        link.contactId,
        link.senderUserId,
        link.inviteeUserId,
        key,
        link.status,
        link.createdAt,
        link.respondedAt,
      );
    return link;
  }

  /** An account created after the invite is attached the next time it signs in. */
  claimForUser(userId: string, phoneIdentifier: string, now: Date): number {
    const result = this.db
      .prepare(
        `UPDATE contact_links SET invitee_user_id = ?
         WHERE phone_key = ? AND status = 'pending' AND invitee_user_id IS NULL`,
      )
      .run(userId, phoneKey(phoneIdentifier));
    void now;
    return Number(result.changes);
  }

  listIncoming(userId: string): IncomingLink[] {
    const rows = this.db
      .prepare(
        `SELECT cl.id, cl.status, cl.created_at, u.display_name, u.email, u.phone
         FROM contact_links cl
         JOIN users u ON u.id = cl.sender_user_id
         WHERE cl.invitee_user_id = ? AND cl.status IN ('pending', 'accepted')
         ORDER BY cl.created_at DESC`,
      )
      .all(userId) as unknown as Array<{
      id: string;
      status: string;
      created_at: string;
      display_name: string | null;
      email: string | null;
      phone: string | null;
    }>;

    return rows.map((row) => ({
      id: row.id,
      status: row.status as LinkStatus,
      senderLabel: row.display_name?.trim() || maskIdentifier(row.email ?? row.phone),
      createdAt: row.created_at,
    }));
  }

  findForInvitee(userId: string, linkId: string): LinkRow | null {
    const row = this.db
      .prepare('SELECT * FROM contact_links WHERE id = ? AND invitee_user_id = ?')
      .get(linkId, userId) as LinkRow | undefined;
    return row ?? null;
  }

  /** Accept or decline. The invitee must be the account the invitation resolved to. */
  respond(userId: string, linkId: string, status: 'accepted' | 'declined', now: Date): boolean {
    const link = this.findForInvitee(userId, linkId);
    if (!link || link.status !== 'pending') return false;

    this.db
      .prepare("UPDATE contact_links SET status = ?, responded_at = ? WHERE id = ? AND status = 'pending'")
      .run(status, now.toISOString(), linkId);

    if (status === 'declined') {
      this.db
        .prepare(
          `INSERT INTO contact_link_blocks (sender_user_id, phone_key, created_at) VALUES (?, ?, ?)
           ON CONFLICT (sender_user_id, phone_key) DO NOTHING`,
        )
        .run(link.sender_user_id, link.phone_key, now.toISOString());
    }
    return true;
  }

  /** Links whose invitee accepted: these receive push alerts and can read the SOS. */
  acceptedForSender(senderUserId: string): Array<{ inviteeUserId: string; contactId: string }> {
    return this.db
      .prepare(
        `SELECT invitee_user_id AS inviteeUserId, contact_id AS contactId FROM contact_links
         WHERE sender_user_id = ? AND status = 'accepted' AND invitee_user_id IS NOT NULL`,
      )
      .all(senderUserId) as unknown as Array<{ inviteeUserId: string; contactId: string }>;
  }

  /** Senders this user accepted, used to list their active SOS. */
  acceptedInvitees(userId: string): Array<{ senderUserId: string; senderLabel: string; contactName: string }> {
    const rows = this.db
      .prepare(
        `SELECT cl.sender_user_id, cl.contact_id, u.display_name, u.email, u.phone, tc.name
         FROM contact_links cl
         JOIN users u ON u.id = cl.sender_user_id
         JOIN trusted_contacts tc ON tc.id = cl.contact_id
         WHERE cl.invitee_user_id = ? AND cl.status = 'accepted'
         ORDER BY tc.name`,
      )
      .all(userId) as unknown as Array<{
      sender_user_id: string;
      contact_id: string;
      display_name: string | null;
      email: string | null;
      phone: string | null;
      name: string;
    }>;
    return rows.map((row) => ({
      senderUserId: row.sender_user_id,
      senderLabel: row.display_name?.trim() || maskIdentifier(row.email ?? row.phone),
      contactName: row.name,
    }));
  }

  /** True when this user is an accepted contact of the given sender. */
  isAcceptedContactOf(userId: string, senderUserId: string): boolean {
    const row = this.db
      .prepare(
        "SELECT 1 AS hit FROM contact_links WHERE invitee_user_id = ? AND sender_user_id = ? AND status = 'accepted'",
      )
      .get(userId, senderUserId) as { hit: number } | undefined;
    return Boolean(row);
  }

  /** A removed contact loses access immediately. */
  revokeForContact(contactId: string, now: Date): void {
    this.db
      .prepare("UPDATE contact_links SET status = 'revoked', responded_at = ? WHERE contact_id = ? AND status IN ('pending', 'accepted')")
      .run(now.toISOString(), contactId);
  }

  private findAccountForPhone(phone: string): string | null {
    const forms = phoneForms(phone);
    const row = this.db
      .prepare(`SELECT id FROM users WHERE phone IN (${forms.map(() => '?').join(', ')}) LIMIT 1`)
      .get(...forms) as { id: string } | undefined;
    return row?.id ?? null;
  }
}
