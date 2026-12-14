// The words of the public signing page and of the codes mailed to external signers, in the five languages the
// admin may offer (fr, en, de, es, it). Mails the sender writes (invitation, reminder) are theirs, not ours.
export const LANGS = ['fr', 'en', 'de', 'es', 'it'] as const;
export type Lang = (typeof LANGS)[number];
export const isLang = (v: unknown): v is Lang =>
  typeof v === 'string' && (LANGS as readonly string[]).includes(v);

interface Words {
  consent: string;
  notice: (years: number) => string;
  otpSubject: string;
  otpBody: (code: string, minutes: number) => string;
  next: (name: string) => string;
  signed: string;
  refused: string;
  resultSubject: (title: string) => string;
  resultBody: (title: string) => string;
  refusedSubject: (title: string) => string;
  refusedBody: (title: string, who: string, reason: string) => string;
  cancelledSubject: (title: string) => string;
  cancelledBody: (title: string) => string;
  reminderSubject: (title: string) => string;
  reminderBody: (title: string, link: string) => string;
}

const W: Record<Lang, Words> = {
  fr: {
    consent: "J'ai lu le document en entier et j'accepte de le signer électroniquement.",
    notice: (y) =>
      `Pour prouver cette signature, Tunako Sign conserve votre nom, votre adresse e-mail, votre adresse IP et l'heure de chaque étape pendant ${y} ans, la durée de la preuve. Ces données ne servent qu'à cela.`,
    otpSubject: 'Votre code de signature',
    otpBody: (c, m) =>
      `Votre code de signature : ${c}\nIl est valable ${m} minutes. Ne le communiquez à personne.`,
    next: (n) => `Contresignature de ${n} après la vôtre`,
    signed: 'Signé',
    refused: 'Refusé',
    resultSubject: (t) => `Document signé : ${t}`,
    resultBody: (t) =>
      `Toutes les signatures sont réunies pour « ${t} ». Le PDF signé et le dossier de preuve sont joints.`,
    refusedSubject: (t) => `Signature refusée : ${t}`,
    refusedBody: (t, w, r) => `${w} a refusé de signer « ${t} ».\nMotif : ${r}`,
    cancelledSubject: (t) => `Demande annulée : ${t}`,
    cancelledBody: (t) => `La demande de signature « ${t} » a été annulée. Votre lien ne fonctionne plus.`,
    reminderSubject: (t) => `Rappel : ${t} attend votre signature`,
    reminderBody: (t, l) => `« ${t} » attend encore votre signature.\n${l}`,
  },
  en: {
    consent: 'I have read the whole document and I agree to sign it electronically.',
    notice: (y) =>
      `To prove this signature, Tunako Sign keeps your name, e-mail address, IP address and the time of each step for ${y} years, the duration of the proof. This data is used for nothing else.`,
    otpSubject: 'Your signing code',
    otpBody: (c, m) => `Your signing code: ${c}\nIt is valid for ${m} minutes. Do not share it.`,
    next: (n) => `Countersignature by ${n} after yours`,
    signed: 'Signed',
    refused: 'Refused',
    resultSubject: (t) => `Signed document: ${t}`,
    resultBody: (t) => `Every signature is in for "${t}". The signed PDF and the proof file are attached.`,
    refusedSubject: (t) => `Signature refused: ${t}`,
    refusedBody: (t, w, r) => `${w} refused to sign "${t}".\nReason: ${r}`,
    cancelledSubject: (t) => `Request cancelled: ${t}`,
    cancelledBody: (t) => `The signature request "${t}" was cancelled. Your link no longer works.`,
    reminderSubject: (t) => `Reminder: ${t} waits for your signature`,
    reminderBody: (t, l) => `"${t}" still waits for your signature.\n${l}`,
  },
  de: {
    consent: 'Ich habe das gesamte Dokument gelesen und stimme der elektronischen Unterzeichnung zu.',
    notice: (y) =>
      `Zum Nachweis dieser Unterschrift speichert Tunako Sign Ihren Namen, Ihre E-Mail-Adresse, Ihre IP-Adresse und die Uhrzeit jedes Schritts ${y} Jahre lang, solange der Nachweis gilt. Die Daten dienen nur diesem Zweck.`,
    otpSubject: 'Ihr Unterschriftscode',
    otpBody: (c, m) => `Ihr Unterschriftscode: ${c}\nEr ist ${m} Minuten gültig. Geben Sie ihn nicht weiter.`,
    next: (n) => `Gegenzeichnung durch ${n} nach Ihrer`,
    signed: 'Unterschrieben',
    refused: 'Abgelehnt',
    resultSubject: (t) => `Unterschriebenes Dokument: ${t}`,
    resultBody: (t) =>
      `Alle Unterschriften für „${t}“ liegen vor. Das signierte PDF und der Nachweis sind angehängt.`,
    refusedSubject: (t) => `Unterschrift abgelehnt: ${t}`,
    refusedBody: (t, w, r) => `${w} hat die Unterschrift unter „${t}“ abgelehnt.\nGrund: ${r}`,
    cancelledSubject: (t) => `Anfrage abgebrochen: ${t}`,
    cancelledBody: (t) => `Die Signaturanfrage „${t}“ wurde abgebrochen. Ihr Link funktioniert nicht mehr.`,
    reminderSubject: (t) => `Erinnerung: ${t} wartet auf Ihre Unterschrift`,
    reminderBody: (t, l) => `„${t}“ wartet noch auf Ihre Unterschrift.\n${l}`,
  },
  es: {
    consent: 'He leído todo el documento y acepto firmarlo electrónicamente.',
    notice: (y) =>
      `Para probar esta firma, Tunako Sign conserva su nombre, su correo, su dirección IP y la hora de cada paso durante ${y} años, la duración de la prueba. Estos datos solo sirven para eso.`,
    otpSubject: 'Su código de firma',
    otpBody: (c, m) => `Su código de firma: ${c}\nEs válido ${m} minutos. No lo comparta.`,
    next: (n) => `Contrafirma de ${n} después de la suya`,
    signed: 'Firmado',
    refused: 'Rechazado',
    resultSubject: (t) => `Documento firmado: ${t}`,
    resultBody: (t) => `Ya están todas las firmas de «${t}». El PDF firmado y la prueba van adjuntos.`,
    refusedSubject: (t) => `Firma rechazada: ${t}`,
    refusedBody: (t, w, r) => `${w} ha rechazado firmar «${t}».\nMotivo: ${r}`,
    cancelledSubject: (t) => `Solicitud cancelada: ${t}`,
    cancelledBody: (t) => `La solicitud de firma «${t}» fue cancelada. Su enlace ya no funciona.`,
    reminderSubject: (t) => `Recordatorio: ${t} espera su firma`,
    reminderBody: (t, l) => `«${t}» todavía espera su firma.\n${l}`,
  },
  it: {
    consent: "Ho letto l'intero documento e accetto di firmarlo elettronicamente.",
    notice: (y) =>
      `Per provare questa firma, Tunako Sign conserva il suo nome, il suo indirizzo e-mail, il suo indirizzo IP e l'ora di ogni passaggio per ${y} anni, la durata della prova. Questi dati servono solo a questo.`,
    otpSubject: 'Il suo codice di firma',
    otpBody: (c, m) => `Il suo codice di firma: ${c}\nÈ valido ${m} minuti. Non lo condivida.`,
    next: (n) => `Controfirma di ${n} dopo la sua`,
    signed: 'Firmato',
    refused: 'Rifiutato',
    resultSubject: (t) => `Documento firmato: ${t}`,
    resultBody: (t) =>
      `Tutte le firme di «${t}» sono state raccolte. Il PDF firmato e la prova sono allegati.`,
    refusedSubject: (t) => `Firma rifiutata: ${t}`,
    refusedBody: (t, w, r) => `${w} ha rifiutato di firmare «${t}».\nMotivo: ${r}`,
    cancelledSubject: (t) => `Richiesta annullata: ${t}`,
    cancelledBody: (t) => `La richiesta di firma «${t}» è stata annullata. Il suo link non funziona più.`,
    reminderSubject: (t) => `Promemoria: ${t} attende la sua firma`,
    reminderBody: (t, l) => `«${t}» attende ancora la sua firma.\n${l}`,
  },
};

export const words = (lang: Lang): Words => W[lang];

/** The signature fonts the page offers for a typed name; the page draws them, Sign only keeps the name. */
export const SIGNATURE_FONTS = ['script', 'serif', 'sans'];

/** The first language of an Accept-Language header that the admin offers, else the default. */
export function pickLang(accept: string | undefined, offered: Lang[], fallback: Lang): Lang {
  for (const part of (accept ?? '').split(',')) {
    const code = part.split(';')[0].trim().slice(0, 2).toLowerCase();
    if (isLang(code) && offered.includes(code)) return code;
  }
  return fallback;
}
