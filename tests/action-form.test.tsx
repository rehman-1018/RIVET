// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { ActionForm, SLOW_MS } from '@/components/ActionForm';

afterEach(() => vi.useRealTimers());
describe('ActionForm resilience', () => {
  it('shows success feedback when the action resolves', async () => {
    render(<ActionForm action={async () => ({ ok: true, message: 'Saved it.' })} label="Go"><input name="x" defaultValue="1" /></ActionForm>);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Go' })); });
    expect(await screen.findByRole('status')).toHaveTextContent('Saved it.');
  });
  it('shows an error when the action returns one', async () => {
    render(<ActionForm action={async () => ({ error: 'Nope.' })} label="Go"><input name="x" defaultValue="1" /></ActionForm>);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Go' })); });
    expect(await screen.findByRole('alert')).toHaveTextContent('Nope.');
  });
  it('a response that never arrives eventually tells the user, with a reload option', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<ActionForm action={() => new Promise(() => {})} label="Go"><input name="x" defaultValue="1" /></ActionForm>);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Go' })); });
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled(); expect(screen.queryByRole('alert')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(SLOW_MS + 100); });
    expect(screen.getByRole('alert')).toHaveTextContent(/taking longer than expected/i); expect(screen.getByRole('button', { name: 'Reload to check' })).toBeInTheDocument();
  });
});
