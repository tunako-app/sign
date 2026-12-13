import { type PointerEvent, useEffect, useRef, useState } from 'react';
import { useEscape } from './lib';

export interface MarkValue {
  mode: 'draw' | 'type' | 'upload';
  image?: string;
  text?: string;
  font?: string;
}

/** Words of the dialog; the public page passes its own language, the internal page French. */
export interface MarkWords {
  title: string;
  draw: string;
  type: string;
  upload: string;
  hint: string;
  clear: string;
  cancel: string;
  apply: string;
  typed: string;
  pick: string;
}

export const FR_MARK: MarkWords = {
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
};

const W = 600;
const H = 200;
/** The three signature fonts of the page; Sign only keeps the name and the picture. */
const FONTS: Record<string, string> = {
  script: '64px "Brush Script MT", "Segoe Script", cursive',
  serif: 'italic 56px Georgia, "Times New Roman", serif',
  sans: 'italic 52px system-ui, sans-serif',
};
const FONT_LABEL: Record<string, string> = { script: 'Manuscrite', serif: 'Classique', sans: 'Simple' };

const toBase64 = (c: HTMLCanvasElement) => c.toDataURL('image/png').split(',')[1];

/** Draw, type or import a signature: all three end as a PNG the server draws in the field (SIG-016). */
export function MarkDialog({
  name,
  words = FR_MARK,
  onDone,
  onClose,
}: {
  name: string;
  words?: MarkWords;
  onDone: (m: MarkValue) => void;
  onClose: () => void;
}) {
  useEscape(onClose);
  const [tab, setTab] = useState<'draw' | 'type' | 'upload'>('draw');
  const pad = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState(false);
  const [text, setText] = useState(name);
  const [font, setFont] = useState('script');
  const [uploaded, setUploaded] = useState<string | null>(null);
  const [error, setError] = useState('');
  const last = useRef<[number, number] | null>(null);

  useEffect(() => {
    const ctx = pad.current?.getContext('2d');
    if (ctx) {
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#14233c';
    }
  }, [tab]);

  const at = (e: PointerEvent<HTMLCanvasElement>): [number, number] => {
    const r = (e.currentTarget as HTMLCanvasElement).getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H];
  };
  const down = (e: PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    last.current = at(e);
  };
  const move = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!last.current) return;
    const ctx = pad.current?.getContext('2d');
    const p = at(e);
    if (!ctx) return;
    ctx.beginPath();
    ctx.moveTo(...last.current);
    ctx.lineTo(...p);
    ctx.stroke();
    last.current = p;
    setDrawn(true);
  };

  function typedImage(): string {
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d') as CanvasRenderingContext2D;
    ctx.fillStyle = '#14233c';
    ctx.font = FONTS[font];
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 20, H / 2, W - 40);
    return toBase64(c);
  }

  function pickFile(file: File | undefined) {
    if (!file) return;
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      const k = Math.min(1, W / img.width, H / img.height);
      c.width = Math.round(img.width * k);
      c.height = Math.round(img.height * k);
      c.getContext('2d')?.drawImage(img, 0, 0, c.width, c.height);
      setUploaded(toBase64(c));
      setError('');
    };
    img.onerror = () => setError('Image illisible.');
    img.src = URL.createObjectURL(file);
  }

  const ready = tab === 'draw' ? drawn : tab === 'type' ? !!text.trim() : !!uploaded;
  function apply() {
    if (tab === 'draw' && pad.current) onDone({ mode: 'draw', image: toBase64(pad.current) });
    else if (tab === 'type') onDone({ mode: 'type', text: text.trim(), font, image: typedImage() });
    else if (uploaded) onDone({ mode: 'upload', image: uploaded });
  }

  return (
    <div className="sg-modal">
      <div
        className="sg-modal__card sg-modal__card--wide"
        role="dialog"
        aria-modal="true"
        aria-label={words.title}
      >
        <div className="sg-modal__head">
          <h2>{words.title}</h2>
          <button type="button" className="tk-btn tk-btn--ghost" onClick={onClose} aria-label={words.cancel}>
            ✕
          </button>
        </div>
        <div role="tablist" className="sg-tabs sg-tabs--small" aria-label={words.title}>
          {(['draw', 'type', 'upload'] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              className="sg-tab"
              onClick={() => setTab(t)}
            >
              {words[t]}
            </button>
          ))}
        </div>
        {tab === 'draw' && (
          <>
            <canvas
              ref={pad}
              width={W}
              height={H}
              className="sg-pad"
              aria-label={words.hint}
              onPointerDown={down}
              onPointerMove={move}
              onPointerUp={() => {
                last.current = null;
              }}
            />
            <p className="sg-sub">{words.hint}</p>
            <button
              type="button"
              className="tk-btn"
              onClick={() => {
                pad.current?.getContext('2d')?.clearRect(0, 0, W, H);
                setDrawn(false);
              }}
            >
              {words.clear}
            </button>
          </>
        )}
        {tab === 'type' && (
          <>
            <label className="sg-label" htmlFor="mk-text">
              {words.typed}
            </label>
            <input
              id="mk-text"
              className="tk-input"
              maxLength={100}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <div className="sg-fonts" role="radiogroup" aria-label="Police">
              {Object.keys(FONTS).map((f) => (
                <label key={f} className="sg-radio" data-on={font === f}>
                  <input type="radio" name="font" checked={font === f} onChange={() => setFont(f)} />
                  <span style={{ font: FONTS[f].replace(/\d+px/, '28px') }}>{text || FONT_LABEL[f]}</span>
                </label>
              ))}
            </div>
          </>
        )}
        {tab === 'upload' && (
          <>
            <label className="sg-label" htmlFor="mk-file">
              {words.pick}
            </label>
            <input
              id="mk-file"
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => pickFile(e.target.files?.[0])}
            />
            {uploaded && (
              <img alt="" className="sg-pad sg-pad--img" src={`data:image/png;base64,${uploaded}`} />
            )}
            {error && <p className="tk-error">{error}</p>}
          </>
        )}
        <div className="sg-actions">
          <button type="button" className="tk-btn" onClick={onClose}>
            {words.cancel}
          </button>
          <button type="button" className="tk-btn tk-btn--primary" disabled={!ready} onClick={apply}>
            ✓ {words.apply}
          </button>
        </div>
      </div>
    </div>
  );
}
