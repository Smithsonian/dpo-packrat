import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { formatBytes } from './utils/upload';

// Minimal smoke test proving the Vite + Vitest + jsdom + Testing Library toolchain boots.
// The full client behavioral/characterization suite is authored later (2027, before the MUI work).
describe('client Vite + Vitest smoke', () => {
    it('a pure utility computes correctly', () => {
        expect(formatBytes(1024)).toBe('1 KB');
    });

    it('renders a component into jsdom', () => {
        render(<div>packrat-smoke</div>);
        expect(screen.getByText('packrat-smoke')).toBeTruthy();
    });
});
