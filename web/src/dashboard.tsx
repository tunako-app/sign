import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { CancelModal, RemindModal } from './detail';
import {
  Avatar,
  Badge,
  type Config,
  day,
  ErrorLine,
  inDays,
  type Page,
  ROLE_LABEL,
  SIGNER_LABEL,
  type Signer,
  STATUS_LABEL,
  type Status,
  type Summary,
  signerTone,
  statusTone,
  useAct,
  useGet,
} from './lib';

const TABS = [
  ['to-sign', 'À signer par moi', 'toSign'],
  ['pending', 'En attente', 'pending'],
  ['completed', 'Terminées', 'completed'],
  ['failed', 'Refusées et expirées', 'failed'],
  ['drafts', 'Brouillons', 'drafts'],
] as const;

const PERIODS: Record<string, number> = { '': 0, '7': 7, '30': 30, '90': 90 };

/** "Mes demandes": one list for every tab, the counters come from the same call. */
export function Dashboard() {
  const [params, setParams] = useSearchParams();
  const view = params.get('view') ?? 'pending';
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [period, setPeriod] = useState('');
  const since = PERIODS[period] ? new Date(Date.now() - PERIODS[period] * 86_400_000).toISOString() : '';
  const query = new URLSearchParams({ view, limit: '50' });
  if (q.trim()) query.set('q', q.trim());
  if (status) query.set('status', status);
  if (since) query.set('since', since);
  const list = useGet<Page>(`/api/requests?${query}`, { refetchMs: 20_000 });
  const cfg = useGet<Config>('/api/config');
  const items = list.data?.items ?? [];
  const counts = list.data?.counts;
  const [remind, setRemind] = useState<Summary | null>(null);
  const [cancel, setCancel] = useState<Summary | null>(null);
  const del = useAct<void, string>('DELETE', (id) => `/api/requests/${id}`);

  return (
    <div className="sg-page">
      <h1 className="sg-h1">Mes demandes de signature</h1>
      <p className="sg-sub">Les documents que vous avez envoyés et ceux qui attendent votre signature.</p>
      <div role="tablist" aria-label="Demandes" className="sg-tabs">
        {TABS.map(([v, label, key]) => (
          <button
            key={v}
            type="button"
            role="tab"
            id={`tab-${v}`}
            aria-selected={view === v}
            aria-controls="panel"
            className="sg-tab"
            onClick={() => setParams({ view: v })}
          >
            {label} <span className="sg-count">{counts?.[key] ?? 0}</span>
          </button>
        ))}
      </div>
      <div className="sg-filters" role="search">
        <div className="sg-filters__q">
          <label className="sg-label" htmlFor="q">
            Rechercher une demande
          </label>
          <input
            id="q"
            className="tk-input"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Signataire, titre ou statut"
          />
        </div>
        <div>
          <label className="sg-label" htmlFor="st">
            État
          </label>
          <select id="st" className="tk-input" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Tous les états</option>
            {(Object.keys(STATUS_LABEL) as Status[]).map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="sg-label" htmlFor="pe">
            Envoyée
          </label>
          <select id="pe" className="tk-input" value={period} onChange={(e) => setPeriod(e.target.value)}>
            <option value="">Toute période</option>
            <option value="7">7 derniers jours</option>
            <option value="30">30 derniers jours</option>
            <option value="90">90 derniers jours</option>
          </select>
        </div>
        <span className="sg-sub" role="status">
          {items.length} demande{items.length > 1 ? 's' : ''}
        </span>
      </div>
      <ErrorLine error={list.error} />
      <div id="panel" role="tabpanel" aria-labelledby={`tab-${view}`}>
        {items.length === 0 ? (
          <p className="sg-empty">
            {view === 'to-sign' ? 'Rien à signer pour le moment.' : 'Aucune demande ici.'}{' '}
            {cfg.data?.canSend && view !== 'to-sign' && <Link to="/new">Créer une demande</Link>}
          </p>
        ) : (
          <table className="sg-table">
            <thead>
              <tr>
                <th scope="col">Document</th>
                <th scope="col">Signataires et état de chacun</th>
                <th scope="col">Envoyée le</th>
                <th scope="col">Date limite</th>
                <th scope="col">État</th>
                <th scope="col">
                  <span className="tk-sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <Row
                  key={r.id}
                  r={r}
                  view={view}
                  onRemind={() => setRemind(r)}
                  onCancel={() => setCancel(r)}
                  onDelete={() =>
                    window.confirm('Supprimer ce brouillon ? Le verrou Drive est levé.') && del.mutate(r.id)
                  }
                />
              ))}
            </tbody>
          </table>
        )}
      </div>
      <p className="sg-sub">
        L'état de chaque signataire est écrit en toutes lettres. « Relancer » envoie un rappel avec votre
        message, « Annuler » invalide les liens et lève le verrou Drive, « Ouvrir » affiche le détail et le
        journal.
      </p>
      {remind && <RemindModal r={remind} onClose={() => setRemind(null)} />}
      {cancel && <CancelModal r={cancel} onClose={() => setCancel(null)} />}
    </div>
  );
}

function Who({ s, internalLabel }: { s: Signer; internalLabel?: string }) {
  return (
    <li className="sg-who">
      <Avatar name={s.name} size={24} />
      <strong>{s.name}</strong>
      <small>
        {s.role !== 'signer' ? `${ROLE_LABEL[s.role].toLowerCase()}, ` : s.internal ? '' : 'externe, '}
        {s.role === 'copy' ? 'sans étape' : `étape ${s.step}`}
        {internalLabel}
      </small>
      <Badge tone={signerTone(s.state)}>
        {s.state === 'signed' ? `✓ ${SIGNER_LABEL.signed}` : SIGNER_LABEL[s.state]}
      </Badge>
    </li>
  );
}

function Row({
  r,
  view,
  onRemind,
  onCancel,
  onDelete,
}: {
  r: Summary;
  view: string;
  onRemind: () => void;
  onCancel: () => void;
  onDelete: () => void;
}) {
  const live = r.status === 'sent' || r.status === 'in_progress';
  return (
    <tr>
      <th scope="row" className="sg-doc">
        <Link to={r.status === 'draft' ? `/new/${r.id}` : `/requests/${r.id}`}>{r.title}</Link>
        {r.subtitle && <small>{r.subtitle}</small>}
        {r.overdue && (
          <small className="sg-late">
            <Badge tone="warn">! En retard</Badge>
          </small>
        )}
      </th>
      <td>
        <ul className="sg-whos">
          {r.signers
            .filter((s) => s.state !== 'replaced')
            .map((s) => (
              <Who key={s.id} s={s} />
            ))}
        </ul>
        {r.status !== 'draft' && r.progress.required > 0 && (
          <small className="sg-sub">
            {r.progress.signed} sur {r.progress.required} ont signé
          </small>
        )}
      </td>
      <td>{day(r.sentAt ?? r.createdAt)}</td>
      <td>
        {r.dueAt ? (
          <>
            {day(r.dueAt)}
            {live && <small className="sg-sub"> {inDays(r.dueAt)}</small>}
          </>
        ) : (
          '—'
        )}
      </td>
      <td>
        <Badge tone={statusTone(r.status)}>{STATUS_LABEL[r.status]}</Badge>
      </td>
      <td className="sg-rowact">
        <div>
          {view === 'to-sign' && (
            <Link className="tk-btn tk-btn--primary" to={`/requests/${r.id}/sign`}>
              Signer
            </Link>
          )}
          {live && view !== 'to-sign' && (
            <>
              <button type="button" className="tk-btn" onClick={onRemind}>
                Relancer
              </button>
              <button type="button" className="tk-btn" onClick={onCancel}>
                Annuler
              </button>
            </>
          )}
          {r.status === 'draft' ? (
            <>
              <Link className="tk-btn tk-btn--primary" to={`/new/${r.id}`}>
                Reprendre
              </Link>
              <button type="button" className="tk-btn" onClick={onDelete}>
                Supprimer
              </button>
            </>
          ) : (
            view !== 'to-sign' && (
              <Link className="tk-btn tk-btn--primary" to={`/requests/${r.id}`}>
                Ouvrir
              </Link>
            )
          )}
        </div>
      </td>
    </tr>
  );
}
