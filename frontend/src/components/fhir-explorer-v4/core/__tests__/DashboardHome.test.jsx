/**
 * The dashboard's sample queries hand the query to the studio, which runs
 * it on arrival. They used to navigate to a view that no longer existed.
 */
import { render, screen, fireEvent } from '@testing-library/react';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import DashboardHome from '../DashboardHome';
import { APP_MODES, QUERY_VIEWS } from '../../constants/appConstants';

const fhirData = { resources: {}, totalResources: 0, loading: false, hasData: false };

it('Execute on a sample query opens the studio with that query', async () => {
  const onNavigate = vi.fn();
  render(
    <ThemeProvider theme={createTheme()}>
      <DashboardHome onNavigate={onNavigate} fhirData={fhirData} queryHistory={[]} />
    </ThemeProvider>
  );
  fireEvent.click((await screen.findAllByText('Execute'))[0]);
  expect(onNavigate).toHaveBeenCalledWith(
    APP_MODES.QUERY_BUILDING,
    QUERY_VIEWS.STUDIO,
    { query: expect.stringMatching(/^\/fhir\/R4\/Observation\?/) }
  );
});
