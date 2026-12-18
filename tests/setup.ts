import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
afterEach(() => cleanup());

// Make capability-based UI paths independent of the CI machine's core count (the intro picks a lightweight path on 1-core devices).
if (typeof navigator !== 'undefined') {
  try {
    Object.defineProperty(navigator, 'hardwareConcurrency', { value: 8, configurable: true });
  } catch {
    /* read-only in some environments */
  }
}
