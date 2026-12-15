/**
 * FHIR Explorer v4 - Next-Generation Healthcare Data Discovery Platform
 * 
 * A complete reimagining of FHIR data exploration with:
 * - Modern, intuitive interface
 * - AI-powered query building
 * - Visual relationship mapping
 * - Progressive learning system
 */

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Box,
  useMediaQuery,
  useTheme,
  GlobalStyles,
  LinearProgress,
  Typography
} from '@mui/material';
// Core components
import UnifiedLayout from './UnifiedLayout';
import DashboardHome from './DashboardHome';
import FHIRExplorerErrorBoundary from '../components/ErrorBoundary';

// Feature components
import ResourceCatalog from '../discovery/ResourceCatalog';
import SchemaExplorer from '../discovery/SchemaExplorer';
import RelationshipMapper from '../discovery/RelationshipMapper';
import QueryStudioEnhanced from '../query-building/QueryStudioEnhanced';
import QueryWorkspace from '../workspace/QueryWorkspace';

// Application constants
import {
  APP_MODES,
  DISCOVERY_VIEWS,
  QUERY_VIEWS
} from '../constants/appConstants';

// Hooks
import { useFHIRResource } from '../../../contexts/FHIRResourceContext';
import { useQueryHistory } from '../hooks/useQueryHistory';

// FHIR Services - using FHIRResourceContext instead of direct fhirClient

function FHIRExplorerApp({ embedded = false }) {
  const [currentMode, setCurrentMode] = useState(APP_MODES.DASHBOARD);
  const [currentView, setCurrentView] = useState('');
  // What the view was opened with: a resource type for the schema explorer,
  // a query for the studio. Set by handleModeChange.
  const [viewPayload, setViewPayload] = useState(null);
  const [warmedUp, setWarmedUp] = useState(false);
  
  // Use the theme from Material-UI ThemeProvider
  const theme = useTheme();
  
  const isMobile = useMediaQuery('(max-width:768px)');

  // Initialize FHIR data and query history hooks
  const fhirContext = useFHIRResource();
  const queryHistoryHook = useQueryHistory();

  // Load initial data when the explorer opens
  useEffect(() => {
    const loadInitialData = async () => {
      try {
        // Check if we already have data
        const existingPatients = fhirContext.getResourcesByType('Patient');
        
        if (existingPatients.length === 0) {
          
          // Add a small delay to ensure context is ready
          await new Promise(resolve => setTimeout(resolve, 100));
          
          // Load some initial patients
          const patientResult = await fhirContext.searchResources('Patient', { 
            _count: 20,
            _sort: '-_lastUpdated'
          });
          
          
          // If we got patients, load some resources for the first patient
          if (patientResult?.resources?.length > 0) {
            const firstPatient = patientResult.resources[0];
            
            // Load some common resource types for the first patient
            const resourceTypes = ['Condition', 'Observation', 'MedicationRequest', 'Encounter'];
            
            await Promise.all(resourceTypes.map(async (resourceType) => {
              try {
                const result = await fhirContext.searchResources(resourceType, {
                  patient: firstPatient.id,
                  _count: 10
                });
              } catch (err) {
                console.warn('Explorer cache warm-up: one resource type failed:', err);
              }
            }));
          }
        }
      } catch (error) {
        console.warn('Explorer cache warm-up failed:', error);
      } finally {
        setWarmedUp(true);
      }
    };

    loadInitialData();
  }, []); // Only run once on mount

  // Create a compatible data structure for the components
  const fhirData = useMemo(() => {
    const resourceTypes = ['Patient', 'Observation', 'Condition', 'MedicationRequest', 
                          'Encounter', 'DiagnosticReport', 'Procedure', 'Practitioner',
                          'Organization', 'Location', 'AllergyIntolerance', 'Immunization'];
    
    const resources = {};
    const metadata = {};
    
    resourceTypes.forEach(resourceType => {
      const typeResources = fhirContext.getResourcesByType(resourceType);
      resources[resourceType] = typeResources;
      metadata[resourceType] = {
        total: typeResources.length,
        sample: typeResources.length,
        lastUpdated: new Date().toISOString()
      };
    });

    // Calculate totals
    const totalResources = Object.values(resources).reduce((sum, arr) => sum + arr.length, 0);
    const isLoading = resourceTypes.some(type => fhirContext.isResourceLoading && fhirContext.isResourceLoading(type));
    
    // Log data for debugging
    const resourceCounts = Object.keys(resources).reduce((acc, key) => {
      acc[key] = resources[key].length;
      return acc;
    }, {});

    return {
      resources,
      metadata,
      loading: isLoading,
      hasData: Object.values(resources).some(arr => arr.length > 0),
      totalResources,
      resourceTypes: Object.keys(resources),
      lastUpdated: new Date().toISOString(),
      
      // Add FHIR query functions for Query Playground and Visual Builder
      searchResources: async (resourceType, params) => {
        try {
          // Use FHIRResourceContext's searchResources method
          const result = await fhirContext.searchResources(resourceType, params);
          // Return consistent structure
          return {
            resources: result.resources || [],
            total: result.total || 0,
            bundle: result.bundle || { resourceType: 'Bundle', entry: [] }
          };
        } catch (error) {
          throw error;
        }
      },
      
      executeQuery: async (queryUrl) => {
        try {
          // Parse the query URL to extract resource type and parameters
          const match = queryUrl.match(/^\/([A-Z][a-zA-Z]+)(\?.*)?$/);
          if (!match) {
            throw new Error('Invalid query format');
          }
          
          const resourceType = match[1];
          const params = match[2] ? Object.fromEntries(new URLSearchParams(match[2].substring(1))) : {};
          
          const result = await fhirContext.searchResources(resourceType, params);
          return {
            data: result.bundle || { resourceType: 'Bundle', entry: result.resources?.map(r => ({ resource: r })) || [] },
            total: result.total || (result.resources ? result.resources.length : 0)
          };
        } catch (error) {
          throw error;
        }
      }
    };
  }, [fhirContext]);

  // Create a stable callback for useFHIRData
  const useFHIRDataCallback = useCallback(() => fhirData, [fhirData]);

  // Navigation handlers
  const handleModeChange = useCallback((mode, view = '', payload = null) => {
    setCurrentMode(mode);
    setCurrentView(view);
    setViewPayload(payload);
  }, []);

  // Theme toggle is now handled by MedicalThemeContext

  // Render current view
  const renderCurrentView = () => {
    // Only the first warm-up shows the shell's spinner. Any later search
    // also flags a type as loading in the shared context; swapping the view
    // out then unmounted it mid-query and lost its state.
    if (!warmedUp && !fhirData.hasData) {
      return (
        <Box sx={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', height: '400px' }}>
          <LinearProgress sx={{ width: '300px', mb: 2 }} />
          <Typography variant="body2" color="text.secondary">
            {fhirData.loading ? 'Loading FHIR data...' : 'Loading...'}
          </Typography>
        </Box>
      );
    }

    switch (currentMode) {
      case APP_MODES.DASHBOARD:
        return <DashboardHome onNavigate={handleModeChange} fhirData={fhirData} queryHistory={queryHistoryHook.queryHistory} />;
        
      case APP_MODES.DISCOVERY:
        switch (currentView) {
          case DISCOVERY_VIEWS.CATALOG:
            return <ResourceCatalog onNavigate={handleModeChange} useFHIRData={() => fhirData} />;
          case DISCOVERY_VIEWS.SCHEMA:
            return <SchemaExplorer useFHIRData={useFHIRDataCallback} initialResourceType={viewPayload?.resourceType} />;
          case DISCOVERY_VIEWS.RELATIONSHIPS:
            return (
              <FHIRExplorerErrorBoundary>
                <RelationshipMapper useFHIRData={useFHIRDataCallback} />
              </FHIRExplorerErrorBoundary>
            );
          default:
            return <ResourceCatalog onNavigate={handleModeChange} useFHIRData={() => fhirData} />;
        }
        
      case APP_MODES.QUERY_BUILDING:
        switch (currentView) {
          case QUERY_VIEWS.STUDIO:
            return <QueryStudioEnhanced useQueryHistory={() => queryHistoryHook} initialQuery={viewPayload?.query} initialResourceType={viewPayload?.resourceType} />;
          case QUERY_VIEWS.WORKSPACE:
            return <QueryWorkspace
              onNavigate={handleModeChange}
              onLoadQuery={(query) => handleModeChange(APP_MODES.QUERY_BUILDING, QUERY_VIEWS.STUDIO, { query: query.query })}
            />;
          default:
            return <QueryStudioEnhanced useQueryHistory={() => queryHistoryHook} initialQuery={viewPayload?.query} initialResourceType={viewPayload?.resourceType} />;
        }

      default:
        return <DashboardHome onNavigate={handleModeChange} fhirData={fhirData} queryHistory={queryHistoryHook.queryHistory} />;
    }
  };

  return (
    <>
      <GlobalStyles
        styles={{
          body: {
            margin: 0,
            fontFamily: theme?.typography?.fontFamily || '"Inter", "Roboto", "Helvetica", "Arial", sans-serif'
          },
          '*': {
            boxSizing: 'border-box'
          }
        }}
      />
      
      <FHIRExplorerErrorBoundary>
        <Box sx={{ display: 'flex', flexDirection: 'column', ...(embedded ? { height: '100%' } : { minHeight: '100vh' }) }}>
          <UnifiedLayout
            embedded={embedded}
            currentMode={currentMode}
            currentView={currentView}
            onModeChange={handleModeChange}
            isMobile={isMobile}
            dataLoading={fhirData.loading}
            autoCollapse={false}
          >
            <Box>
              {renderCurrentView()}
            </Box>
          </UnifiedLayout>
        </Box>
      </FHIRExplorerErrorBoundary>
    </>
  );
}


export default FHIRExplorerApp;