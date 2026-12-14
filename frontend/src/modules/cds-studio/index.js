/**
 * CDS Management Studio Module
 *
 * Main entry point for the CDS Studio module
 *
 * Features:
 * - Service Registry: Browse and manage all CDS services
 * - Visual Builder: visual rule (condition tree) or CQL, with starter
 *   templates on the first step (components/builder/starterTemplates.js)
 * - External Services: Register external HTTP endpoints
 * - Configuration Transparency: View complete FHIR PlanDefinitions
 * - Service Testing: Test with synthetic patient data
 * - Monaco Editor: CQL editing (components/builders/CQLEditor.jsx)
 */

// Main Pages
export { default as CDSStudioPage } from './pages/CDSStudioPage';
export { default as CredentialsManager } from './pages/CredentialsManager';
export { default as MonitoringDashboard } from './pages/MonitoringDashboard';

// Registry Components
export { default as ServicesTable } from './pages/ServicesRegistry/ServicesTable';
export { default as ServiceDetailPanel } from './components/ServiceDetailPanel';

// Configuration & Testing
export { default as ConfigurationViewer } from './components/ConfigurationViewer';
export { default as ServiceTestRunner } from './components/ServiceTestRunner';

// Service Creation
export { default as VisualBuilderWizard } from './components/builder/VisualBuilderWizard';
export { default as ExternalServiceDialog } from './components/ExternalServiceDialog';
export { default as DiscoveryImportDialog } from './components/DiscoveryImportDialog';

// Visual Builder Components
export { default as ConditionBuilder } from './components/builders/ConditionBuilder';
export { default as CardDesigner } from './components/builders/CardDesigner';
export { default as SuggestionActionBuilder } from './components/builders/SuggestionActionBuilder';

// Testing & Preview
export { default as ServiceTester } from './components/testing/ServiceTester';
export { default as CardPreviewPanel } from './components/preview/CardPreviewPanel';

// Versioning
export { default as VersionHistory } from './components/VersionHistory';

// Credentials
export { default as CredentialDialog } from './components/CredentialDialog';

// API Client
export { default as cdsStudioApi } from './services/cdsStudioApi';
