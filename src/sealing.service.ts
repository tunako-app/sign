import { Inject, Injectable, Logger } from '@nestjs/common';
import { Db, Outbox, TUNAKO_CONFIG, type TunakoConfig } from '@tunako/nest';
import { Drive, type DriveAuth, type DriveFile } from './clients/drive';
import { type Mark, Sealer } from './clients/sealer';
import { Clock } from './clock';
import { Documents } from './documents';
import { Journal } from './journal';
import { Notifier } from './notify';
import { type FieldRow, LIVE, type RequestRow, Requests, type SignerRow } from './requests.service';
import { Settings } from './settings';
import { Urns } from './urns';
import { sha256 } from './util';

/**
 * The result (SIG-035 to SIG-038): the signers' marks are drawn on the frozen PDF, the PDF is sealed (PAdES) with the
 * organization's certificate, the signed file and the proof (PDF and JSON) are written to Drive next to the source and
 * locked, and everybody gets a copy. One transaction holds the request row: two signatures arriving together
 * seal once.
 */
@Injectable()
export class Sealing {
  private readonly log = new Logger('Sealing');

  constructor(
    private readonly db: Db,
    private readonly outbox: Outbox,
    private readonly drive: Drive,
    private readonly sealer: Sealer,
    private readonly docs: Documents,
    private readonly requests: Requests,
    private readonly journal: Journal,
    private readonly settings: Settings,
    private readonly notifier: Notifier,
    private readonly urns: Urns,
    private readonly clock: Clock,
    @Inject(TUNAKO_CONFIG) private readonly cfg: TunakoConfig,
  ) {}

  /** Never throws: the people did sign; a failure is journaled and the job tries again. */
  async complete(r: RequestRow): Promise<void> {
    try {
      const done = await this.db.tx(async (c) => {
        const { rows } = await c.query<RequestRow>('SELECT * FROM requests WHERE id = $1 FOR UPDATE', [r.id]);
        const cur = rows[0];
        if (!cur || !LIVE.includes(cur.status) || cur.evidence) return null;
        return this.seal(c, cur);
      });
      if (done) await this.distribute(done.request, done.signedUrn, done.proofUrn);
    } catch (err) {
      this.log.error(`sealing ${r.id} failed: ${(err as Error).message}`);
      await this.journal.note(
        r.id,
        'seal.failed',
        { kind: 'system' },
        { error: (err as Error).message.slice(0, 300) },
      );
    }
  }

  private marksOf(fields: FieldRow[], signers: SignerRow[]): Mark[] {
    const marks: Mark[] = [];
    for (const f of fields) {
      const s = signers.find((x) => x.id === f.signer_id);
      if (s?.state !== 'signed') continue;
      const box = { page: f.page, x: f.x, y: f.y, width: f.width, height: f.height };
      const day = s.signed_at?.toISOString().slice(0, 10) ?? '';
      if (f.kind === 'signature' || f.kind === 'initials') {
        if (s.mark?.image) marks.push({ ...box, image: s.mark.image });
        else marks.push({ ...box, text: s.mark?.text ?? s.name });
      } else if (f.kind === 'date') marks.push({ ...box, text: day });
      else if (f.kind === 'name') marks.push({ ...box, text: s.name });
      else if (f.kind === 'text') marks.push({ ...box, text: String(f.value?.text ?? '') });
      else if (f.kind === 'checkbox') marks.push({ ...box, text: f.value?.checked ? 'X' : '' });
    }
    return marks.filter((m) => m.image || m.text);
  }

  private async seal(c: import('pg').PoolClient, r: RequestRow) {
    const auth: DriveAuth = this.drive.serviceToken ? { actAs: r.sender_id } : { bearer: '' };
    const signers = (await this.requests.signers(r.id)).filter((s) => s.state !== 'replaced');
    const fields = await this.requests.fields(r.id);
    const settings = await this.settings.get();
    const cert = await this.settings.sealCertificate();
    const now = this.clock.now();
    const original = await this.docs.bytes(r.doc, r.sender_id);
    const base = r.doc.name.replace(/\.pdf$/i, '');
    const who = signers
      .filter((s) => s.role === 'signer')
      .map((s) => s.name)
      .join(', ');
    const sealed = await this.sealer.seal({
      pdf: original,
      marks: this.marksOf(fields, signers),
      p12: cert.p12,
      passphrase: cert.passphrase,
      reason: `Signé électroniquement par ${who} avec Tunako Sign`,
      signerName: this.cfg.org,
      stampText: `Scellé avec Tunako Sign le ${now.toISOString().slice(0, 10)}. Empreinte SHA-256 du document : ${(r.doc.sha256 ?? sha256(original)).slice(0, 24)}...`,
      timestampUrl: settings.sealing.timestampAuthorityUrl,
    });
    const signedSha = sha256(sealed.pdf);
    const until = new Date(now);
    until.setUTCFullYear(until.getUTCFullYear() + settings.proofRetentionYears);
    const retainedUntil = until.toISOString().slice(0, 10);

    const journal = (await this.journal.page({ requestId: r.id }, 200, undefined, true)).items.reverse();
    const people = signers.map((s) => ({
      name: s.name,
      email: s.email,
      role: s.role,
      internal: s.internal,
      identity: s.internal
        ? 'account-and-passkey'
        : `link-and-code-${s.otp_channel === 'sms' ? 'sms' : 'mail'}`,
      ip: s.ip,
      signedAt: s.signed_at?.toISOString() ?? null,
      consentAt: s.consent?.at ?? null,
      readThrough: s.consent?.readThrough ?? null,
      decision: s.review?.decision ?? null,
    }));
    const proof = {
      request: {
        urn: this.urns.request(r.id),
        title: r.title,
        sender: { id: r.sender_id, name: r.sender_name },
        createdAt: r.created_at.toISOString(),
        sentAt: r.sent_at?.toISOString() ?? null,
        completedAt: now.toISOString(),
        level: r.level,
        origin: r.origin_urn,
      },
      document: {
        name: r.doc.name,
        version: r.doc.version,
        pages: r.doc.pages,
        sha256: r.doc.sha256,
        fileUrn: r.doc.fileUrn,
      },
      signed: {
        sha256: signedSha,
        seal: { subject: sealed.subject, mode: cert.mode, timestamped: sealed.timestamped },
      },
      signers: people,
      journal: journal.map((j) => ({
        at: j.at,
        type: j.type,
        actor: j.actor.name ?? j.actor.kind,
        ip: j.ip ?? null,
        detail: j.detail,
      })),
      retention: { years: settings.proofRetentionYears, until: retainedUntil },
    };
    const proofPdfRaw = await this.sealer.proof(this.proofLayout(proof));
    const proofPdf = (
      await this.sealer.seal({
        pdf: proofPdfRaw,
        marks: [],
        p12: cert.p12,
        passphrase: cert.passphrase,
        reason: 'Dossier de preuve Tunako Sign',
        signerName: this.cfg.org,
        stampText: 'Dossier de preuve scellé avec Tunako Sign',
        timestampUrl: settings.sealing.timestampAuthorityUrl,
        fieldName: 'TunakoProofSeal',
      })
    ).pdf;

    const up = (name: string, mime: string, bytes: Buffer) =>
      this.drive.upload(auth, r.doc.folderId, name, mime, bytes);
    const signedFile = await up(`${base} (signé).pdf`, 'application/pdf', sealed.pdf);
    const proofFile = await up(`${base} (preuve).pdf`, 'application/pdf', proofPdf);
    const jsonFile = await up(
      `${base} (preuve).json`,
      'application/json',
      Buffer.from(JSON.stringify(proof, null, 2)),
    );
    const holderUrn = this.urns.request(r.id);
    for (const f of [signedFile, proofFile, jsonFile])
      await this.drive.lock(auth, f.id, {
        version: f.version ?? 1,
        holderUrn,
        reason: 'signed-evidence',
        readOnly: true,
      });
    // The frozen original stays as evidence too, but a new version of it is the owner's business (a new request).
    await this.drive.lock(auth, r.doc.fileId, {
      version: r.doc.version,
      holderUrn,
      reason: 'signed-evidence',
      readOnly: false,
    });
    if (r.doc.lockId) await this.drive.unlock(auth, r.doc.fileId, r.doc.lockId).catch(() => undefined);

    const evidence = {
      signedFileUrn: signedFile.urn,
      proofFileUrn: proofFile.urn,
      proofJsonFileUrn: jsonFile.urn,
      originalFileUrn: r.doc.fileUrn,
      sha256: r.doc.sha256 ?? sha256(original),
      signedSha256: signedSha,
      sealedAt: now.toISOString(),
      seal: { subject: sealed.subject, mode: cert.mode, timestamped: sealed.timestamped },
      retainedUntil,
      signers: people
        .filter((p) => p.role === 'signer')
        .map((p) => ({
          name: p.name,
          internal: p.internal,
          identity: p.identity,
          ...(p.ip ? { ip: p.ip } : {}),
          signedAt: p.signedAt,
          ...(p.consentAt ? { consentAt: p.consentAt } : {}),
          ...(p.readThrough !== null ? { readThrough: p.readThrough } : {}),
        })),
    };
    const doc = { ...r.doc, lockId: null };
    const { rows } = await c.query<RequestRow>(
      `UPDATE requests SET status = 'signed', evidence = $2, doc = $3, completed_at = $4, closed_at = $4 WHERE id = $1 RETURNING *`,
      [r.id, JSON.stringify(evidence), JSON.stringify(doc), now],
    );
    await this.journal.add(
      c,
      r.id,
      'request.completed',
      { kind: 'system' },
      { signedSha256: signedSha, retainedUntil },
    );
    await this.outbox.add(
      c,
      'app.tunako.sign.request.completed',
      this.urns.request(r.id),
      {
        requestUrn: this.urns.request(r.id),
        title: r.title,
        senderId: r.sender_id,
        fileUrn: r.doc.fileUrn,
        signedFileUrn: signedFile.urn,
        proofFileUrn: proofFile.urn,
        sourceFileUrn: r.doc.sourceFileUrn,
        originUrn: r.origin_urn,
        completedAt: now.toISOString(),
        signers: signers
          .filter((s) => s.role === 'signer')
          .map((s) => ({
            name: s.name,
            userId: s.user_id,
            signedAt: (s.signed_at as Date).toISOString(),
          })) as unknown as [{ name: string; signedAt: string }],
        refs: [
          { urn: signedFile.urn, rel: 'attachment' as const },
          { urn: proofFile.urn, rel: 'attachment' as const },
          ...(r.origin_urn ? [{ urn: r.origin_urn, rel: 'source' as const }] : []),
        ],
      },
      r.sender_id,
    );
    return {
      request: rows[0],
      signedUrn: signedFile.urn,
      proofUrn: proofFile.urn,
      signed: signedFile as DriveFile,
    };
  }

  /** The copies (SIG-038): the signed PDF and the proof to every signer, reviewer and copy recipient. */
  private async distribute(r: RequestRow, signedUrn: string, proofUrn: string): Promise<void> {
    const people = (await this.requests.signers(r.id)).filter((s) => s.state !== 'replaced');
    for (const s of people) {
      const { rows } = await this.db.query<{ id: string }>(
        'INSERT INTO copies (request_id, signer_id, name, role) VALUES ($1,$2,$3,$4) RETURNING id',
        [r.id, s.id, s.name, s.role],
      );
      const ok = await this.notifier.result(r, s, signedUrn, proofUrn);
      await this.db.query('UPDATE copies SET status = $2, sent_at = $3 WHERE id = $1', [
        rows[0].id,
        ok ? 'sent' : 'failed',
        ok ? this.clock.now() : null,
      ]);
      if (s.role === 'copy')
        await this.db.query("UPDATE signers SET state = 'informed' WHERE id = $1", [s.id]);
    }
  }

  /** The readable proof: sections of label and value, in French (the language of the first customers). */
  private proofLayout(p: {
    request: Record<string, unknown>;
    document: Record<string, unknown>;
    signed: { sha256: string; seal: { subject: string; mode: string; timestamped: boolean } };
    signers: Array<Record<string, unknown>>;
    journal: Array<{ at: string; type: string; actor: string; ip: string | null }>;
    retention: { years: number; until: string };
  }) {
    const r = p.request as {
      title: string;
      urn: string;
      sender: { name: string };
      sentAt: string | null;
      completedAt: string;
    };
    return {
      title: `Dossier de preuve : ${r.title}`,
      sections: [
        {
          heading: 'Demande',
          rows: [
            ['Référence', r.urn],
            ['Émetteur', r.sender.name],
            ['Envoyée le', r.sentAt ?? ''],
            ['Terminée le', r.completedAt],
            ['Niveau de signature', 'simple (signature électronique, eIDAS)'],
          ],
        },
        {
          heading: 'Document',
          rows: [
            ['Fichier', String(p.document.name)],
            ['Pages', String(p.document.pages)],
            ['Empreinte SHA-256 du document figé', String(p.document.sha256)],
            ['Empreinte SHA-256 du PDF signé', p.signed.sha256],
            [
              'Scellé par',
              `${p.signed.seal.subject} (${p.signed.seal.mode === 'self-signed' ? 'certificat auto-signé' : 'certificat de l’organisation'})`,
            ],
            ['Horodatage qualifié', p.signed.seal.timestamped ? 'oui' : 'non, la date est celle du serveur'],
          ],
        },
        ...p.signers.map((s) => ({
          heading: `${s.role === 'signer' ? 'Signataire' : s.role === 'reviewer' ? 'Relecteur' : 'Destinataire de copie'} : ${s.name}`,
          rows: [
            ['Adresse', String(s.email ?? '')],
            ['Identification', String(s.identity)],
            ['Adresse IP', String(s.ip ?? '')],
            ['Signé le', String(s.signedAt ?? '')],
            ['Consentement le', String(s.consentAt ?? '')],
            ['Document lu en entier', s.readThrough === null ? '' : s.readThrough ? 'oui' : 'non'],
          ],
        })),
        {
          heading: 'Journal',
          rows: p.journal.map((j) => [j.at, `${j.type}, ${j.actor}${j.ip ? `, ${j.ip}` : ''}`]),
        },
      ],
      footer: `Conservé jusqu'au ${p.retention.until} (${p.retention.years} ans). Les noms, adresses e-mail, adresses IP et heures sont gardés pour prouver la signature. Le fichier JSON jumeau contient les mêmes données.`,
    };
  }
}
