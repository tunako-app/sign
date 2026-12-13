import { useEffect, useState } from 'react';
import { dateTime, ErrorLine, type JournalItem, type Reminders, useAct, useGet } from './lib';

interface Settings {
  reminders: Reminders;
  validityDays: number;
  defaultLevel: string;
  languages: { offered: string[]; default: string };
  proofRetentionYears: number;
  messageTemplates: Array<{ id: string; name: string; subject: string; body: string }>;
  smsGateway: { enabled: boolean; baseUrl: string; from?: string; apiKeySet?: boolean } | null;
  sealing: {
    timestampAuthorityUrl: string | null;
    status?: { mode: string; subject: string; validUntil?: string };
  };
}
interface Right {
  userId: string;
  name: string;
  canSend: boolean;
  signsForCompany: boolean;
  ceiling?: { amount: number; currency: string } | null;
}
interface ExportJob {
  id: string;
  status: string;
  requestCount?: number;
  fileUrn?: string | null;
  error?: string | null;
  createdAt: string;
}

const LANGS: Array<[string, string]> = [
  ['fr', 'Français'],
  ['en', 'English'],
  ['de', 'Deutsch'],
  ['es', 'Español'],
  ['it', 'Italiano'],
];

/** Administration (SIG-055, SIG-057): rights, levels, reminders, retention, languages, SMS, seal, audit, exports. */
export function Admin() {
  const s = useGet<Settings>('/api/admin/settings');
  const [form, setForm] = useState<Settings | null>(null);
  const [key, setKey] = useState('');
  const save = useAct<Settings, Settings>('PUT', '/api/admin/settings', (v) => v);
  useEffect(() => {
    if (s.data && !form) setForm(s.data);
  }, [s.data, form]);
  if (s.isError)
    return (
      <div className="sg-page">
        <p className="tk-error" role="alert">
          Réservé aux administrateurs.
        </p>
      </div>
    );
  if (!form)
    return (
      <div className="sg-page" aria-busy="true">
        Chargement…
      </div>
    );
  const set = (p: Partial<Settings>) => setForm({ ...form, ...p });
  const gateway = form.smsGateway ?? { enabled: false, baseUrl: '' };

  return (
    <div className="sg-page">
      <h1 className="sg-h1">Administration de Sign</h1>
      <p className="sg-sub">
        Sign est inclus, sans limite par enveloppe ni par siège. Les réglages s'appliquent aux demandes
        envoyées à partir de maintenant.
      </p>
      <nav aria-label="Sections" className="sg-subnav">
        {[
          'droits',
          'niveaux',
          'rappels',
          'conservation',
          'langues',
          'sms',
          'cachet',
          'journal',
          'exports',
        ].map((a) => (
          <a key={a} href={`#${a}`}>
            {a[0].toUpperCase() + a.slice(1)}
          </a>
        ))}
      </nav>
      <Rights />
      <section className="sg-card" id="niveaux" aria-labelledby="lv">
        <h2 id="lv" className="sg-h2">
          Niveaux de signature
        </h2>
        <ul className="sg-list">
          <li>
            Simple <span className="sg-badge sg-badge--ok">✓ disponible</span> (par défaut)
          </li>
          <li>
            Avancée <span className="sg-badge sg-badge--plain">V2</span> : identité vérifiée par un
            prestataire intégré
          </li>
          <li>
            Qualifiée <span className="sg-badge sg-badge--plain">Plus tard</span> : quand un partenaire sera
            signé
          </li>
        </ul>
      </section>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate({
            ...form,
            smsGateway: form.smsGateway
              ? ({ ...form.smsGateway, ...(key ? { apiKey: key } : {}) } as never)
              : null,
          });
          setKey('');
        }}
      >
        <section className="sg-card" id="rappels" aria-labelledby="rp">
          <h2 id="rp" className="sg-h2">
            Rappels et durée de validité
          </h2>
          <div className="sg-grid3">
            <Num
              id="a"
              label="Premier rappel après (jours)"
              v={form.reminders.firstAfterDays}
              on={(n) => set({ reminders: { ...form.reminders, firstAfterDays: n } })}
              min={1}
              max={30}
            />
            <Num
              id="b"
              label="Puis tous les (jours)"
              v={form.reminders.everyDays}
              on={(n) => set({ reminders: { ...form.reminders, everyDays: n } })}
              min={1}
              max={30}
            />
            <Num
              id="c"
              label="Rappels au plus (0 : aucun)"
              v={form.reminders.maxCount}
              on={(n) => set({ reminders: { ...form.reminders, maxCount: n } })}
              min={0}
              max={20}
            />
            <Num
              id="d"
              label="Durée de validité par défaut (jours)"
              v={form.validityDays}
              on={(n) => set({ validityDays: n })}
              min={1}
              max={365}
            />
          </div>
        </section>
        <section className="sg-card" id="conservation" aria-labelledby="co">
          <h2 id="co" className="sg-h2">
            Conservation de la preuve
          </h2>
          <Num
            id="e"
            label="Années de conservation du dossier de preuve"
            v={form.proofRetentionYears}
            on={(n) => set({ proofRetentionYears: n })}
            min={1}
            max={50}
          />
          <p className="sg-sub">
            10 ans par défaut. Jamais inférieure à la rétention du document dans Drive. Relever la durée
            prolonge les verrous ; l'abaisser ne vaut que pour les nouvelles demandes.
          </p>
        </section>
        <section className="sg-card" id="langues" aria-labelledby="la">
          <h2 id="la" className="sg-h2">
            Langues de la page de signature
          </h2>
          <fieldset className="sg-fieldset">
            <legend className="tk-sr-only">Langues proposées</legend>
            {LANGS.map(([c, n]) => (
              <label key={c} className="sg-check">
                <input
                  type="checkbox"
                  checked={form.languages.offered.includes(c)}
                  onChange={(e) => {
                    const offered = e.target.checked
                      ? [...form.languages.offered, c]
                      : form.languages.offered.filter((x) => x !== c);
                    if (offered.length)
                      set({
                        languages: {
                          offered,
                          default: offered.includes(form.languages.default)
                            ? form.languages.default
                            : offered[0],
                        },
                      });
                  }}
                />
                {n}
              </label>
            ))}
          </fieldset>
          <label className="sg-label" htmlFor="ld">
            Langue par défaut
          </label>
          <select
            id="ld"
            className="tk-input"
            value={form.languages.default}
            onChange={(e) => set({ languages: { ...form.languages, default: e.target.value } })}
          >
            {LANGS.filter(([c]) => form.languages.offered.includes(c)).map(([c, n]) => (
              <option key={c} value={c}>
                {n}
              </option>
            ))}
          </select>
        </section>
        <section className="sg-card" id="sms" aria-labelledby="sm">
          <h2 id="sm" className="sg-h2">
            Codes par SMS
          </h2>
          <p className="sg-sub">
            Sans passerelle, le code part par mail seulement. Sign envoie un POST JSON avec un jeton, vers
            l'adresse ci-dessous (https).
          </p>
          <label className="sg-check">
            <input
              type="checkbox"
              checked={gateway.enabled}
              onChange={(e) => set({ smsGateway: { ...gateway, enabled: e.target.checked } })}
            />
            Passerelle SMS activée
          </label>
          <label className="sg-label" htmlFor="gu">
            Adresse de la passerelle
          </label>
          <input
            id="gu"
            className="tk-input"
            type="url"
            value={gateway.baseUrl}
            onChange={(e) => set({ smsGateway: { ...gateway, baseUrl: e.target.value } })}
          />
          <label className="sg-label" htmlFor="gf">
            Expéditeur (11 caractères au plus)
          </label>
          <input
            id="gf"
            className="tk-input"
            maxLength={11}
            value={gateway.from ?? ''}
            onChange={(e) => set({ smsGateway: { ...gateway, from: e.target.value } })}
          />
          <label className="sg-label" htmlFor="gk">
            Clé de la passerelle {gateway.apiKeySet ? '(enregistrée, jamais relue)' : ''}
          </label>
          <input
            id="gk"
            className="tk-input"
            type="password"
            autoComplete="off"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder={gateway.apiKeySet ? '••••••••' : ''}
          />
          <Sms />
        </section>
        <section className="sg-card" id="cachet" aria-labelledby="ca">
          <h2 id="ca" className="sg-h2">
            Cachet et horodatage
          </h2>
          <p>
            Certificat :{' '}
            <strong>
              {form.sealing.status?.mode === 'self-signed'
                ? 'auto-signé, créé par Sign'
                : 'de l’organisation'}
            </strong>{' '}
            {form.sealing.status?.subject && `(${form.sealing.status.subject})`}
          </p>
          <p className="sg-sub">
            Avec un certificat auto-signé, un lecteur PDF affiche « identité inconnue », jamais « modifié ».
            Le certificat de l'organisation viendra de Vault.
          </p>
          <label className="sg-label" htmlFor="tsa">
            Autorité d'horodatage (RFC 3161), facultative
          </label>
          <input
            id="tsa"
            className="tk-input"
            type="url"
            value={form.sealing.timestampAuthorityUrl ?? ''}
            onChange={(e) =>
              set({ sealing: { ...form.sealing, timestampAuthorityUrl: e.target.value || null } })
            }
            placeholder="Désactivée par défaut : rien ne sort du serveur"
          />
          <p className="sg-sub">Seule l'empreinte du document est envoyée à l'autorité.</p>
        </section>
        <div className="sg-bar sg-bar--wide">
          <ErrorLine error={save.error} />
          {save.isSuccess && (
            <span className="sg-ok" role="status">
              ✓ Réglages enregistrés
            </span>
          )}
          <button type="submit" className="tk-btn tk-btn--primary" disabled={save.isPending}>
            Enregistrer les réglages
          </button>
        </div>
      </form>
      <Audit />
      <Exports />
    </div>
  );
}

function Num({
  id,
  label,
  v,
  on,
  min,
  max,
}: {
  id: string;
  label: string;
  v: number;
  on: (n: number) => void;
  min: number;
  max: number;
}) {
  return (
    <div>
      <label className="sg-label" htmlFor={`n-${id}`}>
        {label}
      </label>
      <input
        id={`n-${id}`}
        className="tk-input"
        type="number"
        min={min}
        max={max}
        value={v}
        onChange={(e) => on(Number(e.target.value))}
      />
    </div>
  );
}

function Sms() {
  const [to, setTo] = useState('');
  const test = useAct<unknown, string>('POST', '/api/admin/sms-gateway/test', (t) => ({ to: t }));
  return (
    <div className="sg-inline">
      <label className="sg-label" htmlFor="st">
        Numéro de test
      </label>
      <input
        id="st"
        className="tk-input"
        value={to}
        onChange={(e) => setTo(e.target.value)}
        placeholder="+33612345678"
      />
      <button
        type="button"
        className="tk-btn"
        disabled={!to || test.isPending}
        onClick={() => test.mutate(to)}
      >
        Envoyer un SMS de test
      </button>
      <ErrorLine error={test.error} />
      {test.isSuccess && (
        <span className="sg-ok" role="status">
          ✓ La passerelle a accepté le message.
        </span>
      )}
    </div>
  );
}

function Rights() {
  const rights = useGet<Right[]>('/api/admin/rights');
  const save = useAct<unknown, { id: string; amount: string }>(
    'PUT',
    (v) => `/api/admin/rights/${v.id}`,
    (v) => ({ ceiling: v.amount ? { amount: Number(v.amount), currency: 'EUR' } : null }),
  );
  const [edit, setEdit] = useState<Record<string, string>>({});
  return (
    <section className="sg-card" id="droits" aria-labelledby="dr">
      <h2 id="dr" className="sg-h2">
        Droits d'émission et de signature pour l'entreprise
      </h2>
      <p className="sg-sub">
        Les rôles se donnent dans ID (groupes, rôles « sign:sender » et « sign:signatory »). Ici, seulement le
        plafond de montant de chaque signataire.
      </p>
      <ErrorLine error={rights.error} />
      <table className="sg-table">
        <thead>
          <tr>
            <th scope="col">Personne</th>
            <th scope="col">Peut envoyer</th>
            <th scope="col">Signe pour l'entreprise</th>
            <th scope="col">Plafond (EUR, vide : aucun)</th>
          </tr>
        </thead>
        <tbody>
          {(rights.data ?? []).map((r) => (
            <tr key={r.userId}>
              <th scope="row">{r.name}</th>
              <td>{r.canSend ? 'Oui' : 'Non'}</td>
              <td>{r.signsForCompany ? 'Oui' : 'Non'}</td>
              <td>
                <label className="tk-sr-only" htmlFor={`c-${r.userId}`}>
                  Plafond de {r.name}
                </label>
                <input
                  id={`c-${r.userId}`}
                  className="tk-input sg-narrow"
                  type="number"
                  min={0}
                  value={edit[r.userId] ?? r.ceiling?.amount ?? ''}
                  onChange={(e) => setEdit({ ...edit, [r.userId]: e.target.value })}
                />{' '}
                <button
                  type="button"
                  className="tk-btn tk-btn--small"
                  onClick={() =>
                    save.mutate({ id: r.userId, amount: String(edit[r.userId] ?? r.ceiling?.amount ?? '') })
                  }
                >
                  Enregistrer
                </button>
              </td>
            </tr>
          ))}
          {rights.data?.length === 0 && (
            <tr>
              <td colSpan={4}>Personne n'a encore de rôle Sign : donnez-les à un groupe dans ID.</td>
            </tr>
          )}
        </tbody>
      </table>
    </section>
  );
}

function Audit() {
  const [type, setType] = useState('');
  const log = useGet<{ items: JournalItem[] }>(
    `/api/admin/audit?limit=50${type ? `&type=${encodeURIComponent(type)}` : ''}`,
  );
  return (
    <section className="sg-card" id="journal" aria-labelledby="ju">
      <h2 id="ju" className="sg-h2">
        Journal d'audit
      </h2>
      <label className="sg-label" htmlFor="ty">
        Type d'événement
      </label>
      <select id="ty" className="tk-input sg-narrow" value={type} onChange={(e) => setType(e.target.value)}>
        <option value="">Tous</option>
        {[
          'request.created',
          'request.sent',
          'signer.opened',
          'signer.signed',
          'signer.refused',
          'request.cancelled',
          'request.completed',
          'evidence.read',
          'settings.changed',
          'rights.changed',
          'export.created',
        ].map((t) => (
          <option key={t}>{t}</option>
        ))}
      </select>
      <table className="sg-table">
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col">Événement</th>
            <th scope="col">Acteur</th>
            <th scope="col">Adresse IP</th>
          </tr>
        </thead>
        <tbody>
          {(log.data?.items ?? []).map((j) => (
            <tr key={j.id}>
              <td>{dateTime(j.at)}</td>
              <td>{j.type}</td>
              <td>{j.actor.name ?? j.actor.kind}</td>
              <td>{j.ip ?? ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function Exports() {
  const jobs = useGet<ExportJob[]>('/api/admin/exports', { refetchMs: 3000 });
  const start = useAct<ExportJob, void>('POST', '/api/admin/exports', () => ({}));
  return (
    <section className="sg-card" id="exports" aria-labelledby="ex">
      <h2 id="ex" className="sg-h2">
        Export
      </h2>
      <p className="sg-sub">
        Les PDF signés, chaque preuve en PDF et en JSON, et le journal, en archive ZIP déposée dans votre
        espace Drive.
      </p>
      <button type="button" className="tk-btn" disabled={start.isPending} onClick={() => start.mutate()}>
        Exporter les demandes signées
      </button>
      <ErrorLine error={start.error} />
      <ul className="sg-list">
        {(jobs.data ?? []).map((j) => (
          <li key={j.id}>
            {dateTime(j.createdAt)} :{' '}
            {j.status === 'running'
              ? 'en cours…'
              : j.status === 'done'
                ? `terminé, ${j.requestCount} demande(s), fichier dans Drive`
                : `échec (${j.error ?? ''})`}
          </li>
        ))}
      </ul>
    </section>
  );
}
