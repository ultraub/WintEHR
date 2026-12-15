/**
 * The shell shows its spinner for the first warm-up only. A later search
 * also flags a resource type as loading in the shared context; swapping
 * the mounted view for a spinner then lost that view's state mid-query.
 */
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider, createTheme } from '@mui/material/styles';

const context = {
  loading: new Set(),
  getResourcesByType: vi.fn(() => []),
  isResourceLoading: vi.fn((type) => context.loading.has(type)),
  searchResources: vi.fn(async () => ({ resources: [], total: 0 })),
};
vi.mock('../../../../contexts/FHIRResourceContext', async (importOriginal) => ({
  ...(await importOriginal()),
  useFHIRResource: () => context,
}));

import FHIRExplorerApp from '../FHIRExplorerApp';

const renderApp = () =>
  render(
    <MemoryRouter>
      <ThemeProvider theme={createTheme()}>
        <FHIRExplorerApp embedded />
      </ThemeProvider>
    </MemoryRouter>
  );

it('keeps the view mounted when the context reports loading after warm-up', async () => {
  const { rerender } = renderApp();
  // warm-up done: the dashboard is on screen
  await waitFor(() => expect(screen.getByText('Quick Actions')).toBeInTheDocument());

  context.loading.add('Patient');
  rerender(
    <MemoryRouter>
      <ThemeProvider theme={createTheme()}>
        <FHIRExplorerApp embedded />
      </ThemeProvider>
    </MemoryRouter>
  );
  expect(screen.getByText('Quick Actions')).toBeInTheDocument();
  expect(screen.queryByText(/Loading FHIR data/)).toBeNull();
});
