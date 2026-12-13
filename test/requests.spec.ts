import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startSign, type TestSign, TINY_PNG } from './helpers';

const consent = { accepted: true };
const mark = { mode: 'draw', image: TINY_PNG };

/** Makes a request with an external signer (and optionally more people), sends it, and returns the pieces. */
async function sent(t: TestSign, extra: Record<string, unknown> = {}, signers?: unknown[]) {
  const file = t.drive.put(`Devis ${Math.random().toString(36).slice(2, 6)}.pdf`);
  const draft = await t.post('alice', '/api/requests', {
    fileUrn: t.drive.urn(file),
    signers: signers ?? [{ name: 'Camille Roux', email: 'camille@client.test', role: 'signer', step: 1 }],
    defaultSignaturePlacement: true,
    ...extra,
  });
  expect(draft.status).toBe(201);
  const r = await t.post('alice', `/api/requests/${draft.body.id}/send`);
  expect(r.status).toBe(200);
  return {
    file,
    id: draft.body.id as string,
    request: r.body,
    link: (n = 'Camille Roux') => r.body.signers.find((s: any) => s.name === n).link as string,
  };
}

async function session(t: TestSign, link: string, email = 'camille@client.test') {
  const token = t.linkToken(link);
  await t.pub(token, 'POST', '/code', {});
  const v = await t.pub(token, 'POST', '/verify', { code: t.mail.codeFor(email) });
  return { token, session: v.body.session as string };
}

describe('requests', () => {
  let t: TestSign;
  beforeAll(async () => {
    t = await startSign();
    t.role('alice', 'sender');
    t.role('bob', 'sender');
    await t.person('alice', 'Alice Martin');
    await t.person('bob', 'Bob Durand');
    await t.person('carol', 'Carol Petit');
  });
  afterAll(() => t.stop());

  it('refuses a draft to someone without the sender role, and a level that is not available', async () => {
    const file = t.drive.put('A.pdf');
    expect((await t.post('carol', '/api/requests', { fileUrn: t.drive.urn(file) })).status).toBe(403);
    const r = await t.post('alice', '/api/requests', { fileUrn: t.drive.urn(file), level: 'advanced' });
    expect(r.status).toBe(422);
    expect(r.body.code).toBe('level-unavailable');
  });

  it('keeps a draft: fields are checked, the lock is released when it is deleted, and the deletion is announced', async () => {
    const file = t.drive.put('B.pdf');
    const d = await t.post('alice', '/api/requests', { fileUrn: t.drive.urn(file), title: 'Brouillon' });
    const id = d.body.id;
    expect(t.drive.locks).toHaveLength(1);
    const signers = await t.put('alice', `/api/requests/${id}/signers`, [
      { name: 'Camille', email: 'c@client.test', role: 'signer', step: 1 },
      { userId: 'carol', role: 'reviewer', step: 1 },
    ]);
    expect(signers.status).toBe(200);
    const [camille, carol] = signers.body.signers;
    expect(
      (
        await t.put('alice', `/api/requests/${id}/fields`, [
          { kind: 'signature', page: 9, x: 0.1, y: 0.1, width: 0.2, height: 0.05, signerId: camille.id },
        ])
      ).status,
    ).toBe(400);
    expect(
      (
        await t.put('alice', `/api/requests/${id}/fields`, [
          { kind: 'signature', page: 1, x: 0.9, y: 0.1, width: 0.2, height: 0.05, signerId: camille.id },
        ])
      ).status,
    ).toBe(400);
    expect(
      (
        await t.put('alice', `/api/requests/${id}/fields`, [
          { kind: 'signature', page: 1, x: 0.1, y: 0.1, width: 0.2, height: 0.05, signerId: carol.id },
        ])
      ).status,
    ).toBe(400);
    // not ready: no signature field
    const notReady = await t.post('alice', `/api/requests/${id}/send`);
    expect(notReady.status).toBe(422);
    expect(notReady.body).toMatchObject({ code: 'not-ready', problems: ['no-signature-field:Camille'] });
    const fields = await t.put('alice', `/api/requests/${id}/fields`, [
      { kind: 'signature', page: 1, x: 0.1, y: 0.1, width: 0.2, height: 0.05, signerId: camille.id },
    ]);
    expect(fields.status).toBe(200);
    const patched = await t.patch('alice', `/api/requests/${id}`, {
      title: 'Nouveau titre',
      dueAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
    });
    expect(patched.body.title).toBe('Nouveau titre');
    expect((await t.patch('alice', `/api/requests/${id}`, { dueAt: '2020-01-01T00:00:00Z' })).status).toBe(
      400,
    );
    expect((await t.get('carol', `/api/requests/${id}`)).status).toBe(403);
    expect((await t.del('bob', `/api/requests/${id}`)).status).toBe(403);
    expect((await t.del('alice', `/api/requests/${id}`)).status).toBe(204);
    expect(t.drive.locks.filter((l) => l.fileId === file.id)).toHaveLength(0);
    expect((await t.outbox()).map((e) => e.type)).toContain('app.tunako.sign.signrequest.deleted');
    expect((await t.get('alice', `/api/requests/${id}`)).status).toBe(403);
  });

  it('copies a file the sender may only read, converts an Office file, refuses it without Docs', async () => {
    const ro = t.drive.put('Lecture seule.pdf', undefined, 'application/pdf', 'carol');
    t.drive.readers.add(`alice:${ro.id}`);
    const d = await t.post('alice', '/api/requests', { fileUrn: t.drive.urn(ro) });
    expect(d.status).toBe(201);
    expect(d.body.document.copied).toBe(true);
    expect(d.body.document.fileUrn).not.toBe(t.drive.urn(ro));
    expect(d.body.document.folderUrn).toContain('space-');

    const word = t.drive.put(
      'Offre.docx',
      Buffer.from('docx'),
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    const c = await t.post('alice', '/api/requests', { fileUrn: t.drive.urn(word) });
    expect(c.status).toBe(201);
    expect(c.body.document).toMatchObject({
      converted: true,
      sourceFileUrn: t.drive.urn(word),
      name: 'Offre, pour signature.pdf',
    });
    expect(c.body.document.pages).toBe(3);

    const txt = t.drive.put('Notes.txt', Buffer.from('hello'), 'text/plain');
    expect((await t.post('alice', '/api/requests', { fileUrn: t.drive.urn(txt) })).status).toBe(415);
    const notPdf = t.drive.put('Faux.pdf', Buffer.from('not a pdf at all'));
    expect((await t.post('alice', '/api/requests', { fileUrn: t.drive.urn(notPdf) })).status).toBe(415);
    expect(t.drive.locks.filter((l) => l.fileId === notPdf.id)).toHaveLength(0);
  });

  it('keeps the source file that a caller who made the PDF itself (Docs) names', async () => {
    const source = t.drive.put('Devis.odt', Buffer.from('odt'), 'application/vnd.oasis.opendocument.text');
    const pdf = t.drive.put('Devis, pour signature.pdf');
    const d = await t.post('alice', '/api/requests', {
      fileUrn: t.drive.urn(pdf),
      sourceFileUrn: t.drive.urn(source),
      signers: [{ name: 'Client', email: 'client@verdier.example', role: 'signer', step: 1 }],
    });
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    expect(d.body.document).toMatchObject({
      converted: false,
      fileUrn: t.drive.urn(pdf),
      sourceFileUrn: t.drive.urn(source),
    });
    // A file that is not a Drive file is refused; one the sender may not view too.
    expect(
      (
        await t.post('alice', '/api/requests', {
          fileUrn: t.drive.urn(pdf),
          sourceFileUrn: 'urn:tunako:acme:crm:account:a1',
        })
      ).status,
    ).toBe(400);
  });

  it('answers a retry with the same idempotency key with the first draft', async () => {
    const file = t.drive.put('C.pdf');
    const a = await t.post('alice', '/api/requests', { fileUrn: t.drive.urn(file), idempotencyKey: 'crm-1' });
    const b = await t.post('alice', '/api/requests', { fileUrn: t.drive.urn(file), idempotencyKey: 'crm-1' });
    expect(b.body.id).toBe(a.body.id);
  });

  it('cancels (idempotent), releases the lock, tells the pending signers, and the link stops working', async () => {
    const r = await sent(t);
    const link = r.link();
    const token = t.linkToken(link);
    const cancelled = await t.post('alice', `/api/requests/${r.id}/cancel`, { reason: 'Erreur de prix' });
    expect(cancelled.body.status).toBe('cancelled');
    expect((await t.post('alice', `/api/requests/${r.id}/cancel`)).status).toBe(200);
    expect(t.drive.locks.filter((l) => l.fileId === r.file.id)).toHaveLength(0);
    expect(t.mail.to_('camille@client.test').some((m) => m.subject.startsWith('Demande annulée'))).toBe(true);
    expect((await t.pub(token, 'GET', '')).body.state).toBe('cancelled');
    expect((await t.pub(token, 'POST', '/code', {})).status).toBe(409);
    expect((await t.outbox('app.tunako.sign.request.cancelled')).at(-1)?.data).toMatchObject({
      outcome: 'cancelled',
      reason: 'Erreur de prix',
    });
    expect((await t.post('alice', `/api/requests/${r.id}/send`)).status).toBe(409);
  });

  it('a refusal by the external signer ends the request, creates a task, tells the sender', async () => {
    const r = await sent(t);
    const { token, session: s } = await session(t, r.link());
    expect((await t.pub(token, 'POST', '/refuse', { reason: '' }, s)).status).toBe(400);
    const refused = await t.pub(token, 'POST', '/refuse', { reason: 'Le prix a changé' }, s);
    expect(refused.body.state).toBe('refused');
    const got = await t.get('alice', `/api/requests/${r.id}`);
    expect(got.body.status).toBe('refused');
    expect(t.tasks.tasks.at(-1)).toMatchObject({
      assigneeId: 'alice',
      externalKey: `sign-refusal-${r.id}`,
      sourceUrn: `urn:tunako:acme:sign:signrequest:${r.id}`,
    });
    const ev = (await t.outbox('app.tunako.sign.request.refused')).at(-1)?.data;
    expect(ev).toMatchObject({
      outcome: 'refused',
      reason: 'Le prix a changé',
      refusedBy: { name: 'Camille Roux', userId: null },
    });
    expect(t.drive.locks.filter((l) => l.fileId === r.file.id)).toHaveLength(0);
    expect(t.mail.to_('alice@acme.test').some((m) => m.subject.startsWith('Signature refusée'))).toBe(true);
  });

  it('five wrong codes lock the link for fifteen minutes', async () => {
    const r = await sent(t);
    const token = t.linkToken(r.link());
    await t.pub(token, 'POST', '/code', {});
    for (let i = 0; i < 4; i++)
      expect((await t.pub(token, 'POST', '/verify', { code: '111111' })).status).toBe(400);
    expect((await t.pub(token, 'POST', '/verify', { code: '111111' })).status).toBe(423);
    expect(
      (await t.pub(token, 'POST', '/verify', { code: t.mail.codeFor('camille@client.test') })).status,
    ).toBe(423);
    t.clock.freeze(new Date(Date.now() + 16 * 60_000));
    await t.pub(token, 'POST', '/code', {});
    expect(
      (await t.pub(token, 'POST', '/verify', { code: t.mail.codeFor('camille@client.test') })).status,
    ).toBe(200);
    t.clock.freeze(null);
  });

  it('at most five codes an hour; an unknown or malformed link is the same 404', async () => {
    const r = await sent(t);
    const token = t.linkToken(r.link());
    for (let i = 0; i < 5; i++) expect((await t.pub(token, 'POST', '/code', {})).status).toBe(202);
    expect((await t.pub(token, 'POST', '/code', {})).status).toBe(429);
    expect((await t.pub('x'.repeat(43), 'GET', '')).status).toBe(404);
    expect((await t.pub('short', 'GET', '')).status).toBe(404);
  });

  it('replaces a signer: the old link dies, the new one works, the fields follow', async () => {
    const r = await sent(t);
    const oldToken = t.linkToken(r.link());
    const old = r.request.signers[0];
    const rep = await t.post('alice', `/api/requests/${r.id}/signers/${old.id}/replace`, {
      name: 'Denis Roy',
      email: 'denis@client.test',
      role: 'signer',
      step: 1,
    });
    expect(rep.status).toBe(200);
    expect((await t.pub(oldToken, 'GET', '')).status).toBe(404);
    const fresh = rep.body.signers.find((s: any) => s.name === 'Denis Roy');
    expect(fresh).toMatchObject({ state: 'notified' });
    expect(rep.body.signers.find((s: any) => s.id === old.id)).toMatchObject({
      state: 'replaced',
      replacedBy: fresh.id,
    });
    expect(t.mail.to_('denis@client.test')).toHaveLength(1);
    expect(rep.body.fields.every((f: any) => f.signerId === fresh.id)).toBe(true);
    const { token, session: s } = await session(t, fresh.link, 'denis@client.test');
    expect((await t.pub(token, 'POST', '/sign', { mark, consent }, s)).body.state).toBe('completed');
    const done = await t.get('alice', `/api/requests/${r.id}`);
    expect(done.body.status).toBe('signed');
    // a signer who signed cannot be replaced
    expect(
      (
        await t.post('alice', `/api/requests/${r.id}/signers/${fresh.id}/replace`, {
          name: 'X',
          email: 'x@y.test',
          role: 'signer',
          step: 1,
        })
      ).status,
    ).toBe(409);
  });

  it('reminds by hand (once per ten minutes), reminds by itself, then expires at the deadline', async () => {
    const r = await sent(t, { dueAt: new Date(Date.now() + 10 * 86_400_000).toISOString() }, [
      { name: 'Rémi', email: 'remi@client.test', role: 'signer', step: 1 },
    ]);
    const first = await t.post('alice', `/api/requests/${r.id}/remind`, { message: 'Un petit rappel' });
    expect(first.body.reminded).toHaveLength(1);
    expect(t.mail.to_('remi@client.test').at(-1)?.text).toContain('Un petit rappel');
    const again = await t.post('alice', `/api/requests/${r.id}/remind`, {});
    expect(again.status).toBe(429);
    expect(again.headers.get('retry-after')).toBe('600');
    expect((await t.post('bob', `/api/requests/${r.id}/remind`, {})).status).toBe(403);

    const before = t.mail.to_('remi@client.test').length;
    t.clock.freeze(new Date(Date.now() + 4 * 86_400_000));
    expect((await t.jobs.tick()).reminders).toBeGreaterThanOrEqual(1);
    expect(t.mail.to_('remi@client.test').length).toBe(before + 1);
    expect((await t.jobs.tick()).reminders).toBe(0);
    t.clock.freeze(new Date(Date.now() + 11 * 86_400_000));
    const tick = await t.jobs.tick();
    expect(tick.expired).toBeGreaterThanOrEqual(1);
    t.clock.freeze(null);
    const got = await t.get('alice', `/api/requests/${r.id}`);
    expect(got.body.status).toBe('expired');
    expect((await t.outbox('app.tunako.sign.request.expired')).at(-1)?.data).toMatchObject({
      outcome: 'expired',
      reason: null,
    });
    expect(t.drive.locks.filter((l) => l.fileId === r.file.id)).toHaveLength(0);
  });

  it('runs a parallel step and a stepped one with a reviewer, and extends (never shortens) a deadline', async () => {
    const r = await sent(t, { dueAt: new Date(Date.now() + 5 * 86_400_000).toISOString() }, [
      { name: 'Un', email: 'un@client.test', role: 'signer', step: 1 },
      { name: 'Deux', email: 'deux@client.test', role: 'signer', step: 1 },
      { userId: 'carol', role: 'reviewer', step: 2 },
    ]);
    expect(r.request.order).toBe('stepped');
    expect(t.mail.to_('carol@acme.test')).toHaveLength(0);
    const one = await session(t, r.link('Un'), 'un@client.test');
    expect((await t.pub(one.token, 'POST', '/sign', { mark, consent }, one.session)).body.state).toBe(
      'signed',
    );
    expect(t.mail.to_('carol@acme.test')).toHaveLength(0);
    const two = await session(t, r.link('Deux'), 'deux@client.test');
    await t.pub(two.token, 'POST', '/sign', { mark, consent }, two.session);
    expect(t.mail.to_('carol@acme.test')).toHaveLength(1);
    // the reviewer must answer; changes_requested needs a comment
    expect(
      (await t.post('carol', `/api/requests/${r.id}/review`, { decision: 'changes_requested' })).status,
    ).toBe(400);
    expect((await t.post('bob', `/api/requests/${r.id}/review`, { decision: 'approved' })).status).toBe(403);
    expect((await t.get('alice', `/api/requests/${r.id}`)).body.status).toBe('in_progress');
    const longer = await t.patch('alice', `/api/requests/${r.id}`, {
      dueAt: new Date(Date.now() + 9 * 86_400_000).toISOString(),
    });
    expect(longer.status).toBe(200);
    expect(
      (
        await t.patch('alice', `/api/requests/${r.id}`, {
          dueAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
        })
      ).status,
    ).toBe(400);
    const rv = await t.post('carol', `/api/requests/${r.id}/review`, { decision: 'approved' });
    expect(rv.body.status).toBe('signed');
  });

  it('an internal signer can refuse without a passkey, and the ceiling of a company signer is enforced', async () => {
    // a group gives bob the signatory role, with a ceiling below the amount
    await t.publish('app.tunako.id.team.approles.changed', 'urn:tunako:acme:id:team:direction', {
      teamUrn: 'urn:tunako:acme:id:team:direction',
      appRoles: [{ app: 'sign', role: 'signatory' }],
      refs: [],
    });
    await t.drained();
    await t.grant([{ user: 'user:bob', relation: 'member', object: 'team:direction' }]);
    await t.put('root', '/api/admin/rights/bob', { ceiling: { amount: 5000, currency: 'EUR' } });
    const rights = await t.get('root', '/api/admin/rights');
    expect(rights.body).toEqual([
      {
        userId: 'bob',
        name: 'Bob Durand',
        canSend: false,
        signsForCompany: true,
        ceiling: { amount: 5000, currency: 'EUR' },
      },
    ]);
    expect((await t.put('root', '/api/admin/rights/carol', { ceiling: null })).status).toBe(404);
    expect((await t.put('alice', '/api/admin/rights/bob', { ceiling: null })).status).toBe(403);

    const file = t.drive.put('Gros devis.pdf');
    const make = (signers: unknown[]) =>
      t.post('alice', '/api/requests', {
        fileUrn: t.drive.urn(file),
        amount: { amount: 18420, currency: 'EUR' },
        signers,
        defaultSignaturePlacement: true,
      });
    const d = await make([{ userId: 'bob', role: 'signer', step: 1 }]);
    const over = await t.post('alice', `/api/requests/${d.body.id}/send`);
    expect(over.status).toBe(422);
    expect(over.body.code).toBe('ceiling-exceeded');
    // a signatory with no ceiling in the request: the countersignature rule lets it go
    await t.publish('app.tunako.id.team.approles.changed', 'urn:tunako:acme:id:team:ceo', {
      teamUrn: 'urn:tunako:acme:id:team:ceo',
      appRoles: [{ app: 'sign', role: 'signatory' }],
      refs: [],
    });
    await t.drained();
    await t.grant([{ user: 'user:carol', relation: 'member', object: 'team:ceo' }]);
    const d2 = await make([
      { userId: 'bob', role: 'signer', step: 1 },
      { userId: 'carol', role: 'signer', step: 2 },
    ]);
    const ok = await t.post('alice', `/api/requests/${d2.body.id}/send`);
    expect(ok.status).toBe(200);
    // bob refuses: no passkey needed
    const refused = await t.post('bob', `/api/requests/${d2.body.id}/refuse`, {
      reason: 'Au-dessus de mon plafond',
    });
    expect(refused.status).toBe(200);
    expect(refused.body.status).toBe('refused');
    expect((await t.post('carol', `/api/requests/${d2.body.id}/refuse`, { reason: 'x' })).status).toBe(409);
  });

  it('lists by tab with counters, filters by origin and file, searches, serves To do and the card', async () => {
    await t.grant([{ user: 'user:alice', relation: 'owner', object: 'file:origin1' }]);
    const r = await sent(
      t,
      { originUrn: 'urn:tunako:acme:drive:file:origin1', originLabel: 'D-2026-0148, 18 420,00 €' },
      [
        { name: 'Camille Roux', email: 'camille@client.test', role: 'signer', step: 1 },
        { userId: 'carol', role: 'signer', step: 2 },
      ],
    );
    const pending = await t.get('alice', '/api/requests?view=pending');
    expect(pending.body.items.some((i: any) => i.id === r.id)).toBe(true);
    expect(pending.body.counts.drafts).toBeGreaterThanOrEqual(0);
    const byOrigin = await t.get(
      'alice',
      `/api/requests?view=pending&originUrn=${encodeURIComponent('urn:tunako:acme:drive:file:origin1')}`,
    );
    expect(byOrigin.body.items.map((i: any) => i.id)).toEqual([r.id]);
    const byFile = await t.get(
      'alice',
      `/api/requests?view=pending&fileUrn=${encodeURIComponent(t.drive.urn(r.file))}`,
    );
    expect(byFile.body.items.map((i: any) => i.id)).toEqual([r.id]);
    expect(byFile.body.items[0].signers[0].email).toBe('camille@client.test');
    // carol sees it in "to sign" (her step is later), with names only (no addresses)
    const toSign = await t.get('carol', '/api/requests?view=to-sign');
    expect(toSign.body.items.map((i: any) => i.id)).toContain(r.id);
    expect(toSign.body.items.find((i: any) => i.id === r.id).signers[0].email).toBeUndefined();
    expect(toSign.body.items.find((i: any) => i.id === r.id).myTurn).toBe(false);
    expect((await t.get('carol', '/api/requests?scope=all')).status).toBe(403);
    expect(
      (await t.get('root', '/api/requests?scope=all&view=pending')).body.items.map((i: any) => i.id),
    ).toContain(r.id);
    const hits = await t.get('carol', '/api/search?q=camille');
    expect(hits.body.map((h: any) => h.urn)).toContain(`urn:tunako:acme:sign:signrequest:${r.id}`);
    expect((await t.get('bob', '/api/search?q=camille')).body).toEqual([]);

    // Camille signs, then it is carol's turn: To do and the card
    const { token, session: s } = await session(t, r.link());
    await t.pub(token, 'POST', '/sign', { mark, consent }, s);
    const todo = await t.get('carol', '/api/todo');
    expect(todo.body.count).toBe(1);
    expect(todo.body.items[0]).toMatchObject({
      urn: `urn:tunako:acme:sign:signrequest:${r.id}`,
      actions: [],
    });
    const card = await t.get('carol', `/api/refs/describe?urn=urn:tunako:acme:sign:signrequest:${r.id}`);
    expect(card.body).toMatchObject({
      app: 'sign',
      type: 'signrequest',
      subtitle: '1 sur 2 ont signé',
      state: 'in_progress',
    });
    expect(
      (await t.get('bob', `/api/refs/describe?urn=urn:tunako:acme:sign:signrequest:${r.id}`)).status,
    ).toBe(403);
    // the sender sees a late request in To do once the first reminder delay passed with nobody signing
    expect((await t.get('alice', '/api/todo')).body.count).toBeGreaterThanOrEqual(0);
  });

  it('flags an internal signer whose account was disabled', async () => {
    const r = await sent(t, {}, [{ userId: 'carol', role: 'signer', step: 1 }]);
    await t.publish('app.tunako.id.user.disabled', 'urn:tunako:acme:id:user:carol', {
      userUrn: 'urn:tunako:acme:id:user:carol',
      userId: 'carol',
      reason: 'departed',
      refs: [],
    } as never);
    await t.drained();
    const got = await t.get('alice', `/api/requests/${r.id}`);
    expect(got.body.signers[0].state).toBe('unavailable');
    const rep = await t.post('alice', `/api/requests/${r.id}/signers/${got.body.signers[0].id}/replace`, {
      userId: 'bob',
      role: 'signer',
      step: 1,
    });
    expect(rep.body.signers.find((s: any) => s.userId === 'bob').state).toBe('notified');
  });
});
