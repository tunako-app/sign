import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startSign, type TestSign, TINY_PNG, waitFor } from './helpers';

describe('administration, settings, SMS codes, exports', () => {
  let t: TestSign;
  beforeAll(async () => {
    t = await startSign();
    t.role('alice', 'sender');
    await t.person('alice', 'Alice Martin');
  });
  afterAll(() => t.stop());

  it('serves the config to any member and the settings to admins only', async () => {
    const c = await t.get('alice', '/api/config');
    expect(c.body).toMatchObject({
      canSend: true,
      signsForCompany: false,
      otpChannels: ['email'],
      levels: [
        { level: 'simple', available: true, default: true },
        { level: 'advanced', available: false },
        { level: 'qualified', available: false },
      ],
      apps: { docs: true, mail: true },
    });
    expect((await t.get('bob', '/api/config')).body.canSend).toBe(false);
    expect((await t.get('alice', '/api/admin/settings')).status).toBe(403);
    const s = await t.get('root', '/api/admin/settings');
    expect(s.body).toMatchObject({
      validityDays: 14,
      proofRetentionYears: 10,
      reminders: { firstAfterDays: 3, everyDays: 3, maxCount: 5 },
      smsGateway: null,
    });
    expect(s.body.sealing.status).toMatchObject({ mode: 'self-signed' });
  });

  it('validates the settings and refuses what is not available', async () => {
    const put = (b: unknown) => t.put('root', '/api/admin/settings', b);
    const cur = (await t.get('root', '/api/admin/settings')).body;
    const base = {
      reminders: cur.reminders,
      validityDays: 30,
      defaultLevel: 'simple',
      languages: cur.languages,
      proofRetentionYears: 12,
      messageTemplates: cur.messageTemplates,
    };
    expect((await put({ ...base, validityDays: 400 })).status).toBe(400);
    expect((await put({ ...base, languages: { offered: ['fr'], default: 'de' } })).status).toBe(400);
    expect(
      (await put({ ...base, smsGateway: { enabled: true, baseUrl: 'http://example.com/sms' } })).status,
    ).toBe(400);
    expect((await put({ ...base, defaultLevel: 'advanced' })).status).toBe(422);
    expect(
      (await put({ ...base, sealing: { certificateSecretUrn: 'urn:tunako:acme:vault:secret:s1' } })).status,
    ).toBe(422);
    expect(
      (
        await put({
          ...base,
          smsGateway: {
            enabled: true,
            baseUrl: 'https://sms.example.com',
            secretRef: 'urn:tunako:acme:vault:secret:s1',
          },
        })
      ).status,
    ).toBe(422);
    const ok = await put({ ...base, languages: { offered: ['fr', 'en'], default: 'en' } });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({
      validityDays: 30,
      proofRetentionYears: 12,
      languages: { offered: ['fr', 'en'], default: 'en' },
    });
    const audit = await t.get('root', '/api/admin/audit?type=settings.changed');
    expect(audit.body.items.length).toBeGreaterThanOrEqual(1);
    expect((await t.get('alice', '/api/admin/audit')).status).toBe(403);
    // the public page honours the languages offered
    const file = t.drive.put('L.pdf');
    const d = await t.post('alice', '/api/requests', {
      fileUrn: t.drive.urn(file),
      signers: [{ name: 'Z', email: 'z@client.test', role: 'signer', step: 1 }],
      defaultSignaturePlacement: true,
    });
    const r = await t.post('alice', `/api/requests/${d.body.id}/send`);
    expect(r.body.dueAt).toBeTruthy();
    const token = t.linkToken(r.body.signers[0].link);
    expect((await t.pub(token, 'GET', '?lang=de')).body.language).toBe('en');
    expect((await t.pub(token, 'GET', '?lang=fr')).body.language).toBe('fr');
    expect(
      (await t.pub(token, 'GET', '', undefined, undefined, { 'Accept-Language': 'es, fr;q=0.8' })).body
        .language,
    ).toBe('fr');
    await t.put('root', '/api/admin/settings', {
      ...base,
      languages: { offered: ['fr', 'en', 'de', 'es', 'it'], default: 'fr' },
    });
  });

  it('sends the code by SMS through the admin gateway, and never returns the key', async () => {
    expect((await t.post('root', '/api/admin/sms-gateway/test', { to: '+33612345678' })).status).toBe(422);
    const cur = (await t.get('root', '/api/admin/settings')).body;
    const saved = await t.put('root', '/api/admin/settings', {
      ...cur,
      smsGateway: { enabled: true, baseUrl: `${t.sms.url}/send`, from: 'ACME', apiKey: 'sms-secret' },
    });
    expect(saved.body.smsGateway).toEqual({
      enabled: true,
      baseUrl: `${t.sms.url}/send`,
      from: 'ACME',
      secretRef: null,
      apiKeySet: true,
    });
    expect(JSON.stringify(saved.body)).not.toContain('sms-secret');
    expect((await t.post('root', '/api/admin/sms-gateway/test', { to: '+33612345678' })).status).toBe(204);
    expect(t.sms.messages[0]).toMatchObject({ to: '+33612345678', from: 'ACME' });
    // a save without a new key keeps the old one
    await t.put('root', '/api/admin/settings', {
      ...saved.body,
      smsGateway: { enabled: true, baseUrl: `${t.sms.url}/send`, from: 'ACME' },
    });
    expect((await t.get('alice', '/api/config')).body.otpChannels).toEqual(['email', 'sms']);

    const file = t.drive.put('S.pdf');
    const bad = await t.post('alice', '/api/requests', {
      fileUrn: t.drive.urn(file),
      signers: [{ name: 'Sam', email: 'sam@client.test', role: 'signer', step: 1, otpChannel: 'sms' }],
    });
    expect(bad.status).toBe(400);
    const d = await t.post('alice', '/api/requests', {
      fileUrn: t.drive.urn(file),
      signers: [
        {
          name: 'Sam',
          email: 'sam@client.test',
          phone: '+33612345678',
          role: 'signer',
          step: 1,
          otpChannel: 'sms',
        },
      ],
      defaultSignaturePlacement: true,
    });
    expect(d.body.signers[0].phoneMasked).toBe('06 •• •• 56 78');
    const sent = await t.post('alice', `/api/requests/${d.body.id}/send`);
    const token = t.linkToken(sent.body.signers[0].link);
    expect((await t.pub(token, 'GET', '')).body).toMatchObject({
      channels: ['email', 'sms'],
      defaultChannel: 'sms',
    });
    const code = await t.pub(token, 'POST', '/code', {});
    expect(code.body).toMatchObject({ channel: 'sms', target: '06 •• •• 56 78' });
    const v = await t.pub(token, 'POST', '/verify', { code: t.sms.code() });
    expect(v.status).toBe(200);
    const signed = await t.pub(
      token,
      'POST',
      '/sign',
      { mark: { mode: 'type', text: 'Sam' }, consent: { accepted: true } },
      v.body.session,
    );
    expect(signed.body.state).toBe('completed');
    const ev = await t.get('alice', `/api/requests/${d.body.id}/evidence`);
    expect(ev.body.signers[0].identity).toBe('link-and-code-sms');
    expect(signed.body.downloadUntil).toBeTruthy();
  });

  it('exports the signed documents, proofs and journals as a ZIP in Drive', async () => {
    const job = await t.post('root', '/api/admin/exports', {});
    expect(job.status).toBe(202);
    let done: any;
    await waitFor(async () => {
      done = (await t.get('root', `/api/admin/exports/${job.body.id}`)).body;
      return done.status !== 'running';
    });
    expect(done).toMatchObject({ status: 'done', requestCount: 1 });
    const zipFile = [...t.drive.files.values()].find((f) => f.name.endsWith('.zip'));
    expect(zipFile?.bytes.subarray(0, 2).toString()).toBe('PK');
    const names = zipFile?.bytes.toString('latin1') ?? '';
    expect(names).toContain('journal.json');
    expect((await t.get('root', '/api/admin/exports')).body).toHaveLength(1);
    expect((await t.get('alice', '/api/admin/exports')).status).toBe(403);
    expect((await t.get('root', '/api/admin/exports/nope')).status).toBe(404);
  });

  it('refuses a mark that is not a PNG, a missing mark and a typed signature without a name', async () => {
    const file = t.drive.put('M.pdf');
    const d = await t.post('alice', '/api/requests', {
      fileUrn: t.drive.urn(file),
      signers: [{ name: 'Mo', email: 'mo@client.test', role: 'signer', step: 1 }],
      defaultSignaturePlacement: true,
    });
    const sent = await t.post('alice', `/api/requests/${d.body.id}/send`);
    const token = t.linkToken(sent.body.signers[0].link);
    await t.pub(token, 'POST', '/code', {});
    const s = (await t.pub(token, 'POST', '/verify', { code: t.mail.codeFor('mo@client.test') })).body
      .session;
    const consent = { accepted: true };
    expect(
      (
        await t.pub(
          token,
          'POST',
          '/sign',
          { mark: { mode: 'draw', image: Buffer.from('GIF89a....').toString('base64') }, consent },
          s,
        )
      ).status,
    ).toBe(400);
    expect((await t.pub(token, 'POST', '/sign', { mark: { mode: 'draw' }, consent }, s)).status).toBe(400);
    expect(
      (await t.pub(token, 'POST', '/sign', { mark: { mode: 'type', text: '  ' }, consent }, s)).status,
    ).toBe(400);
    expect(
      (await t.pub(token, 'POST', '/sign', { mark: { mode: 'upload', image: TINY_PNG }, consent }, s)).status,
    ).toBe(200);
  });
});
