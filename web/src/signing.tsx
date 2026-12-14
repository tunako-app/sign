import { useQueryClient } from '@tanstack/react-query';
import { useApi } from '@tunako/react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Badge, day, ErrorLine, type Field, fileId, KIND_LABEL, Modal, useGet, useSign } from './lib';
import { MarkDialog, type MarkValue } from './mark';
import { PdfPage, usePdf } from './pdf';
import { stepUp } from './webauthn';

interface Context {
  requestId: string;
  title: string;
  senderName?: string;
  document: { fileUrn: string; version: number; name: string; pages: number };
  signer: { id: string; name: string; role: 'signer' | 'reviewer' | 'copy'; state: string };
  myFields: Field[];
  myTurn: boolean;
  waitingFor?: string[];
  dueAt?: string | null;
  stepUpPurpose: string;
  consentText: string;
}

/** Signing as a user of the organization: read, tick the consent, mark, confirm with the passkey (SIG-017, SIG-018). */
export function InternalSigning() {
  const { id } = useParams();
  const nav = useNavigate();
  const sign = useSign();
  const drive = useApi('drive');
  const idApi = useApi('id');
  const qc = useQueryClient();
  const ctx = useGet<Context>(`/api/requests/${id}/signing`);
  const c = ctx.data;
  const [consent, setConsent] = useState(false);
  const [dialog, setDialog] = useState<'mark' | 'refuse' | 'changes' | null>(null);
  const [text, setText] = useState<Record<string, string | boolean>>({});
  const [reason, setReason] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  const { doc, error: pdfError } = usePdf(
    async () => {
      if (!c) return new ArrayBuffer(0);
      const res = await drive.request(
        `/api/files/${fileId(c.document.fileUrn)}/versions/${c.document.version}/download`,
      );
      if (!res.ok) throw new Error(`Drive ${res.status}`);
      return res.arrayBuffer();
    },
    c ? `${c.document.fileUrn}@${c.document.version}` : 'none',
  );

  if (ctx.isError)
    return (
      <div className="sg-page">
        <ErrorLine error={ctx.error} />
      </div>
    );
  if (!c)
    return (
      <div className="sg-page" aria-busy="true">
        Chargement…
      </div>
    );
  const reviewer = c.signer.role === 'reviewer';
  const todo = c.myFields.filter((f) => ['signature', 'initials'].includes(f.kind));
  const inputs = c.myFields.filter((f) => ['text', 'checkbox'].includes(f.kind));
  const missing = inputs.filter((f) => f.required && !text[f.id]);

  async function confirm(mark: MarkValue) {
    setDialog(null);
    setBusy(true);
    setError(null);
    try {
      const token = await stepUp(idApi, (c as Context).stepUpPurpose);
      await sign.send('POST', `/api/requests/${id}/sign`, {
        stepUpToken: token,
        mark,
        consent: { accepted: true, acceptedAt: new Date().toISOString(), readThrough: true },
        values: inputs.map((f) =>
          f.kind === 'checkbox'
            ? { fieldId: f.id, checked: text[f.id] === true }
            : { fieldId: f.id, text: String(text[f.id] ?? '') },
        ),
      });
      await qc.invalidateQueries({ queryKey: ['sign'] });
      setDone('Votre signature est apposée.');
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  async function act(path: string, body: unknown) {
    setBusy(true);
    setError(null);
    try {
      await sign.send('POST', `/api/requests/${id}/${path}`, body);
      await qc.invalidateQueries({ queryKey: ['sign'] });
      nav(`/requests/${id}`);
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }

  if (done)
    return (
      <div className="sg-page">
        <h1 className="sg-h1">Merci</h1>
        <p role="status">{done}</p>
        <p>
          <Link className="tk-btn tk-btn--primary" to={`/requests/${id}`}>
            Voir la demande
          </Link>{' '}
          <Link className="tk-btn" to="/?view=to-sign">
            Autres documents à signer
          </Link>
        </p>
      </div>
    );

  return (
    <div className="sg-page">
      <h1 className="sg-h1">{c.title}</h1>
      <p className="sg-sub">
        Envoyé par {c.senderName} · {c.document.pages} pages
        {c.dueAt ? ` · à signer avant le ${day(c.dueAt)}` : ''}
      </p>
      {!c.myTurn && (
        <p className="sg-note" role="status">
          {c.waitingFor?.length
            ? `Ce n'est pas encore votre tour : ${c.waitingFor.join(', ')} passe${c.waitingFor.length > 1 ? 'nt' : ''} avant vous.`
            : 'Vous avez déjà répondu.'}
        </p>
      )}
      <div className="sg-sign">
        <div className="sg-sign__doc" role="region" aria-label="Document">
          {pdfError && <p className="tk-error">Le document ne peut pas être lu : {pdfError}</p>}
          {doc &&
            Array.from({ length: c.document.pages }, (_, i) => i + 1).map((n) => (
              <PdfPage key={n} doc={doc} page={n} maxWidth={820}>
                <div className="sg-overlay" role="presentation">
                  {c.myFields
                    .filter((f) => f.page === n)
                    .map((f) => (
                      <span
                        key={f.id}
                        className="sg-field sg-field--mine"
                        style={{
                          left: `${f.x * 100}%`,
                          top: `${f.y * 100}%`,
                          width: `${f.width * 100}%`,
                          height: `${f.height * 100}%`,
                        }}
                      >
                        <span className="sg-field__cap">{KIND_LABEL[f.kind]} · à faire</span>
                      </span>
                    ))}
                </div>
              </PdfPage>
            ))}
        </div>
        <aside className="sg-side" aria-label="Votre signature">
          {!reviewer && (
            <section className="sg-card">
              <h2 className="sg-h2">Vos champs à remplir</h2>
              <ul className="sg-list">
                {c.myFields.map((f) => (
                  <li key={f.id}>
                    {KIND_LABEL[f.kind]}, page {f.page}{' '}
                    <Badge tone="plain">
                      {['date', 'name'].includes(f.kind) ? 'rempli à la signature' : 'à faire'}
                    </Badge>
                  </li>
                ))}
              </ul>
              {inputs.map((f) =>
                f.kind === 'checkbox' ? (
                  <label key={f.id} className="sg-check">
                    <input
                      type="checkbox"
                      checked={text[f.id] === true}
                      onChange={(e) => setText({ ...text, [f.id]: e.target.checked })}
                    />
                    {f.label ?? 'Case à cocher'}
                  </label>
                ) : (
                  <div key={f.id}>
                    <label className="sg-label" htmlFor={`t-${f.id}`}>
                      {f.label ?? 'Texte'}
                      {f.required ? ' (obligatoire)' : ''}
                    </label>
                    <input
                      id={`t-${f.id}`}
                      className="tk-input"
                      value={String(text[f.id] ?? '')}
                      onChange={(e) => setText({ ...text, [f.id]: e.target.value })}
                    />
                  </div>
                ),
              )}
            </section>
          )}
          <section className="sg-card">
            <h2 className="sg-h2">{reviewer ? 'Votre avis' : 'Votre accord'}</h2>
            {!reviewer && (
              <label className="sg-check">
                <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
                {c.consentText}
              </label>
            )}
            <ErrorLine error={error} />
            <div className="sg-actions">
              {reviewer ? (
                <>
                  <button
                    type="button"
                    className="tk-btn tk-btn--primary"
                    disabled={!c.myTurn || busy}
                    onClick={() => act('review', { decision: 'approved' })}
                  >
                    Approuver
                  </button>
                  <button
                    type="button"
                    className="tk-btn"
                    disabled={!c.myTurn || busy}
                    onClick={() => setDialog('changes')}
                  >
                    Demander des modifications
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="tk-btn tk-btn--primary"
                    disabled={!c.myTurn || !consent || busy || missing.length > 0 || todo.length === 0}
                    onClick={() => setDialog('mark')}
                  >
                    ✎ Signer
                  </button>
                  <button
                    type="button"
                    className="tk-btn"
                    disabled={!c.myTurn || busy}
                    onClick={() => setDialog('refuse')}
                  >
                    ✕ Refuser
                  </button>
                </>
              )}
            </div>
            {!reviewer && (
              <p className="sg-sub">
                Vous dessinez, tapez ou importez votre signature, puis vous confirmez avec votre passkey.
              </p>
            )}
          </section>
        </aside>
      </div>
      {dialog === 'mark' && (
        <MarkDialog name={c.signer.name} onDone={confirm} onClose={() => setDialog(null)} />
      )}
      {(dialog === 'refuse' || dialog === 'changes') && (
        <Modal
          title={dialog === 'refuse' ? 'Refuser de signer' : 'Demander des modifications'}
          onClose={() => setDialog(null)}
        >
          <p>
            {c.senderName} sera prévenu avec le motif que vous indiquez.
            {dialog === 'refuse' ? ' Le document ne sera pas signé.' : ''}
          </p>
          <label className="sg-label" htmlFor="why">
            {dialog === 'refuse' ? 'Motif du refus (obligatoire)' : 'Votre commentaire (obligatoire)'}
          </label>
          <textarea
            id="why"
            className="tk-input"
            rows={4}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <div className="sg-actions">
            <button type="button" className="tk-btn" onClick={() => setDialog(null)}>
              Retour
            </button>
            <button
              type="button"
              className="tk-btn tk-btn--danger"
              disabled={!reason.trim() || busy}
              onClick={() =>
                dialog === 'refuse'
                  ? act('refuse', { reason })
                  : act('review', { decision: 'changes_requested', comment: reason })
              }
            >
              {dialog === 'refuse' ? 'Refuser le document' : 'Envoyer'}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
