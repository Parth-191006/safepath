import { randomUUID } from 'node:crypto';
import type { Database } from './database';

export interface TrustedContact {
  id: string;
  name: string;
  phone: string;
  relationship: string | null;
  createdAt: string;
}

export interface NewTrustedContact {
  name: string;
  phone: string;
  relationship?: string | null;
}

interface ContactRow {
  id: string;
  name: string;
  phone: string;
  relationship: string | null;
  created_at: string;
}

export class SqliteContactRepository {
  constructor(private readonly db: Database) {}

  list(userId: string): TrustedContact[] {
    const rows = this.db
      .prepare('SELECT id, name, phone, relationship, created_at FROM trusted_contacts WHERE user_id = ? ORDER BY created_at')
      .all(userId) as unknown as ContactRow[];
    return rows.map(toContact);
  }

  count(userId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS total FROM trusted_contacts WHERE user_id = ?')
      .get(userId) as { total: number } | undefined;
    return row?.total ?? 0;
  }

  create(userId: string, input: NewTrustedContact, now: Date): TrustedContact {
    const contact: TrustedContact = {
      id: `ctc_${randomUUID()}`,
      name: input.name,
      phone: input.phone,
      relationship: input.relationship ?? null,
      createdAt: now.toISOString(),
    };
    this.db
      .prepare('INSERT INTO trusted_contacts (id, user_id, name, phone, relationship, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(contact.id, userId, contact.name, contact.phone, contact.relationship, contact.createdAt);
    return contact;
  }

  /** Scoped by user so one device can never delete another's contact. */
  remove(userId: string, contactId: string): boolean {
    const result = this.db
      .prepare('DELETE FROM trusted_contacts WHERE id = ? AND user_id = ?')
      .run(contactId, userId);
    return Number(result.changes) > 0;
  }
}

function toContact(row: ContactRow): TrustedContact {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    relationship: row.relationship,
    createdAt: row.created_at,
  };
}
