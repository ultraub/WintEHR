/**
 * /profile (the account menu) redirects to Settings with ?tab=profile, and
 * Settings opens that tab (issue #161: /profile was a 404).
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import Settings from '../Settings';

vi.mock('../../contexts/AuthContext', async (importOriginal) => ({
  ...(await importOriginal()),
  useAuth: () => ({ user: { username: 'demo', display_name: 'Dr. Demo', role: 'physician' }, logout: vi.fn() }),
}));
vi.mock('notistack', () => ({ useSnackbar: () => ({ enqueueSnackbar: vi.fn() }) }));

const renderAt = (path) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/settings" element={<Settings />} />
      </Routes>
    </MemoryRouter>
  );

test('?tab=profile selects the Profile tab', () => {
  renderAt('/settings?tab=profile');
  expect(screen.getByRole('tab', { name: /profile/i })).toHaveAttribute('aria-selected', 'true');
});

test('without the parameter the first tab is selected', () => {
  renderAt('/settings');
  expect(screen.getByRole('tab', { name: /appearance/i })).toHaveAttribute('aria-selected', 'true');
});
