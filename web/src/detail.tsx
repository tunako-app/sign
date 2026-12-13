import { urnToUrl } from '@tunako/contracts/urn';
import { RefChip, useConfig, useUser } from '@tunako/react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  Avatar,
  Badge,
  type Config,
  dateTime,
  day,
  ErrorLine,
  type Evidence,
  IDENTITY_LABEL,
  inDays,
  type JournalItem,
  Modal,
  money,
  ROLE_LABEL,
  SIGNER_LABEL,
  type Signer,
  type SignRequest,
  STATUS_LABEL,
  type Summary,
  signerTone,
  statusTone,
  useAct,
  useGet,
} from './lib';

export function RemindModal({ r, onClose }: { r: Summary; onClose: () => void }) {
  const [message, setMessage] = useState('');
  const act = useAct<{ reminded: string[] }, string>('POST', `/api/requests/${r.id}/remind`, (m) =>
    m ? { message: m } : {},
  );
  return (
    <Modal title="Relancer les signataires" onClose={onClose}>
      <p>Un mail part maintenant, depuis votre adresse, avec le même lien, à ceux dont c'est le tour.</p>
      <label className="sg-label" htmlFor="rm-msg">
        Votre message, facultatif
      </label>
      <textarea
        id="rm-msg"
        className="tk-input"
        rows={4}
        value={message}
        onChange={(e) => setMessage(e.target.value)}
      />
      <ErrorLine error={act.error} />
      {act.data && (
        <p className="sg-ok" role="status">
          {act.data.reminded.length} personne(s) relancée(s).
        </p>
      )}
      <div className="sg-actions">
        <button type="button" className="tk-btn" onClick={onClose}>
          Fermer
        </button>
        <button
          type="button"
          className="tk-btn tk-btn--primary"
          disabled={act.isPending || !!act.data}
          onClick={() => act.mutate(message)}
        >
          Relancer
        </button>
      </div>
    </Modal>
  );
}

export function CancelModal({ r, onClose }: { r: Summary; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const act = useAct<unknown, string>('POST', `/api/requests/${r.id}/cancel`, (m) =>
    m ? { reason: m } : {},
  );
  return (
    <Modal title="Annuler la demande" onClose={onClose}>
      <p>
        Les liens cessent de fonctionner, le verrou Drive est levé, les signataires en attente sont prévenus.
        Rien n'est signé ni supprimé.
      </p>
      <label className="sg-label" htmlFor="ca-msg">
        Motif, facultatif
      </label>
      <textarea
        id="ca-msg"
        className="tk-input"
        rows={3}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
      <ErrorLine error={act.error} />
      <div className="sg-actions">
        <button type="button" className="tk-btn" onClick={onClose}>
          Retour
        </button>
        <button
          type="button"
          className="tk-btn tk-btn--danger"
          disabled={act.isPending}
          onClick={() => act.mutate(reason, { onSuccess: onClose })}
        >
          Annuler la demande
        </button>
      </div>
    </Modal>
  );
}

function ReplaceModal({ r, s, onClose }: { r: SignRequest; s: Signer; onClose: () => void }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const act = useAct<unknown, void>('POST', `/api/requests/${r.id}/signers/${s.id}/replace`, () => ({
    name,
    email,
    role: s.role,
    step: s.step,
  }));
  return (
    <Modal title={`Remplacer ${s.name}`} onClose={onClose}>
      <p>
        L'ancien lien est invalidé tout de suite. La nouvelle personne reçoit le sien, avec les mêmes champs.
      </p>
      <label className="sg-label" htmlFor="rp-n">
        Nom complet
      </label>
      <input id="rp-n" className="tk-input" value={name} onChange={(e) => setName(e.target.value)} />
      <label className="sg-label" htmlFor="rp-e">
        Adresse mail
      </label>
      <input
        id="rp-e"
        className="tk-input"
        type="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
      />
      <ErrorLine error={act.error} />
      <div className="sg-actions">
        <button type="button" className="tk-btn" onClick={onClose}>
          Retour
        </button>
        <button
          type="button"
          className="tk-btn tk-btn--primary"
          disabled={!name || !email || act.isPending}
          onClick={() => act.mutate(undefined, { onSuccess: onClose })}
        >
          Remplacer
        </button>
      </div>
    </Modal>
  );
}

const JOURNAL: Record<string, string> = {
  'request.created': 'Demande créée',
  'document.frozen': 'Document figé dans Drive',
  'request.sent': 'Demande envoyée',
  'signer.notified': 'Invitation envoyée',
  'signer.opened': 'Lien ouvert',
  'code.sent': 'Code à usage unique envoyé',
  'code.failed': 'Code erroné',
  'signer.verified': 'Identité vérifiée par le code',
  'signer.signed': 'Signature apposée',
  'signer.reviewed': 'Relecture rendue',
  'signer.refused': 'Signature refusée',
  'reminder.sent': 'Rappel envoyé',
  'signer.replaced': 'Signataire remplacé',
  'request.cancelled': 'Demande annulée',
  'request.expired': 'Demande expirée',
  'request.completed': 'Document signé et scellé',
  'request.updated': 'Demande modifiée',
  'evidence.read': 'Preuve consultée',
  'task.created': "Tâche créée pour l'émetteur",
};

/** The follow-up of one request: the steps with the state of each person, the journal, and once signed the document and its proof. */
export function Detail() {
  const { id } = useParams();
  const nav = useNavigate();
  const user = useUser();
  const cfg = useConfig();
  const req = useGet<SignRequest>(`/api/requests/${id}`, { refetchMs: 15_000 });
  const conf = useGet<Config>('/api/config');
  const journal = useGet<{ items: JournalItem[] }>(`/api/requests/${id}/journal?limit=100`, {
    refetchMs: 15_000,
  });
  const [modal, setModal] = useState<'remind' | 'cancel' | { replace: Signer } | null>(null);
  const r = req.data;
  if (req.isError)
    return (
      <div className="sg-page">
        <ErrorLine error={req.error} />
      </div>
    );
  if (!r)
    return (
      <div className="sg-page" aria-busy="true">
        Chargement…
      </div>
    );
  const mine = r.senderId === user.id;
  const live = r.status === 'sent' || r.status === 'in_progress';
  const steps = [
    ...new Set(r.signers.filter((s) => s.role !== 'copy' && s.state !== 'replaced').map((s) => s.step)),
  ].sort((a, b) => a - b);
  const copies = r.signers.filter((s) => s.role === 'copy');
  const me = r.signers.find(
    (s) => s.userId === user.id && s.role !== 'copy' && ['notified', 'opened'].includes(s.state),
  );
  const driveUrl = (urn: string) => urnToUrl(urn, cfg.apps.drive ?? '');

  return (
    <div className="sg-page">
      <p className="sg-crumb">
        <Link to="/">Mes demandes</Link> ›
      </p>
      <div className="sg-head">
        <div>
          <h1 className="sg-h1">{r.title}</h1>
          <p className="sg-sub">
            <Badge tone={statusTone(r.status)}>{STATUS_LABEL[r.status]}</Badge> {r.subtitle ?? ''}{' '}
            {r.amount ? `· ${money(r.amount)}` : ''} · envoyée {day(r.sentAt ?? r.createdAt)}
            {r.dueAt && ` · limite ${day(r.dueAt)} ${live ? inDays(r.dueAt) : ''}`}
          </p>
        </div>
        <div className="sg-actions">
          {me && (
            <Link className="tk-btn tk-btn--primary" to={`/requests/${r.id}/sign`}>
              {me.role === 'reviewer' ? 'Relire' : 'Signer'}
            </Link>
          )}
          {mine && live && (
            <>
              <button type="button" className="tk-btn" onClick={() => setModal('remind')}>
                Relancer
              </button>
              <button type="button" className="tk-btn" onClick={() => setModal('cancel')}>
                Annuler
              </button>
            </>
          )}
          {mine && r.status === 'draft' && (
            <Link className="tk-btn tk-btn--primary" to={`/new/${r.id}`}>
              Reprendre le brouillon
            </Link>
          )}
        </div>
      </div>

      <section className="sg-card" aria-labelledby="doc">
        <h2 id="doc" className="sg-h2">
          Document
        </h2>
        <p>
          <strong>{r.document.name}</strong> <Badge tone="ok">🔒 Version {r.document.version} figée</Badge>{' '}
          {r.document.converted && <Badge tone="info">Convertie en PDF</Badge>}{' '}
          {r.document.copied && <Badge tone="plain">Copie dans votre espace</Badge>}
        </p>
        <p className="sg-sub">
          {r.document.pages} pages. Empreinte SHA-256 :{' '}
          <code>{r.document.sha256 ?? 'calculée par Drive'}</code>. <RefChip urn={r.document.fileUrn} />
        </p>
        {r.origin && (
          <p className="sg-sub">
            Demande faite depuis : <RefChip urn={r.origin.urn} />
          </p>
        )}
      </section>

      <section className="sg-card" aria-labelledby="circuit">
        <h2 id="circuit" className="sg-h2">
          Circuit de signature
        </h2>
        <ol className="sg-timeline">
          {steps.map((s, i) => (
            <li key={s}>
              <h3>
                <span className="sg-steps__n">{i + 1}</span> Étape {i + 1}
              </h3>
              <ul className="sg-whos">
                {r.signers
                  .filter((p) => p.step === s && p.role !== 'copy')
                  .map((p) => (
                    <li key={p.id} className="sg-who" data-replaced={p.state === 'replaced'}>
                      <Avatar name={p.name} size={28} />
                      <strong>{p.name}</strong>
                      <small>
                        {ROLE_LABEL[p.role]}
                        {p.internal ? ', annuaire' : ', externe'}
                        {p.email ? `, ${p.email}` : ''}
                      </small>
                      <Badge tone={signerTone(p.state)}>
                        {p.state === 'signed'
                          ? `✓ ${SIGNER_LABEL.signed} le ${dateTime(p.signedAt)}`
                          : SIGNER_LABEL[p.state]}
                      </Badge>
                      {mine &&
                        live &&
                        p.state !== 'signed' &&
                        p.state !== 'reviewed' &&
                        p.state !== 'replaced' && (
                          <>
                            {p.link && (
                              <button
                                type="button"
                                className="tk-btn tk-btn--small"
                                onClick={() => navigator.clipboard?.writeText(p.link as string)}
                              >
                                Copier le lien
                              </button>
                            )}
                            <button
                              type="button"
                              className="tk-btn tk-btn--small"
                              onClick={() => setModal({ replace: p })}
                            >
                              Remplacer
                            </button>
                          </>
                        )}
                      {p.nextReminderAt && live && (
                        <small className="sg-sub">prochain rappel {day(p.nextReminderAt)}</small>
                      )}
                    </li>
                  ))}
              </ul>
            </li>
          ))}
        </ol>
        {copies.length > 0 && (
          <p className="sg-sub">
            Copie, sans étape :{' '}
            {copies.map((c) => `${c.name}${c.state === 'informed' ? ' (envoyée)' : ''}`).join(', ')}
          </p>
        )}
        {conf.data && !conf.data.apps.mail && mine && live && (
          <p className="sg-note">Mail n'est pas activé : copiez les liens et envoyez-les vous-même.</p>
        )}
      </section>

      {r.evidence && <EvidenceBlock r={r} evidence={r.evidence} driveUrl={driveUrl} />}

      <section className="sg-card" aria-labelledby="jr">
        <h2 id="jr" className="sg-h2">
          Journal
        </h2>
        <ol className="sg-journal">
          {(journal.data?.items ?? []).map((j) => (
            <li key={j.id}>
              <time dateTime={j.at}>{dateTime(j.at)}</time> <strong>{JOURNAL[j.type] ?? j.type}</strong>{' '}
              <span className="sg-sub">
                {j.actor.name ?? ''}
                {j.detail && typeof j.detail.signer === 'string' ? ` · ${j.detail.signer}` : ''}
                {j.detail && typeof j.detail.reason === 'string' ? ` · « ${j.detail.reason} »` : ''}
                {j.ip ? ` · ${j.ip}` : ''}
              </span>
            </li>
          ))}
        </ol>
      </section>

      {modal === 'remind' && <RemindModal r={r} onClose={() => setModal(null)} />}
      {modal === 'cancel' && <CancelModal r={r} onClose={() => setModal(null)} />}
      {modal && typeof modal === 'object' && (
        <ReplaceModal r={r} s={modal.replace} onClose={() => setModal(null)} />
      )}
      <button type="button" className="tk-btn tk-btn--ghost" hidden onClick={() => nav('/')}>
        .
      </button>
    </div>
  );
}

function EvidenceBlock({
  r,
  evidence,
  driveUrl,
}: {
  r: SignRequest;
  evidence: Evidence;
  driveUrl: (urn: string) => string;
}) {
  return (
    <section className="sg-card" aria-labelledby="ev">
      <h2 id="ev" className="sg-h2">
        Document signé et preuve
      </h2>
      <p>
        <a className="tk-btn tk-btn--primary" href={driveUrl(evidence.signedFileUrn)}>
          Ouvrir le PDF signé dans Drive
        </a>{' '}
        <a className="tk-btn" href={driveUrl(evidence.proofFileUrn)}>
          Dossier de preuve (PDF)
        </a>{' '}
        {evidence.proofJsonFileUrn && (
          <a className="tk-btn" href={driveUrl(evidence.proofJsonFileUrn)}>
            Preuve (JSON)
          </a>
        )}
      </p>
      <dl className="sg-dl">
        <dt>PDF signé</dt>
        <dd>
          PAdES, scellé par {evidence.seal?.subject ?? '—'}{' '}
          {evidence.seal?.mode === 'self-signed' &&
            '(certificat auto-signé : un lecteur PDF affiche « identité inconnue », jamais « modifié »)'}
        </dd>
        <dt>Horodatage</dt>
        <dd>
          {evidence.seal?.timestamped
            ? 'Autorité d’horodatage (RFC 3161)'
            : `Date du serveur : ${dateTime(evidence.sealedAt)}`}
        </dd>
        <dt>Empreinte du document figé</dt>
        <dd>
          <code>{evidence.sha256}</code>
        </dd>
        <dt>Empreinte du PDF signé</dt>
        <dd>
          <code>{evidence.signedSha256}</code>
        </dd>
        <dt>Conservation de la preuve</dt>
        <dd>jusqu'au {day(evidence.retainedUntil)}</dd>
      </dl>
      <table className="sg-table">
        <caption className="tk-sr-only">Table de la preuve</caption>
        <thead>
          <tr>
            <th scope="col">Signataire</th>
            <th scope="col">Identification</th>
            <th scope="col">Adresse IP</th>
            <th scope="col">Signé le</th>
            <th scope="col">Consentement</th>
          </tr>
        </thead>
        <tbody>
          {evidence.signers.map((s) => (
            <tr key={s.name + s.signedAt}>
              <th scope="row">{s.name}</th>
              <td>{IDENTITY_LABEL[s.identity] ?? s.identity}</td>
              <td>{s.ip ?? '—'}</td>
              <td>{dateTime(s.signedAt)}</td>
              <td>
                {dateTime(s.consentAt)}
                {s.readThrough ? ', document lu en entier' : ''}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {evidence.copies && evidence.copies.length > 0 && (
        <>
          <h3 className="sg-h3">Copies envoyées</h3>
          <ul className="sg-list">
            {evidence.copies.map((c) => (
              <li key={c.name}>
                {c.name} <small>{ROLE_LABEL[c.role]}</small>{' '}
                <Badge tone={c.status === 'sent' ? 'ok' : 'warn'}>
                  {c.status === 'sent' ? '✓ Envoyée' : c.status === 'failed' ? 'Échec' : 'En file'}
                </Badge>
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="sg-sub">
        Le PDF signé et la preuve sont dans Drive, à côté du document source, avec ses droits. Drive demande
        une confirmation avant de les supprimer ({r.document.name}).
      </p>
    </section>
  );
}
