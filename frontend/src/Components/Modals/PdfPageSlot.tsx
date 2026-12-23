import React, { useState, useEffect, useRef } from 'react';
import type * as pdfjsLib from 'pdfjs-dist';
import { isRenderingCancelled } from '@/src/Libs/pdfViewerUtils';

export interface PdfPageSlotProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNum: number;
  shouldRender: boolean;
  slotWidth: number;
  defaultAspectRatio: number;
  zoom: number;
  registerSlotRef: (pageNum: number, el: HTMLDivElement | null) => void;
  onPageRendered?: (pageNum: number) => void;
  onRenderFatalError: () => void;
}

export const PdfPageSlot: React.FC<PdfPageSlotProps> = ({
  pdfDoc,
  pageNum,
  shouldRender,
  slotWidth,
  defaultAspectRatio,
  zoom,
  registerSlotRef,
  onPageRendered,
  onRenderFatalError,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const renderTaskRef = useRef<pdfjsLib.RenderTask | null>(null);
  const [aspectRatio, setAspectRatio] = useState<number>(defaultAspectRatio);
  const [rendered, setRendered] = useState<boolean>(false);

  useEffect(() => {
    setAspectRatio(defaultAspectRatio);
  }, [defaultAspectRatio]);

  useEffect(() => {
    if (!shouldRender) {
      setRendered(false);
      if (canvasRef.current) {
        canvasRef.current.width = 0;
        canvasRef.current.height = 0;
      }
      return;
    }

    let cancelled = false;

    const renderPage = async () => {
      try {
        const page = await pdfDoc.getPage(pageNum);
        if (cancelled || !canvasRef.current) return;

        const baseViewport = page.getViewport({ scale: 1.0 });
        if (baseViewport.width > 0 && baseViewport.height > 0) {
          const naturalRatio = baseViewport.width / baseViewport.height;
          setAspectRatio((prev) => (Math.abs(prev - naturalRatio) > 0.005 ? naturalRatio : prev));
        }

        const canvas = canvasRef.current;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const cssScale = slotWidth / baseViewport.width;
        const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        const cssViewport = page.getViewport({ scale: cssScale });
        const renderViewport = page.getViewport({ scale: cssScale * dpr });

        canvas.width = Math.floor(renderViewport.width);
        canvas.height = Math.floor(renderViewport.height);
        canvas.style.width = `${Math.floor(cssViewport.width)}px`;
        canvas.style.height = `${Math.floor(cssViewport.height)}px`;

        if (renderTaskRef.current) {
          try {
            renderTaskRef.current.cancel();
          } catch {
            // ignore
          }
          renderTaskRef.current = null;
        }

        const task = page.render({
          canvas,
          canvasContext: ctx,
          viewport: renderViewport,
        });
        renderTaskRef.current = task;
        await task.promise;
        if (cancelled) return;

        setRendered(true);
        onPageRendered?.(pageNum);
      } catch (err: unknown) {
        if (!cancelled && !isRenderingCancelled(err)) {
          onRenderFatalError();
        }
      }
    };

    renderPage();

    return () => {
      cancelled = true;
      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel();
        } catch {
          // ignore
        }
        renderTaskRef.current = null;
      }
      if (canvasRef.current) {
        canvasRef.current.width = 0;
        canvasRef.current.height = 0;
      }
    };
  }, [pdfDoc, pageNum, shouldRender, slotWidth, zoom, onPageRendered, onRenderFatalError]);

  return (
    <div
      ref={(el) => registerSlotRef(pageNum, el)}
      data-page-number={pageNum}
      className="relative shrink-0 rounded-lg shadow-lg bg-white overflow-hidden flex items-center justify-center"
      style={{
        width: `${slotWidth}px`,
        aspectRatio: `${aspectRatio}`,
      }}
    >
      {!rendered && (
        <div
          className="absolute inset-0 skeleton-shimmer flex flex-col items-center justify-center text-slate-400 text-xs font-medium select-none"
          aria-hidden="true"
        >
          <span>Page {pageNum}</span>
        </div>
      )}
      {shouldRender && (
        <canvas
          ref={canvasRef}
          className={`block w-full h-full transition-opacity duration-150 ${
            rendered ? 'opacity-100' : 'opacity-0'
          }`}
        />
      )}
      <span className="sr-only">Page {pageNum}</span>
    </div>
  );
};
