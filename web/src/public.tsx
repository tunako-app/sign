import { useEffect, useMemo, useState } from 'react';
import { ErrorLine, type Field, KIND_LABEL, useEscape } from './lib';
import { MarkDialog, type MarkValue, type MarkWords } from './mark';
import { PdfPage, usePdf } from './pdf';

type Lang = 'fr' | 'en' | 'de' | 'es' | 'it';

interface Words {
  asks: string;
  language: string;
  verifyTitle: string;
  codeSent: (target: string, title: string, sender: string) => string;
  codeLabel: string;
  digitsHint: string;
  validate: string;
  resend: string;
  codeHelp: string;
  personal: string;
  fields: string;
  fieldsDone: (a: number, b: number) => string;
  agree: string;
  sign: string;
  refuse: string;
  refuseTitle: string;
  refuseWhy: (sender: string) => string;
  refuseReason: string;
  refuseSent: string;
  back: string;
  doRefuse: string;
  thanks: string;
  signedText: string;
  completedText: string;
  download: string;
  states: Record<string, string>;
  later: string;
  footer: (org: string) => string;
  todo: string;
  autoFilled: string;
  mark: MarkWords;
  required: string;
}

const FR: Words = {
  asks: 'vous demande une signature',
  language: 'Langue',
  verifyTitle: "Vérifions que c'est bien vous",
  codeSent: (t, title, s) =>
    `Un code à 6 chiffres a été envoyé à ${t}. Saisissez-le pour ouvrir « ${title} », envoyé par ${s}.`,
  codeLabel: 'Code à 6 chiffres',
  digitsHint: 'Les chiffres reçus, sans espace.',
  validate: 'Valider le code',
  resend: 'Renvoyer le code',
  codeHelp:
    "Le code est valable 10 minutes. Vous ne l'avez pas reçu ? Regardez dans vos courriers indésirables, puis demandez-en un nouveau.",
  personal: 'Cette page est personnelle. Ne transmettez pas son lien.',
  fields: 'Vos champs à remplir',
  fieldsDone: (a, b) => `${a} champs sur ${b}`,
  agree: 'Votre accord',
  sign: 'Signer',
  refuse: 'Refuser',
  refuseTitle: 'Refuser de signer',
  refuseWhy: (s) =>
    `${s} sera prévenu de votre refus avec le motif que vous indiquez. Le document ne sera pas signé.`,
  refuseReason: 'Motif du refus (obligatoire)',
  refuseSent: 'Ce texte sera envoyé à l’émetteur. Le motif est obligatoire.',
  back: 'Retour',
  doRefuse: 'Refuser le document',
  thanks: 'Merci',
  signedText: 'Votre signature est enregistrée.',
  completedText: 'Toutes les signatures sont réunies. Le PDF signé vous est aussi envoyé par mail.',
  download: 'Télécharger le PDF signé',
  states: {
    completed: 'Cette demande est terminée : le document est signé.',
    cancelled: "Cette demande a été annulée par l'émetteur. Ce lien ne fonctionne plus.",
    expired: 'Cette demande a expiré. Demandez un nouveau lien à son émetteur.',
    refused: 'Cette demande a été refusée.',
    notfound: "Ce lien n'est pas valable.",
  },
  later: 'Ce n’est pas encore votre tour.',
  footer: (o) => `Signature électronique fournie par Tunako Sign, hébergée par ${o}.`,
  todo: 'à faire',
  autoFilled: 'rempli à la signature',
  required: 'obligatoire',
  mark: {
    title: 'Signez le document',
    draw: 'Dessiner',
    type: 'Taper',
    upload: 'Importer',
    hint: 'Signez ici avec la souris ou le doigt',
    clear: 'Effacer',
    cancel: 'Annuler',
    apply: 'Appliquer ma signature',
    typed: 'Votre nom',
    pick: 'Choisir une image',
  },
};
const EN: Words = {
  asks: 'asks you to sign',
  language: 'Language',
  verifyTitle: "Let's check it is you",
  codeSent: (t, title, s) => `A 6 digit code was sent to ${t}. Enter it to open "${title}", sent by ${s}.`,
  codeLabel: '6 digit code',
  digitsHint: 'The digits you received, without spaces.',
  validate: 'Check the code',
  resend: 'Send the code again',
  codeHelp:
    'The code is valid for 10 minutes. Did not get it? Look in your junk mail, then ask for a new one.',
  personal: 'This page is personal. Do not share its link.',
  fields: 'Your fields to fill',
  fieldsDone: (a, b) => `${a} fields of ${b}`,
  agree: 'Your agreement',
  sign: 'Sign',
  refuse: 'Refuse',
  refuseTitle: 'Refuse to sign',
  refuseWhy: (s) =>
    `${s} will be told of your refusal with the reason you give. The document will not be signed.`,
  refuseReason: 'Reason for the refusal (required)',
  refuseSent: 'This text is sent to the sender. The reason is required.',
  back: 'Back',
  doRefuse: 'Refuse the document',
  thanks: 'Thank you',
  signedText: 'Your signature is recorded.',
  completedText: 'Every signature is in. The signed PDF is also mailed to you.',
  download: 'Download the signed PDF',
  states: {
    completed: 'This request is finished: the document is signed.',
    cancelled: 'This request was cancelled by its sender. This link no longer works.',
    expired: 'This request expired. Ask its sender for a new link.',
    refused: 'This request was refused.',
    notfound: 'This link is not valid.',
  },
  later: 'It is not your turn yet.',
  footer: (o) => `Electronic signature provided by Tunako Sign, hosted by ${o}.`,
  todo: 'to do',
  autoFilled: 'filled when you sign',
  required: 'required',
  mark: {
    title: 'Sign the document',
    draw: 'Draw',
    type: 'Type',
    upload: 'Import',
    hint: 'Sign here with the mouse or your finger',
    clear: 'Clear',
    cancel: 'Cancel',
    apply: 'Apply my signature',
    typed: 'Your name',
    pick: 'Choose an image',
  },
};
const DE: Words = {
  ...EN,
  asks: 'bittet Sie um eine Unterschrift',
  language: 'Sprache',
  verifyTitle: 'Prüfen wir, dass Sie es sind',
  codeSent: (t, title, s) =>
    `Ein 6-stelliger Code wurde an ${t} gesendet. Geben Sie ihn ein, um „${title}“ von ${s} zu öffnen.`,
  codeLabel: '6-stelliger Code',
  digitsHint: 'Die erhaltenen Ziffern ohne Leerzeichen.',
  validate: 'Code prüfen',
  resend: 'Code erneut senden',
  codeHelp:
    'Der Code gilt 10 Minuten. Nicht erhalten? Schauen Sie im Spam-Ordner und fordern Sie einen neuen an.',
  personal: 'Diese Seite ist persönlich. Geben Sie den Link nicht weiter.',
  fields: 'Ihre auszufüllenden Felder',
  fieldsDone: (a, b) => `${a} von ${b} Feldern`,
  agree: 'Ihre Zustimmung',
  sign: 'Unterschreiben',
  refuse: 'Ablehnen',
  refuseTitle: 'Unterschrift ablehnen',
  refuseWhy: (s) =>
    `${s} wird über Ihre Ablehnung samt Begründung informiert. Das Dokument wird nicht unterschrieben.`,
  refuseReason: 'Grund der Ablehnung (Pflicht)',
  refuseSent: 'Dieser Text wird dem Absender übermittelt. Der Grund ist Pflicht.',
  back: 'Zurück',
  doRefuse: 'Dokument ablehnen',
  thanks: 'Danke',
  signedText: 'Ihre Unterschrift wurde gespeichert.',
  completedText: 'Alle Unterschriften liegen vor. Das signierte PDF wird Ihnen auch per Mail gesendet.',
  download: 'Signiertes PDF herunterladen',
  states: {
    completed: 'Diese Anfrage ist abgeschlossen: das Dokument ist unterschrieben.',
    cancelled: 'Diese Anfrage wurde vom Absender abgebrochen. Der Link funktioniert nicht mehr.',
    expired: 'Diese Anfrage ist abgelaufen. Bitten Sie den Absender um einen neuen Link.',
    refused: 'Diese Anfrage wurde abgelehnt.',
    notfound: 'Dieser Link ist ungültig.',
  },
  later: 'Sie sind noch nicht an der Reihe.',
  footer: (o) => `Elektronische Signatur von Tunako Sign, gehostet von ${o}.`,
  todo: 'offen',
  autoFilled: 'wird beim Unterschreiben ausgefüllt',
  required: 'Pflicht',
  mark: {
    title: 'Dokument unterschreiben',
    draw: 'Zeichnen',
    type: 'Tippen',
    upload: 'Importieren',
    hint: 'Unterschreiben Sie hier mit Maus oder Finger',
    clear: 'Löschen',
    cancel: 'Abbrechen',
    apply: 'Unterschrift anbringen',
    typed: 'Ihr Name',
    pick: 'Bild wählen',
  },
};
const ES: Words = {
  ...EN,
  asks: 'le pide una firma',
  language: 'Idioma',
  verifyTitle: 'Comprobemos que es usted',
  codeSent: (t, title, s) =>
    `Se envió un código de 6 cifras a ${t}. Introdúzcalo para abrir «${title}», enviado por ${s}.`,
  codeLabel: 'Código de 6 cifras',
  digitsHint: 'Las cifras recibidas, sin espacios.',
  validate: 'Validar el código',
  resend: 'Reenviar el código',
  codeHelp: 'El código vale 10 minutos. ¿No lo recibió? Mire en el correo no deseado y pida otro.',
  personal: 'Esta página es personal. No comparta su enlace.',
  fields: 'Sus campos por rellenar',
  fieldsDone: (a, b) => `${a} campos de ${b}`,
  agree: 'Su conformidad',
  sign: 'Firmar',
  refuse: 'Rechazar',
  refuseTitle: 'Rechazar la firma',
  refuseWhy: (s) => `${s} será avisado de su rechazo con el motivo que indique. El documento no se firmará.`,
  refuseReason: 'Motivo del rechazo (obligatorio)',
  refuseSent: 'Este texto se envía al emisor. El motivo es obligatorio.',
  back: 'Volver',
  doRefuse: 'Rechazar el documento',
  thanks: 'Gracias',
  signedText: 'Su firma está registrada.',
  completedText: 'Ya están todas las firmas. El PDF firmado también se le envía por correo.',
  download: 'Descargar el PDF firmado',
  states: {
    completed: 'Esta solicitud ha terminado: el documento está firmado.',
    cancelled: 'El emisor canceló esta solicitud. El enlace ya no funciona.',
    expired: 'Esta solicitud ha caducado. Pida un nuevo enlace a su emisor.',
    refused: 'Esta solicitud fue rechazada.',
    notfound: 'Este enlace no es válido.',
  },
  later: 'Todavía no es su turno.',
  footer: (o) => `Firma electrónica proporcionada por Tunako Sign, alojada por ${o}.`,
  todo: 'por hacer',
  autoFilled: 'se rellena al firmar',
  required: 'obligatorio',
  mark: {
    title: 'Firme el documento',
    draw: 'Dibujar',
    type: 'Escribir',
    upload: 'Importar',
    hint: 'Firme aquí con el ratón o el dedo',
    clear: 'Borrar',
    cancel: 'Cancelar',
    apply: 'Aplicar mi firma',
    typed: 'Su nombre',
    pick: 'Elegir una imagen',
  },
};
const IT: Words = {
  ...EN,
  asks: 'le chiede una firma',
  language: 'Lingua',
  verifyTitle: 'Verifichiamo che sia lei',
  codeSent: (t, title, s) =>
    `Un codice di 6 cifre è stato inviato a ${t}. Lo inserisca per aprire «${title}», inviato da ${s}.`,
  codeLabel: 'Codice di 6 cifre',
  digitsHint: 'Le cifre ricevute, senza spazi.',
  validate: 'Convalida il codice',
  resend: 'Invia di nuovo il codice',
  codeHelp:
    'Il codice vale 10 minuti. Non l’ha ricevuto? Controlli la posta indesiderata e ne chieda uno nuovo.',
  personal: 'Questa pagina è personale. Non condivida il suo link.',
  fields: 'I suoi campi da compilare',
  fieldsDone: (a, b) => `${a} campi su ${b}`,
  agree: 'Il suo consenso',
  sign: 'Firma',
  refuse: 'Rifiuta',
  refuseTitle: 'Rifiutare di firmare',
  refuseWhy: (s) =>
    `${s} sarà avvisato del suo rifiuto con il motivo indicato. Il documento non sarà firmato.`,
  refuseReason: 'Motivo del rifiuto (obbligatorio)',
  refuseSent: 'Questo testo viene inviato al mittente. Il motivo è obbligatorio.',
  back: 'Indietro',
  doRefuse: 'Rifiuta il documento',
  thanks: 'Grazie',
  signedText: 'La sua firma è registrata.',
  completedText: 'Tutte le firme sono state raccolte. Il PDF firmato le viene inviato anche per e-mail.',
  download: 'Scarica il PDF firmato',
  states: {
    completed: 'Questa richiesta è conclusa: il documento è firmato.',
    cancelled: 'Questa richiesta è stata annullata dal mittente. Il link non funziona più.',
    expired: 'Questa richiesta è scaduta. Chieda un nuovo link al mittente.',
    refused: 'Questa richiesta è stata rifiutata.',
    notfound: 'Questo link non è valido.',
  },
  later: 'Non è ancora il suo turno.',
  footer: (o) => `Firma elettronica fornita da Tunako Sign, ospitata da ${o}.`,
  todo: 'da fare',
  autoFilled: 'compilato alla firma',
  required: 'obbligatorio',
  mark: {
    title: 'Firmi il documento',
    draw: 'Disegna',
    type: 'Scrivi',
    upload: 'Importa',
    hint: 'Firmi qui con il mouse o con il dito',
    clear: 'Cancella',
    cancel: 'Annulla',
    apply: 'Applica la mia firma',
    typed: 'Il suo nome',
    pick: 'Scegli un’immagine',
  },
};
const WORDS: Record<Lang, Words> = { fr: FR, en: EN, de: DE, es: ES, it: IT };
const LANG_NAME: Record<Lang, string> = {
  fr: 'Français',
  en: 'English',
  de: 'Deutsch',
  es: 'Español',
  it: 'Italiano',
};

interface Open {
  state: 'valid' | 'completed' | 'cancelled' | 'expired' | 'refused' | 'replaced';
  title: string;
  senderName: string;
  organization: string;
  dueAt?: string | null;
  pages?: number;
  target?: { email?: string; phone?: string | null };
  channels?: Array<'email' | 'sms'>;
  defaultChannel?: 'email' | 'sms';
  language: Lang;
  languages: Lang[];
}
interface PubContext {
  title: string;
  senderName?: string;
  signerName?: string;
  myFields: Field[];
  next?: string | null;
  consentText: string;
  dataNotice: string;
  document: { pages: number };
}

class PublicError extends Error {
  constructor(
    readonly status: number,
    readonly body: { message?: string; triesLeft?: number; code?: string },
  ) {
    super(body.message ?? `Erreur ${status}`);
  }
}

/** The page of an outside person: no Tunako bar, no sign-in, the link is the right, a code proves it is them. */
export function PublicApp() {
  const token = window.location.pathname.split('/')[2] ?? '';
  const [lang, setLang] = useState<Lang>(
    () => (new URLSearchParams(window.location.search).get('lang') as Lang) || 'fr',
  );
  const [open, setOpen] = useState<Open | null>(null);
  const [gone, setGone] = useState(false);
  const [session, setSession] = useState<string | null>(null);
  const t = WORDS[lang] ?? FR;

  const call = useMemo(
    () =>
      async function call<T>(method: string, path: string, body?: unknown, withSession = true): Promise<T> {
        const res = await fetch(`/api/public/sign/${token}${path}`, {
          method,
          headers: {
            ...(body ? { 'Content-Type': 'application/json' } : {}),
            ...(withSession && session ? { 'X-Sign-Session': session } : {}),
            'Accept-Language': lang,
          },
          body: body ? JSON.stringify(body) : undefined,
        });
        const text = await res.text();
        const json = text ? JSON.parse(text) : {};
        if (!res.ok) throw new PublicError(res.status, json);
        return json as T;
      },
    [token, session, lang],
  );

  useEffect(() => {
    document.documentElement.lang = lang;
    call<Open>('GET', `?lang=${lang}`, undefined, false)
      .then((o) => {
        setOpen(o);
        if (!new URLSearchParams(window.location.search).get('lang') && o.language !== lang)
          setLang(o.language);
      })
      .catch(() => setGone(true));
  }, [lang]);

  return (
    <div className="sg-public">
      <header className="sg-public__bar">
        <strong>{open?.organization ?? ''}</strong> <span className="sg-sub">{t.asks}</span>
        <span className="sg-public__lang">
          <label htmlFor="lang">{t.language}</label>
          <select
            id="lang"
            className="tk-input"
            value={lang}
            onChange={(e) => setLang(e.target.value as Lang)}
          >
            {(open?.languages ?? ['fr', 'en', 'de', 'es', 'it']).map((l) => (
              <option key={l} value={l}>
                {LANG_NAME[l]}
              </option>
            ))}
          </select>
        </span>
      </header>
      <main className="sg-public__main" id="main">
        {gone && (
          <p className="sg-card" role="alert">
            {t.states.notfound}
          </p>
        )}
        {open && open.state !== 'valid' && (
          <p className="sg-card" role="status">
            {t.states[open.state] ?? t.states.notfound}
          </p>
        )}
        {open?.state === 'valid' && !session && (
          <Verify open={open} t={t} call={call} onSession={setSession} />
        )}
        {open?.state === 'valid' && session && (
          <Signing open={open} t={t} call={call} lang={lang} session={session} token={token} />
        )}
      </main>
      <footer className="sg-public__foot">{t.footer(open?.organization ?? '')}</footer>
    </div>
  );
}

type Call = <T>(method: string, path: string, body?: unknown, withSession?: boolean) => Promise<T>;

function Verify({
  open,
  t,
  call,
  onSession,
}: {
  open: Open;
  t: Words;
  call: Call;
  onSession: (s: string) => void;
}) {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [target, setTarget] = useState(open.target?.email ?? '');
  const [channel, setChannel] = useState<'email' | 'sms'>(open.defaultChannel ?? 'email');
  const [busy, setBusy] = useState(false);

  async function send(ch = channel) {
    setError('');
    try {
      const r = await call<{ target: string }>('POST', '/code', { channel: ch }, false);
      setTarget(r.target);
    } catch (e) {
      setError(e instanceof PublicError ? (e.body.message ?? '') : String(e));
    }
  }
  // The code goes out when the page opens, as the mockup says it already did.
  useEffect(() => {
    void send();
  }, []);

  async function check() {
    setBusy(true);
    setError('');
    try {
      onSession((await call<{ session: string }>('POST', '/verify', { code }, false)).session);
    } catch (e) {
      const b = e instanceof PublicError ? e.body : {};
      setError(`${b.message ?? ''}${b.triesLeft !== undefined ? ` (${b.triesLeft})` : ''}`);
      setBusy(false);
    }
  }

  return (
    <section className="sg-card sg-verify" aria-labelledby="vt">
      <h1 id="vt" className="sg-h1">
        {t.verifyTitle}
      </h1>
      <p>{t.codeSent(target, open.title, open.senderName)}</p>
      {open.channels && open.channels.length > 1 && (
        <div role="radiogroup" aria-label="Canal" className="sg-radios">
          {open.channels.map((c) => (
            <label key={c} className="sg-radio" data-on={channel === c}>
              <input
                type="radio"
                name="ch"
                checked={channel === c}
                onChange={() => {
                  setChannel(c);
                  void send(c);
                }}
              />
              {c === 'sms' ? 'SMS' : 'E-mail'}
            </label>
          ))}
        </div>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void check();
        }}
      >
        <label className="sg-label" htmlFor="code">
          {t.codeLabel}
        </label>
        <input
          id="code"
          className="tk-input sg-code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          maxLength={6}
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          aria-describedby="code-h"
        />
        <p id="code-h" className="sg-sub">
          {t.digitsHint}
        </p>
        <div className="sg-actions">
          <button type="submit" className="tk-btn tk-btn--primary" disabled={code.length !== 6 || busy}>
            {t.validate}
          </button>
          <button type="button" className="tk-btn" onClick={() => send()}>
            ⟳ {t.resend}
          </button>
        </div>
      </form>
      {error && (
        <p className="tk-error" role="alert">
          {error}
        </p>
      )}
      <p className="sg-sub">{t.codeHelp}</p>
      <p className="sg-sub">🔒 {t.personal}</p>
    </section>
  );
}

function Signing({
  open,
  t,
  call,
  lang,
  session,
  token,
}: {
  open: Open;
  t: Words;
  call: Call;
  lang: Lang;
  session: string;
  token: string;
}) {
  useEscape(() => setDialog(null));
  const [ctx, setCtx] = useState<PubContext | null>(null);
  const [blocked, setBlocked] = useState<string | null>(null);
  const [consent, setConsent] = useState(false);
  const [dialog, setDialog] = useState<'mark' | 'refuse' | null>(null);
  const [text, setText] = useState<Record<string, string | boolean>>({});
  const [reason, setReason] = useState('');
  const [result, setResult] = useState<{
    state: string;
    next?: string | null;
    downloadUntil?: string;
  } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    call<PubContext>('GET', `/context?lang=${lang}`)
      .then(setCtx)
      .catch((e) => setBlocked(e instanceof PublicError && e.status === 409 ? t.later : t.states.notfound));
  }, [lang, session]);

  const { doc, error: pdfError } = usePdf(async () => {
    const res = await fetch(`/api/public/sign/${token}/document`, { headers: { 'X-Sign-Session': session } });
    if (!res.ok) throw new Error(`${res.status}`);
    return res.arrayBuffer();
  }, `${token}:${session}`);

  if (blocked)
    return (
      <p className="sg-card" role="status">
        {blocked}
      </p>
    );
  if (!ctx) return <p aria-busy="true">…</p>;
  if (result)
    return (
      <section className="sg-card" role="status">
        <h1 className="sg-h1">{result.state === 'refused' ? t.states.refused : t.thanks}</h1>
        <p>
          {result.state === 'completed' ? t.completedText : result.state === 'refused' ? '' : t.signedText}
        </p>
        {result.next && <p className="sg-sub">{result.next}</p>}
        {result.state === 'completed' && (
          <SignedDownload token={token} session={session} label={t.download} />
        )}
      </section>
    );

  const inputs = ctx.myFields.filter((f) => ['text', 'checkbox'].includes(f.kind));
  const marks = ctx.myFields.filter((f) => ['signature', 'initials'].includes(f.kind));
  const missing = inputs.filter((f) => f.required && !text[f.id]);

  async function submit(mark: MarkValue) {
    setDialog(null);
    setBusy(true);
    setError(null);
    try {
      setResult(
        await call('POST', '/sign', {
          mark,
          consent: { accepted: true, acceptedAt: new Date().toISOString(), readThrough: true },
          values: inputs.map((f) =>
            f.kind === 'checkbox'
              ? { fieldId: f.id, checked: text[f.id] === true }
              : { fieldId: f.id, text: String(text[f.id] ?? '') },
          ),
        }),
      );
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }
  async function refuse() {
    setBusy(true);
    try {
      setResult(await call('POST', '/refuse', { reason }));
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  }

  return (
    <>
      <h1 className="sg-h1">{ctx.title}</h1>
      <p className="sg-sub">
        {ctx.senderName} · {open.pages} p.
        {ctx.next ? ` · ${ctx.next}` : ''}
      </p>
      <div className="sg-sign">
        <div className="sg-sign__doc" role="region" aria-label={ctx.title}>
          {pdfError && <p className="tk-error">{pdfError}</p>}
          {doc &&
            Array.from({ length: ctx.document.pages }, (_, i) => i + 1).map((n) => (
              <PdfPage key={n} doc={doc} page={n} maxWidth={820}>
                <div className="sg-overlay" role="presentation">
                  {ctx.myFields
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
                        <span className="sg-field__cap">
                          {KIND_LABEL[f.kind]} · {t.todo}
                        </span>
                      </span>
                    ))}
                </div>
              </PdfPage>
            ))}
        </div>
        <aside className="sg-side">
          <section className="sg-card">
            <h2 className="sg-h2">{t.fields}</h2>
            <p className="sg-sub">
              {t.fieldsDone(ctx.myFields.length - marks.length - inputs.length, ctx.myFields.length)}
            </p>
            <ul className="sg-list">
              {ctx.myFields.map((f) => (
                <li key={f.id}>
                  {KIND_LABEL[f.kind]}, p. {f.page}{' '}
                  <small>({['date', 'name'].includes(f.kind) ? t.autoFilled : t.todo})</small>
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
                  {f.label ?? '✓'} {f.required ? `(${t.required})` : ''}
                </label>
              ) : (
                <div key={f.id}>
                  <label className="sg-label" htmlFor={`t-${f.id}`}>
                    {f.label ?? 'Texte'} {f.required ? `(${t.required})` : ''}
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
          <section className="sg-card">
            <h2 className="sg-h2">{t.agree}</h2>
            <label className="sg-check">
              <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
              {ctx.consentText}
            </label>
            <ErrorLine error={error} />
            <div className="sg-actions">
              <button
                type="button"
                className="tk-btn tk-btn--primary"
                disabled={!consent || busy || missing.length > 0}
                onClick={() => setDialog('mark')}
              >
                ✎ {t.sign}
              </button>
              <button type="button" className="tk-btn" disabled={busy} onClick={() => setDialog('refuse')}>
                ✕ {t.refuse}
              </button>
            </div>
          </section>
          <p className="sg-note" role="note">
            {ctx.dataNotice}
          </p>
        </aside>
      </div>
      {dialog === 'mark' && (
        <MarkDialog
          name={ctx.signerName ?? ''}
          words={t.mark}
          onDone={submit}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'refuse' && (
        <div className="sg-modal">
          <div className="sg-modal__card" role="dialog" aria-modal="true" aria-label={t.refuseTitle}>
            <div className="sg-modal__head">
              <h2>{t.refuseTitle}</h2>
            </div>
            <p>{t.refuseWhy(ctx.senderName ?? '')}</p>
            <label className="sg-label" htmlFor="why">
              {t.refuseReason}
            </label>
            <textarea
              id="why"
              className="tk-input"
              rows={4}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
            <p className="sg-sub">{t.refuseSent}</p>
            <div className="sg-actions">
              <button type="button" className="tk-btn" onClick={() => setDialog(null)}>
                {t.back}
              </button>
              <button
                type="button"
                className="tk-btn tk-btn--danger"
                disabled={!reason.trim() || busy}
                onClick={refuse}
              >
                ✕ {t.doRefuse}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function SignedDownload({ token, session, label }: { token: string; session: string; label: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let revoke = '';
    fetch(`/api/public/sign/${token}/signed`, { headers: { 'X-Sign-Session': session } })
      .then((r) => (r.ok ? r.blob() : Promise.reject(r.status)))
      .then((b) => {
        revoke = URL.createObjectURL(b);
        setUrl(revoke);
      })
      .catch(() => undefined);
    return () => {
      if (revoke) URL.revokeObjectURL(revoke);
    };
  }, [token, session]);
  return url ? (
    <a className="tk-btn tk-btn--primary" href={url} download="document-signe.pdf">
      {label}
    </a>
  ) : null;
}
