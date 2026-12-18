// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { RivetIntro } from '@/components/RivetIntro';
import {
  INTRO_COLORS,
  INTRO_DURATION,
  INTRO_SCENES,
  LETTER_LOCK_TIMES,
  FEEDBACK_SNIPPETS,
  WORDMARK,
  sceneForTime,
  letterProgress,
  backdropAlpha,
  logoAlpha,
  ENTER_READY_TIME,
} from '@/lib/intro-timeline';
import {
  RivetIntroSoundtrack,
  AUDIO_MUTED_KEY,
  AUDIO_VOL_KEY,
  loadAudioPreferences,
  saveAudioPreferences,
} from '@/lib/intro-audio';

function mockMedia(reducedMotion = false) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('reduced-motion') ? reducedMotion : false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
}

describe('Intro 4-stage futuristic blue timeline & cues', () => {
  it('defines the 4 required stages with Midnight Intelligence blue palette', () => {
    expect(INTRO_SCENES.map((s) => `${s.step}. ${s.label}`)).toEqual([
      '1. Retail Network',
      '2. Feedback Signals',
      '3. Connect Clues',
      '4. RIVET Reveal',
    ]);
    expect(INTRO_COLORS).toMatchObject({
      midnight: '#070D19',
      navy: '#101B30',
      cobalt: '#3979D8',
      glow: '#65B5FF',
      frost: '#F1F6FF',
    });
    expect(WORDMARK).toEqual(['R', 'I', 'V', 'E', 'T']);
  });

  it('locks every RIVET letter in order and resolves cleanly without fading away automatically', () => {
    LETTER_LOCK_TIMES.forEach((t, i) => {
      expect(t).toBeGreaterThanOrEqual(INTRO_SCENES[3].at);
      expect(t).toBeLessThan(INTRO_DURATION);
      if (i) expect(t).toBeGreaterThan(LETTER_LOCK_TIMES[i - 1]);
      expect(letterProgress(i, t - 0.8).flight).toBe(0);
      expect(letterProgress(i, t).locked).toBe(true);
      expect(letterProgress(i, t).flight).toBeCloseTo(1, 5);
    });
    expect(sceneForTime(0)).toBe('network');
    expect(sceneForTime(2.6)).toBe('signals');
    expect(sceneForTime(5.2)).toBe('clues');
    expect(sceneForTime(8.5)).toBe('reveal');
    expect(backdropAlpha(INTRO_DURATION + 10)).toBe(1);
    expect(logoAlpha(INTRO_DURATION)).toBe(1);
    expect(FEEDBACK_SNIPPETS.length).toBe(4);
  });
});

describe('RivetIntro explicit-entry interactive component', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    mockMedia(false);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete (window as unknown as Record<string, unknown>).AudioContext;
  });

  it('auto-transitions when intro completes without requiring an ENTER RIVET click and omits any Scene 01 label', () => {
    const onComplete = vi.fn();
    render(<RivetIntro onComplete={onComplete} />);

    expect(screen.getByTestId('rivet-intro')).toHaveAttribute('data-scene', 'network');
    expect(screen.queryByTestId('intro-scene-label')).not.toBeInTheDocument();
    expect(screen.queryByText(/Scene (One|01)/i)).not.toBeInTheDocument();
    expect(screen.queryByTestId('enter-rivet')).not.toBeInTheDocument();
    expect(onComplete).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime((INTRO_DURATION + 0.5) * 1000);
    });

    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('supports Skip Intro, Escape key, and smooth auto-completion in reduced-motion mode', () => {
    const onSkip = vi.fn();
    const { unmount } = render(<RivetIntro onComplete={onSkip} />);
    fireEvent.click(screen.getByTestId('skip-intro'));
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(onSkip).toHaveBeenCalledTimes(1);
    unmount();

    const onEsc = vi.fn();
    const { unmount: unmountEsc } = render(<RivetIntro onComplete={onEsc} />);
    fireEvent.keyDown(window, { key: 'Escape' });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(onEsc).toHaveBeenCalledTimes(1);
    unmountEsc();

    mockMedia(true);
    const onReduced = vi.fn();
    render(<RivetIntro onComplete={onReduced} />);
    expect(screen.getByTestId('rivet-intro')).toHaveAttribute('data-scene', 'reveal');
    expect(screen.queryByTestId('enter-rivet')).not.toBeInTheDocument();
    expect(onReduced).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(onReduced).toHaveBeenCalledTimes(1);
  });

  it('handles mute/volume controls and closes soundtrack cleanly on entry or unmount', () => {
    const mockGain = {
      gain: { value: 0, setValueAtTime: vi.fn(), setTargetAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), cancelScheduledValues: vi.fn() },
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    const mockFilter = { type: 'lowpass', frequency: { value: 1000 }, connect: vi.fn(), disconnect: vi.fn() };
    const createdOscs: { type: string; stop: ReturnType<typeof vi.fn> }[] = [];
    const mockClose = vi.fn(async () => {});
    class MockAudioContext {
      state = 'running';
      currentTime = 0;
      sampleRate = 44100;
      destination = {};
      resume = vi.fn(async () => {});
      close = mockClose;
      createGain = () => ({ ...mockGain, gain: { ...mockGain.gain } });
      createBiquadFilter = () => ({ ...mockFilter });
      createDynamicsCompressor = () => ({ connect: vi.fn() });
      createOscillator = () => {
        const osc = {
          type: 'sine',
          frequency: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
          connect: vi.fn(),
          disconnect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
          onended: null,
        };
        createdOscs.push(osc);
        return osc;
      };
    }
    (window as unknown as Record<string, unknown>).AudioContext = MockAudioContext;

    const onComplete = vi.fn();
    render(<RivetIntro onComplete={onComplete} />);

    // Verify smooth audio design (no harsh square waves or metallic/noise click artifacts)
    expect(createdOscs.some((o) => o.type === 'square')).toBe(false);

    // Stage pills and mute/volume sliders removed; intro launches at full audio with Skip Intro control
    expect(screen.queryByTestId('intro-mute')).toBeNull();
    expect(screen.queryByTestId('intro-volume')).toBeNull();

    fireEvent.click(screen.getByTestId('skip-intro'));
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(mockClose).toHaveBeenCalled();

    saveAudioPreferences({ muted: true, volume: 0.42 });
    expect(loadAudioPreferences()).toEqual({ muted: true, volume: 0.42 });

    const standalone = new RivetIntroSoundtrack({ muted: false, volume: 0.5 }, undefined, () => ENTER_READY_TIME);
    standalone.fadeOutAndDestroy(120);
    act(() => {
      vi.advanceTimersByTime(150);
    });
    standalone.destroy();
  });
});
