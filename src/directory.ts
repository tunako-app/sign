import { Injectable } from '@nestjs/common';
import { Db } from '@tunako/nest';

/**
 * The people Sign knows: ID's `user.created` events fill the table, so the name and the address of a signer picked in
 * the directory come from there (a user's address is their mailbox). Sign never reads ID's database.
 */
@Injectable()
export class Directory {
  constructor(private readonly db: Db) {}

  async byId(userId: string): Promise<{ userId: string; name: string; email: string | null } | null> {
    const { rows } = await this.db.query<{ user_id: string; name: string; email: string | null }>(
      'SELECT user_id, name, email FROM people WHERE user_id = $1',
      [userId],
    );
    return rows[0] ? { userId: rows[0].user_id, name: rows[0].name, email: rows[0].email } : null;
  }

  async remember(userId: string, name: string, email: string | null): Promise<void> {
    await this.db.query(
      `INSERT INTO people (user_id, name, email) VALUES ($1, $2, $3)
       ON CONFLICT (user_id) DO UPDATE SET name = $2, email = coalesce($3, people.email)`,
      [userId, name, email],
    );
  }
}
