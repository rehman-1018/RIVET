/**
 * Shared timeline, cues, and futuristic blue palette for the 4-stage RIVET intro.
 * One clock drives both picture (src/lib/intro-renderer.ts) and sound (src/lib/intro-audio.ts).
 */

export type IntroSceneId = 'network' | 'signals' | 'clues' | 'reveal';

export const INTRO_DURATION = 13.4;
export const ENTER_READY_TIME = 11.6;
export const REDUCED_HOLD_SECONDS = 3;

export const INTRO_SCENES: { id: IntroSceneId; step: number; label: string; at: number }[] = [
  { id: 'network', step: 1, label: 'Retail Network', at: 0 },
  { id: 'signals', step: 2, label: 'Feedback Signals', at: 2.4 },
  { id: 'clues', step: 3, label: 'Connect Clues', at: 5.0 },
  { id: 'reveal', step: 4, label: 'RIVET Reveal', at: 7.4 },
];

export const INTRO_COLORS = {
  midnight: '#070D19',
  navy: '#101B30',
  steel: '#15243B',
  cobalt: '#3979D8',
  glow: '#65B5FF',
  pale: '#A9C9FF',
  frost: '#F1F6FF',
  slate: '#B7C7E0',
  charcoal: '#040811',
} as const;

export const WORDMARK = ['R', 'I', 'V', 'E', 'T'] as const;

/** Timeline times (seconds) when each letter locks into place during Stage 4 (RIVET Reveal). */
export const LETTER_LOCK_TIMES = [7.65, 7.88, 8.1, 8.32, 8.54] as const;
export const LOGO_IMPACT_TIME = 8.85;
export const LIGHT_SWEEP = { start: 8.75, end: 9.65 } as const;
export const FALCON_REVEAL = {
  start: 9.55,
  impact: 10.75,
  sweepStart: 10.7,
  sweepEnd: 11.95,
  end: 13.4,
} as const;

export const FEEDBACK_SNIPPETS: { store: number; at: number; text: string }[] = [
  { store: 2, at: 2.45, text: 'Billing slow at counter' },
  { store: 6, at: 2.95, text: 'Cold storage warm' },
  { store: 10, at: 3.45, text: 'POS terminal freeze' },
  { store: 4, at: 3.95, text: 'Queue longer than usual' },
];
export const SNIPPET_TRAVEL = 1.45;

export const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
export const span = (t: number, a: number, b: number) => clamp01((t - a) / (b - a));
export const easeOutCubic = (x: number) => 1 - Math.pow(1 - clamp01(x), 3);
export const easeInOutCubic = (x: number) => {
  const c = clamp01(x);
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
};

export function sceneForTime(t: number): IntroSceneId {
  let id: IntroSceneId = INTRO_SCENES[0].id;
  for (const s of INTRO_SCENES) if (t >= s.at) id = s.id;
  return id;
}

/** Smooth per-letter flight and settle curve, returning normalised progress values for time `t`. */
export function letterProgress(index: number, t: number) {
  const lock = LETTER_LOCK_TIMES[index];
  const flight = easeInOutCubic(span(t, lock - 0.52, lock));
  const settle = span(t, lock, lock + 0.28);
  return { flight, locked: t >= lock, settle };
}

/** Keeps the Midnight Intelligence backdrop steady until the user explicitly clicks ENTER RIVET. */
export const backdropAlpha = (t: number) => (t >= 0 ? 1 : 0);

export const logoAlpha = (t: number) => easeOutCubic(span(t, LETTER_LOCK_TIMES[0] - 0.4, LETTER_LOCK_TIMES[0] + 0.1));
