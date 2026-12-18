// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: any) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock('@/app/globals.css', () => ({}));

describe('Stage A17-1 — App Router error boundaries', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.dataset.theme = 'dark';
  });

  it('renders AppError with Try again and Command Center recovery without exposing internal error details', async () => {
    const { default: AppError } = await import('@/app/(app)/error');
    const reset = vi.fn();
    const sensitive = Object.assign(
      new Error('SUPABASE_SERVICE_ROLE_KEY=secret_xyz SELECT * FROM users at stack.ts:99'),
      { digest: 'RIVET-ERR-101' },
    );

    render(<AppError error={sensitive} reset={reset} />);

    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Something interrupted this view' })).toBeInTheDocument();
    expect(screen.getByText('Reference: RIVET-ERR-101')).toBeInTheDocument();

    expect(screen.queryByText(/SUPABASE_SERVICE_ROLE_KEY|SELECT \* FROM|stack\.ts/i)).not.toBeInTheDocument();

    const tryAgain = screen.getByRole('button', { name: /Try again/i });
    fireEvent.click(tryAgain);
    expect(reset).toHaveBeenCalledTimes(1);

    const homeLink = screen.getByRole('link', { name: /Back to Command Center/i });
    expect(homeLink).toHaveAttribute('href', '/dashboard');
  });

  it('renders GlobalError with safe theme sync, Try again, Command Center link, and zero secret/stack leakage', async () => {
    localStorage.setItem('rivet.theme', 'light');
    const { default: GlobalError } = await import('@/app/global-error');
    const reset = vi.fn();
    const sensitive = new Error('postgres://postgres:password@db.supabase.co:5432/postgres\n  at render (/app/secret.ts:12)');

    render(<GlobalError error={sensitive} reset={reset} />);

    expect(document.documentElement.dataset.theme).toBe('light');
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Unable to display this page right now' })).toBeInTheDocument();
    expect(screen.queryByText(/postgres:\/\/|password|secret\.ts/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Try again/i }));
    expect(reset).toHaveBeenCalledTimes(1);

    const backLink = screen.getByRole('link', { name: /Back to Command Center/i });
    expect(backLink).toHaveAttribute('href', '/dashboard');
  });
});
