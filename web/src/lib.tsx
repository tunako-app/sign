import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, useApi } from '@tunako/react';
import { type ReactNode, useEffect, useMemo } from 'react';

// ---- types: what the pages read from the API (openapi/sign.yaml) ----

export type Status = 'draft' | 'sent' | 'in_progress' | 'signed' | 'refused' | 'expired' | 'cancelled';
export type SignerState =
  | 'waiting'
  | 'notified'
  | 'opened'
  | 'signed'
  | 'reviewed'
  | 'refused'
  | 'unavailable'
  | 'replaced'
  | 'informed';
export type Role = 'signer' | 'reviewer' | 'copy';
export type FieldKind = 'signature' | 'initials' | 'date' | 'name' | 'text' | 'checkbox' | 'attachment';

export interface Signer {
  id: string;
  userId?: string | null;
  name: string;
  email?: string | null;
  phoneMasked?: string | null;
  role: Role;
  step: number;
  internal: boolean;
  otpChannel: 'email' | 'sms';
  state: SignerState;
  signedAt?: string | null;
  nextReminderAt?: string | null;
  remindersSent: number;
  link?: string | null;
  replacedBy?: string | null;
}
export interface Field {
  id: string;
  kind: FieldKind;
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  signerId: string;
  required: boolean;
  label?: string | null;
  filled?: boolean;
}
export interface Doc {
  fileUrn: string;
  version: number;
  name: string;
  pages: number;
  sha256?: string;
  converted?: boolean;
  copied?: boolean;
  sourceFileUrn?: string | null;
  lockId?: string | null;
}
export interface Evidence {
  signedFileUrn: string;
  proofFileUrn: string;
  proofJsonFileUrn?: string;
  sha256: string;
  signedSha256?: string;
  sealedAt?: string;
  seal?: { subject: string; mode: 'custom' | 'self-signed'; timestamped: boolean };
  retainedUntil: string;
  copies?: Array<{ name: string; role: Role; status: string; sentAt: string | null }>;
  signers: Array<{
    name: string;
    internal?: boolean;
    identity: string;
    ip?: string;
    signedAt: string;
    consentAt?: string;
    readThrough?: boolean;
  }>;
}
export interface Reminders {
  firstAfterDays: number;
  everyDays: number;
  maxCount: number;
}
export interface Summary {
  id: string;
  urn: string;
  title: string;
  subtitle?: string | null;
  status: Status;
  senderId: string;
  order?: 'sequential' | 'parallel' | 'stepped';
  signers: Signer[];
  progress: { signed: number; required: number; currentStep?: number | null };
  overdue?: boolean;
  amount?: { amount: number; currency: string } | null;
  createdAt: string;
  sentAt?: string | null;
  dueAt?: string | null;
  closedAt?: string | null;
  myTurn?: boolean;
  origin?: { urn: string; label?: string } | null;
}
export interface SignRequest extends Summary {
  level: string;
  message?: { subject: string; body: string };
  reminders: Reminders;
  document: Doc;
  fields?: Field[];
  evidence?: Evidence | null;
}
export interface Page {
  items: Summary[];
  counts: { toSign: number; pending: number; completed: number; failed: number; drafts: number };
  nextCursor: string | null;
}
export interface JournalItem {
  id: string;
  at: string;
  type: string;
  actor: { kind: string; name?: string };
  ip?: string | null;
  detail?: Record<string, unknown>;
}
export interface Config {
  canSend: boolean;
  signsForCompany: boolean;
  ceiling?: { amount: number; currency: string } | null;
  levels: Array<{ level: string; available: boolean; default?: boolean; note?: string }>;
  otpChannels: Array<'email' | 'sms'>;
  languages: { offered: string[]; default: string };
  defaults: { reminders: Reminders; validityDays: number };
  messageTemplates: Array<{ id: string; name: string; subject: string; body: string }>;
  apps: { docs?: boolean; mail?: boolean; tasks?: boolean; crm?: boolean; chat?: boolean };
}

// ---- API access: every query key starts with `sign` ----

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export function useSign() {
  const api = useApi('sign');
  return useMemo(() => {
    async function send<T>(method: Method, path: string, body?: unknown): Promise<T> {
      if (method === 'GET') return api.get<T>(path);
      if (method === 'POST') return api.post<T>(path, body);
      if (method === 'PUT') return api.put<T>(path, body);
      if (method === 'PATCH') return api.patch<T>(path, body);
      return api.del<T>(path);
    }
    return { send };
  }, [api]);
}

export function useGet<T>(path: string | null, options: { enabled?: boolean; refetchMs?: number } = {}) {
  const sign = useSign();
  return useQuery({
    queryKey: ['sign', path],
    queryFn: () => sign.send<T>('GET', path as string),
    enabled: path !== null && options.enabled !== false,
    refetchInterval: options.refetchMs,
  });
}

/** A write, then every `sign` query is read again. */
export function useAct<T = unknown, V = unknown>(
  method: Method,
  path: string | ((v: V) => string),
  body?: (v: V) => unknown,
) {
  const sign = useSign();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: V) =>
      sign.send<T>(method, typeof path === 'function' ? path(v) : path, body ? body(v) : v),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sign'] }),
  });
}

const REASONS: Record<string, string> = {
  'step-up-required': 'Confirmez avec votre passkey pour signer.',
  'ceiling-exceeded': "Le montant dépasse ce que vous pouvez signer pour l'entreprise.",
  'level-unavailable': "Ce niveau de signature n'est pas encore disponible.",
  'too-soon': 'Un rappel a déjà été envoyé il y a moins de dix minutes.',
  'not-ready': "La demande n'est pas prête à être envoyée.",
  frozen:
    'Ce fichier est figé par une demande déjà signée : choisissez la copie signée ou une nouvelle version.',
  'not-a-pdf': 'Seul un PDF peut être signé (sans Docs, aucune conversion).',
};

export function errorText(err: unknown): string {
  if (err instanceof ApiError) {
    const b = err.body as
      | { message?: string | string[]; code?: string; problems?: string[] }
      | string
      | undefined;
    if (typeof b === 'object' && b?.code && REASONS[b.code]) {
      const extra = b.problems?.length ? ` (${b.problems.map(problemText).join(' ; ')})` : '';
      return `${REASONS[b.code]}${extra}`;
    }
    const m = typeof b === 'string' ? b : b?.message;
    return `${Array.isArray(m) ? m.join(' ; ') : (m ?? 'Erreur')} (${err.status})`;
  }
  return err instanceof Error ? err.message : String(err);
}

function problemText(p: string): string {
  if (p === 'no-signer') return 'aucun signataire';
  if (p === 'past-deadline') return 'la date limite est passée';
  if (p.startsWith('no-signature-field:')) return `${p.slice(19)} n'a pas de champ Signature`;
  return p;
}

export function ErrorLine({ error }: { error: unknown }) {
  return error ? (
    <p className="tk-error" role="alert">
      {errorText(error)}
    </p>
  ) : null;
}

// ---- words and formats ----

export const STATUS_LABEL: Record<Status, string> = {
  draft: 'Brouillon',
  sent: 'Envoyée',
  in_progress: 'En cours',
  signed: 'Signée',
  refused: 'Refusée',
  expired: 'Expirée',
  cancelled: 'Annulée',
};
export const SIGNER_LABEL: Record<SignerState, string> = {
  waiting: 'Pas encore à son tour',
  notified: 'Pas encore ouvert',
  opened: 'Ouvert, pas encore signé',
  signed: 'Signé',
  reviewed: 'Relu',
  refused: 'Refusé',
  unavailable: 'Compte désactivé',
  replaced: 'Remplacé',
  informed: 'Copie envoyée',
};
export const ROLE_LABEL: Record<Role, string> = {
  signer: 'Signataire',
  reviewer: 'Relecteur',
  copy: 'Destinataire de copie',
};
export const KIND_LABEL: Record<FieldKind, string> = {
  signature: 'Signature',
  initials: 'Paraphe',
  date: 'Date',
  name: 'Nom',
  text: 'Texte libre',
  checkbox: 'Case à cocher',
  attachment: 'Pièce jointe',
};
export const IDENTITY_LABEL: Record<string, string> = {
  'link-and-code-mail': 'Lien et code reçu par mail',
  'link-and-code-sms': 'Lien et code reçu par SMS',
  'account-and-passkey': 'Compte Tunako et passkey',
};

export const initials = (name: string) =>
  name
    .split(/[\s.@]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase())
    .join('');

export function Avatar({ name, size = 28 }: { name: string; size?: number }) {
  return (
    <span
      className="sg-avatar"
      style={{ width: size, height: size, fontSize: size * 0.38 }}
      aria-hidden="true"
    >
      {initials(name)}
    </span>
  );
}

export const day = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
export const dateTime = (iso?: string | null) =>
  iso
    ? new Date(iso).toLocaleString('fr-FR', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '—';

export function inDays(iso?: string | null): string {
  if (!iso) return '';
  const d = Math.round((new Date(iso).getTime() - Date.now()) / 86_400_000);
  return d >= 0 ? `dans ${d} jour${d > 1 ? 's' : ''}` : `il y a ${-d} jour${d < -1 ? 's' : ''}`;
}

export const money = (m?: { amount: number; currency: string } | null) =>
  m ? new Intl.NumberFormat('fr-FR', { style: 'currency', currency: m.currency }).format(m.amount) : '';

/** A state badge: the state is always written, colour only supports it. */
export function Badge({
  tone,
  children,
}: {
  tone: 'info' | 'ok' | 'warn' | 'bad' | 'plain';
  children: ReactNode;
}) {
  return <span className={`sg-badge sg-badge--${tone}`}>{children}</span>;
}

export function signerTone(s: SignerState): 'info' | 'ok' | 'warn' | 'bad' | 'plain' {
  if (s === 'signed' || s === 'reviewed' || s === 'informed') return 'ok';
  if (s === 'opened') return 'info';
  if (s === 'refused' || s === 'unavailable') return 'bad';
  return 'plain';
}

export function statusTone(s: Status): 'info' | 'ok' | 'warn' | 'bad' | 'plain' {
  if (s === 'signed') return 'ok';
  if (s === 'refused' || s === 'expired' || s === 'cancelled') return 'bad';
  if (s === 'draft') return 'plain';
  return 'info';
}

/** The Drive file behind a URN, as a link into Drive. */
export const fileId = (urn: string) => urn.split(':').slice(-1)[0];

/** Escape closes the dialog it is called from. */
export function useEscape(onClose: () => void) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, [onClose]);
}

/** A dialog the keyboard can leave (Escape) and the focus stays in. */
export function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  useEscape(onClose);
  return (
    <div className="sg-modal">
      <div className="sg-modal__card" role="dialog" aria-modal="true" aria-label={title}>
        <div className="sg-modal__head">
          <h2>{title}</h2>
          <button type="button" className="tk-btn tk-btn--ghost" onClick={onClose} aria-label="Fermer">
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
