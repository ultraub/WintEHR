/**
 * The hard-stop modal says what it holds: "Critical" only for a critical card.
 */
import { render, screen } from '@testing-library/react';
import CDSPresentation from '../CDSPresentation';

vi.mock('../../../../services/cdsAlertPersistenceService', () => ({
  cdsAlertPersistence: {
    getDismissedAlerts: vi.fn(() => new Set()),
    getSnoozedAlerts: vi.fn(() => new Map()),
    dismissAlert: vi.fn(),
    snoozeAlert: vi.fn(),
  },
}));

const warning = { uuid: 'w-1', serviceId: 'ace', summary: 'Potassium not checked', indicator: 'warning', source: { label: 'ACE' },
  displayBehavior: { presentationMode: 'modal', acknowledgmentRequired: true, reasonRequired: false } };

it('a warning card as a hard stop is announced as an alert, not a critical one', () => {
  render(<CDSPresentation alerts={[warning]} mode="modal" patientId="p1" />);
  expect(screen.getByText('Alert — acknowledgment required')).toBeTruthy();
  expect(screen.queryByText(/Critical alert/)).toBeNull();
});

it('a critical card keeps the critical heading', () => {
  render(<CDSPresentation alerts={[{ ...warning, uuid: 'c-1', indicator: 'critical' }]} mode="modal" patientId="p1" />);
  expect(screen.getByText('Critical alert — action required')).toBeTruthy();
});
