// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import React from 'react';

const capturedLinks: { href: string; prefetch: unknown }[] = [];

vi.mock('next/link', () => ({
  default: ({ href, prefetch, children, ...rest }: any) => {
    capturedLinks.push({ href: String(href), prefetch });
    return (
      <a href={href} data-prefetch={String(prefetch)} {...rest}>
        {children}
      </a>
    );
  },
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard',
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

describe('Stage A12 — Sidebar prefetch={false} and route loading fallbacks', () => {
  beforeEach(() => {
    capturedLinks.length = 0;
  });

  it('disables automatic viewport prefetching on every Sidebar link while preserving routes and active state', async () => {
    const { Sidebar } = await import('@/components/Sidebar');
    const { rerender } = render(<Sidebar user={{ name: 'Ananya Analyst', role: 'analyst' }} />);
    expect(capturedLinks).toHaveLength(13);
    expect(capturedLinks.some((l) => l.href === '/notifications')).toBe(false);
    expect(capturedLinks.some((l) => l.href === '/model')).toBe(false);
    expect(capturedLinks.some((l) => l.href === '/store-qr')).toBe(true);
    expect(capturedLinks.every((l) => l.prefetch === false)).toBe(true);
    expect(screen.getByRole('link', { name: /Command Center/ })).toHaveAttribute('aria-current', 'page');

    capturedLinks.length = 0;
    rerender(<Sidebar user={{ name: 'Meera Manager', role: 'manager' }} />);
    expect(capturedLinks).toHaveLength(15);
    expect(capturedLinks.some((l) => l.href === '/users')).toBe(true);
    expect(capturedLinks.some((l) => l.href === '/workload')).toBe(true);
    expect(capturedLinks.some((l) => l.href === '/notifications')).toBe(false);
    expect(capturedLinks.some((l) => l.href === '/model')).toBe(false);
    expect(capturedLinks.every((l) => l.prefetch === false)).toBe(true);
  });

  it('renders Midnight Intelligence aria-busy skeletons cleanly for all heavy App Router loading boundaries', async () => {
    const loaders = await Promise.all([
      import('@/app/(app)/dashboard/loading'),
      import('@/app/(app)/replay/loading'),
      import('@/app/(app)/signals/loading'),
      import('@/app/(app)/model/loading'),
      import('@/app/(app)/radar/loading'),
      import('@/app/(app)/resolve/loading'),
      import('@/app/(app)/brief/loading'),
      import('@/app/(app)/notifications/loading'),
      import('@/app/(app)/users/loading'),
      import('@/app/(app)/workload/loading'),
      import('@/app/(app)/incidents/[id]/loading'),
      import('@/app/(app)/ingestion/loading'),
      import('@/app/(app)/settings/loading'),
    ]);

    for (const mod of loaders) {
      const Comp = mod.default;
      const { container, unmount } = render(<Comp />);
      const busy = container.querySelector('[aria-busy="true"]');
      expect(busy).not.toBeNull();
      unmount();
    }
  });
});

describe('Stage A12 — Streaming & non-blocking Suspense boundaries', () => {
  it('renders Time Lens PageHeader immediately wrapped around Suspense fallback', async () => {
    vi.doMock('@/lib/supabase/server', () => ({ serverClient: vi.fn(async () => ({})) }));
    vi.doMock('@/lib/dashboard', async (importOriginal) => {
      const actual = await importOriginal<typeof import('@/lib/dashboard')>();
      return {
        ...actual,
        loadIncidents: () => new Promise(() => {}),
      };
    });

    const { default: Replay } = await import('@/app/(app)/replay/page');
    const el = await Replay({ searchParams: Promise.resolve({}) });
    render(el);

    expect(screen.getByRole('heading', { name: 'Time Lens' })).toBeInTheDocument();
    expect(screen.getByLabelText('Loading circular Time Lens workspace')).toHaveAttribute('aria-busy', 'true');
  });

  it('renders ModelPage core insights with Suspense skeleton while pending, resolves comparison table once without recursion, and handles unavailable comparison data', async () => {
    vi.resetModules();

    const makeSb = () => ({
      from: () => ({
        select: () => ({
          not: () => ({
            order: () => ({
              limit: async () => ({ data: [], error: null }),
            }),
          }),
          gte: () => ({
            order: () => ({
              range: async () => ({ data: [], error: null }),
            }),
          }),
        }),
      }),
    });

    const mockComparisonRows = [
      { name: 'Rules engine (reference)', accuracy: 0.97, macroF1: Number.NaN, note: 'hand-written keyword rules' },
      { name: 'Naive Bayes', accuracy: 0.84, macroF1: 0.74, note: 'word + word-pair counts' },
      { name: 'TF-IDF + Linear SVM', accuracy: 0.86, macroF1: 0.77, note: 'baseline classifier' },
      { name: 'TF-IDF + SVM (RBF kernel)', accuracy: 0.89, macroF1: 0.81, note: 'kernel SVM on TF-IDF features' },
    ];

    let resolveComparison!: (rows: typeof mockComparisonRows) => void;
    const getComparisonMock = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<typeof mockComparisonRows>((res) => {
            resolveComparison = res;
          }),
      )
      .mockResolvedValueOnce(mockComparisonRows)
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('INTERNAL_PG_ERROR: postgres://secret@host/db'));

    const currentUserMock = vi
      .fn()
      .mockResolvedValueOnce({ id: 'mgr-1', name: 'Manager', role: 'manager' })
      .mockResolvedValue({ id: 'adm-1', name: 'Admin', role: 'admin' });

    vi.doMock('@/lib/permissions', async (importOriginal) => {
      const actual = await importOriginal<typeof import('@/lib/permissions')>();
      return {
        ...actual,
        currentUser: currentUserMock,
      };
    });
    vi.doMock('@/lib/supabase/server', () => ({
      serverClient: vi.fn(async () => makeSb()),
    }));
    vi.doMock('@/lib/dashboard', async (importOriginal) => {
      const actual = await importOriginal<typeof import('@/lib/dashboard')>();
      return {
        ...actual,
        loadIncidents: vi.fn(async () => []),
        fetchAll: vi.fn(async () => []),
      };
    });
    vi.doMock('@/components/MlTry', () => ({
      MlTry: () => <div data-testid="ml-try-stub" />,
    }));
    vi.doMock('@/ml/data', () => ({
      getModel: vi.fn(async () => ({
        seedRows: 100,
        correctionRows: 0,
        model: { classes: [], totals: {}, vocabSize: 0 },
        evaluation: {
          accuracy: 0.84,
          macroF1: 0.74,
          rulesAccuracy: 0.97,
          folds: 5,
          distinctTexts: 50,
          confusions: [],
          classes: [{ label: 'refrigeration', support: 10, precision: 0.9, recall: 0.8, f1: 0.85 }],
        },
      })),
      getComparison: getComparisonMock,
    }));

    const findAsyncSuspenseChild = (node: any): any => {
      if (!node || typeof node !== 'object') return null;
      if (node.type === React.Suspense && node.props?.children) {
        return node.props.children;
      }
      const kids = node.props?.children;
      if (Array.isArray(kids)) {
        for (const k of kids) {
          const hit = findAsyncSuspenseChild(k);
          if (hit) return hit;
        }
      } else if (kids) {
        return findAsyncSuspenseChild(kids);
      }
      return null;
    };

    const { default: ModelPage } = await import('@/app/(app)/model/page');
    // 0. Non-admin users cannot access backend ML diagnostics
    const blockedEl = await ModelPage();
    const { unmount: unmountBlocked } = render(blockedEl);
    expect(screen.getByText('Restricted to backend company administrators and analysts.')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Model Insights' })).not.toBeInTheDocument();
    unmountBlocked();

    const el = await ModelPage();

    // 1. While comparison promise is pending, core insights + skeleton render cleanly
    const { unmount } = render(el);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(screen.getByRole('heading', { name: 'Model Insights' })).toBeInTheDocument();
    expect(screen.getByText('84.0%')).toBeInTheDocument();
    expect(screen.getByText('Test the classifier')).toBeInTheDocument();
    expect(screen.getByLabelText('Classifier comparison')).toHaveAttribute('aria-busy', 'true');

    const asyncSectionEl = findAsyncSuspenseChild(el);
    expect(asyncSectionEl).not.toBeNull();
    expect(typeof asyncSectionEl.type).toBe('function');

    // Resolve the pending promise cleanly and clear jsdom before direct resolved assertions
    resolveComparison?.(mockComparisonRows);
    unmount();

    // 2. Resolved comparison renders the table directly, never calling itself recursively
    const ComparisonComp = asyncSectionEl.type as () => Promise<React.ReactElement>;
    const resolvedTableEl = await ComparisonComp();
    expect(resolvedTableEl.type).toBe('section');
    expect(getComparisonMock).toHaveBeenCalledTimes(2);

    const { unmount: unmountTable } = render(resolvedTableEl);
    expect(screen.getByRole('heading', { name: 'Classifier comparison' })).toBeInTheDocument();
    expect(screen.getByText('Rules engine (reference)')).toBeInTheDocument();
    expect(screen.getByText('Naive Bayes')).toBeInTheDocument();
    expect(screen.getByText('TF-IDF + Linear SVM')).toBeInTheDocument();
    expect(screen.getByText('TF-IDF + SVM (RBF kernel)')).toBeInTheDocument();
    expect(screen.getByText('97.0%')).toBeInTheDocument();
    expect(screen.getByText('89.0%')).toBeInTheDocument();
    expect(screen.getByText('n/a')).toBeInTheDocument();
    unmountTable();

    // 3. Empty comparison data degrades cleanly
    const emptyEl = await ComparisonComp();
    expect(emptyEl.type).toBe('section');
    const { unmount: unmountEmpty } = render(emptyEl);
    expect(screen.getByText('None')).toBeInTheDocument();
    unmountEmpty();

    // 4. Error while fetching comparison data fails safely without leaking DB error strings
    const errEl = await ComparisonComp();
    expect(errEl.type).toBe('section');
    render(errEl);
    expect(screen.getByText('Could not load this data')).toBeInTheDocument();
    expect(screen.queryByText(/INTERNAL_PG_ERROR|postgres:\/\//i)).not.toBeInTheDocument();
    expect(getComparisonMock).toHaveBeenCalledTimes(4);
  });
});

describe('Stage A14 — Mobile responsiveness at 360px–430px', () => {
  it('wraps ListFilters and FilterBar controls safely inside narrow containers without horizontal push', async () => {
    const { ListFilters } = await import('@/components/ListFilters');
    const { FilterBar } = await import('@/components/FilterBar');

    const { unmount } = render(
      <ListFilters
        f={{ range: '30d', status: 'active', sort: 'priority', page: 1 }}
        action="/incidents"
      />,
    );
    const form = screen.getByRole('form', { name: 'Filters' });
    expect(form).toHaveClass('grid-cols-1', 'sm:flex');
    expect(screen.getByLabelText('Category')).toHaveClass('w-full', 'min-w-0');
    unmount();

    render(<FilterBar stores={[{ store_code: 'BLR-02', store_name: 'RIVET Mart Indiranagar', region: 'South' }]} />);
    expect(screen.getByLabelText('Store')).toHaveClass('min-w-0', 'max-w-full');
  });

  it('keeps ForgotPasswordPage and ResetPasswordPage header rows wrapped cleanly for 360px viewports', async () => {
    vi.doMock('@/app/auth-actions', () => ({
      requestPasswordResetAction: vi.fn(async () => ({})),
      updatePasswordAction: vi.fn(async () => ({})),
    }));
    const { default: ForgotPasswordPage } = await import('@/app/forgot-password/page');
    const { default: ResetPasswordPage } = await import('@/app/reset-password/page');

    const { container: c1, unmount: u1 } = render(<ForgotPasswordPage />);
    expect(c1.firstElementChild).toHaveClass('min-w-0');
    expect(screen.getByTestId('theme-selector')).toBeInTheDocument();
    u1();

    const { container: c2 } = render(<ResetPasswordPage />);
    expect(c2.firstElementChild).toHaveClass('min-w-0');
    expect(screen.getByTestId('theme-selector')).toBeInTheDocument();
  });
});
