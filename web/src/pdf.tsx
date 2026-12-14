import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { type ReactNode, useEffect, useRef, useState } from 'react';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

/** Loads a PDF from bytes the caller fetches (with the right token or session): the page never reads a file path. */
export function usePdf(load: () => Promise<ArrayBuffer>, key: string) {
  const [doc, setDoc] = useState<pdfjs.PDFDocumentProxy | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    let task: pdfjs.PDFDocumentLoadingTask | undefined;
    load()
      .then((data) => {
        task = pdfjs.getDocument({ data });
        return task.promise;
      })
      .then((d) => alive && setDoc(d))
      .catch((e) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
      void task?.destroy();
    };
  }, [key]);
  return { doc, error };
}

/**
 * One page drawn on a canvas that fills its box; `children` sit over it, placed in percent of the page (so a field
 * at x 0.1, y 0.8 is at the same place at any zoom, which is what the API stores).
 */
export function PdfPage({
  doc,
  page,
  maxWidth = 900,
  className,
  children,
  onRef,
}: {
  doc: pdfjs.PDFDocumentProxy;
  page: number;
  maxWidth?: number;
  className?: string;
  children?: ReactNode;
  onRef?: (el: HTMLDivElement | null) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [ratio, setRatio] = useState(Math.SQRT2);
  useEffect(() => {
    let alive = true;
    let render: pdfjs.RenderTask | undefined;
    doc.getPage(page).then((p) => {
      if (!alive || !canvas.current) return;
      const base = p.getViewport({ scale: 1 });
      setRatio(base.height / base.width);
      const scale = (maxWidth / base.width) * Math.min(window.devicePixelRatio || 1, 2);
      const vp = p.getViewport({ scale });
      const el = canvas.current;
      el.width = Math.floor(vp.width);
      el.height = Math.floor(vp.height);
      const ctx = el.getContext('2d');
      if (!ctx) return;
      render = p.render({ canvasContext: ctx, viewport: vp, canvas: el });
      render.promise.catch(() => undefined);
    });
    return () => {
      alive = false;
      render?.cancel();
    };
  }, [doc, page, maxWidth]);
  return (
    <div
      ref={onRef}
      className={`sg-pdfpage ${className ?? ''}`}
      style={{ maxWidth, aspectRatio: `1 / ${ratio}` }}
      data-page={page}
    >
      <canvas ref={canvas} aria-label={`Page ${page}`} role="img" />
      {children}
    </div>
  );
}
