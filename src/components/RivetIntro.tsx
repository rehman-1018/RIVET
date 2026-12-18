'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { SkipForward, Sparkles } from 'lucide-react';
import { createIntroRenderer } from '@/lib/intro-renderer';
import { useFocusTrap } from '@/lib/use-focus-trap';
import {
  INTRO_COLORS as C,
  INTRO_DURATION,
  ENTER_READY_TIME,
  IntroSceneId,
  WORDMARK,
  clamp01,
  sceneForTime,
} from '@/lib/intro-timeline';
import { RivetIntroSoundtrack } from '@/lib/intro-audio';
import { getTranslations, useRivetLocale } from '@/lib/i18n';

const FRAME_MS = 1000 / 60;

export function RivetIntro({ onComplete }: { onComplete: () => void }) {
  const [scene, setScene] = useState<IntroSceneId>('network');
  const [elapsed, setElapsed] = useState(0);
  const [enterReady, setEnterReady] = useState(false);
  const [exiting, setExiting] = useState(false);
  const [reduced, setReduced] = useState(false);
  const [solidBg, setSolidBg] = useState(true);

  const doneRef = useRef(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const elapsedRef = useRef(0);
  const audioRef = useRef<RivetIntroSoundtrack | null>(null);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const leave = useCallback((withConfirmSound = false) => {
    if (doneRef.current) return;
    doneRef.current = true;
    try {
      delete document.documentElement.dataset.introPending;
    } catch {
      /* ignore */
    }
    if (withConfirmSound) audioRef.current?.playEnterConfirmation();
    audioRef.current?.fadeOutAndDestroy(140);
    setExiting(true);
    onCompleteRef.current();
  }, []);

  const enterRivet = useCallback(() => {
    leave(false);
  }, [leave]);

  const skipIntro = useCallback(() => {
    leave(false);
  }, [leave]);

  useFocusTrap(!exiting, dialogRef, { onEscape: skipIntro });

  useEffect(() => {
    const mq = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-reduced-motion: reduce)') : undefined;
    const isReduced = mq?.matches === true;
    setReduced(isReduced);
    if (isReduced) {
      setScene('reveal');
      setEnterReady(true);
    }
  }, []);

  useEffect(() => {
    const engine = new RivetIntroSoundtrack({ muted: false, volume: 1 }, undefined, () => elapsedRef.current);
    audioRef.current = engine;
    void engine.start(0);

    const onGesture = () => {
      if (!audioRef.current || doneRef.current) return;
      void audioRef.current.start(0);
    };
    window.addEventListener('pointerdown', onGesture, { once: true });
    window.addEventListener('keydown', onGesture, { once: true });
    return () => {
      window.removeEventListener('pointerdown', onGesture);
      window.removeEventListener('keydown', onGesture);
      engine.destroy();
      audioRef.current = null;
    };
  }, []);

  // Keyboard shortcuts: Escape closes quickly; Enter enters once revealed
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') skipIntro();
      else if (e.key === 'Enter' && enterReady) enterRivet();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enterRivet, enterReady, skipIntro]);

  // Continuous 60fps canvas timeline up to full reveal, then automatically transitions into RIVET
  useEffect(() => {
    if (reduced) {
      setSolidBg(true);
      try {
        delete document.documentElement.dataset.introPending;
      } catch {
        /* ignore */
      }
      const reducedTimer = setTimeout(() => {
        leave(false);
      }, 1800);
      return () => clearTimeout(reducedTimer);
    }
    const canvas = canvasRef.current;
    const renderer = canvas ? createIntroRenderer(canvas) : null;
    const onResize = () => renderer?.resize();
    window.addEventListener('resize', onResize);

    const t0 = performance.now();
    let raf = 0;
    let lastUi = -1;
    let unmasked = false;

    const frame = () => {
      if (doneRef.current) return;
      const t = (performance.now() - t0) / 1000;
      elapsedRef.current = t;
      renderer?.render(t);
      if (!unmasked) {
        unmasked = true;
        try {
          delete document.documentElement.dataset.introPending;
        } catch {
          /* ignore */
        }
      }
      if (t >= INTRO_DURATION) {
        setElapsed(INTRO_DURATION);
        setScene('reveal');
        setEnterReady(true);
        leave(false);
        return;
      }
      if (t - lastUi > 0.08) {
        lastUi = t;
        setElapsed(Math.min(t, INTRO_DURATION));
        const sc = sceneForTime(t);
        setScene((prev) => (prev === sc ? prev : sc));
        setSolidBg(false);
        if (t >= ENTER_READY_TIME) setEnterReady(true);
      }
      raf = requestAnimationFrame(frame);
    };

    const tickTimer = setTimeout(() => {
      if (raf === 0 && !doneRef.current) {
        renderer?.render(0);
        raf = requestAnimationFrame(frame);
      }
    }, FRAME_MS);
    raf = requestAnimationFrame(frame);

    return () => {
      clearTimeout(tickTimer);
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResize);
      renderer?.dispose();
    };
  }, [leave, reduced]);

  const progress = clamp01(elapsed / INTRO_DURATION);
  const chip = 'border-[#65B5FF]/30 bg-[#101B30]/80 text-[#F1F6FF] backdrop-blur-md';
  const tr = getTranslations(useRivetLocale());

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      data-testid="rivet-intro"
      data-scene={scene}
      data-exiting={exiting ? '1' : '0'}
      role="dialog"
      aria-modal="true"
      aria-label={tr.chrome.intro.aria}
      className={`fixed inset-0 z-50 flex flex-col justify-between overflow-hidden select-none transition-opacity duration-300 ${
        exiting ? 'opacity-0' : 'opacity-100'
      }`}
      style={{ background: solidBg ? C.midnight : 'transparent', color: C.frost }}
    >
      {/* 3D isometric retail network -> feedback signals -> connect clues -> chrome blue RIVET reveal */}
      <canvas ref={canvasRef} aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" />

      {/* Reduced-motion accessible Midnight Intelligence view */}
      {reduced && (
        <div
          className="intro-holo-grid pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6 text-center"
          style={{
            background: `radial-gradient(ellipse 65% 50% at 50% 45%, ${C.steel} 0%, ${C.navy} 48%, ${C.midnight} 100%)`,
          }}
        >
          <Image
            src="/brand/falcon.png"
            alt=""
            width={512}
            height={265}
            unoptimized
            className="mb-4 h-24 w-auto object-contain drop-shadow-[0_0_24px_rgba(101,181,255,0.45)]"
          />
          <div aria-hidden className="relative flex gap-[0.06em] text-[clamp(3.2rem,11vw,7rem)] font-extrabold leading-none">
            {WORDMARK.map((l, i) => (
              <span
                key={i}
                className="rv-letter"
                style={{ backgroundImage: 'linear-gradient(180deg, #F1F6FF 0%, #C8DCFA 45%, #65B5FF 100%)' }}
              >
                {l}
              </span>
            ))}
          </div>
          <p className="mt-4 text-[11px] font-bold uppercase tracking-[0.36em]" style={{ color: C.pale }}>
            {tr.chrome.intro.title}
          </p>
        </div>
      )}

      {/* Minimal Top Bar: Skip Intro only (stage pills and audio controls removed per user request) */}
      <header className="relative z-20 flex items-center justify-end px-5 pt-5 sm:px-8">
        <button
          type="button"
          onClick={skipIntro}
          data-testid="skip-intro"
          className={`inline-flex min-h-[34px] items-center gap-1.5 rounded-full border px-4 py-1.5 text-[12px] font-semibold transition hover:border-[#65B5FF]/70 ${chip}`}
        >
          <SkipForward className="h-3.5 w-3.5" style={{ color: C.glow }} aria-hidden />
          {tr.chrome.intro.skip}
        </button>
      </header>

      {/* Bottom Reveal Status Zone: Auto-transitions cleanly into RIVET once Stage 4 completes */}
      <footer className="relative z-20 flex flex-col items-center gap-4 px-5 pb-9 pt-4 sm:px-8">
        <div
          className={`flex flex-col items-center gap-2 text-center transition-all duration-500 ${
            enterReady ? 'translate-y-0 opacity-100' : 'pointer-events-none translate-y-2 opacity-0'
          }`}
        >
          <p className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold tracking-wide" style={{ color: C.pale }}>
            <Sparkles className="h-3.5 w-3.5 text-[#65B5FF]" aria-hidden />
            {tr.chrome.intro.tagline}
          </p>
          <p className="text-[11px] font-bold uppercase tracking-[0.2em]" style={{ color: '#9FC6FF' }}>
            {tr.chrome.intro.opening}
          </p>
        </div>

        <div className="mx-auto w-full max-w-md">
          <div className="h-[2px] w-full overflow-hidden rounded-full" style={{ background: 'rgba(169,201,255,0.18)' }}>
            <div
              data-testid="intro-progress-bar"
              className="h-full rounded-full transition-[width] duration-150"
              style={{ width: `${Math.round(progress * 100)}%`, background: C.glow }}
            />
          </div>
        </div>
      </footer>
    </div>
  );
}
