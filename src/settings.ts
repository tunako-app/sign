import { readFileSync } from 'node:fs';
import { Inject, Injectable } from '@nestjs/common';
import { Apps, Db, TUNAKO_CONFIG, type TunakoConfig } from '@tunako/nest';
import { Sealer } from './clients/sealer';
import { SmsClient } from './clients/sms';
import { isLang, type Lang } from './i18n';
import { Journal } from './journal';
import { asBody, type Body, bad, coded, randomToken, seal, unseal } from './util';

export interface Reminders {
  firstAfterDays: number;
  everyDays: number;
  maxCount: number;
}
export interface MessageTemplate {
  id: string;
  name: string;
  subject: string;
  body: string;
}
export interface SignSettings {
  reminders: Reminders;
  validityDays: number;
  defaultLevel: 'simple' | 'advanced' | 'qualified';
  languages: { offered: Lang[]; default: Lang };
  proofRetentionYears: number;
  messageTemplates: MessageTemplate[];
  smsGateway: {
    enabled: boolean;
    baseUrl: string;
    from?: string;
    secretRef?: string | null;
    apiKeyEnc?: string;
  } | null;
  sealing: { certificateSecretUrn: string | null; timestampAuthorityUrl: string | null };
}

export const DEFAULTS: SignSettings = {
  reminders: { firstAfterDays: 3, everyDays: 3, maxCount: 5 },
  validityDays: 14,
  defaultLevel: 'simple',
  languages: { offered: ['fr', 'en', 'de', 'es', 'it'], default: 'fr' },
  proofRetentionYears: 10,
  messageTemplates: [
    {
      id: 'default',
      name: 'Demande de signature',
      subject: 'Demande de signature : {{title}}',
      body: 'Bonjour {{signer}},\n\n{{sender}} vous demande de signer « {{title}} ». Date limite : {{deadline}}.\n\nCordialement',
    },
  ],
  smsGateway: null,
  sealing: { certificateSecretUrn: null, timestampAuthorityUrl: null },
};

export interface SealCertificate {
  p12: string;
  passphrase: string;
  mode: 'custom' | 'self-signed';
  subject: string;
  validUntil: string;
}

const KEY = 'settings';
const SELF = 'seal-self-signed';

/** The settings of the admin, one JSON value; a key never saved reads as its default. */
@Injectable()
export class Settings {
  constructor(
    private readonly db: Db,
    private readonly sealer: Sealer,
    private readonly sms: SmsClient,
    private readonly journal: Journal,
    private readonly apps: Apps,
    @Inject(TUNAKO_CONFIG) private readonly cfg: TunakoConfig,
  ) {}

  private async raw<T>(key: string): Promise<T | null> {
    const { rows } = await this.db.query<{ value: T }>('SELECT value FROM settings WHERE key = $1', [key]);
    return rows[0]?.value ?? null;
  }

  private async save(key: string, value: unknown): Promise<void> {
    await this.db.query(
      'INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, now()) ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = now()',
      [key, JSON.stringify(value)],
    );
  }

  async get(): Promise<SignSettings> {
    return { ...DEFAULTS, ...((await this.raw<Partial<SignSettings>>(KEY)) ?? {}) };
  }

  /** What a request may be signed at: only `simple` until a trust provider is connected (V2). */
  levelAvailable = (level: string) => level === 'simple';

  smsReady(s: SignSettings): boolean {
    return !!s.smsGateway?.enabled && !!(s.smsGateway.apiKeyEnc || s.smsGateway.secretRef);
  }

  /** The token of the gateway, for sending. Vault is not built yet, so only the key typed in the settings counts. */
  gatewaySecret(s: SignSettings): string | null {
    return s.smsGateway?.apiKeyEnc ? unseal(s.smsGateway.apiKeyEnc) : null;
  }

  async sealStatus() {
    const c = await this.sealCertificate();
    return { mode: c.mode, subject: c.subject, validUntil: c.validUntil };
  }

  /**
   * The organization's seal. A PKCS#12 named by SIGN_SEAL_P12_FILE and SIGN_SEAL_PASSPHRASE wins (the stand-in for
   * a Vault secret until Vault exists); else a self-signed certificate made once and kept encrypted.
   */
  async sealCertificate(): Promise<SealCertificate> {
    if (process.env.SIGN_SEAL_P12_FILE) {
      return {
        p12: readFileSync(process.env.SIGN_SEAL_P12_FILE).toString('base64'),
        passphrase: process.env.SIGN_SEAL_PASSPHRASE ?? '',
        mode: 'custom',
        subject: process.env.SIGN_SEAL_SUBJECT ?? 'custom certificate',
        validUntil: '',
      };
    }
    let stored = await this.raw<{ p12: string; passphrase: string; subject: string; validUntil: string }>(
      SELF,
    );
    if (!stored) {
      const passphrase = randomToken();
      const made = await this.sealer.certificate(this.cfg.org, passphrase);
      stored = {
        p12: seal(made.p12),
        passphrase: seal(passphrase),
        subject: made.subject,
        validUntil: made.validUntil,
      };
      // Two replicas may race: the first insert wins, both then read the same certificate.
      await this.db.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING', [
        SELF,
        JSON.stringify(stored),
      ]);
      stored = (await this.raw(SELF)) ?? stored;
    }
    return {
      p12: unseal(stored.p12),
      passphrase: unseal(stored.passphrase),
      mode: 'self-signed',
      subject: stored.subject,
      validUntil: stored.validUntil,
    };
  }

  async view() {
    const s = await this.get();
    return {
      reminders: s.reminders,
      validityDays: s.validityDays,
      defaultLevel: s.defaultLevel,
      languages: s.languages,
      proofRetentionYears: s.proofRetentionYears,
      messageTemplates: s.messageTemplates,
      smsGateway: s.smsGateway
        ? {
            enabled: s.smsGateway.enabled,
            baseUrl: s.smsGateway.baseUrl,
            ...(s.smsGateway.from ? { from: s.smsGateway.from } : {}),
            secretRef: s.smsGateway.secretRef ?? null,
            apiKeySet: !!s.smsGateway.apiKeyEnc,
          }
        : null,
      sealing: {
        certificateSecretUrn: s.sealing.certificateSecretUrn,
        timestampAuthorityUrl: s.sealing.timestampAuthorityUrl,
        status: await this.sealStatus().catch(() => undefined),
      },
    };
  }

  async put(adminId: string, input: unknown) {
    const b = asBody(input);
    const cur = await this.get();
    const next: SignSettings = { ...cur };
    if (b.reminders !== undefined) next.reminders = parseReminders(b.reminders);
    if (b.validityDays !== undefined) next.validityDays = int(b.validityDays, 'validityDays', 1, 365);
    if (b.defaultLevel !== undefined) {
      if (typeof b.defaultLevel !== 'string' || !['simple', 'advanced', 'qualified'].includes(b.defaultLevel))
        return bad('defaultLevel is not a level');
      if (!this.levelAvailable(b.defaultLevel))
        coded(422, 'level-unavailable', `${b.defaultLevel} is not available yet`);
      next.defaultLevel = b.defaultLevel as SignSettings['defaultLevel'];
    }
    if (b.languages !== undefined) {
      const l = asBody(b.languages);
      const offered = Array.isArray(l.offered) ? l.offered.filter(isLang) : [];
      if (!offered.length || offered.length !== (l.offered as unknown[]).length)
        return bad('languages.offered');
      if (!isLang(l.default) || !offered.includes(l.default))
        return bad('the default language must be offered');
      next.languages = { offered, default: l.default };
    }
    if (b.proofRetentionYears !== undefined)
      next.proofRetentionYears = int(b.proofRetentionYears, 'proofRetentionYears', 1, 50);
    if (b.messageTemplates !== undefined) next.messageTemplates = parseTemplates(b.messageTemplates);
    if (b.smsGateway !== undefined) next.smsGateway = this.parseGateway(b.smsGateway, cur.smsGateway);
    if (b.sealing !== undefined) next.sealing = this.parseSealing(asBody(b.sealing));
    await this.save(KEY, next);
    await this.journal.note(
      null,
      'settings.changed',
      { kind: 'user', userId: adminId },
      { keys: Object.keys(b) },
    );
    return this.view();
  }

  private parseGateway(v: unknown, cur: SignSettings['smsGateway']): SignSettings['smsGateway'] {
    if (v === null) return null;
    const g = asBody(v);
    // https only, except a loopback address (a development gateway on the same machine).
    if (
      typeof g.baseUrl !== 'string' ||
      !/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)[:/])[^\s]+$/.test(g.baseUrl)
    )
      return bad('the gateway URL must be https');
    if (typeof g.from === 'string' && g.from.length > 11) return bad('from is at most 11 characters');
    if (g.secretRef) coded(422, 'vault-unavailable', 'Vault is not available yet: type the key instead');
    return {
      enabled: g.enabled === true,
      baseUrl: g.baseUrl,
      ...(typeof g.from === 'string' ? { from: g.from } : {}),
      secretRef: null,
      // A new key replaces the secret; without one the old key stays.
      ...(typeof g.apiKey === 'string' && g.apiKey
        ? { apiKeyEnc: seal(g.apiKey) }
        : cur?.apiKeyEnc
          ? { apiKeyEnc: cur.apiKeyEnc }
          : {}),
    };
  }

  private parseSealing(s: Body): SignSettings['sealing'] {
    // The organization's own certificate comes from Vault, which does not exist yet: a reference is refused (422).
    if (s.certificateSecretUrn)
      coded(422, 'vault-unavailable', 'Vault does not hold that secret: it is not available yet');
    const url = s.timestampAuthorityUrl;
    if (url !== undefined && url !== null && (typeof url !== 'string' || !/^https?:\/\/[^\s]+$/.test(url)))
      return bad('timestampAuthorityUrl must be a URL');
    return { certificateSecretUrn: null, timestampAuthorityUrl: (url as string | null | undefined) ?? null };
  }

  async testGateway(to: string): Promise<void> {
    const s = await this.get();
    const secret = this.gatewaySecret(s);
    if (!s.smsGateway || !secret) coded(422, 'no-gateway', 'no SMS gateway is configured');
    await this.sms.send(
      { baseUrl: s.smsGateway.baseUrl, from: s.smsGateway.from, secret },
      to,
      'Tunako Sign: test',
    );
  }

  async config(caller: { canSend: boolean; signsForCompany: boolean; ceiling: unknown }) {
    const s = await this.get();
    return {
      canSend: caller.canSend,
      signsForCompany: caller.signsForCompany,
      ceiling: caller.ceiling ?? null,
      levels: [
        { level: 'simple', available: true, default: s.defaultLevel === 'simple' },
        { level: 'advanced', available: false, note: 'V2' },
        { level: 'qualified', available: false, note: 'Plus tard' },
      ],
      otpChannels: this.smsReady(s) ? ['email', 'sms'] : ['email'],
      languages: s.languages,
      defaults: { reminders: s.reminders, validityDays: s.validityDays },
      messageTemplates: s.messageTemplates,
      apps: {
        docs: this.apps.isEnabled('docs'),
        mail: this.apps.isEnabled('mail'),
        tasks: this.apps.isEnabled('tasks'),
        crm: this.apps.isEnabled('crm'),
        chat: this.apps.isEnabled('chat'),
      },
    };
  }
}

export function parseReminders(v: unknown): Reminders {
  const r = asBody(v);
  return {
    firstAfterDays: int(r.firstAfterDays, 'reminders.firstAfterDays', 1, 30),
    everyDays: int(r.everyDays, 'reminders.everyDays', 1, 30),
    maxCount: int(r.maxCount, 'reminders.maxCount', 0, 20),
  };
}

function int(v: unknown, name: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max)
    return bad(`${name} must be an integer from ${min} to ${max}`);
  return v;
}

function parseTemplates(v: unknown): MessageTemplate[] {
  if (!Array.isArray(v)) return bad('messageTemplates must be a list');
  return v.map((t) => {
    const o = asBody(t);
    if (
      typeof o.id !== 'string' ||
      typeof o.name !== 'string' ||
      typeof o.subject !== 'string' ||
      typeof o.body !== 'string'
    )
      return bad('a message template needs id, name, subject and body');
    return { id: o.id, name: o.name, subject: o.subject, body: o.body };
  });
}
