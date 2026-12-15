/**
 * A history row loads into the Studio as it is. It used to be looked up
 * among the saved queries by id, which threw "Query not found" and did
 * nothing (found live on wintehrdev).
 */
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import QueryWorkspace from '../QueryWorkspace';

const historyEntry = {
  id: 'hist-1',
  query: '/Observation?category=laboratory&_count=10',
  resultCount: 71301,
  executionTime: 1265,
  resourceType: 'Observation',
  timestamp: '2026-12-15T10:50:16.000Z',
};

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('fhir-explorer-query-history', JSON.stringify([historyEntry]));
});

it('clicking a history row hands that entry to onLoadQuery', async () => {
  const onLoadQuery = vi.fn();
  render(
    <ThemeProvider theme={createTheme()}>
      <QueryWorkspace onNavigate={vi.fn()} onLoadQuery={onLoadQuery} />
    </ThemeProvider>
  );
  fireEvent.click(await screen.findByRole('tab', { name: /History/ }));
  fireEvent.click(await screen.findByText(/\/Observation\?category=laboratory/));
  await waitFor(() => expect(onLoadQuery).toHaveBeenCalledWith(expect.objectContaining({ query: historyEntry.query })));
});
