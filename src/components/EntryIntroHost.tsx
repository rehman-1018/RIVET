'use client';
import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { RivetIntro } from './RivetIntro';

export const INTRO_SESSION_KEY = 'rivet.intro.session';

const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

/**
 * Top-level session entry host mounted in the root App Router layout.
 * Plays Cinematic Intro 2.0 once per fresh browser tab/session across `/`, `/dashboard`, and `/login`,
 * handles replay requests from Settings / User Menu / Command Palette, and avoids dashboard flash.
 */
export function EntryIntroHost() {
  const pathname = usePathname();
  const [introOpen, setIntroOpen] = useState(false);

  useIsoLayoutEffect(() => {
    (window as { __RIVET_ENTRY_HOST__?: boolean }).__RIVET_ENTRY_HOST__ = true;
    delete document.documentElement.dataset.introPending;

    const currentPath = pathname || window.location.pathname || '';
    if (currentPath === '/qr' || currentPath.startsWith('/qr/')) {
      setIntroOpen(false);
      return;
    }

    try {
      const seen = sessionStorage.getItem(INTRO_SESSION_KEY) === '1';
      if (!seen) {
        sessionStorage.setItem(INTRO_SESSION_KEY, '1');
        setIntroOpen(true);
        window.dispatchEvent(new CustomEvent('rivet:intro-visibility', { detail: { open: true } }));
      }
    } catch {
      /* sessionStorage unavailable; skip auto-intro to avoid blocking access */
    }
  }, [pathname]);

  useEffect(() => {
    const onReplay = () => {
      setIntroOpen(true);
      window.dispatchEvent(new CustomEvent('rivet:intro-visibility', { detail: { open: true } }));
    };
    window.addEventListener('rivet:replay-intro', onReplay);
    return () => {
      window.removeEventListener('rivet:replay-intro', onReplay);
      delete (window as { __RIVET_ENTRY_HOST__?: boolean }).__RIVET_ENTRY_HOST__;
    };
  }, []);

  const finishIntro = useCallback(() => {
    try {
      sessionStorage.setItem(INTRO_SESSION_KEY, '1');
    } catch {
      /* storage unavailable */
    }
    setIntroOpen(false);
    window.dispatchEvent(new CustomEvent('rivet:intro-visibility', { detail: { open: false } }));
  }, []);

  if (!introOpen) return null;
  return <RivetIntro onComplete={finishIntro} />;
}
