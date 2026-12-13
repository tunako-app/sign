import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Settings } from '../src/settings';
import { startSign, type TestSign, TINY_PNG, validate } from './helpers';

describe('a request from the draft to the sealed PDF', () => {
  let t: TestSign;
  beforeAll(async () => {
    t = await startSign();
    t.role('alice', 'sender');
    await t.person('alice', 'Alice Martin');
    await t.person('bob', 'Bob Durand');
  });
  afterAll(() => t.stop());

  it('freezes, sends, signs in order (external then internal), seals and archives', async () => {
    const file = t.drive.put('Contrat de maintenance.pdf');
    const draft = await t.post('alice', '/api/requests', {
      fileUrn: t.drive.urn(file),
      title: 'Contrat de maintenance',
      originUrn: undefined,
      signers: [
        { name: 'Camille Roux', email: 'camille@client.test', role: 'signer', step: 1 },
        { userId: 'bob', role: 'signer', step: 2 },
        { name: 'Compta', email: 'compta@client.test', role: 'copy', step: 1 },
      ],
      defaultSignaturePlacement: true,
    });
    expect(draft.status).toBe(201);
    expect(draft.body.status).toBe('draft');
    expect(draft.body.document).toMatchObject({ pages: 3, converted: false, copied: false, version: 1 });
    expect(draft.body.fields).toHaveLength(2);
    expect(t.drive.locks).toMatchObject([{ reason: 'signature-pending', readOnly: true, version: 1 }]);
    expect(t.drive.to(/locks/)[0].headers['x-tunako-act-as']).toBe('alice');

    const sent = await t.post('alice', `/api/requests/${draft.body.id}/send`);
    expect(sent.status).toBe(200);
    expect(sent.body.status).toBe('sent');
    expect(sent.body.order).toBe('sequential');
    const camille = sent.body.signers.find((s: any) => s.name === 'Camille Roux');
    expect(camille.link).toMatch(/^http:\/\/sign\.test\/s\/.{43}/);
    expect(camille.state).toBe('notified');
    expect(sent.body.signers.find((s: any) => s.name === 'Bob Durand').state).toBe('waiting');
    // Bob reads the frozen PDF with his own token: the sender shared it with him, as a reader, and with nobody else.
    expect(t.drive.shares).toEqual([{ fileId: file.id, userId: 'bob', role: 'reader', by: 'caller' }]);
    expect(t.mail.to_('camille@client.test')).toHaveLength(1);
    expect(t.mail.to_('camille@client.test')[0].from).toBe('alice@acme.test');
    expect(t.mail.to_('bob@acme.test')).toHaveLength(0);
    expect((await t.outbox('app.tunako.sign.request.sent'))[0].data.signers).toHaveLength(3);
    expect(t.mail.events[0]).toMatchObject({ allDay: true, calendarId: 'cal1' });

    // the external person: link, code by mail, session, document, signature
    const token = t.linkToken(camille.link);
    const open = await t.pub(token, 'GET', '');
    expect(open.body).toMatchObject({
      state: 'valid',
      title: 'Contrat de maintenance',
      target: { email: 'c•••@client.test' },
      channels: ['email'],
    });
    expect(open.body.language).toBe('fr');
    expect((await t.pub(token, 'POST', '/code', {})).status).toBe(202);
    const wrong = await t.pub(token, 'POST', '/verify', { code: '000000' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.triesLeft).toBe(4);
    const verified = await t.pub(token, 'POST', '/verify', { code: t.mail.codeFor('camille@client.test') });
    expect(verified.status).toBe(200);
    const session = verified.body.session;
    expect((await t.pub(token, 'GET', '/context')).status).toBe(401);
    const ctx = await t.pub(token, 'GET', '/context', undefined, session);
    expect(ctx.body).toMatchObject({
      signerName: 'Camille Roux',
      myTurn: true,
      marks: ['draw', 'type', 'upload'],
    });
    expect(ctx.body.next).toBe('Contresignature de Bob Durand après la vôtre');
    expect(ctx.body.dataNotice).toContain('10 ans');
    const doc = await t.pub(token, 'GET', '/document', undefined, session);
    expect(doc.status).toBe(200);
    expect(doc.body.subarray(0, 5).toString()).toBe('%PDF-');
    const range = await t.pub(token, 'GET', '/document', undefined, session, { Range: 'bytes=0-9' });
    expect(range.status).toBe(206);
    expect(range.body).toHaveLength(10);
    const noConsent = await t.pub(
      token,
      'POST',
      '/sign',
      { mark: { mode: 'draw', image: TINY_PNG }, consent: { accepted: false } },
      session,
    );
    expect(noConsent.status).toBe(400);
    const signed = await t.pub(
      token,
      'POST',
      '/sign',
      { mark: { mode: 'draw', image: TINY_PNG }, consent: { accepted: true, readThrough: true } },
      session,
    );
    expect(signed.status).toBe(200);
    expect(signed.body.state).toBe('signed');
    // idempotent
    expect(
      (
        await t.pub(
          token,
          'POST',
          '/sign',
          { mark: { mode: 'draw', image: TINY_PNG }, consent: { accepted: true } },
          session,
        )
      ).body.state,
    ).toBe('signed');

    // the internal signer's turn: invited, step-up required
    expect(t.mail.to_('bob@acme.test')).toHaveLength(1);
    const my = await t.get('bob', `/api/requests/${draft.body.id}/signing`);
    expect(my.body).toMatchObject({
      myTurn: true,
      stepUpPurpose: `sign:request-${draft.body.id}`,
      waitingFor: [],
    });
    const noStep = await t.post('bob', `/api/requests/${draft.body.id}/sign`, {
      stepUpToken: 'nope',
      mark: { mode: 'type', text: 'Bob Durand' },
      consent: { accepted: true },
    });
    expect(noStep.status).toBe(403);
    expect(noStep.body.code).toBe('step-up-required');
    const wrongPurpose = await t.post('bob', `/api/requests/${draft.body.id}/sign`, {
      stepUpToken: await t.stepUp('bob', 'sign:request-other'),
      mark: { mode: 'type', text: 'Bob Durand' },
      consent: { accepted: true },
    });
    expect(wrongPurpose.status).toBe(403);
    const done = await t.post('bob', `/api/requests/${draft.body.id}/sign`, {
      stepUpToken: await t.stepUp('bob', `sign:request-${draft.body.id}`),
      mark: { mode: 'type', text: 'Bob Durand', font: 'script' },
      consent: { accepted: true, readThrough: true },
    });
    expect(done.status).toBe(200);
    expect(done.body.status).toBe('signed');

    // the result: files in Drive, locks, evidence, events, copies
    const signedFile = t.drive.byName(/\(signé\)\.pdf$/);
    const proofFile = t.drive.byName(/\(preuve\)\.pdf$/);
    expect(signedFile && proofFile && t.drive.byName(/\(preuve\)\.json$/)).toBeTruthy();
    expect(signedFile?.folderId).toBe('folder1');
    expect(
      t.drive.locks
        .filter((l) => l.reason === 'signed-evidence')
        .map((l) => l.readOnly)
        .sort(),
    ).toEqual([false, true, true, true]);
    expect(t.drive.locks.some((l) => l.reason === 'signature-pending')).toBe(false);
    const ev = await t.get('alice', `/api/requests/${draft.body.id}/evidence`);
    expect(ev.status).toBe(200);
    expect(ev.body).toMatchObject({
      signedFileUrn: t.drive.urn(signedFile as never),
      seal: { mode: 'self-signed', timestamped: false },
    });
    expect(ev.body.signers.map((s: any) => s.identity)).toEqual([
      'link-and-code-mail',
      'account-and-passkey',
    ]);
    expect(ev.body.copies.map((c: any) => [c.name, c.status])).toEqual([
      ['Camille Roux', 'sent'],
      ['Compta', 'sent'],
      ['Bob Durand', 'sent'],
    ]);
    expect(t.mail.to_('camille@client.test').at(-1)?.attachments).toEqual([
      { fileUrn: t.drive.urn(signedFile as never), mode: 'copy' },
      { fileUrn: t.drive.urn(proofFile as never), mode: 'copy' },
    ]);
    const completed = await t.outbox('app.tunako.sign.request.completed');
    expect(completed).toHaveLength(1);
    expect(completed[0].data.signers.map((s: any) => s.name)).toEqual(['Camille Roux', 'Bob Durand']);

    // the signer can fetch the signed copy through the public link
    const code2 = await t.pub(token, 'POST', '/code', {});
    expect(code2.status).toBe(202);
    const s2 = (await t.pub(token, 'POST', '/verify', { code: t.mail.codeFor('camille@client.test') })).body
      .session;
    const copy = await t.pub(token, 'GET', '/signed', undefined, s2);
    expect(copy.status).toBe(200);
    expect(Buffer.compare(copy.body, (signedFile as never as { bytes: Buffer }).bytes)).toBe(0);

    // pyHanko judges the PDF: one PAdES signature, intact, valid, the original bytes untouched
    const cert = await t.app.get(Settings).sealCertificate();
    const [seal] = validate((signedFile as never as { bytes: Buffer }).bytes, {
      p12: Buffer.from(cert.p12, 'base64'),
      passphrase: cert.passphrase,
    });
    expect(seal).toMatchObject({
      field: 'TunakoSeal',
      intact: true,
      valid: true,
      trusted: true,
      subfilter: '/ETSI.CAdES.detached',
      modification_level: 'NONE',
    });
    const untrusted = validate((signedFile as never as { bytes: Buffer }).bytes)[0];
    expect(untrusted).toMatchObject({ intact: true, valid: true, trusted: false });
    const original = t.drive.files.get(file.id)?.bytes as Buffer;
    expect(
      (signedFile as never as { bytes: Buffer }).bytes.subarray(0, original.length).equals(original),
    ).toBe(true);
    const proofSig = validate((proofFile as never as { bytes: Buffer }).bytes)[0];
    expect(proofSig).toMatchObject({ intact: true, valid: true });
    const journal = await t.get('alice', `/api/requests/${draft.body.id}/journal`);
    expect(journal.body.items.map((i: any) => i.type)).toContain('request.completed');
    expect(journal.body.items.some((i: any) => i.ip)).toBe(true);
  }, 60_000);
});
