'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { QrCode, Copy, Check, ExternalLink, Download, Printer, Share2, FileImage } from 'lucide-react';
import { encodeQrMatrix, qrSvgPath } from '@/lib/qr-svg';

export function StoreQrCard({
  companyName,
  companyQrToken,
  branchCount = 0,
  compact = false,
}: {
  companyName: string;
  companyQrToken: string;
  branchCount?: number;
  compact?: boolean;
}) {
  const [origin, setOrigin] = useState('');
  const [copied, setCopied] = useState(false);
  const [shareNote, setShareNote] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const relativePath = `/qr/${encodeURIComponent(companyQrToken)}`;
  const fullUrl = origin ? `${origin}${relativePath}` : relativePath;

  const qrSvg = useMemo(() => {
    try {
      const { modules } = encodeQrMatrix(fullUrl);
      return qrSvgPath(modules, 3);
    } catch {
      const { modules } = encodeQrMatrix(relativePath);
      return qrSvgPath(modules, 3);
    }
  }, [fullUrl, relativePath]);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(fullUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* clipboard permission optional */
    }
  }

  async function handleShare() {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: `${companyName} — Customer Feedback QR`,
          text: `Scan or open this link to submit branch feedback for ${companyName}.`,
          url: fullUrl,
        });
        return;
      } catch {
        /* fallback to copy */
      }
    }
    await handleCopy();
    setShareNote('QR link copied for sharing');
    setTimeout(() => setShareNote(null), 1800);
  }

  function handleDownloadSvg() {
    const svgMarkup = [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${qrSvg.viewBoxSize} ${qrSvg.viewBoxSize}" width="360" height="360">`,
      `<rect width="100%" height="100%" fill="#ffffff"/>`,
      `<path d="${qrSvg.pathD}" fill="#0f172a"/>`,
      `</svg>`,
    ].join('');
    const blob = new Blob([svgMarkup], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${companyQrToken.toLowerCase()}.svg`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function handleDownloadPng() {
    const { modules } = encodeQrMatrix(fullUrl);
    const margin = 3;
    const totalMods = modules.length + margin * 2;
    const scale = 10;
    const qrPx = totalMods * scale;
    const footerH = 38;
    const canvas = document.createElement('canvas');
    canvas.width = qrPx;
    canvas.height = qrPx + footerH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.fillStyle = '#0f172a';
    for (let r = 0; r < modules.length; r += 1) {
      for (let c = 0; c < modules.length; c += 1) {
        if (modules[r][c]) {
          ctx.fillRect((c + margin) * scale, (r + margin) * scale, scale, scale);
        }
      }
    }

    ctx.fillStyle = '#334155';
    ctx.font = 'bold 14px monospace';
    ctx.textAlign = 'center';
    ctx.fillText(companyQrToken, canvas.width / 2, qrPx + 22);

    const pngUrl = canvas.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = pngUrl;
    a.download = `${companyQrToken.toLowerCase()}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  return (
    <div className="panel overflow-hidden p-5" data-testid="company-qr-poster">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="eyebrow flex items-center gap-1.5 text-cobalttext">
            <QrCode className="h-3.5 w-3.5" aria-hidden />
            SINGLE COMPANY QR CODE (ALL BRANCHES)
          </div>
          <h2 className="mt-1 text-[17px] font-extrabold text-ink">{companyName}</h2>
          <p className="mt-0.5 text-[12.5px] text-slate">
            One unique QR code for your entire company — print and display at every branch
            {branchCount > 0 ? ` (${branchCount} branch${branchCount === 1 ? '' : 'es'} selectable on scan).` : '.'}
          </p>
        </div>
        <span className="rounded-lg border border-cobalt/35 bg-cobalt/15 px-2.5 py-1 font-mono text-[11.5px] font-bold text-cobalttext">
          {companyQrToken}
        </span>
      </div>

      <div className={`mt-4 flex ${compact ? 'flex-col items-start' : 'flex-wrap items-center'} gap-5`}>
        <div className="shrink-0 rounded-2xl border border-line bg-white p-3.5 text-center shadow-sm">
          <svg
            ref={svgRef}
            viewBox={`0 0 ${qrSvg.viewBoxSize} ${qrSvg.viewBoxSize}`}
            width={compact ? 148 : 168}
            height={compact ? 148 : 168}
            role="img"
            aria-label={`Company QR code ${companyQrToken}`}
            shapeRendering="crispEdges"
          >
            <rect width="100%" height="100%" fill="#ffffff" />
            <path d={qrSvg.pathD} fill="#0f172a" />
          </svg>
          <div className="mt-2 font-mono text-[11px] font-bold tracking-wider text-slate-700">
            {companyQrToken.replace(/^QR-/, '')}
          </div>
        </div>

        <div className="min-w-0 flex-1 space-y-3">
          <div>
            <div className="eyebrow">COMPANY QR FEEDBACK URL</div>
            <div className="mt-1 truncate rounded-lg border border-line bg-elevated/60 px-3 py-2 font-mono text-[12px] text-cobalttext">
              {fullUrl}
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={handleDownloadPng} className="btn-primary !px-3.5 !py-1.5 !text-[12px]">
              <FileImage className="h-3.5 w-3.5" aria-hidden />
              Download PNG
            </button>
            <button type="button" onClick={handleDownloadSvg} className="btn-ghost !px-3 !py-1.5 !text-[12px]">
              <Download className="h-3.5 w-3.5" aria-hidden />
              Download SVG
            </button>
            <button type="button" onClick={() => void handleCopy()} className="btn-ghost !px-3 !py-1.5 !text-[12px]">
              {copied ? <Check className="h-3.5 w-3.5 text-teal" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
              {copied ? 'Copied' : 'Copy QR URL'}
            </button>
            <button type="button" onClick={() => void handleShare()} className="btn-ghost !px-3 !py-1.5 !text-[12px]">
              <Share2 className="h-3.5 w-3.5" aria-hidden />
              {shareNote ?? 'Share QR'}
            </button>
            <button type="button" onClick={() => window.print()} className="btn-ghost !px-3 !py-1.5 !text-[12px]">
              <Printer className="h-3.5 w-3.5" aria-hidden />
              Print QR
            </button>
            <a
              href={relativePath}
              target="_blank"
              rel="noreferrer"
              className="btn-ghost !px-3 !py-1.5 !text-[12px]"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden />
              Open Feedback Form
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
