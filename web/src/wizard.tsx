import { useQueryClient } from '@tanstack/react-query';
import { ApiError, useApi, useDirectory } from '@tunako/react';
import { type DragEvent, type PointerEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import {
  Avatar,
  type Config,
  ErrorLine,
  type Field,
  type FieldKind,
  fileId,
  KIND_LABEL,
  type Reminders,
  ROLE_LABEL,
  type Role,
  type Signer,
  type SignRequest,
  useGet,
  useSign,
} from './lib';
import { PdfPage, usePdf } from './pdf';

const STEPS = ['Document', 'Signataires', 'Champs', 'Message et envoi'];

function Stepper({ step }: { step: number }) {
  return (
    <ol className="sg-steps" aria-label="Étapes de la demande">
      {STEPS.map((label, i) => (
        <li key={label} aria-current={i + 1 === step ? 'step' : undefined} data-done={i + 1 < step}>
          <span className="sg-steps__n">{i + 1 < step ? '✓' : i + 1}</span>
          {label}
        </li>
      ))}
    </ol>
  );
}

/** `/new` picks the document; `/new/:id?step=2|3|4` goes on with the draft the first step made. */
export function Wizard() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const step = id ? Math.min(4, Math.max(2, Number(params.get('step') ?? 2))) : 1;
  const req = useGet<SignRequest>(id ? `/api/requests/${id}` : null);
  const go = (n: number) => setParams({ step: String(n) });
  return (
    <div className="sg-page">
      <h1 className="sg-h1">{step === 3 ? 'Placer les champs' : 'Nouvelle demande de signature'}</h1>
      <Stepper step={step} />
      {step === 1 && <StepDocument />}
      {id && req.data && step === 2 && <StepSigners req={req.data} next={() => go(3)} />}
      {id && req.data && step === 3 && <StepFields req={req.data} back={() => go(2)} next={() => go(4)} />}
      {id && req.data && step === 4 && <StepMessage req={req.data} back={() => go(3)} />}
      {id && req.isError && <ErrorLine error={req.error} />}
    </div>
  );
}

// ---- 1. the document ----

interface DriveFile {
  id: string;
  urn: string;
  name: string;
  mimeType: string;
  size: number;
}

function StepDocument() {
  const drive = useApi('drive');
  const sign = useSign();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [q, setQ] = useState('');
  const [files, setFiles] = useState<DriveFile[]>([]);
  const [picked, setPicked] = useState<DriveFile | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const fromUrn = params.get('fileUrn');

  useEffect(() => {
    const t = setTimeout(() => {
      const path = q.trim() ? `/api/search?q=${encodeURIComponent(q.trim())}` : '/api/recents?limit=20';
      drive
        .get<Array<DriveFile & { file?: DriveFile }>>(path)
        .then((list) => setFiles(list.map((h) => h.file ?? h)))
        .catch(() => setFiles([]));
    }, 250);
    return () => clearTimeout(t);
  }, [q, drive]);

  async function create(fileUrn: string) {
    setBusy(true);
    setError(null);
    try {
      const origin = params.get('originUrn');
      const r = await sign.send<SignRequest>('POST', '/api/requests', {
        fileUrn,
        ...(origin ? { originUrn: origin } : {}),
        ...(params.get('originLabel') ? { originLabel: params.get('originLabel') } : {}),
      });
      nav(`/new/${r.id}?step=2`);
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }

  return (
    <section className="sg-card" aria-labelledby="doc-h">
      <h2 id="doc-h" className="sg-h2">
        Choisir le document dans Drive
      </h2>
      <p className="sg-sub">
        Sign ne signe que des documents figés : la version choisie est verrouillée dans Drive jusqu'à la fin
        ou à l'annulation de la demande. Un PDF est repris tel quel ; un fichier Word, Excel, PowerPoint ou
        ODT est converti en PDF d'abord.
      </p>
      {fromUrn ? (
        <p>
          <strong>{fromUrn}</strong>{' '}
          <button
            type="button"
            className="tk-btn tk-btn--primary"
            disabled={busy}
            onClick={() => create(fromUrn)}
          >
            Figer cette version et continuer
          </button>
        </p>
      ) : (
        <>
          <label className="sg-label" htmlFor="doc-q">
            Rechercher un fichier
          </label>
          <input
            id="doc-q"
            className="tk-input"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Nom du fichier"
          />
          <ul className="sg-files" aria-label="Fichiers Drive">
            {files.map((f) => (
              <li key={f.id}>
                <label className="sg-file">
                  <input
                    type="radio"
                    name="file"
                    checked={picked?.id === f.id}
                    onChange={() => setPicked(f)}
                  />
                  <span>{f.name}</span>
                </label>
              </li>
            ))}
            {!files.length && <li className="sg-sub">Aucun fichier trouvé.</li>}
          </ul>
          <div className="sg-actions">
            <button
              type="button"
              className="tk-btn tk-btn--primary"
              disabled={!picked || busy}
              onClick={() => picked && create(picked.urn)}
            >
              Figer cette version et continuer
            </button>
          </div>
        </>
      )}
      <ErrorLine error={error} />
    </section>
  );
}

// ---- 2. the signers ----

interface Person {
  key: string;
  id?: string;
  userId?: string | null;
  name: string;
  email: string;
  phone: string;
  role: Role;
  step: number;
  otpChannel: 'email' | 'sms';
  source?: string;
}
type Order = 'sequential' | 'parallel' | 'stepped';

const fromSigner = (s: Signer): Person => ({
  key: s.id,
  id: s.id,
  userId: s.userId,
  name: s.name,
  email: s.email ?? '',
  phone: '',
  role: s.role,
  step: s.step,
  otpChannel: s.otpChannel,
});

let counter = 0;
const nextKey = () => `n${++counter}`;

function StepSigners({ req, next }: { req: SignRequest; next: () => void }) {
  const sign = useSign();
  const qc = useQueryClient();
  const { people: dir } = useDirectory();
  const [list, setList] = useState<Person[]>(() =>
    req.signers.filter((s) => s.state !== 'replaced').map(fromSigner),
  );
  const [order, setOrder] = useState<Order>(req.order ?? 'sequential');
  const [q, setQ] = useState('');
  const [free, setFree] = useState({ name: '', email: '', phone: '', role: 'signer' as Role });
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  /** The step numbers each order implies; `stepped` keeps what the person chose. */
  const layout = useCallback((l: Person[], o: Order): Person[] => {
    let n = 0;
    return l.map((p) =>
      p.role === 'copy'
        ? { ...p, step: 1 }
        : { ...p, step: o === 'parallel' ? 1 : o === 'sequential' ? ++n : p.step },
    );
  }, []);
  const placed = useMemo(() => layout(list, order), [list, order, layout]);
  const steps = [...new Set(placed.filter((p) => p.role !== 'copy').map((p) => p.step))].sort(
    (a, b) => a - b,
  );
  const copies = placed.filter((p) => p.role === 'copy');

  const add = (p: Omit<Person, 'key' | 'step' | 'otpChannel'>) => {
    const last = Math.max(0, ...list.map((x) => x.step));
    setList([
      ...list,
      {
        ...p,
        key: nextKey(),
        step: order === 'parallel' ? 1 : p.role === 'copy' ? 1 : last + 1,
        otpChannel: 'email',
      },
    ]);
  };
  const setOrderTo = (o: Order) => {
    setList(layout(list, order));
    setOrder(o);
  };
  const update = (key: string, patch: Partial<Person>) =>
    setList(placed.map((p) => (p.key === key ? { ...p, ...patch } : p)));

  async function save(then: () => void) {
    setBusy(true);
    setError(null);
    try {
      // The steps are numbered 1, 2, 3 without holes, as the API derives the order from them.
      const used = [...new Set(placed.filter((p) => p.role !== 'copy').map((p) => p.step))].sort(
        (a, b) => a - b,
      );
      const body = placed.map((p) => ({
        ...(p.userId ? { userId: p.userId } : { name: p.name, email: p.email }),
        ...(p.phone ? { phone: p.phone } : {}),
        role: p.role,
        step: p.role === 'copy' ? 1 : used.indexOf(p.step) + 1,
        otpChannel: p.otpChannel,
      }));
      await sign.send('PUT', `/api/requests/${req.id}/signers`, body);
      await qc.invalidateQueries({ queryKey: ['sign'] });
      then();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  const matches = dir
    .filter((p) => q.trim() && p.name.toLowerCase().includes(q.trim().toLowerCase()))
    .slice(0, 5);
  const has = (userId: string) => list.some((p) => p.userId === userId);

  return (
    <div className="sg-cols">
      <section className="sg-card" aria-labelledby="ord-h">
        <h2 id="ord-h" className="sg-h2">
          Ordre de signature
        </h2>
        <div role="radiogroup" aria-label="Ordre de signature" className="sg-radios">
          {(
            [
              ['sequential', 'Séquentiel', "Après l'autre, dans l'ordre des étapes"],
              ['parallel', 'En parallèle', 'Tout le monde en même temps'],
              ['stepped', 'Mixte par étapes', 'Plusieurs personnes dans une même étape'],
            ] as const
          ).map(([v, label, hint]) => (
            <label key={v} className="sg-radio" data-on={order === v}>
              <input type="radio" name="order" checked={order === v} onChange={() => setOrderTo(v)} />
              <strong>{label}</strong>
              <span>{hint}</span>
            </label>
          ))}
        </div>
        {steps.map((s, i) => (
          <div key={s} className="sg-step">
            <h3>
              <span className="sg-steps__n">{i + 1}</span> Étape {i + 1}{' '}
              <small>{i === 0 ? 'signe en premier' : 'contresigne ensuite'}</small>
            </h3>
            {placed
              .filter((p) => p.role !== 'copy' && p.step === s)
              .map((p) => (
                <PersonRow
                  key={p.key}
                  p={p}
                  stepsCount={Math.max(steps.length, 1) + 1}
                  stepped={order === 'stepped'}
                  onChange={(patch) => update(p.key, patch)}
                  onRemove={() => setList(list.filter((x) => x.key !== p.key))}
                />
              ))}
          </div>
        ))}
        {order === 'stepped' && (
          <button
            type="button"
            className="tk-btn"
            onClick={() => add({ name: '', email: '', phone: '', role: 'signer' })}
            hidden
          >
            Ajouter une étape
          </button>
        )}
        {!steps.length && <p className="sg-sub">Ajoutez au moins un signataire.</p>}
        <h3 className="sg-h3">Copie</h3>
        <p className="sg-sub">reçoit le PDF signé et la preuve, sans étape</p>
        {copies.map((p) => (
          <PersonRow
            key={p.key}
            p={p}
            stepsCount={1}
            stepped={false}
            onChange={(patch) => update(p.key, patch)}
            onRemove={() => setList(list.filter((x) => x.key !== p.key))}
          />
        ))}
        <p className="sg-note" role="note">
          <strong>Signataire</strong> signe. <strong>Relecteur</strong> lit et valide sans signer (un
          utilisateur de l'organisation). <strong>Destinataire de copie</strong> reçoit le document signé et
          la preuve.
        </p>
      </section>

      <section className="sg-card" aria-labelledby="add-h">
        <h2 id="add-h" className="sg-h2">
          Ajouter un signataire
        </h2>
        <label className="sg-label" htmlFor="dir-q">
          Depuis l'annuaire
        </label>
        <input
          id="dir-q"
          className="tk-input"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Nom"
        />
        <ul className="sg-files">
          {matches.map((p) => (
            <li key={p.id} className="sg-pick">
              <Avatar name={p.name} />
              <span>
                {p.name}
                <small>{p.email}</small>
              </span>
              {has(p.id) ? (
                <span className="tk-btn" aria-disabled="true">
                  ✓ Déjà ajouté
                </span>
              ) : (
                <button
                  type="button"
                  className="tk-btn"
                  onClick={() =>
                    add({ userId: p.id, name: p.name, email: p.email ?? '', phone: '', role: 'signer' })
                  }
                >
                  + Ajouter
                </button>
              )}
            </li>
          ))}
        </ul>
        <h3 className="sg-h3">Saisie libre</h3>
        <div className="sg-grid2">
          <div>
            <label className="sg-label" htmlFor="f-name">
              Nom complet
            </label>
            <input
              id="f-name"
              className="tk-input"
              value={free.name}
              onChange={(e) => setFree({ ...free, name: e.target.value })}
              placeholder="Prénom Nom"
            />
          </div>
          <div>
            <label className="sg-label" htmlFor="f-mail">
              Adresse mail
            </label>
            <input
              id="f-mail"
              className="tk-input"
              type="email"
              value={free.email}
              onChange={(e) => setFree({ ...free, email: e.target.value })}
              placeholder="prenom@entreprise.fr"
            />
          </div>
          <div>
            <label className="sg-label" htmlFor="f-tel">
              Téléphone, facultatif
            </label>
            <input
              id="f-tel"
              className="tk-input"
              value={free.phone}
              onChange={(e) => setFree({ ...free, phone: e.target.value })}
              placeholder="+33 6 12 34 56 78"
            />
          </div>
          <div>
            <label className="sg-label" htmlFor="f-role">
              Rôle
            </label>
            <select
              id="f-role"
              className="tk-input"
              value={free.role}
              onChange={(e) => setFree({ ...free, role: e.target.value as Role })}
            >
              <option value="signer">Signataire</option>
              <option value="copy">Destinataire de copie</option>
            </select>
          </div>
        </div>
        <button
          type="button"
          className="tk-btn tk-btn--primary"
          disabled={!free.name.trim() || !/^\S+@\S+\.\S+$/.test(free.email)}
          onClick={() => {
            add({
              name: free.name.trim(),
              email: free.email.trim(),
              phone: free.phone.trim(),
              role: free.role,
            });
            setFree({ name: '', email: '', phone: '', role: 'signer' });
          }}
        >
          + Ajouter
        </button>
        <p className="sg-sub">
          Le téléphone sert à envoyer le code par SMS, si l'organisation a branché une passerelle.
        </p>
      </section>

      <div className="sg-bar">
        <ErrorLine error={error} />
        <Link className="tk-btn" to="/?view=drafts">
          Enregistrer le brouillon et quitter
        </Link>
        <button
          type="button"
          className="tk-btn tk-btn--primary"
          disabled={busy || !placed.some((p) => p.role === 'signer')}
          onClick={() => save(next)}
        >
          Continuer, placer les champs
        </button>
      </div>
    </div>
  );
}

function PersonRow({
  p,
  stepped,
  stepsCount,
  onChange,
  onRemove,
}: {
  p: Person;
  stepped: boolean;
  stepsCount: number;
  onChange: (patch: Partial<Person>) => void;
  onRemove: () => void;
}) {
  return (
    <div className="sg-person">
      <Avatar name={p.name} size={36} />
      <div className="sg-person__who">
        <strong>{p.name}</strong>
        <span className="sg-badge sg-badge--plain">{p.userId ? 'Annuaire' : 'Externe'}</span>
        <small>{p.email}</small>
      </div>
      {stepped && p.role !== 'copy' && (
        <select
          className="tk-input sg-person__sel"
          aria-label={`Étape de ${p.name}`}
          value={p.step}
          onChange={(e) => onChange({ step: Number(e.target.value) })}
        >
          {Array.from({ length: stepsCount }, (_, i) => i + 1).map((n) => (
            <option key={n} value={n}>
              Étape {n}
            </option>
          ))}
        </select>
      )}
      <select
        className="tk-input sg-person__sel"
        aria-label={`Rôle de ${p.name}`}
        value={p.role}
        onChange={(e) => onChange({ role: e.target.value as Role })}
      >
        {(Object.keys(ROLE_LABEL) as Role[])
          .filter((r) => r !== 'reviewer' || p.userId)
          .map((r) => (
            <option key={r} value={r}>
              {ROLE_LABEL[r]}
            </option>
          ))}
      </select>
      <button
        type="button"
        className="tk-btn tk-btn--ghost"
        aria-label={`Retirer ${p.name}`}
        onClick={onRemove}
      >
        ✕
      </button>
    </div>
  );
}

// ---- 3. the fields ----

interface Box {
  key: string;
  id?: string;
  kind: FieldKind;
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  signerId: string;
  required: boolean;
  label: string;
}

const SIZE: Record<FieldKind, [number, number]> = {
  signature: [0.3, 0.07],
  initials: [0.12, 0.05],
  date: [0.2, 0.035],
  name: [0.25, 0.035],
  text: [0.3, 0.035],
  checkbox: [0.04, 0.03],
  attachment: [0.25, 0.04],
};
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const COLORS = ['var(--corail)', 'var(--lagune)', 'var(--algue)', 'var(--anemone)'];

function StepFields({ req, back, next }: { req: SignRequest; back: () => void; next: () => void }) {
  const drive = useApi('drive');
  const sign = useSign();
  const qc = useQueryClient();
  const signers = req.signers.filter((s) => s.role === 'signer' && s.state !== 'replaced');
  const [boxes, setBoxes] = useState<Box[]>(() =>
    (req.fields ?? []).map((f: Field) => ({ ...f, key: f.id, label: f.label ?? '' })),
  );
  const [sel, setSel] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [forId, setForId] = useState(signers[0]?.id ?? '');
  const [saved, setSaved] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [error, setError] = useState<unknown>(null);
  const wrap = useRef<HTMLDivElement | null>(null);
  const dirty = useRef(false);

  const { doc, error: pdfError } = usePdf(async () => {
    const res = await drive.request(
      `/api/files/${fileId(req.document.fileUrn)}/versions/${req.document.version}/download`,
    );
    if (!res.ok) throw new Error(`Drive ${res.status}`);
    return res.arrayBuffer();
  }, `${req.document.fileUrn}@${req.document.version}`);

  // Autosave: the fields are written 600 ms after the last change (it is a draft, nothing is sent).
  useEffect(() => {
    if (!dirty.current) return;
    setSaved('saving');
    const t = setTimeout(async () => {
      try {
        const out = await sign.send<Field[]>(
          'PUT',
          `/api/requests/${req.id}/fields`,
          boxes.map((b) => ({
            id: b.id,
            kind: b.kind,
            page: b.page,
            x: b.x,
            y: b.y,
            width: b.width,
            height: b.height,
            signerId: b.signerId,
            required: b.required,
            label: b.label || null,
          })),
        );
        // The answer keeps the order of the list: the boxes learn their ids.
        dirty.current = false;
        setBoxes((cur) => (cur.length === out.length ? cur.map((b, i) => ({ ...b, id: out[i].id })) : cur));
        setSaved('saved');
        setError(null);
      } catch (e) {
        setError(e);
        setSaved('idle');
      }
    }, 600);
    return () => clearTimeout(t);
  }, [boxes, req.id, sign]);

  const change = (fn: (b: Box[]) => Box[]) => {
    dirty.current = true;
    setBoxes(fn);
  };
  const color = (signerId: string) =>
    COLORS[
      Math.max(
        0,
        signers.findIndex((s) => s.id === signerId),
      ) % COLORS.length
    ];
  const nameOf = (signerId: string) => signers.find((s) => s.id === signerId)?.name ?? '';

  function drop(e: DragEvent, pageNo: number) {
    e.preventDefault();
    const kind = e.dataTransfer.getData('application/x-sign-kind') as FieldKind;
    if (!kind || !forId) return;
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const [w, h] = SIZE[kind];
    const key = `n${++counter}`;
    change((b) => [
      ...b,
      {
        key,
        kind,
        page: pageNo,
        x: clamp((e.clientX - r.left) / r.width - w / 2, 0, 1 - w),
        y: clamp((e.clientY - r.top) / r.height - h / 2, 0, 1 - h),
        width: w,
        height: h,
        signerId: forId,
        required: true,
        label: '',
      },
    ]);
    setSel(key);
  }
  /** The keyboard way in: the palette button puts the field in the middle of the current page. */
  function addCentered(kind: FieldKind) {
    if (!forId) return;
    const [w, h] = SIZE[kind];
    const key = `n${++counter}`;
    change((b) => [
      ...b,
      {
        key,
        kind,
        page,
        x: 0.5 - w / 2,
        y: 0.5 - h / 2,
        width: w,
        height: h,
        signerId: forId,
        required: true,
        label: '',
      },
    ]);
    setSel(key);
  }

  function startDrag(e: PointerEvent, b: Box, mode: 'move' | 'resize') {
    e.stopPropagation();
    setSel(b.key);
    const el = (e.currentTarget as HTMLElement).closest('.sg-pdfpage') as HTMLElement;
    const r = el.getBoundingClientRect();
    const sx = e.clientX;
    const sy = e.clientY;
    const o = { ...b };
    const move = (ev: globalThis.PointerEvent) => {
      const dx = (ev.clientX - sx) / r.width;
      const dy = (ev.clientY - sy) / r.height;
      change((all) =>
        all.map((x) =>
          x.key !== o.key
            ? x
            : mode === 'move'
              ? { ...x, x: clamp(o.x + dx, 0, 1 - o.width), y: clamp(o.y + dy, 0, 1 - o.height) }
              : {
                  ...x,
                  width: clamp(o.width + dx, 0.02, 1 - o.x),
                  height: clamp(o.height + dy, 0.015, 1 - o.y),
                },
        ),
      );
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  function key(e: React.KeyboardEvent, b: Box) {
    const step = e.shiftKey ? 0.05 : 0.01;
    const d: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    if (d[e.key]) {
      e.preventDefault();
      change((all) =>
        all.map((x) =>
          x.key === b.key
            ? {
                ...x,
                x: clamp(x.x + d[e.key][0], 0, 1 - x.width),
                y: clamp(x.y + d[e.key][1], 0, 1 - x.height),
              }
            : x,
        ),
      );
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      change((all) => all.filter((x) => x.key !== b.key));
      setSel(null);
    }
  }

  const selected = boxes.find((b) => b.key === sel);
  const everyoneHasSignature = signers.every((s) =>
    boxes.some((b) => b.signerId === s.id && b.kind === 'signature'),
  );
  void wrap;

  return (
    <div className="sg-editor">
      <aside aria-label="Pages" className="sg-thumbs">
        {Array.from({ length: req.document.pages }, (_, i) => i + 1).map((n) => (
          <button
            key={n}
            type="button"
            className="sg-thumb"
            aria-current={n === page ? 'page' : undefined}
            onClick={() => setPage(n)}
          >
            Page {n}
            <small>{boxes.filter((b) => b.page === n).length} champ(s)</small>
          </button>
        ))}
      </aside>
      <section className="sg-canvas" aria-label="Page du document">
        <div className="sg-canvas__nav">
          <strong>{req.document.name}</strong>
          <span>
            <button
              type="button"
              className="tk-btn tk-btn--ghost"
              aria-label="Page précédente"
              disabled={page <= 1}
              onClick={() => setPage(page - 1)}
            >
              ‹
            </button>
            Page {page} sur {req.document.pages}
            <button
              type="button"
              className="tk-btn tk-btn--ghost"
              aria-label="Page suivante"
              disabled={page >= req.document.pages}
              onClick={() => setPage(page + 1)}
            >
              ›
            </button>
          </span>
        </div>
        {pdfError && <p className="tk-error">Le document ne peut pas être lu : {pdfError}</p>}
        <div className="sg-canvas__sheet">
          {doc && (
            <PdfPage doc={doc} page={page} maxWidth={760} className="sg-editable">
              {/* biome-ignore lint/a11y/noStaticElementInteractions: the drop target of the palette; the keyboard way is the palette button */}
              <div
                className="sg-overlay"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => drop(e, page)}
                onPointerDown={() => setSel(null)}
              >
                {boxes
                  .filter((b) => b.page === page)
                  .map((b) => (
                    <div
                      key={b.key}
                      className="sg-field"
                      data-sel={sel === b.key}
                      data-kind={b.kind}
                      // biome-ignore lint/a11y/noNoninteractiveTabindex: a field is a focusable, keyboard movable box
                      tabIndex={0}
                      role="group"
                      aria-label={`${KIND_LABEL[b.kind]} de ${nameOf(b.signerId)}`}
                      style={{
                        left: `${b.x * 100}%`,
                        top: `${b.y * 100}%`,
                        width: `${b.width * 100}%`,
                        height: `${b.height * 100}%`,
                        borderColor: color(b.signerId),
                      }}
                      onPointerDown={(e) => startDrag(e, b, 'move')}
                      onKeyDown={(e) => key(e, b)}
                      onFocus={() => setSel(b.key)}
                    >
                      <span className="sg-field__cap">
                        {KIND_LABEL[b.kind]} · {nameOf(b.signerId).split(' ').pop()}
                      </span>
                      {sel === b.key && (
                        <span
                          className="sg-field__handle"
                          onPointerDown={(e) => startDrag(e, b, 'resize')}
                          aria-hidden="true"
                        />
                      )}
                    </div>
                  ))}
              </div>
            </PdfPage>
          )}
        </div>
      </section>
      <aside className="sg-side" aria-label="Champs">
        <section className="sg-card">
          <h2 className="sg-h2">Champs</h2>
          <label className="sg-label" htmlFor="for">
            Champ pour
          </label>
          <select id="for" className="tk-input" value={forId} onChange={(e) => setForId(e.target.value)}>
            {signers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}, signataire
              </option>
            ))}
          </select>
          <ul className="sg-palette">
            {(Object.keys(KIND_LABEL) as FieldKind[]).map((k) => (
              <li key={k}>
                <button
                  type="button"
                  className="tk-btn"
                  draggable
                  onDragStart={(e) => e.dataTransfer.setData('application/x-sign-kind', k)}
                  onClick={() => addCentered(k)}
                >
                  ⠿ {KIND_LABEL[k]}
                </button>
              </li>
            ))}
          </ul>
          <p className="sg-sub">
            Glissez un champ sur la page, ou cliquez dessus pour le poser au milieu. Il est attribué au
            signataire choisi ci-dessus.
          </p>
        </section>
        {selected && (
          <section className="sg-card" aria-label="Champ sélectionné">
            <h2 className="sg-h2">Champ sélectionné</h2>
            <p>
              {KIND_LABEL[selected.kind]}, page {selected.page}
            </p>
            <label className="sg-label" htmlFor="own">
              Attribué à
            </label>
            <select
              id="own"
              className="tk-input"
              value={selected.signerId}
              onChange={(e) =>
                change((all) =>
                  all.map((b) => (b.key === selected.key ? { ...b, signerId: e.target.value } : b)),
                )
              }
            >
              {signers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}, signataire
                </option>
              ))}
            </select>
            {(selected.kind === 'text' || selected.kind === 'checkbox') && (
              <>
                <label className="sg-label" htmlFor="cap">
                  Légende
                </label>
                <input
                  id="cap"
                  className="tk-input"
                  value={selected.label}
                  onChange={(e) =>
                    change((all) =>
                      all.map((b) => (b.key === selected.key ? { ...b, label: e.target.value } : b)),
                    )
                  }
                />
              </>
            )}
            <label className="sg-check">
              <input
                type="checkbox"
                checked={selected.required}
                onChange={(e) =>
                  change((all) =>
                    all.map((b) => (b.key === selected.key ? { ...b, required: e.target.checked } : b)),
                  )
                }
              />
              Champ obligatoire
            </label>
            <div className="sg-actions">
              <button
                type="button"
                className="tk-btn"
                onClick={() => {
                  const key = `n${++counter}`;
                  change((all) => [
                    ...all,
                    {
                      ...selected,
                      key,
                      id: undefined,
                      x: clamp(selected.x + 0.02, 0, 1 - selected.width),
                      y: clamp(selected.y + 0.02, 0, 1 - selected.height),
                    },
                  ]);
                  setSel(key);
                }}
              >
                Dupliquer
              </button>
              <button
                type="button"
                className="tk-btn"
                onClick={() => {
                  change((all) => all.filter((b) => b.key !== selected.key));
                  setSel(null);
                }}
              >
                Supprimer
              </button>
            </div>
          </section>
        )}
        <section className="sg-card">
          <h2 className="sg-h2">Signataires</h2>
          <ul className="sg-list">
            {signers.map((s) => (
              <li key={s.id}>
                <span className="sg-swatch" style={{ borderColor: color(s.id) }} aria-hidden="true" />{' '}
                <strong>{s.name}</strong>
                <small>{boxes.filter((b) => b.signerId === s.id).length} champs</small>
              </li>
            ))}
          </ul>
          <p className={everyoneHasSignature ? 'sg-ok' : 'sg-warn'} role="status">
            {everyoneHasSignature
              ? '✓ Chacun a au moins un champ Signature.'
              : '! Chacun doit avoir au moins un champ Signature.'}
          </p>
        </section>
      </aside>
      <div className="sg-bar sg-bar--wide">
        <button type="button" className="tk-btn" onClick={back}>
          ← Retour, signataires
        </button>
        <span className="sg-sub" role="status">
          {boxes.length} champs sur {new Set(boxes.map((b) => b.page)).size} pages,{' '}
          {saved === 'saving' ? 'enregistrement…' : 'enregistrés automatiquement dans le brouillon'}
        </span>
        <ErrorLine error={error} />
        <button
          type="button"
          className="tk-btn tk-btn--primary"
          disabled={!everyoneHasSignature || saved === 'saving'}
          onClick={async () => {
            await qc.invalidateQueries({ queryKey: ['sign'] });
            next();
          }}
        >
          Continuer, message et envoi
        </button>
      </div>
    </div>
  );
}

// ---- 4. message and sending ----

function StepMessage({ req, back }: { req: SignRequest; back: () => void }) {
  const sign = useSign();
  const nav = useNavigate();
  const qc = useQueryClient();
  const cfg = useGet<Config>('/api/config');
  const [subject, setSubject] = useState(req.message?.subject ?? '');
  const [body, setBody] = useState(req.message?.body ?? '');
  const [due, setDue] = useState(req.dueAt ? req.dueAt.slice(0, 10) : '');
  const [rem, setRem] = useState<Reminders>(req.reminders);
  const [remOn, setRemOn] = useState(req.reminders.maxCount > 0);
  const [channels, setChannels] = useState<Record<string, 'email' | 'sms'>>({});
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const signers = req.signers.filter((s) => s.state !== 'replaced');
  const external = signers.filter((s) => !s.internal && s.role === 'signer');

  // Keeps the placeholders readable: {{signer}} is each person's name when the mail goes out.
  const patch = () => ({
    message: { subject, body },
    ...(due ? { dueAt: new Date(`${due}T23:59:00`).toISOString() } : {}),
    reminders: remOn ? rem : { ...rem, maxCount: 0 },
  });

  async function saveDraft() {
    await sign.send('PATCH', `/api/requests/${req.id}`, patch());
    if (Object.keys(channels).length) {
      await sign.send(
        'PUT',
        `/api/requests/${req.id}/signers`,
        signers.map((s) => ({
          ...(s.userId ? { userId: s.userId } : { name: s.name, email: s.email }),
          role: s.role,
          step: s.step,
          otpChannel: channels[s.id] ?? s.otpChannel,
        })),
      );
    }
  }
  async function run(send: boolean) {
    setBusy(true);
    setError(null);
    try {
      await saveDraft();
      if (send) {
        const r = await sign.send<SignRequest>('POST', `/api/requests/${req.id}/send`);
        await qc.invalidateQueries({ queryKey: ['sign'] });
        nav(`/requests/${r.id}`);
      } else nav('/?view=drafts');
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }

  const tpl = cfg.data?.messageTemplates ?? [];
  return (
    <div className="sg-cols sg-cols--msg">
      <section className="sg-card" aria-labelledby="msg-h">
        <h2 id="msg-h" className="sg-h2">
          Message d'invitation
        </h2>
        <label className="sg-label" htmlFor="tpl">
          Modèle
        </label>
        <select
          id="tpl"
          className="tk-input"
          defaultValue=""
          onChange={(e) => {
            const t = tpl.find((x) => x.id === e.target.value);
            if (t) {
              setSubject(t.subject);
              setBody(t.body);
            }
          }}
        >
          <option value="">Modèle de l'entreprise…</option>
          {tpl.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
        <label className="sg-label" htmlFor="subj">
          Objet
        </label>
        <input id="subj" className="tk-input" value={subject} onChange={(e) => setSubject(e.target.value)} />
        <label className="sg-label" htmlFor="body">
          Message
        </label>
        <textarea
          id="body"
          className="tk-input"
          rows={9}
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
        <p className="sg-sub">
          Vous pouvez utiliser {'{{signer}}'}, {'{{sender}}'}, {'{{title}}'} et {'{{deadline}}'}. Le texte
          vaut pour cette demande seulement.
        </p>
      </section>
      <aside className="sg-side">
        <section className="sg-card" aria-labelledby="rec-h">
          <h2 id="rec-h" className="sg-h2">
            Récapitulatif
          </h2>
          <dl className="sg-dl">
            <dt>Document</dt>
            <dd>
              {req.document.name}, {req.document.pages} pages, version figée
            </dd>
            <dt>Circuit</dt>
            <dd>
              {signers
                .filter((s) => s.role !== 'copy')
                .map((s) => `${s.step}. ${s.name}, ${ROLE_LABEL[s.role].toLowerCase()}`)
                .map((t) => (
                  <div key={t}>{t}</div>
                ))}
              {signers
                .filter((s) => s.role === 'copy')
                .map((s) => (
                  <div key={s.id}>Copie : {s.name}</div>
                ))}
            </dd>
            <dt>Champs</dt>
            <dd>{req.fields?.length ?? 0}</dd>
            <dt>Échéance</dt>
            <dd>
              {due
                ? new Date(due).toLocaleDateString('fr-FR', { dateStyle: 'long' })
                : `par défaut, ${cfg.data?.defaults.validityDays ?? 14} jours`}
            </dd>
            <dt>Rappels</dt>
            <dd>{remOn ? `${rem.firstAfterDays} jours, puis tous les ${rem.everyDays} jours` : 'aucun'}</dd>
          </dl>
          <p className="sg-note" role="note">
            Au clic sur « Envoyer », les signataires reçoivent leur lien depuis votre adresse. La version
            reste verrouillée dans Drive. « Enregistrer le brouillon » garde le verrou, supprimer le brouillon
            le lève.
          </p>
        </section>
        <section className="sg-card" aria-labelledby="lvl-h">
          <h2 id="lvl-h" className="sg-h2">
            Niveau de signature et identité
          </h2>
          <label className="sg-label" htmlFor="lvl">
            Niveau de signature
          </label>
          <select id="lvl" className="tk-input" value="simple" onChange={() => undefined}>
            <option value="simple">Simple</option>
            <option value="advanced" disabled>
              Avancée (V2)
            </option>
            <option value="qualified" disabled>
              Qualifiée (plus tard)
            </option>
          </select>
          <p className="sg-sub">
            <span className="sg-badge sg-badge--ok">✓ Simple : disponible</span>{' '}
            <span className="sg-badge sg-badge--plain">Avancée V2</span>{' '}
            <span className="sg-badge sg-badge--plain">Qualifiée plus tard</span>
          </p>
          {external.map((s) => (
            <div key={s.id}>
              <label className="sg-label" htmlFor={`otp-${s.id}`}>
                Code à usage unique envoyé à {s.name}
              </label>
              <select
                id={`otp-${s.id}`}
                className="tk-input"
                value={channels[s.id] ?? s.otpChannel}
                onChange={(e) => setChannels({ ...channels, [s.id]: e.target.value as 'email' | 'sms' })}
              >
                <option value="email">Par mail à {s.email}</option>
                {cfg.data?.otpChannels.includes('sms') && (
                  <option value="sms">
                    Par SMS {s.phoneMasked ? `au ${s.phoneMasked}` : '(téléphone à saisir)'}
                  </option>
                )}
              </select>
            </div>
          ))}
          {signers.some((s) => s.internal && s.role === 'signer') && (
            <p className="sg-sub">Les collègues confirment avec leur passkey avant de signer.</p>
          )}
        </section>
      </aside>
      <section className="sg-card" aria-labelledby="due-h">
        <h2 id="due-h" className="sg-h2">
          Date limite
        </h2>
        <label className="sg-label" htmlFor="due">
          Expire le
        </label>
        <input
          id="due"
          className="tk-input"
          type="date"
          value={due}
          onChange={(e) => setDue(e.target.value)}
        />
        <p className="sg-sub">Passé ce jour, la demande expire et vous êtes prévenu.</p>
        {cfg.data?.apps.mail && due && <p className="sg-ok">✓ Une échéance sera ajoutée à votre agenda.</p>}
      </section>
      <section className="sg-card" aria-labelledby="rm-h">
        <h2 id="rm-h" className="sg-h2">
          Rappels automatiques
        </h2>
        <label className="sg-check">
          <input type="checkbox" checked={remOn} onChange={(e) => setRemOn(e.target.checked)} />
          Relancer les signataires qui n'ont pas signé
        </label>
        <div className="sg-grid2">
          <div>
            <label className="sg-label" htmlFor="r1">
              Premier rappel après (jours)
            </label>
            <input
              id="r1"
              className="tk-input"
              type="number"
              min={1}
              max={30}
              disabled={!remOn}
              value={rem.firstAfterDays}
              onChange={(e) => setRem({ ...rem, firstAfterDays: Number(e.target.value) })}
            />
          </div>
          <div>
            <label className="sg-label" htmlFor="r2">
              Puis tous les (jours)
            </label>
            <input
              id="r2"
              className="tk-input"
              type="number"
              min={1}
              max={30}
              disabled={!remOn}
              value={rem.everyDays}
              onChange={(e) => setRem({ ...rem, everyDays: Number(e.target.value) })}
            />
          </div>
        </div>
        <p className="sg-sub">
          Rappels envoyés à chaque signataire en attente, jusqu'à la date limite. Réglage de l'entreprise :{' '}
          {cfg.data?.defaults.reminders.maxCount ?? 5} rappels au plus.
        </p>
      </section>
      <div className="sg-bar sg-bar--wide">
        <button type="button" className="tk-btn" onClick={back}>
          ← Retour, champs
        </button>
        <ErrorLine error={error} />
        <button type="button" className="tk-btn" disabled={busy} onClick={() => run(false)}>
          Enregistrer le brouillon
        </button>
        <button type="button" className="tk-btn tk-btn--primary" disabled={busy} onClick={() => run(true)}>
          ✉ Envoyer
        </button>
      </div>
    </div>
  );
}

export { ApiError };
