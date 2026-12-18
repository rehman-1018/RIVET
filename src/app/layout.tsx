import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { EntryIntroHost } from '@/components/EntryIntroHost';
import './globals.css';

const appOrigin = (() => {
  const raw = process.env.NEXT_PUBLIC_APP_URL || process.env.APP_BASE_URL || 'http://localhost:3000';
  try {
    return new URL(raw);
  } catch {
    return new URL('http://localhost:3000');
  }
})();

export const metadata: Metadata = {
  metadataBase: appOrigin,
  title: {
    default: 'RIVET — Retail Incident Intelligence',
    template: '%s · RIVET',
  },
  description: 'Understand store issues, identify emerging patterns, and coordinate closed-loop retail action.',
  openGraph: {
    title: 'RIVET — Retail Incident Intelligence',
    description: 'Voice-of-Store Engine: Connect the clues, verify the fix, prevent recurrence.',
    type: 'website',
  },
};

const themeScript = `(function(){try{var p=localStorage.getItem('rivet.theme');if(p!=='light'&&p!=='dark'&&p!=='system'){p='dark';}var r=p==='system'?(window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'):p;document.documentElement.dataset.theme=r;document.documentElement.dataset.themePref=p;}catch(e){document.documentElement.dataset.theme='dark';document.documentElement.dataset.themePref='dark';}})();`;
const localeScript = `(function(){try{var l=localStorage.getItem('rivet.locale');if(l!=='hi'&&l!=='kn'&&l!=='te'&&l!=='en'){var m=document.cookie.match(/(?:^|;\\s*)rivet_locale=([^;]+)/);l=m?decodeURIComponent(m[1]):'en';}if(l!=='hi'&&l!=='kn'&&l!=='te'){l='en';}document.documentElement.lang=l;}catch(e){}})();`;
const introScript = `(function(){try{var p=window.location&&window.location.pathname||'';if(p==='/qr'||p.indexOf('/qr/')===0){return;}if(sessionStorage.getItem('rivet.intro.session')!=='1'){document.documentElement.dataset.introPending='1';}}catch(e){}})();`;

export default function Root({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="dark" data-theme-pref="dark" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript + localeScript + introScript }} />
      </head>
      <body>
        {children}
        <EntryIntroHost />
      </body>
    </html>
  );
}
