/**
 * Enhanced Chart Review Tab - Comprehensive patient clinical overview
 * Features:
 * - Visual timeline of clinical events
 * - Interactive summary cards with trends
 * - Smart filtering and search
 * - Data visualizations
 * - Clinical alerts and recommendations
 */
import React, { useState, useMemo, useCallback } from 'react';
import { cleanNamePart, orderConditionsForChart, splitConditionName } from '../../../../utils/clinicalDisplay';
import { SectionIconTile } from '../../../common/SectionCard';
import StatusChip from '../../shared/display/StatusChip';
import {
  Box,
  Card,
  CardContent,
  Typography,
  Chip,
  Stack,
  Button,
  CircularProgress,
  Alert,
  AlertTitle,
  Divider,
  IconButton,
  Tooltip,
  Grid,
  Paper,
  TextField,
  InputAdornment,
  ToggleButton,
  ToggleButtonGroup,
  Badge,
  Fade,
  Collapse,
  useTheme,
  alpha,
  AvatarGroup,
  Menu,
  MenuItem,
  FormControlLabel,
  Switch
} from '@mui/material';
// Shared loading / empty state system
import ClinicalLoadingState from '../../shared/ClinicalLoadingState';
import ClinicalEmptyState from '../../shared/ClinicalEmptyState';
// Enhanced UX components
import {
  InteractiveButton,
} from './components/EnhancedInteractions';
import {
  Refresh as RefreshIcon,
  Add as AddIcon,
  CheckCircle as CheckCircleIcon,
  Edit as EditIcon,
  Warning as WarningIcon,
  Search as SearchIcon,
  Timeline as TimelineIcon,
  Dashboard as DashboardIcon,
  List as ListIcon,
  TrendingUp as TrendingUpIcon,
  TrendingDown as TrendingDownIcon,
  LocalHospital as HospitalIcon,
  Medication as MedicationIcon,
  Healing as HealingIcon,
  Vaccines as VaccinesIcon,
  FilterList as FilterIcon,
  DateRange as DateRangeIcon,
  Assessment as AssessmentIcon,
  Favorite as HeartIcon,
  Psychology as PsychologyIcon,
  Assignment as AssignmentIcon,
  Description as DescriptionIcon,
  PictureAsPdf as PictureAsPdfIcon,
  Image as ImageIcon,
  Close as CloseIcon,
  LocalPharmacy as PharmacyIcon,
  MonitorHeart as MonitorHeartIcon,
  EventNote as EventNoteIcon
} from '@mui/icons-material';
import { format, formatDistanceToNow, subDays, isWithinInterval } from 'date-fns';
import { formatClinicalDate } from '../../../../core/fhir/utils/dateFormatUtils';
import { useSnackbar } from 'notistack';
import useChartReviewResources from '../../../../hooks/useChartReviewResources';
import { navigateToTab, TAB_IDS } from '../../utils/navigationHelper';
import { useFHIRResource } from '../../../../contexts/FHIRResourceContext';
import { useEffectiveSections } from '../useEffectiveSections';
import HostedSectionPanel from '../HostedSectionPanel';
import { useClinicalWorkflow } from '../../../../contexts/ClinicalWorkflowContext';
import { useMedicationResolver } from '../../../../core/fhir/hooks/useMedicationResolver';
import { getMedicationName, getMedicationDosageDisplay } from '../../../../core/fhir/utils/medicationDisplayUtils';
import ResourceDetailDialog from '../../shared/display/ResourceDetailDialog';
import { carePlanLabel } from '../../shared/display/resourceDetailFields';
import { fhirClient } from '../../../../core/fhir/services/fhirClient';
import ResourceDataGrid from '../../../common/ResourceDataGrid';
import ConditionDialogEnhanced from '../dialogs/ConditionDialogEnhanced';
import MedicationDialogEnhanced from '../dialogs/MedicationDialogEnhanced';
import AllergyDialogEnhanced from '../dialogs/AllergyDialogEnhanced';
import ImmunizationAdminDialog from '../AdministrationRecord/dialogs/ImmunizationAdminDialog';
import ProcedureDialogEnhanced from '../dialogs/ProcedureDialogEnhanced';
import CarePlanDialog from '../dialogs/CarePlanDialog';
import DocumentReferenceDialog from '../dialogs/DocumentReferenceDialog';
// Phase 4.4 (#116): new medications and immunizations originate in the
// Order Composer; the legacy per-resource dialogs above are retained
// only for EDIT actions invoked with an existing resource.
import OrderComposer from '../OrderComposer/OrderComposer';
import CollapsibleFilterPanel from '../CollapsibleFilterPanel';
// Modern theme utilities
import { 
  getClinicalCardStyles, 
  getHoverEffect, 
  getSeverityGradient,
  getElevationShadow,
  getBorderRadius,
  getSmoothTransition,
  getColoredShadow
} from '../../../../themes/clinicalThemeUtils';
import { cdsAlertPersistence } from '../../../../services/cdsAlertPersistenceService';

const ChartReviewTabOptimized = ({
  patient,
  scrollContainerRef,
  onNavigateToTab // Cross-tab navigation support
}) => {
  const theme = useTheme();
  const { enqueueSnackbar } = useSnackbar();
  const { currentPatient } = useFHIRResource();
  const { publish } = useClinicalWorkflow();
  const patientId = patient?.id || currentPatient?.id;
  
  // Use optimized hook for chart review resources with all FHIR resources
  const { 
    conditions, 
    medications, 
    allergies, 
    immunizations,
    observations,
    procedures,
    encounters,
    carePlans,
    documentReferences,
    loading, 
    error,
    refresh,
    stats,
    searchResources,
    updateFilters,
    filters
  } = useChartReviewResources(patientId, {
    includeInactive: true,
    realTimeUpdates: true  // Enable real-time updates
  });

  // Resolve medication references for medications that use medicationReference instead of medicationCodeableConcept
  const { resolvedMedications, getMedicationDisplay } = useMedicationResolver(medications);

  // View and filter states
  const [viewMode] = useState('dashboard'); // locked to dashboard — the list/timeline views are unimplemented stubs
  const [dateRange, setDateRange] = useState('all'); // all, 30d, 90d, 1y
  const [showInactive, setShowInactive] = useState(true); // Changed to true - show all by default
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategories, setSelectedCategories] = useState([]); // Fixed: Empty array instead of ['all'] to prevent phantom filter
  const [expandedSections, setExpandedSections] = useState({
    conditions: true,
    medications: true,
    allergies: true,
    vitals: true,
    immunizations: true,
    procedures: true,
    carePlans: true,
    documents: true
  });
  
  // Performance optimization - limit visible items
  const [visibleItems, setVisibleItems] = useState({
    conditions: 10,
    medications: 10,
    allergies: 10,
    immunizations: 10,
    procedures: 10,
    observations: 10,
    carePlans: 10,
    documents: 10
  });
  
  // Dialog states
  const [openDialogs, setOpenDialogs] = useState({
    condition: false,
    medication: false,
    allergy: false,
    immunization: false,
    procedure: false,
    carePlan: false,
    document: false
  });
  
  const [selectedResource, setSelectedResource] = useState(null);
  const [anchorEl, setAnchorEl] = useState(null);
  
  // Alert dismissal state
  const [dismissedAlerts, setDismissedAlerts] = useState(() => {
    if (!patientId) return new Set();
    return cdsAlertPersistence.getDismissedAlerts(patientId);
  });
  
  // Handle alert dismissal
  const handleDismissAlert = useCallback((alertId, permanent = false) => {
    // Update local state
    setDismissedAlerts(prev => new Set([...prev, alertId]));
    
    // Persist dismissal
    if (patientId) {
      cdsAlertPersistence.dismissAlert(patientId, alertId, 'User dismissed alert', permanent);
    }
  }, [patientId]);
  
  // Filter data by date range - stabilized with useCallback
  const filteredByDate = useCallback((resource) => {
    if (dateRange === 'all') return true;
    
    const days = {
      '30d': 30,
      '90d': 90,
      '1y': 365
    }[dateRange];
    
    const cutoffDate = subDays(new Date(), days);
    
    const resourceDate = resource.recordedDate || 
                        resource.onsetDateTime || 
                        resource.authoredOn || 
                        resource.occurrenceDateTime ||
                        resource.effectiveDateTime ||
                        resource.performedDateTime ||  // For Procedures
                        resource.performedPeriod?.start ||  // For Procedures with period
                        resource.date ||  // For DocumentReference
                        resource.created ||  // For CarePlan
                        resource.period?.start ||  // For Encounters and others
                        resource.issued;  // For some Observations
    
    if (!resourceDate) return true;
    return new Date(resourceDate) >= cutoffDate;
  }, [dateRange]);
  
  // Process and categorize data with FHIR R4 structure
  const processedData = useMemo(() => {
    // Guard against undefined data
    if (!conditions || !medications || !allergies || !observations || !procedures || !encounters || !immunizations || !carePlans || !documentReferences) {
      return {
        activeConditions: [],
        inactiveConditions: [],
        conditionsByCategory: {},
        activeMedications: [],
        inactiveMedications: [],
        medicationsByIntent: {},
        criticalAllergies: [],
        nonCriticalAllergies: [],
        recentVitals: [],
        recentEncounters: [],
        procedures: [],
        immunizations: [],
        carePlans: [],
        documentReferences: [],
        filteredConditions: [],
        filteredMedications: [],
        filteredAllergies: []
      };
    }
    // Filter conditions based on showInactive toggle
    const filteredConditions = showInactive 
      ? conditions.filter(filteredByDate)
      : conditions.filter(c => c.clinicalStatus?.coding?.[0]?.code === 'active' && filteredByDate(c));
    
    // Active vs Inactive conditions using FHIR R4 clinicalStatus
    const activeConditions = filteredConditions.filter(c => 
      c.clinicalStatus?.coding?.[0]?.code === 'active'
    );
    const inactiveConditions = filteredConditions.filter(c => 
      c.clinicalStatus?.coding?.[0]?.code !== 'active'
    );
    
    // Categorize conditions by FHIR R4 category
    const conditionsByCategory = {
      'problem-list-item': activeConditions.filter(c => 
        c.category?.some(cat => cat.coding?.[0]?.code === 'problem-list-item')
      ),
      'encounter-diagnosis': activeConditions.filter(c => 
        c.category?.some(cat => cat.coding?.[0]?.code === 'encounter-diagnosis')
      )
    };
    
    // Filter medications based on showInactive toggle
    const filteredMedications = showInactive 
      ? medications.filter(filteredByDate)
      : medications.filter(m => ['active', 'on-hold'].includes(m.status) && filteredByDate(m));
    
    // Medications by FHIR R4 status and intent
    const activeMedications = filteredMedications.filter(m => 
      ['active', 'on-hold'].includes(m.status)
    );
    const inactiveMedications = filteredMedications.filter(m => 
      !['active', 'on-hold'].includes(m.status)
    );
    
    // Group medications by FHIR R4 intent
    const medicationsByIntent = {
      order: activeMedications.filter(m => m.intent === 'order'),
      plan: activeMedications.filter(m => m.intent === 'plan'),
      proposal: activeMedications.filter(m => m.intent === 'proposal')
    };
    
    // Filter allergies based on showInactive toggle
    const filteredAllergies = showInactive 
      ? allergies.filter(filteredByDate)
      : allergies.filter(a => a.clinicalStatus?.coding?.[0]?.code === 'active' && filteredByDate(a));
    
    // Allergies by FHIR R4 criticality
    const criticalAllergies = filteredAllergies.filter(a => 
      a.criticality === 'high'
    );
    const nonCriticalAllergies = filteredAllergies.filter(a => 
      a.criticality !== 'high'
    );
    
    // Recent vital signs (last 10)
    const recentVitals = observations
      .filter(o => o.category?.some(cat => 
        cat.coding?.[0]?.code === 'vital-signs'
      ))
      .sort((a, b) => 
        new Date(b.effectiveDateTime || b.issued) - 
        new Date(a.effectiveDateTime || a.issued)
      )
      .slice(0, 10);
    
    // Recent encounters
    const recentEncounters = encounters
      .filter(filteredByDate)
      .sort((a, b) => 
        new Date(b.period?.start || 0) - new Date(a.period?.start || 0)
      )
      .slice(0, 5);
    
    const result = {
      activeConditions,
      inactiveConditions,
      conditionsByCategory,
      activeMedications,
      inactiveMedications,
      medicationsByIntent,
      criticalAllergies,
      nonCriticalAllergies,
      recentVitals,
      recentEncounters,
      procedures: procedures.filter(filteredByDate),
      immunizations: immunizations.filter(filteredByDate),
      carePlans: carePlans.filter(filteredByDate),
      documentReferences: documentReferences.filter(filteredByDate),
      // Add filtered versions for summary cards
      filteredConditions,
      filteredMedications,
      filteredAllergies
    };
    
    
    return result;
  }, [conditions, medications, allergies, observations, procedures, encounters, immunizations, carePlans, documentReferences, showInactive, dateRange]);
  
  // Calculate clinical alerts and recommendations
  const clinicalAlerts = useMemo(() => {
    const alerts = [];
    
    // Critical allergies alert
    if (processedData.criticalAllergies.length > 0) {
      const alertId = 'critical-allergies';
      if (!dismissedAlerts.has(alertId)) {
        alerts.push({
          id: alertId,
          severity: 'error',
          title: 'Critical Allergies',
          message: `Patient has ${processedData.criticalAllergies.length} critical allergies`,
          icon: <WarningIcon />
        });
      }
    }
    
    // Polypharmacy alert
    if (processedData.activeMedications.length >= 5) {
      const alertId = 'polypharmacy-risk';
      if (!dismissedAlerts.has(alertId)) {
        alerts.push({
          id: alertId,
          severity: 'warning',
          title: 'Polypharmacy Risk',
          message: `Patient is on ${processedData.activeMedications.length} active medications`,
          icon: <MedicationIcon />
        });
      }
    }
    
    // Multiple chronic conditions
    const chronicConditions = processedData.activeConditions.filter(c => 
      c.category?.some(cat => cat.coding?.[0]?.code === 'problem-list-item')
    );
    if (chronicConditions.length >= 3) {
      const alertId = 'complex-patient';
      if (!dismissedAlerts.has(alertId)) {
        alerts.push({
          id: alertId,
          severity: 'info',
          title: 'Complex Patient',
          message: `Managing ${chronicConditions.length} chronic conditions`,
          icon: <HealingIcon />
        });
      }
    }
    
    // Overdue immunizations
    const overdueImmunizations = processedData.immunizations.filter(i => 
      i.status === 'not-done'
    );
    if (overdueImmunizations.length > 0) {
      const alertId = 'immunizations-due';
      if (!dismissedAlerts.has(alertId)) {
        alerts.push({
          id: alertId,
          severity: 'info',
          title: 'Immunizations Due',
          message: `${overdueImmunizations.length} immunizations need attention`,
          icon: <VaccinesIcon />
        });
      }
    }
    
    return alerts;
  }, [processedData, dismissedAlerts]);
  
  // Phase 4.4: "new medication" and "new immunization" buttons route to
  // the Order Composer (universal new-order surface). Edit actions
  // (resource is non-null) keep using the per-resource dialogs because
  // those are designed for single-resource edits with the original
  // FHIR state pre-populated.
  const [composerOpen, setComposerOpen] = useState(false);
  const [composerInitialTab, setComposerInitialTab] = useState('med');


  // Handler functions - memoized to prevent re-renders
  const handleOpenDialog = useCallback((type, resource = null) => {
    // New-medication and new-immunization originate in the composer
    // (no per-type dialog); edit-medication/edit-immunization still
    // use the legacy per-resource dialogs since those carry rich
    // mode-of-edit logic the composer doesn't (yet) replicate.
    if (!resource && (type === 'medication' || type === 'immunization')) {
      setComposerInitialTab(type === 'medication' ? 'med' : 'immunization');
      setComposerOpen(true);
      return;
    }
    setSelectedResource(resource);
    setOpenDialogs(prev => ({ ...prev, [type]: true }));
  }, []);

  const handleCloseDialog = useCallback((type) => {
    setOpenDialogs(prev => ({ ...prev, [type]: false }));
    setSelectedResource(null);
  }, []);

  // The read-only detail view. A card's body opens it for any section;
  // its Edit button hands off to the type's edit dialog where one exists.
  const [detailResource, setDetailResource] = useState(null);
  const handleOpenDetail = useCallback((resource) => setDetailResource(resource), []);
  const detailEditKey = detailResource ? DETAIL_EDIT_KEYS[detailResource.resourceType] : null;
  const handleEditFromDetail = useCallback(() => {
    const resource = detailResource;
    setDetailResource(null);
    handleOpenDialog(DETAIL_EDIT_KEYS[resource.resourceType], resource);
  }, [detailResource, handleOpenDialog]);
  // Care plans and documents are created by their dialogs, which write to
  // HAPI themselves and publish an event; this only asks the caches to refresh.
  const handleChildCreated = useCallback(() => {
    if (patientId) window.dispatchEvent(new CustomEvent('fhir-resources-updated', { detail: { patientId } }));
  }, [patientId]);
  
  const { updateResource, addResource } = useFHIRResource();
  
  const handleResourceSaved = useCallback(async (resource) => {
    try {
      // Determine if this is an update or create based on whether the resource has an ID
      const isUpdate = resource.id && selectedResource?.id === resource.id;
      let result;

      if (isUpdate) {
        // Update existing resource
        result = await fhirClient.update(resource.resourceType, resource.id, resource);
        // Update the FHIRResourceContext
        updateResource(resource.resourceType, resource.id, result);
      } else {
        // Create new resource
        result = await fhirClient.create(resource.resourceType, resource);
        // Add to the FHIRResourceContext - addResource expects resourceType and resource parameters
        addResource(resource.resourceType, result);
      }
      // No success toast here: the Enhanced dialogs' save helpers already
      // enqueue one — firing both produced double toasts, this one with a
      // raw FHIR type name ("MedicationRequest updated successfully").

      // Dispatch fhir-resources-updated event to trigger FHIRResourceContext refresh
      // This ensures all caches are properly invalidated and fresh data is fetched
      if (patientId) {
        window.dispatchEvent(new CustomEvent('fhir-resources-updated', {
          detail: { patientId }
        }));
      }

      // Return the saved resource
      return result;
    } catch (error) {
      // Error saving resource
      enqueueSnackbar(`Failed to save ${resource.resourceType}. Please try again.`, { variant: 'error' });
      throw error; // Re-throw to let dialog handle error state
    }
  }, [selectedResource, enqueueSnackbar, patientId, updateResource, addResource]);
  
  // Search and filter handlers
  const handleSearch = useCallback((query) => {
    setSearchQuery(query);
    searchResources(query);
  }, [searchResources]);

  const handleDateRangeChange = useCallback((event, newRange) => {
    if (newRange) {
      setDateRange(newRange);
    }
  }, []);

  // Sections for this tab per the Command Center tab policy (slice 7b).
  const { sections: chartSections } = useEffectiveSections('chart-review');

  const toggleSection = useCallback((section) => {
    setExpandedSections(prev => ({
      ...prev,
      [section]: !prev[section]
    }));
  }, []);

  if (loading) {
    return (
      <Box sx={{ p: { xs: 1, sm: 2 } }}>
        {/* Summary Cards Skeleton */}
        <Grid container spacing={1} sx={{ mb: 2 }}>
          {Array.from({ length: 4 }).map((_, index) => (
            <Grid item xs={12} md={3} key={index}>
              <ClinicalLoadingState.Card lines={2} showChips height={120} />
            </Grid>
          ))}
        </Grid>
        
        {/* Main Content Grid Skeleton */}
        <ClinicalLoadingState.Grid count={6} columns={2} cardProps={{ lines: 4, showAvatar: true, showChips: true }} />
      </Box>
    );
  }
  
  // Chart Review's own panels, keyed by section id (workspace/sectionRegistry.js).
  // Which of them render, in what order, and which hosted sections join them
  // is decided by the tab policy (useEffectiveSections) — see below.
  // Diagnoses lead the problem list; employment, education and other social
  // findings (which Synthea records as Conditions) follow under their own label.
  const conditionRows = orderConditionsForChart(showInactive
    ? [...processedData.activeConditions, ...processedData.inactiveConditions]
    : processedData.activeConditions);

  const panels = {
    'conditions': (
                <Grid item xs={12} lg={6}>
                  <Card sx={{
                    border: '1px solid',
                    borderColor: 'divider',
                    backgroundColor: theme.palette.background.paper,
                    boxShadow: 'none',
                    transition: 'box-shadow 0.2s ease'
                  }}>
                    <CardContent>
                      <Stack direction="row" justifyContent="space-between" alignItems="center" mb={1}>
                        <Stack direction="row" alignItems="center" spacing={1}>
                          <SectionIconTile size={32}><MonitorHeartIcon /></SectionIconTile>
                          <Typography variant="h6" sx={{ fontWeight: 700, fontSize: '1.0625rem', letterSpacing: '-0.01em' }}>Conditions</Typography>
                          {stats.conditions.active > 0 && (
                            <StatusChip status="active" label={`${stats.conditions.active} active`} showDot={false} />
                          )}
                          {stats.conditions.resolved > 0 && (
                            <StatusChip status="resolved" label={`${stats.conditions.resolved} resolved`} showDot={false} />
                          )}
                        </Stack>
                        <InteractiveButton
                          startIcon={<AddIcon />}
                          size="small"
                          onClick={() => handleOpenDialog('condition')}
                          hoverEffect="scale"
                          tooltip="Add new condition"
                        >
                          Add
                        </InteractiveButton>
                      </Stack>
                      
                      {/* Gate must count the same date-filtered set the rows
                          render — the raw array made a narrow date range show
                          neither rows nor the empty message */}
                      {(showInactive
                        ? processedData.activeConditions.length + processedData.inactiveConditions.length
                        : processedData.activeConditions.length) === 0 ? (
                        <ClinicalEmptyState
                          title="No Active Conditions"
                          message="This patient currently has no documented active conditions. Add a condition to start building their clinical profile."
                          icon={<HospitalIcon />}
                          iconColor="success"
                          severity="success"
                          actions={[{ label: 'Add Condition', icon: <AddIcon />, onClick: () => handleOpenDialog('condition') }]}
                        />
                      ) : (
                        <Box sx={{ 
                          maxHeight: 400, 
                          overflowY: 'auto',
                          overflowX: 'hidden',
                          pr: 0.5,
                          '&::-webkit-scrollbar': {
                            width: '8px',
                          },
                          '&::-webkit-scrollbar-track': {
                            background: 'transparent',
                          },
                          '&::-webkit-scrollbar-thumb': {
                            background: theme.palette.divider,
                            borderRadius: '4px',
                            '&:hover': {
                              background: theme.palette.action.disabled,
                            },
                          },
                        }}>
                          <ClinicalLoadingState.StaggeredFadeIn staggerDelay={30}>
                            {conditionRows.ordered.slice(0, visibleItems.conditions).map((condition, index) => (
                              <React.Fragment key={condition.id}>
                                {index === conditionRows.firstContextIndex && (
                                  <Typography
                                    variant="overline"
                                    color="text.secondary"
                                    component="div"
                                    sx={{ mt: index === 0 ? 0 : 1.5, mb: 0.25, lineHeight: 1.8 }}
                                  >
                                    Social and other findings
                                  </Typography>
                                )}
                                <EnhancedConditionCard
                                  condition={condition}
                                  onEdit={() => handleOpenDialog('condition', condition)}
                                  onView={() => handleOpenDetail(condition)}
                                  isAlternate={index % 2 === 1}  // For alternating rows
                                />
                              </React.Fragment>
                            ))}
                          </ClinicalLoadingState.StaggeredFadeIn>
                          {(showInactive 
                            ? processedData.activeConditions.length + processedData.inactiveConditions.length
                            : processedData.activeConditions.length
                          ) > visibleItems.conditions && (
                            <Box sx={{ textAlign: 'center', mt: 2 }}>
                              <Button
                                size="small"
                                onClick={() => setVisibleItems(prev => ({ ...prev, conditions: prev.conditions + 10 }))}
                                sx={{ textTransform: 'none' }}
                              >
                                Show More ({(showInactive 
                                  ? processedData.activeConditions.length + processedData.inactiveConditions.length
                                  : processedData.activeConditions.length
                                ) - visibleItems.conditions} more)
                              </Button>
                            </Box>
                          )}
                        </Box>
                      )}
                    </CardContent>
                  </Card>
                </Grid>
    ),
    'medications': (
                <Grid item xs={12} lg={6}>
                  <Card sx={{
                    border: '1px solid',
                    borderColor: 'divider',
                    backgroundColor: theme.palette.background.paper,
                    boxShadow: 'none',
                    transition: 'box-shadow 0.2s ease'
                  }}>
                    <CardContent>
                      <Stack direction="row" justifyContent="space-between" alignItems="center" mb={1}>
                        <Stack direction="row" alignItems="center" spacing={1}>
                          <SectionIconTile size={32}><MedicationIcon /></SectionIconTile>
                          <Typography variant="h6" sx={{ fontWeight: 700, fontSize: '1.0625rem', letterSpacing: '-0.01em' }}>Medications</Typography>
                          <StatusChip status="active" label={`${processedData.activeMedications.length} active`} showDot={false} />
                        </Stack>
                        <InteractiveButton
                          startIcon={<AddIcon />}
                          size="small"
                          onClick={() => handleOpenDialog('medication')}
                          hoverEffect="scale"
                          tooltip="Prescribe new medication"
                        >
                          Add
                        </InteractiveButton>
                      </Stack>
                      
                      {(showInactive
                        ? processedData.activeMedications.length + processedData.inactiveMedications.length
                        : processedData.activeMedications.length) === 0 ? (
                        <ClinicalEmptyState
                          title="No Active Medications"
                          message="No medications are currently prescribed for this patient. Start building their medication profile by adding prescriptions."
                          icon={<MedicationIcon />}
                          iconColor="info"
                          severity="info"
                          actions={[{ label: 'Prescribe Medication', icon: <AddIcon />, onClick: () => handleOpenDialog('medication') }]}
                        />
                      ) : (
                        <Box sx={{ 
                          maxHeight: 400, 
                          overflowY: 'auto',
                          overflowX: 'hidden',
                          pr: 0.5,
                          '&::-webkit-scrollbar': {
                            width: '8px',
                          },
                          '&::-webkit-scrollbar-track': {
                            background: 'transparent',
                          },
                          '&::-webkit-scrollbar-thumb': {
                            background: theme.palette.divider,
                            borderRadius: '4px',
                            '&:hover': {
                              background: theme.palette.action.disabled,
                            },
                          },
                        }}>
                          <ClinicalLoadingState.StaggeredFadeIn staggerDelay={30}>
                            {(showInactive 
                              ? [...processedData.activeMedications, ...processedData.inactiveMedications]
                              : processedData.activeMedications
                            ).slice(0, visibleItems.medications).map((medication, index) => (
                              <EnhancedMedicationCard
                                key={medication.id}
                                medication={medication}
                                onEdit={() => handleOpenDialog('medication', medication)}
                                onView={() => handleOpenDetail(medication)}
                                isAlternate={index % 2 === 1}  // For alternating rows
                                onNavigateToTab={onNavigateToTab}
                                resolvedName={getMedicationDisplay(medication)}
                              />
                            ))}
                          </ClinicalLoadingState.StaggeredFadeIn>
                          {(showInactive 
                            ? processedData.activeMedications.length + processedData.inactiveMedications.length
                            : processedData.activeMedications.length
                          ) > visibleItems.medications && (
                            <Box sx={{ textAlign: 'center', mt: 2 }}>
                              <Button
                                size="small"
                                onClick={() => setVisibleItems(prev => ({ ...prev, medications: prev.medications + 10 }))}
                                sx={{ textTransform: 'none' }}
                              >
                                Show More ({(showInactive 
                                  ? processedData.activeMedications.length + processedData.inactiveMedications.length
                                  : processedData.activeMedications.length
                                ) - visibleItems.medications} more)
                              </Button>
                            </Box>
                          )}
                        </Box>
                      )}
                    </CardContent>
                  </Card>
                </Grid>
    ),
    'allergies': (
                <Grid item xs={12} md={6}>
                  <Card sx={{
                    border: '1px solid',
                    borderColor: 'divider',
                    backgroundColor: theme.palette.background.paper,
                    boxShadow: 'none',
                    transition: 'box-shadow 0.2s ease'
                  }}>
                    <CardContent>
                      <Stack direction="row" justifyContent="space-between" alignItems="center" mb={1}>
                        <Stack direction="row" alignItems="center" spacing={1}>
                          <SectionIconTile size={32}><WarningIcon /></SectionIconTile>
                          <Typography variant="h6" sx={{ fontWeight: 700, fontSize: '1.0625rem', letterSpacing: '-0.01em' }}>Allergies</Typography>
                          {processedData.criticalAllergies.length > 0 && (
                            <Chip 
                              icon={<WarningIcon />}
                              label={`${processedData.criticalAllergies.length} Critical`} 
                              size="small" 
                              color="error"
                              sx={{
                                            fontWeight: 600,
                                animation: 'pulse 2s infinite'
                              }}
                            />
                          )}
                        </Stack>
                        <InteractiveButton
                          startIcon={<AddIcon />}
                          size="small"
                          onClick={() => handleOpenDialog('allergy')}
                          hoverEffect="scale"
                          tooltip="Document new allergy"
                        >
                          Add
                        </InteractiveButton>
                      </Stack>
                      
                      {(processedData.criticalAllergies.length + processedData.nonCriticalAllergies.length) === 0 ? (
                        <ClinicalEmptyState
                          title="No Known Allergies"
                          message="Great news! This patient has no documented allergies. You can add any allergies discovered during care."
                          icon={<CheckCircleIcon />}
                          iconColor="success"
                          severity="success"
                          actions={[{ label: 'Document Allergy', icon: <AddIcon />, variant: 'outlined', onClick: () => handleOpenDialog('allergy') }]}
                        />
                      ) : (
                        <Box sx={{ 
                          maxHeight: 400, 
                          overflowY: 'auto',
                          overflowX: 'hidden',
                          pr: 0.5,
                          '&::-webkit-scrollbar': {
                            width: '8px',
                          },
                          '&::-webkit-scrollbar-track': {
                            background: 'transparent',
                          },
                          '&::-webkit-scrollbar-thumb': {
                            background: theme.palette.divider,
                            borderRadius: '4px',
                            '&:hover': {
                              background: theme.palette.action.disabled,
                            },
                          },
                        }}>
                          <ClinicalLoadingState.StaggeredFadeIn staggerDelay={50}>
                            {[...processedData.criticalAllergies, ...processedData.nonCriticalAllergies]
                              .slice(0, visibleItems.allergies)
                              .map((allergy, index) => (
                                <EnhancedAllergyCard
                                  key={allergy.id}
                                  allergy={allergy}
                                  onEdit={() => handleOpenDialog('allergy', allergy)}
                                  onView={() => handleOpenDetail(allergy)}
                                  isAlternate={index % 2 === 1}  // For alternating rows
                                />
                              ))}
                          </ClinicalLoadingState.StaggeredFadeIn>
                          {[...processedData.criticalAllergies, ...processedData.nonCriticalAllergies].length > visibleItems.allergies && (
                            <Box sx={{ textAlign: 'center', mt: 2 }}>
                              <Button
                                onClick={() => setVisibleItems(prev => ({ ...prev, allergies: prev.allergies + 10 }))}
                                sx={{ textTransform: 'none' }}
                              >
                                Show More ({[...processedData.criticalAllergies, ...processedData.nonCriticalAllergies].length - visibleItems.allergies} more)
                              </Button>
                            </Box>
                          )}
                        </Box>
                      )}
                    </CardContent>
                  </Card>
                </Grid>
    ),
    'immunizations': (
                <Grid item xs={12} md={6}>
                  <Card sx={{
                    border: '1px solid',
                    borderColor: 'divider',
                    backgroundColor: theme.palette.background.paper,
                    boxShadow: 'none',
                    transition: 'box-shadow 0.2s ease'
                  }}>
                    <CardContent>
                      <Stack direction="row" justifyContent="space-between" alignItems="center" mb={1}>
                        <Stack direction="row" alignItems="center" spacing={1}>
                          <SectionIconTile size={32}><VaccinesIcon /></SectionIconTile>
                          <Typography variant="h6" sx={{ fontWeight: 700, fontSize: '1.0625rem', letterSpacing: '-0.01em' }}>Immunizations</Typography>
                          <Chip 
                            label={`${processedData.immunizations.length}`} 
                            size="small"
                            sx={{
                                        fontWeight: 600,
                              backgroundColor: alpha(theme.palette.success.main, 0.1),
                              color: theme.palette.success.main
                            }}
                          />
                        </Stack>
                        <Button
                          startIcon={<AddIcon />}
                          size="small"
                          onClick={() => handleOpenDialog('immunization')}
                          sx={{
                            borderRadius: getBorderRadius('md'),
                            textTransform: 'none',
                            fontWeight: 600,
                            ...getHoverEffect('scale', theme)
                          }}
                        >
                          Add
                        </Button>
                      </Stack>
                      
                      {processedData.immunizations.length === 0 ? (
                        <Alert severity="info">No immunization records</Alert>
                      ) : (
                        <Box sx={{ 
                          maxHeight: 400, 
                          overflowY: 'auto',
                          overflowX: 'hidden',
                          pr: 0.5,
                          '&::-webkit-scrollbar': {
                            width: '8px',
                          },
                          '&::-webkit-scrollbar-track': {
                            background: 'transparent',
                          },
                          '&::-webkit-scrollbar-thumb': {
                            background: theme.palette.divider,
                            borderRadius: '4px',
                            '&:hover': {
                              background: theme.palette.action.disabled,
                            },
                          },
                        }}>
                          <Stack spacing={0.5}>
                            {processedData.immunizations.slice(0, visibleItems.immunizations).map((immunization, index) => (
                              <EnhancedImmunizationCard
                                key={immunization.id}
                                immunization={immunization}
                                onEdit={() => handleOpenDialog('immunization', immunization)}
                                onView={() => handleOpenDetail(immunization)}
                                isAlternate={index % 2 === 1}  // For alternating rows
                              />
                            ))}
                          </Stack>
                          {processedData.immunizations.length > visibleItems.immunizations && (
                            <Box sx={{ textAlign: 'center', mt: 2 }}>
                              <Button
                                onClick={() => setVisibleItems(prev => ({ ...prev, immunizations: prev.immunizations + 10 }))}
                                sx={{ textTransform: 'none' }}
                              >
                                Show More ({processedData.immunizations.length - visibleItems.immunizations} more)
                              </Button>
                            </Box>
                          )}
                        </Box>
                      )}
                    </CardContent>
                  </Card>
                </Grid>
    ),
    'procedures': (
                <Grid item xs={12} md={6}>
                  <Card sx={{
                    border: '1px solid',
                    borderColor: 'divider',
                    backgroundColor: theme.palette.background.paper,
                    boxShadow: 'none',
                    transition: 'box-shadow 0.2s ease'
                  }}>
                    <CardContent>
                      <Stack direction="row" justifyContent="space-between" alignItems="center" mb={1}>
                        <Stack direction="row" alignItems="center" spacing={1}>
                          <SectionIconTile size={32}><HealingIcon /></SectionIconTile>
                          <Typography variant="h6" sx={{ fontWeight: 700, fontSize: '1.0625rem', letterSpacing: '-0.01em' }}>Procedures</Typography>
                          <Chip 
                            label={`${processedData.procedures.length}`} 
                            size="small"
                            sx={{
                                        fontWeight: 600,
                              backgroundColor: alpha(theme.palette.secondary.main, 0.1),
                              color: theme.palette.secondary.main
                            }}
                          />
                        </Stack>
                        <Button
                          startIcon={<AddIcon />}
                          size="small"
                          onClick={() => handleOpenDialog('procedure')}
                          sx={{
                            borderRadius: getBorderRadius('md'),
                            textTransform: 'none',
                            fontWeight: 600,
                            ...getHoverEffect('scale', theme)
                          }}
                        >
                          Add
                        </Button>
                      </Stack>
                      
                      {processedData.procedures.length === 0 ? (
                        <Alert severity="info">No procedure records</Alert>
                      ) : (
                        <Box sx={{ 
                          maxHeight: 400, 
                          overflowY: 'auto',
                          overflowX: 'hidden',
                          pr: 0.5,
                          '&::-webkit-scrollbar': {
                            width: '8px',
                          },
                          '&::-webkit-scrollbar-track': {
                            background: 'transparent',
                          },
                          '&::-webkit-scrollbar-thumb': {
                            background: theme.palette.divider,
                            borderRadius: '4px',
                            '&:hover': {
                              background: theme.palette.action.disabled,
                            },
                          },
                        }}>
                          <Stack spacing={0.5}>
                            {processedData.procedures.slice(0, visibleItems.procedures).map((procedure, index) => (
                              <EnhancedProcedureCard
                                key={procedure.id}
                                procedure={procedure}
                                onEdit={() => handleOpenDialog('procedure', procedure)}
                                onView={() => handleOpenDetail(procedure)}
                                isAlternate={procedure.id.charCodeAt(procedure.id.length - 1) % 2 === 1}  // Stable alternating based on ID
                              />
                            ))}
                          </Stack>
                          {processedData.procedures.length > visibleItems.procedures && (
                            <Box sx={{ textAlign: 'center', mt: 2 }}>
                              <Button
                                onClick={() => setVisibleItems(prev => ({ ...prev, procedures: prev.procedures + 10 }))}
                                sx={{ textTransform: 'none' }}
                              >
                                Show More ({processedData.procedures.length - visibleItems.procedures} more)
                              </Button>
                            </Box>
                          )}
                        </Box>
                      )}
                    </CardContent>
                  </Card>
                </Grid>
    ),
    'care-plans': (
                <Grid item xs={12} md={6}>
                  <Card sx={{
                    border: '1px solid',
                    borderColor: 'divider',
                    backgroundColor: theme.palette.background.paper,
                    boxShadow: 'none',
                    transition: 'box-shadow 0.2s ease'
                  }}>
                    <CardContent>
                      <Stack direction="row" justifyContent="space-between" alignItems="center" mb={1}>
                        <Stack direction="row" alignItems="center" spacing={1}>
                          <SectionIconTile size={32}><AssignmentIcon /></SectionIconTile>
                          <Typography variant="h6" sx={{ fontWeight: 700, fontSize: '1.0625rem', letterSpacing: '-0.01em' }}>Care Plans</Typography>
                          <Chip 
                            label={`${processedData.carePlans.length}`} 
                            size="small"
                            sx={{
                                        fontWeight: 600,
                              backgroundColor: alpha(theme.palette.primary.main, 0.1),
                              color: theme.palette.primary.main
                            }}
                          />
                        </Stack>
                        <Button
                          startIcon={<AddIcon />}
                          size="small"
                          onClick={() => handleOpenDialog('carePlan')}
                          sx={{
                            borderRadius: getBorderRadius('md'),
                            textTransform: 'none',
                            fontWeight: 600,
                            ...getHoverEffect('scale', theme)
                          }}
                        >
                          Add
                        </Button>
                      </Stack>
                      
                      {processedData.carePlans.length === 0 ? (
                        <Alert severity="info">No care plans</Alert>
                      ) : (
                        <Box sx={{ 
                          maxHeight: 400, 
                          overflowY: 'auto',
                          overflowX: 'hidden',
                          pr: 0.5,
                          '&::-webkit-scrollbar': {
                            width: '8px',
                          },
                          '&::-webkit-scrollbar-track': {
                            background: 'transparent',
                          },
                          '&::-webkit-scrollbar-thumb': {
                            background: theme.palette.divider,
                            borderRadius: '4px',
                            '&:hover': {
                              background: theme.palette.action.disabled,
                            },
                          },
                        }}>
                          <Stack spacing={0.5}>
                            {processedData.carePlans.slice(0, visibleItems.carePlans).map((carePlan, index) => (
                              <EnhancedCarePlanCard
                                key={carePlan.id}
                                carePlan={carePlan}
                                onView={() => handleOpenDetail(carePlan)}
                                isAlternate={carePlan.id.charCodeAt(carePlan.id.length - 1) % 2 === 1}  // Stable alternating based on ID
                              />
                            ))}
                          </Stack>
                          {processedData.carePlans.length > visibleItems.carePlans && (
                            <Box sx={{ textAlign: 'center', mt: 2 }}>
                              <Button
                                onClick={() => setVisibleItems(prev => ({ ...prev, carePlans: prev.carePlans + 5 }))}
                                sx={{ textTransform: 'none' }}
                              >
                                Show More ({processedData.carePlans.length - visibleItems.carePlans} more)
                              </Button>
                            </Box>
                          )}
                        </Box>
                      )}
                    </CardContent>
                  </Card>
                </Grid>
    ),
    'documents': (
                <Grid item xs={12} md={6}>
                  <Card sx={{
                    border: '1px solid',
                    borderColor: 'divider',
                    backgroundColor: theme.palette.background.paper,
                    boxShadow: 'none',
                    transition: 'box-shadow 0.2s ease'
                  }}>
                    <CardContent>
                      <Stack direction="row" justifyContent="space-between" alignItems="center" mb={1}>
                        <Stack direction="row" alignItems="center" spacing={1}>
                          <SectionIconTile size={32}><DescriptionIcon /></SectionIconTile>
                          <Typography variant="h6" sx={{ fontWeight: 700, fontSize: '1.0625rem', letterSpacing: '-0.01em' }}>Clinical Documents</Typography>
                          <Chip 
                            label={`${processedData.documentReferences.length}`} 
                            size="small"
                            sx={{
                                        fontWeight: 600,
                              backgroundColor: alpha(theme.palette.grey[600], 0.1),
                              color: theme.palette.grey[600]
                            }}
                          />
                        </Stack>
                        <Button
                          startIcon={<AddIcon />}
                          size="small"
                          onClick={() => handleOpenDialog('document')}
                          sx={{
                            borderRadius: getBorderRadius('md'),
                            textTransform: 'none',
                            fontWeight: 600,
                            ...getHoverEffect('scale', theme)
                          }}
                        >
                          Add
                        </Button>
                      </Stack>
                      
                      {processedData.documentReferences.length === 0 ? (
                        <Alert severity="info">No clinical documents</Alert>
                      ) : (
                        <Box sx={{ 
                          maxHeight: 400, 
                          overflowY: 'auto',
                          overflowX: 'hidden',
                          pr: 0.5,
                          '&::-webkit-scrollbar': {
                            width: '8px',
                          },
                          '&::-webkit-scrollbar-track': {
                            background: 'transparent',
                          },
                          '&::-webkit-scrollbar-thumb': {
                            background: theme.palette.divider,
                            borderRadius: '4px',
                            '&:hover': {
                              background: theme.palette.action.disabled,
                            },
                          },
                        }}>
                          <Stack spacing={0.5}>
                            {processedData.documentReferences.slice(0, visibleItems.documents).map((document, index) => (
                              <EnhancedDocumentCard
                                key={document.id}
                                document={document}
                                onView={() => handleOpenDetail(document)}
                                isAlternate={index % 2 === 1}  // For alternating rows
                              />
                            ))}
                          </Stack>
                          {processedData.documentReferences.length > visibleItems.documents && (
                            <Box sx={{ textAlign: 'center', mt: 2 }}>
                              <Button
                                onClick={() => setVisibleItems(prev => ({ ...prev, documents: prev.documents + 5 }))}
                                sx={{ textTransform: 'none' }}
                              >
                                Show More ({processedData.documentReferences.length - visibleItems.documents} more)
                              </Button>
                            </Box>
                          )}
                        </Box>
                      )}
                    </CardContent>
                  </Card>
                </Grid>
    ),
    'encounters': (
                <Grid item xs={12} md={6}>
                  <Card sx={{
                    border: '1px solid',
                    borderColor: 'divider',
                    backgroundColor: theme.palette.background.paper,
                    boxShadow: 'none',
                    transition: 'box-shadow 0.2s ease'
                  }}>
                    <CardContent>
                      <Stack direction="row" justifyContent="space-between" alignItems="center" mb={1}>
                        <SectionIconTile size={32}><EventNoteIcon /></SectionIconTile>
                          <Typography variant="h6" sx={{ fontWeight: 700, fontSize: '1.0625rem', letterSpacing: '-0.01em' }}>Recent Encounters</Typography>
                        <Chip 
                          label={`${processedData.recentEncounters.length}`} 
                          size="small"
                          sx={{
                                    fontWeight: 600,
                            backgroundColor: alpha(theme.palette.info.main, 0.1),
                            color: theme.palette.info.main
                          }}
                        />
                      </Stack>
                      
                      {processedData.recentEncounters.length === 0 ? (
                        <Alert severity="info">No recent encounters</Alert>
                      ) : (
                        <Box sx={{ 
                          maxHeight: 400, 
                          overflowY: 'auto',
                          overflowX: 'hidden',
                          pr: 0.5,
                          '&::-webkit-scrollbar': {
                            width: '8px',
                          },
                          '&::-webkit-scrollbar-track': {
                            background: 'transparent',
                          },
                          '&::-webkit-scrollbar-thumb': {
                            background: theme.palette.divider,
                            borderRadius: '4px',
                            '&:hover': {
                              background: theme.palette.action.disabled,
                            },
                          },
                        }}>
                          <Stack spacing={0.5}>
                            {processedData.recentEncounters.map((encounter, index) => (
                              <Paper
                                key={encounter.id}
                                elevation={0}
                                sx={{ 
                                  p: 2, 
                                                border: '1px solid',
                                  borderColor: 'divider',
                                  backgroundColor: index % 2 === 1 ? alpha(theme.palette.action.hover, 0.04) : theme.palette.background.paper,
                                  '&:hover': {
                                    backgroundColor: alpha(theme.palette.action.hover, 0.08),
                                    transform: 'translateX(2px)'
                                  },
                                  transition: 'all 0.2s ease'
                                }}
                              >
                                <Stack direction="row" justifyContent="space-between" alignItems="center">
                                  <Box>
                                    <Typography variant="body2" fontWeight={500}>
                                      {encounter.type?.[0]?.text || encounter.type?.[0]?.coding?.[0]?.display || 'Encounter'}
                                    </Typography>
                                    <Typography variant="caption" color="text.secondary">
                                      {formatClinicalDate(encounter.period?.start)}
                                    </Typography>
                                  </Box>
                                  <StatusChip status={encounter.status} />
                                </Stack>
                              </Paper>
                            ))}
                          </Stack>
                        </Box>
                      )}
                    </CardContent>
                  </Card>
                </Grid>
    ),
  };

  return (
    <Box sx={{ backgroundColor: theme.palette.mode === 'dark' ? 'background.default' : 'background.paper' }}>
      {/* Load failure — without this, a failed load renders as an empty patient */}
      {error && (
        <Alert
          severity="error"
          sx={{ m: 1 }}
          action={
            <Button color="inherit" size="small" onClick={refresh}>
              Retry
            </Button>
          }
        >
          <AlertTitle>Failed to load chart data</AlertTitle>
          {typeof error === 'string' ? error : 'Some clinical data could not be loaded.'}
        </Alert>
      )}

      {/* Collapsible Filter Panel — view-mode toggle hidden: the 'list' and
          'timeline' views are unimplemented stubs that blank the tab */}
      <CollapsibleFilterPanel
        searchQuery={searchQuery}
        onSearchChange={handleSearch}
        dateRange={dateRange}
        onDateRangeChange={handleDateRangeChange}
        showViewMode={false}
        showInactive={showInactive}
        onShowInactiveChange={setShowInactive}
        onRefresh={refresh}
        searchPlaceholder="Search conditions, medications, procedures..."
        categories={[
          { value: 'conditions', label: 'Conditions' },
          { value: 'medications', label: 'Medications' },
          { value: 'allergies', label: 'Allergies' },
          { value: 'procedures', label: 'Procedures' },
          { value: 'immunizations', label: 'Immunizations' }
        ]}
        selectedCategories={selectedCategories}
        onCategoriesChange={setSelectedCategories}
        showCategories={false} // Hide for now, can enable later
        scrollContainerRef={scrollContainerRef} // Pass the scroll container ref
      />
      
      {/* CDS Hooks 2.0 Alert Banner */}
      
      {/* Clinical Alerts */}
      {clinicalAlerts.length > 0 && (
        <Stack spacing={0.5} sx={{ mb: 1, px: 1 }}>
          {clinicalAlerts.map((alert) => (
            <Alert 
              key={alert.id} 
              severity={alert.severity}
              icon={alert.icon}
              action={
                <Stack direction="row" spacing={0.5}>
                  <Tooltip title="Dismiss for this session">
                    <IconButton 
                      size="small" 
                      color="inherit"
                      onClick={() => handleDismissAlert(alert.id, false)}
                    >
                      <CloseIcon fontSize="small" />
                    </IconButton>
                  </Tooltip>
                </Stack>
              }
              sx={{
                '& .MuiAlert-action': {
                  alignItems: 'flex-start',
                  pt: 0.5
                }
              }}
            >
              <AlertTitle sx={{ fontSize: '0.875rem', fontWeight: 600 }}>
                {alert.title}
              </AlertTitle>
              <Typography variant="body2" sx={{ fontSize: '0.813rem' }}>
                {alert.message}
              </Typography>
            </Alert>
          ))}
        </Stack>
      )}
      
      {/* Main Content Area */}
      <Box sx={{ p: { xs: 1, sm: 2 } }}>
        {viewMode === 'dashboard' && (
          <ClinicalLoadingState.FadeIn>
            <Box>
              {/* Main Content Grid */}
              <Grid container spacing={3}>
                {chartSections.map((section) => (
                  <React.Fragment key={section.id}>
                    {section.builtin
                      ? panels[section.id] || null
                      : (
                        <HostedSectionPanel
                          section={section}
                          patientId={patientId}
                          currentPatient={currentPatient}
                          onNavigateToTab={onNavigateToTab}
                        />
                      )}
                  </React.Fragment>
                ))}
              </Grid>
            </Box>
          </ClinicalLoadingState.FadeIn>
        )}

        {viewMode === 'timeline' && (
          <Fade in={true}>
            <Box>
              <Alert severity="info" sx={{ mb: 2 }}>
                Timeline view shows a chronological history of clinical events
              </Alert>
              {/* Timeline implementation would go here */}
            </Box>
          </Fade>
        )}
        
        {viewMode === 'list' && (
          <Fade in={true}>
            <Box>
              {/* Traditional list view */}
              <Stack spacing={2}>
                {/* Reuse the original simple list components */}
              </Stack>
            </Box>
          </Fade>
        )}
      </Box>
      
      {/* Dialogs */}
      <ConditionDialogEnhanced
        open={openDialogs.condition}
        onClose={() => handleCloseDialog('condition')}
        condition={selectedResource}
        patientId={patientId}
        onSave={handleResourceSaved}
      />
      
      <MedicationDialogEnhanced
        open={openDialogs.medication}
        onClose={() => handleCloseDialog('medication')}
        medication={selectedResource}
        mode={selectedResource ? 'edit' : 'prescribe'}
        patientId={patientId}
        onSave={handleResourceSaved}
      />
      
      <AllergyDialogEnhanced
        open={openDialogs.allergy}
        onClose={() => handleCloseDialog('allergy')}
        allergy={selectedResource}
        patientId={patientId}
        onSave={handleResourceSaved}
      />
      
      <ImmunizationAdminDialog
        open={openDialogs.immunization}
        onClose={() => handleCloseDialog('immunization')}
        immunization={selectedResource}
        patientId={patientId}
        onSave={handleResourceSaved}
      />

      {/* Phase 4.4: new medications/immunizations originate here. Edit
          actions invoked with an existing resource still use the
          per-resource dialogs above (MedicationDialogEnhanced; the
          immunization edit path uses ImmunizationAdminDialog in edit
          mode since Phase 5.3 retired ImmunizationDialogEnhanced). */}
      <OrderComposer
        open={composerOpen}
        onClose={() => setComposerOpen(false)}
        patientId={patientId}
        initialTab={composerInitialTab}
      />
      
      <ProcedureDialogEnhanced
        open={openDialogs.procedure}
        onClose={() => handleCloseDialog('procedure')}
        procedure={selectedResource}
        patientId={patientId}
        onSave={handleResourceSaved}
      />
      
      <CarePlanDialog
        open={openDialogs.carePlan}
        onClose={() => handleCloseDialog('carePlan')}
        carePlan={selectedResource}
        patientId={patientId}
        onSaved={handleChildCreated}
      />
      
      <DocumentReferenceDialog
        open={openDialogs.document}
        onClose={() => handleCloseDialog('document')}
        document={selectedResource}
        patientId={patientId}
        onSaved={handleChildCreated}
      />

      <ResourceDetailDialog
        resource={detailResource}
        open={Boolean(detailResource)}
        onClose={() => setDetailResource(null)}
        onEdit={detailEditKey ? handleEditFromDetail : undefined}
      />
    </Box>
  );
};

// Resource types whose detail view can hand off to an edit dialog.
const DETAIL_EDIT_KEYS = {
  Condition: 'condition',
  MedicationRequest: 'medication',
  AllergyIntolerance: 'allergy',
  Immunization: 'immunization',
  Procedure: 'procedure',
};

// Enhanced card components with professional styling
const EnhancedConditionCard = ({ condition, onEdit, onView, isAlternate = false }) => {
  const theme = useTheme();
  const severity = condition.severity?.coding?.[0]?.display || condition.severity?.text || null;
  const stage = condition.stage?.[0]?.summary?.coding?.[0]?.display || condition.stage?.[0]?.summary?.text || null;
  const verification = condition.verificationStatus?.coding?.[0]?.code;
  const clinicalStatus = condition.clinicalStatus?.coding?.[0]?.code;
  const isActive = clinicalStatus === 'active';
  
  // Additional FHIR fields for enhanced clinical utility
  const bodySite = condition.bodySite?.[0]?.text || condition.bodySite?.[0]?.coding?.[0]?.display || null;
  const category = condition.category?.[0]?.coding?.[0]?.display || condition.category?.[0]?.text || null;
  const asserter = cleanNamePart(condition.asserter?.display) || undefined;
  const recorder = cleanNamePart(condition.recorder?.display) || undefined;
  const recordedDate = condition.recordedDate;
  const abatementDate = condition.abatementDateTime || condition.abatementAge?.value;
  const evidence = condition.evidence?.[0]?.detail?.[0]?.display || condition.evidence?.[0]?.code?.[0]?.text || null;
  const clinicalCode = condition.code?.coding?.[0]?.code;
  const codeSystem = condition.code?.coding?.[0]?.system;
  
  // Format identifiers if present
  const identifiers = condition.identifier?.map(id => `${id.type?.text || 'ID'}: ${id.value}`).join(', ');
  
  // Determine severity level for styling
  const severityLevel = severity?.toLowerCase().includes('severe') ? 'high' : 
                       severity?.toLowerCase().includes('moderate') ? 'moderate' : 
                       isActive ? 'moderate' : 'low';
  
  const cardStyles = getClinicalCardStyles(severityLevel, 1, true);
  
  const conditionName = splitConditionName(condition.code?.text || condition.code?.coding?.[0]?.display).name;

  const statusLabel = clinicalStatus === 'active' ? 'Active' :
                      clinicalStatus === 'resolved' ? 'Resolved' :
                      clinicalStatus === 'inactive' ? 'Inactive' :
                      clinicalStatus === 'remission' ? 'Remission' :
                      clinicalStatus === 'recurrence' ? 'Recurrence' : clinicalStatus;


  const onsetDisplay = condition.onsetDateTime ?
    formatClinicalDate(condition.onsetDateTime) :
    condition.onsetAge?.value ? `Age ${condition.onsetAge.value}` : null;

  const codeLabel = clinicalCode && (
    codeSystem?.includes('snomed') ? `SNOMED ${clinicalCode}` :
    codeSystem?.includes('icd') ? `ICD ${clinicalCode}` :
    clinicalCode
  );

  // One line of detail: when it started (and ended), then what qualifies
  // it. The code, the recorded date and the category live in the tooltip on
  // the name and in the edit dialog; "confirmed" is the norm, so only an
  // unconfirmed status is called out.
  const subtitleParts = [
    onsetDisplay && `Since ${onsetDisplay}`,
    abatementDate && `Resolved ${typeof abatementDate === 'string' ? formatClinicalDate(abatementDate) : `at age ${abatementDate}`}`,
    severity,
    stage,
    bodySite,
    verification && verification !== 'confirmed' && verification.charAt(0).toUpperCase() + verification.slice(1),
  ].filter(Boolean);
  const nameTooltip = [codeLabel, category, recordedDate && `Recorded ${formatClinicalDate(recordedDate)}`]
    .filter(Boolean).join(' \u00B7 ');
  const tertiaryParts = [];

  // Build context line: asserter · recorder · evidence · notes
  const contextParts = [
    asserter && `Asserted by ${asserter}`,
    recorder && recorder !== asserter && `Recorded by ${recorder}`,
    evidence,
  ].filter(Boolean);

  return (
    <Paper
      elevation={0}
      onClick={onView}
      sx={{
        cursor: onView ? 'pointer' : undefined,
        px: 1,
        py: 1.25,
        border: 'none',
        borderBottom: '1px solid',
        borderColor: 'divider',
        borderRadius: 0,
        backgroundColor: 'background.paper',
        transition: 'background-color 200ms cubic-bezier(0.2, 0.8, 0.2, 1)',
        '&:hover': {
          backgroundColor: (t) => alpha(t.palette.action.hover, 0.06),
        }
      }}
    >
      <Stack direction="row" justifyContent="space-between" alignItems="flex-start">
        <Box flex={1} sx={{ minWidth: 0 }}>
          {/* Title line: condition name + status chip */}
          <Stack direction="row" alignItems="center" spacing={1}>
            <Typography
              variant="body2"
              fontWeight={600}
              title={nameTooltip || undefined}
              sx={{
                fontSize: '0.9375rem',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                flex: 1,
                minWidth: 0,
              }}
            >
              {conditionName}
            </Typography>
            {clinicalStatus && (
              <StatusChip status={clinicalStatus} label={statusLabel} sx={{ flexShrink: 0 }} />
            )}
          </Stack>

          {/* Subtitle line: code · onset · recorded */}
          {subtitleParts.length > 0 && (
            <Typography variant="caption" color="text.secondary" sx={{ mt: 0.5, display: 'block' }}>
              {subtitleParts.join(' \u00B7 ')}
            </Typography>
          )}

          {/* Tertiary line: verification · category · severity · stage · body site */}
          {tertiaryParts.length > 0 && (
            <Typography variant="caption" color="text.disabled" sx={{ mt: 0.25, display: 'block' }}>
              {tertiaryParts.join(' \u00B7 ')}
            </Typography>
          )}

          {/* Context line: asserter · recorder · evidence */}
          {contextParts.length > 0 && (
            <Typography variant="caption" color="text.disabled" sx={{ mt: 0.25, display: 'block' }}>
              {contextParts.join(' \u00B7 ')}
            </Typography>
          )}

          {/* Notes (if present) */}
          {condition.note?.[0]?.text && (
            <Typography variant="caption" color="text.disabled" sx={{ mt: 0.25, display: 'block', fontStyle: 'italic' }}>
              {condition.note[0].text}
            </Typography>
          )}
        </Box>

        {onEdit && (
          <IconButton size="small" aria-label="Edit" onClick={(e) => { e.stopPropagation(); onEdit(e); }} sx={{ ml: 1, flexShrink: 0 }}>
            <EditIcon fontSize="small" />
          </IconButton>
        )}
      </Stack>
    </Paper>
  );
};

const EnhancedMedicationCard = ({ medication, onEdit, onView, isAlternate = false, onNavigateToTab, resolvedName }) => {
  const theme = useTheme();
  const medicationDisplay = resolvedName || getMedicationName(medication);
  const dosage = medication.dosageInstruction?.[0];
  const isActive = ['active', 'on-hold'].includes(medication.status);
  
  // Additional FHIR fields for enhanced clinical utility
  const requester = cleanNamePart(medication.requester?.display) || undefined;
  const reasonReference = medication.reasonReference?.[0]?.display;
  const courseOfTherapy = medication.courseOfTherapyType?.text || medication.courseOfTherapyType?.coding?.[0]?.display || null;
  const dispenseRequest = medication.dispenseRequest;
  const substitution = medication.substitution;
  const medicationCode = medication.medicationCodeableConcept?.coding?.[0]?.code;
  const medicationSystem = medication.medicationCodeableConcept?.coding?.[0]?.system;
  const identifiers = medication.identifier?.map(id => `${id.type?.text || 'ID'}: ${id.value}`).join(', ');
  const groupIdentifier = medication.groupIdentifier?.value;
  const priorPrescription = medication.priorPrescription?.display;
  const detectedIssue = medication.detectedIssue?.[0]?.display;
  
  const cardStyles = getClinicalCardStyles(isActive ? 'normal' : 'low', 1, true);

  const statusLabel = medication.status === 'active' ? 'Active' :
                      medication.status === 'completed' ? 'Completed' :
                      medication.status === 'stopped' ? 'Stopped' :
                      medication.status === 'on-hold' ? 'On Hold' :
                      medication.status === 'cancelled' ? 'Cancelled' :
                      medication.status === 'entered-in-error' ? 'Error' : medication.status;


  const medCodeLabel = medicationCode && (
    medicationSystem?.includes('rxnorm') ? `RxNorm ${medicationCode}` :
    medicationSystem?.includes('ndc') ? `NDC ${medicationCode}` :
    medicationCode
  );

  // Build dosage text
  // The same wording the detail view and the Pharmacy tab use ("once
  // daily", not "1 1x daily").
  const structuredDosage = getMedicationDosageDisplay(medication);
  const dosageText = dosage && (dosage.text || (structuredDosage !== 'No dosage information' ? structuredDosage : null));

  const routeText = dosage?.route && (dosage.route.text || dosage.route.coding?.[0]?.display);

  // Build subtitle line: code · dosage · route
  const subtitleParts = [
    dosageText,
    routeText,
  ].filter(Boolean);

  // Build prescriber/reason line
  const reasonText = medication.reasonCode?.[0]?.text || medication.reasonCode?.[0]?.coding?.[0]?.display || reasonReference;
  const contextParts = [
    requester,
    reasonText,
    medication.authoredOn && `Prescribed: ${formatClinicalDate(medication.authoredOn)}`,
  ].filter(Boolean);

  // Build dispense line (only clinically relevant parts)
  const dispenseParts = [
    dispenseRequest?.quantity && `Qty: ${dispenseRequest.quantity.value} ${dispenseRequest.quantity.unit || ''}`.trim(),
    dispenseRequest?.numberOfRepeatsAllowed !== undefined && `Refills: ${dispenseRequest.numberOfRepeatsAllowed}`,
    dispenseRequest?.expectedSupplyDuration && `Supply: ${dispenseRequest.expectedSupplyDuration.value} days`,
  ].filter(Boolean);

  return (
    <Paper
      elevation={0}
      onClick={onView}
      sx={{
        cursor: onView ? 'pointer' : undefined,
        px: 1,
        py: 1.25,
        border: 'none',
        borderBottom: '1px solid',
        borderColor: 'divider',
        borderRadius: 0,
        backgroundColor: 'background.paper',
        transition: 'background-color 200ms cubic-bezier(0.2, 0.8, 0.2, 1)',
        '&:hover': {
          backgroundColor: (t) => alpha(t.palette.action.hover, 0.06),
        }
      }}
    >
      <Stack direction="row" justifyContent="space-between" alignItems="flex-start">
        <Box flex={1} sx={{ minWidth: 0 }}>
          {/* Title line: medication name + status chip */}
          <Stack direction="row" alignItems="center" spacing={1}>
            <Typography
              variant="body1"
              fontWeight={600}
              sx={{
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                flex: 1,
                minWidth: 0,
              }}
            >
              {medicationDisplay}
            </Typography>
            {medication.status && (
              <StatusChip status={medication.status} label={statusLabel} sx={{ flexShrink: 0 }} />
            )}
          </Stack>

          {/* Subtitle line: code · dosage · route */}
          {subtitleParts.length > 0 && (
            <Typography variant="caption" color="text.secondary" sx={{ mt: 0.5, display: 'block' }}>
              {subtitleParts.join(' \u00B7 ')}
            </Typography>
          )}

          {/* Context line: prescriber · reason · prescribed date */}
          {contextParts.length > 0 && (
            <Typography variant="caption" color="text.disabled" sx={{ mt: 0.25, display: 'block' }}>
              {contextParts.join(' \u00B7 ')}
            </Typography>
          )}

          {/* Dispense line (if clinically relevant) */}
          {dispenseParts.length > 0 && (
            <Typography variant="caption" color="text.disabled" sx={{ mt: 0.25, display: 'block' }}>
              {dispenseParts.join(' \u00B7 ')}
            </Typography>
          )}

          {/* Detected issue warning */}
          {detectedIssue && (
            <Typography variant="caption" color="warning.main" sx={{ mt: 0.25, display: 'block' }}>
              {detectedIssue}
            </Typography>
          )}
        </Box>

        <Stack direction="row" spacing={0.5} sx={{ ml: 1, flexShrink: 0 }}>
          <IconButton size="small" aria-label="Edit" onClick={(e) => { e.stopPropagation(); onEdit(e); }}>
            <EditIcon fontSize="small" />
          </IconButton>
          {onNavigateToTab && (
            <Tooltip title="View in Pharmacy">
              <IconButton
                size="small"
                onClick={(e) => { e.stopPropagation(); navigateToTab(onNavigateToTab, TAB_IDS.PHARMACY, {
                  resourceId: medication.id,
                  resourceType: 'MedicationRequest',
                  action: 'view'
                }); }}
              >
                <PharmacyIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          )}
        </Stack>
      </Stack>
    </Paper>
  );
};

const EnhancedAllergyCard = ({ allergy, onEdit, onView, isAlternate = false }) => {
  const theme = useTheme();
  
  // Debug logging to catch the issue
  if (allergy.category && typeof allergy.category === 'object' && !Array.isArray(allergy.category)) {
    // allergy.category is an object, not an array
  }
  if (allergy.category?.[0] && typeof allergy.category[0] === 'object' && 
      !allergy.category[0].coding && !allergy.category[0].text) {
    // allergy.category[0] is missing coding and text
  }
  
  const criticality = allergy.criticality || 'low';
  const criticalityColor = {
    high: 'error',
    low: 'success',
    'unable-to-assess': 'warning'
  }[criticality];
  
  const manifestations = allergy.reaction?.[0]?.manifestation || [];
  const severity = allergy.reaction?.[0]?.severity;
  
  // Additional FHIR fields for enhanced clinical utility
  const asserter = cleanNamePart(allergy.asserter?.display) || undefined;
  const recorder = cleanNamePart(allergy.recorder?.display) || undefined;
  const lastOccurrence = allergy.lastOccurrence;
  const clinicalStatus = allergy.clinicalStatus?.coding?.[0]?.code;
  const verificationStatus = allergy.verificationStatus?.coding?.[0]?.code;
  const allergenCode = allergy.code?.coding?.[0]?.code;
  const codeSystem = allergy.code?.coding?.[0]?.system;
  const identifiers = allergy.identifier?.map(id => `${id.type?.text || 'ID'}: ${id.value}`).join(', ');
  const onsetDate = allergy.onsetDateTime || allergy.onsetAge?.value;
  
  // All manifestations from all reactions
  const allManifestations = allergy.reaction?.flatMap(reaction => 
    reaction.manifestation?.map(m => m.text || m.coding?.[0]?.display).filter(Boolean)
  ) || [];
  
  // Map criticality to severity level
  const severityLevel = criticality === 'high' ? 'critical' : 
                       criticality === 'unable-to-assess' ? 'moderate' : 'low';
  
  const cardStyles = getClinicalCardStyles(severityLevel, 1, true);
  
  const allergenName = allergy.code?.text || allergy.code?.coding?.[0]?.display || 'Unknown allergen';

  const criticalityLabel = criticality === 'high' ? 'High Risk' :
                           criticality === 'low' ? 'Low Risk' :
                           criticality === 'unable-to-assess' ? 'Unknown Risk' : criticality;

  const typeDisplay = typeof allergy.type === 'string' ? allergy.type : null;
  const categoryDisplay = (() => {
    const categoryArray = Array.isArray(allergy.category) ? allergy.category :
                         (allergy.category ? [allergy.category] : []);
    const firstCategory = categoryArray[0];
    if (!firstCategory) return null;
    if (typeof firstCategory === 'string') return firstCategory;
    if (typeof firstCategory === 'object') {
      return firstCategory.coding?.[0]?.display || firstCategory.text || null;
    }
    return null;
  })();
  const clinicalStatusLabel = clinicalStatus === 'active' ? 'Active' :
                              clinicalStatus === 'resolved' ? 'Resolved' :
                              clinicalStatus === 'inactive' ? 'Inactive' : clinicalStatus;
  const onsetDisplay = onsetDate ? (typeof onsetDate === 'string' ? formatClinicalDate(onsetDate) : `Age ${onsetDate}`) : null;

  // Line 2: type · category · clinical status · onset
  const subtitleParts = [
    typeDisplay,
    categoryDisplay,
    clinicalStatusLabel,
    onsetDisplay && `Onset: ${onsetDisplay}`,
  ].filter(Boolean);

  // Line 3: manifestations · severity
  const tertiaryParts = [
    allManifestations.length > 0 && allManifestations.join(', '),
    severity,
  ].filter(Boolean);

  // Line 4: recorder · asserter · notes
  const contextParts = [
    recorder && `Recorded by ${recorder}`,
    asserter && asserter !== recorder && `Asserted by ${asserter}`,
    allergy.note?.[0]?.text,
  ].filter(Boolean);

  return (
    <Paper
      elevation={0}
      onClick={onView}
      sx={{
        cursor: onView ? 'pointer' : undefined,
        px: 1,
        py: 1.25,
        border: 'none',
        borderBottom: '1px solid',
        borderColor: 'divider',
        borderRadius: 0,
        backgroundColor: 'background.paper',
        transition: 'background-color 200ms cubic-bezier(0.2, 0.8, 0.2, 1)',
        '&:hover': {
          backgroundColor: (t) => alpha(t.palette.action.hover, 0.06),
        },
        ...(criticality === 'high' && {
          animation: 'pulse 3s ease-in-out infinite'
        })
      }}
    >
      <Stack direction="row" justifyContent="space-between" alignItems="flex-start">
        <Box flex={1} sx={{ minWidth: 0 }}>
          {/* Title line: allergen name + criticality chip */}
          <Stack direction="row" alignItems="center" spacing={1}>
            {criticality === 'high' && <WarningIcon color="error" sx={{ flexShrink: 0 }} />}
            <Typography
              variant="body1"
              fontWeight={600}
              sx={{
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                flex: 1,
                minWidth: 0,
              }}
            >
              {allergenName}
            </Typography>
            <Chip
              label={criticalityLabel}
              size="small"
              variant="outlined"
              color={criticalityColor}
              sx={{ fontWeight: 500, height: 22, flexShrink: 0 }}
            />
          </Stack>

          {/* Line 2: type · category · clinical status · onset */}
          {subtitleParts.length > 0 && (
            <Typography variant="caption" color="text.secondary" sx={{ mt: 0.5, display: 'block' }}>
              {subtitleParts.join(' \u00B7 ')}
            </Typography>
          )}

          {/* Line 3: manifestations · severity */}
          {tertiaryParts.length > 0 && (
            <Typography variant="caption" color="text.disabled" sx={{ mt: 0.25, display: 'block' }}>
              {tertiaryParts.join(' \u00B7 ')}
            </Typography>
          )}

          {/* Line 4: recorder · asserter · notes */}
          {contextParts.length > 0 && (
            <Typography variant="caption" color="text.disabled" sx={{ mt: 0.25, display: 'block' }}>
              {contextParts.join(' \u00B7 ')}
            </Typography>
          )}
        </Box>

        {onEdit && (
          <IconButton size="small" aria-label="Edit" onClick={(e) => { e.stopPropagation(); onEdit(e); }} sx={{ ml: 1, flexShrink: 0 }}>
            <EditIcon fontSize="small" />
          </IconButton>
        )}
      </Stack>
    </Paper>
  );
};

const EnhancedImmunizationCard = ({ immunization, onEdit, onView, isAlternate = false }) => {
  const theme = useTheme();
  const vaccineDisplay = immunization.vaccineCode?.text || 
                        immunization.vaccineCode?.coding?.[0]?.display || 
                        'Unknown vaccine';
  const status = immunization.status;
  const isCompleted = status === 'completed';
  
  const statusLabel = status === 'completed' ? 'Completed' :
                     status === 'not-done' ? 'Not Done' :
                     status === 'entered-in-error' ? 'Error' : status;

  const dateDisplay = formatClinicalDate(immunization.occurrenceDateTime, 'standard', null);
  const protocol = immunization.protocolApplied?.[0];
  const doseInfo = protocol ? (() => {
    const doseNum = protocol.doseNumberString || protocol.doseNumberPositiveInt;
    const series = protocol.seriesDosesString;
    return doseNum ? `Dose ${doseNum}${series ? ` of ${series}` : ''}` : null;
  })() : null;
  const siteDisplay = immunization.site?.text || immunization.site?.coding?.[0]?.display || null;
  const manufacturerDisplay = immunization.manufacturer?.display || null;
  const lotNumber = immunization.lotNumber || null;

  // Line 2: date · dose info · site
  const subtitleParts = [dateDisplay, doseInfo, siteDisplay].filter(Boolean);

  // Line 3: manufacturer · lot number
  const locationDisplay = immunization.location?.display || null;
  const tertiaryParts = [locationDisplay, manufacturerDisplay, lotNumber && `Lot: ${lotNumber}`].filter(Boolean);

  return (
    <Paper
      elevation={0}
      onClick={onView}
      sx={{
        cursor: onView ? 'pointer' : undefined,
        px: 1,
        py: 1.25,
        border: 'none',
        borderBottom: '1px solid',
        borderColor: 'divider',
        borderRadius: 0,
        backgroundColor: 'background.paper',
        transition: 'background-color 200ms cubic-bezier(0.2, 0.8, 0.2, 1)',
        '&:hover': {
          backgroundColor: (t) => alpha(t.palette.action.hover, 0.06),
        }
      }}
    >
      <Stack direction="row" justifyContent="space-between" alignItems="flex-start">
        <Box flex={1} sx={{ minWidth: 0 }}>
          {/* Title line: vaccine name + status chip */}
          <Stack direction="row" alignItems="center" spacing={1}>
            <VaccinesIcon fontSize="small" color={isCompleted ? "success" : "warning"} sx={{ flexShrink: 0 }} />
            <Typography
              variant="body1"
              fontWeight={600}
              sx={{
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                flex: 1,
                minWidth: 0,
              }}
            >
              {vaccineDisplay}
            </Typography>
            <StatusChip status={status} label={statusLabel} sx={{ flexShrink: 0 }} />
          </Stack>

          {/* Line 2: date · dose info · site */}
          {subtitleParts.length > 0 && (
            <Typography variant="caption" color="text.secondary" sx={{ mt: 0.5, display: 'block' }}>
              {subtitleParts.join(' \u00B7 ')}
            </Typography>
          )}

          {/* Line 3: manufacturer · lot number */}
          {tertiaryParts.length > 0 && (
            <Typography variant="caption" color="text.disabled" sx={{ mt: 0.25, display: 'block' }}>
              {tertiaryParts.join(' \u00B7 ')}
            </Typography>
          )}
        </Box>

        {onEdit && (
          <IconButton size="small" aria-label="Edit" onClick={(e) => { e.stopPropagation(); onEdit(e); }} sx={{ ml: 1, flexShrink: 0 }}>
            <EditIcon fontSize="small" />
          </IconButton>
        )}
      </Stack>
    </Paper>
  );
};

const EnhancedProcedureCard = ({ procedure, onEdit, onView, isAlternate = false }) => {
  const theme = useTheme();
  const procedureDisplay = procedure.code?.text || 
                          procedure.code?.coding?.[0]?.display || 
                          'Unknown procedure';
  const status = procedure.status;
  const isCompleted = status === 'completed';
  
  const statusLabel = status === 'completed' ? 'Completed' :
                     status === 'in-progress' ? 'In Progress' :
                     status === 'preparation' ? 'Preparation' :
                     status === 'not-done' ? 'Not Done' :
                     status === 'stopped' ? 'Stopped' :
                     status === 'on-hold' ? 'On Hold' :
                     status === 'entered-in-error' ? 'Error' : status;

  const dateDisplay = formatClinicalDate(
    procedure.performedDateTime || procedure.performedPeriod?.start,
    'standard',
    null
  );
  const performerDisplay = procedure.performer?.[0]?.actor?.display ||
                           procedure.performer?.[0]?.actor?.reference || null;
  const bodySiteDisplay = procedure.bodySite?.[0]?.text ||
                          procedure.bodySite?.[0]?.coding?.[0]?.display || null;
  const outcomeDisplay = procedure.outcome?.text ||
                         procedure.outcome?.coding?.[0]?.display || null;
  const reasonDisplay = procedure.reasonCode?.[0]?.text ||
                        procedure.reasonCode?.[0]?.coding?.[0]?.display || null;

  // Line 2: date · performer · body site
  const subtitleParts = [dateDisplay, performerDisplay, bodySiteDisplay].filter(Boolean);

  // Line 3: outcome · reason
  const locationDisplay = procedure.location?.display || null;
  const tertiaryParts = [locationDisplay, outcomeDisplay, reasonDisplay].filter(Boolean);

  return (
    <Paper
      elevation={0}
      onClick={onView}
      sx={{
        cursor: onView ? 'pointer' : undefined,
        px: 1,
        py: 1.25,
        border: 'none',
        borderBottom: '1px solid',
        borderColor: 'divider',
        borderRadius: 0,
        backgroundColor: 'background.paper',
        transition: 'background-color 200ms cubic-bezier(0.2, 0.8, 0.2, 1)',
        '&:hover': {
          backgroundColor: (t) => alpha(t.palette.action.hover, 0.06),
        }
      }}
    >
      <Stack direction="row" justifyContent="space-between" alignItems="flex-start">
        <Box flex={1} sx={{ minWidth: 0 }}>
          {/* Title line: procedure name + status chip */}
          <Stack direction="row" alignItems="center" spacing={1}>
            <HealingIcon fontSize="small" color="secondary" sx={{ flexShrink: 0 }} />
            <Typography
              variant="body1"
              fontWeight={600}
              sx={{
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                flex: 1,
                minWidth: 0,
              }}
            >
              {procedureDisplay}
            </Typography>
            <StatusChip status={status} label={statusLabel} sx={{ flexShrink: 0 }} />
          </Stack>

          {/* Line 2: date · performer · body site */}
          {subtitleParts.length > 0 && (
            <Typography variant="caption" color="text.secondary" sx={{ mt: 0.5, display: 'block' }}>
              {subtitleParts.join(' \u00B7 ')}
            </Typography>
          )}

          {/* Line 3: outcome · reason */}
          {tertiaryParts.length > 0 && (
            <Typography variant="caption" color="text.disabled" sx={{ mt: 0.25, display: 'block' }}>
              {tertiaryParts.join(' \u00B7 ')}
            </Typography>
          )}
        </Box>

        {onEdit && (
          <IconButton size="small" aria-label="Edit" onClick={(e) => { e.stopPropagation(); onEdit(e); }} sx={{ ml: 1, flexShrink: 0 }}>
            <EditIcon fontSize="small" />
          </IconButton>
        )}
      </Stack>
    </Paper>
  );
};

const EnhancedCarePlanCard = ({ carePlan, onEdit, onView, isAlternate = false }) => {
  const theme = useTheme();
  // Synthea plans carry no title; the clinical category is their name.
  const title = carePlanLabel(carePlan);
  const status = carePlan.status;
  const isActive = status === 'active';
  
  const statusLabel = status === 'active' ? 'Active' :
                     status === 'completed' ? 'Completed' :
                     status === 'draft' ? 'Draft' :
                     status === 'revoked' ? 'Revoked' :
                     status === 'on-hold' ? 'On Hold' :
                     status === 'unknown' ? 'Unknown' :
                     status === 'entered-in-error' ? 'Error' : status;

  const periodDisplay = carePlan.period ? (
    `${formatClinicalDate(carePlan.period.start)}${carePlan.period.end ? ` - ${formatClinicalDate(carePlan.period.end)}` : ''}`
  ) : null;
  const descriptionTruncated = carePlan.description
    ? (carePlan.description.length > 80 ? carePlan.description.slice(0, 80) + '...' : carePlan.description)
    : null;
  const goalsCount = carePlan.goal?.length > 0 ? `${carePlan.goal.length} goals` : null;
  const activitiesCount = carePlan.activity?.length > 0 ? `${carePlan.activity.length} activities` : null;
  const careTeamDisplay = carePlan.careTeam?.[0]?.display || (carePlan.careTeam?.[0] ? 'Care team assigned' : null);

  // Line 2: period · description (truncated)
  const subtitleParts = [periodDisplay, descriptionTruncated].filter(Boolean);

  // Line 3: goals count · activities count · care team
  const tertiaryParts = [goalsCount, activitiesCount, careTeamDisplay].filter(Boolean);

  return (
    <Paper
      elevation={0}
      onClick={onView}
      sx={{
        cursor: onView ? 'pointer' : undefined,
        px: 1,
        py: 1.25,
        border: 'none',
        borderBottom: '1px solid',
        borderColor: 'divider',
        borderRadius: 0,
        backgroundColor: 'background.paper',
        transition: 'background-color 200ms cubic-bezier(0.2, 0.8, 0.2, 1)',
        '&:hover': {
          backgroundColor: (t) => alpha(t.palette.action.hover, 0.06),
        }
      }}
    >
      <Stack direction="row" justifyContent="space-between" alignItems="flex-start">
        <Box flex={1} sx={{ minWidth: 0 }}>
          {/* Title line: care plan title + status chip */}
          <Stack direction="row" alignItems="center" spacing={1}>
            <AssignmentIcon fontSize="small" color="primary" sx={{ flexShrink: 0 }} />
            <Typography
              variant="body1"
              fontWeight={600}
              sx={{
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                flex: 1,
                minWidth: 0,
              }}
            >
              {title}
            </Typography>
            <StatusChip status={status} label={statusLabel} sx={{ flexShrink: 0 }} />
          </Stack>

          {/* Line 2: period · description (truncated) */}
          {subtitleParts.length > 0 && (
            <Typography variant="caption" color="text.secondary" sx={{ mt: 0.5, display: 'block' }}>
              {subtitleParts.join(' \u00B7 ')}
            </Typography>
          )}

          {/* Line 3: goals · activities · care team */}
          {tertiaryParts.length > 0 && (
            <Typography variant="caption" color="text.disabled" sx={{ mt: 0.25, display: 'block' }}>
              {tertiaryParts.join(' \u00B7 ')}
            </Typography>
          )}
        </Box>

        {onEdit && (
          <IconButton size="small" aria-label="Edit" onClick={(e) => { e.stopPropagation(); onEdit(e); }} sx={{ ml: 1, flexShrink: 0 }}>
            <EditIcon fontSize="small" />
          </IconButton>
        )}
      </Stack>
    </Paper>
  );
};

const EnhancedDocumentCard = ({ document, onEdit, onView, isAlternate = false }) => {
  const theme = useTheme();
  const title = document.description || document.type?.text || 
                document.type?.coding?.[0]?.display || 'Clinical Document';
  const status = document.status || 'current';
  const isCurrent = status === 'current';
  
  const getDocumentIcon = () => {
    const mimeType = document.content?.[0]?.attachment?.contentType;
    if (mimeType?.includes('pdf')) return <PictureAsPdfIcon fontSize="small" />;
    if (mimeType?.includes('image')) return <ImageIcon fontSize="small" />;
    return <DescriptionIcon fontSize="small" />;
  };
  
  const statusLabel = status === 'current' ? 'Current' :
                     status === 'superseded' ? 'Superseded' :
                     status === 'entered-in-error' ? 'Error' : status;

  const dateDisplay = formatClinicalDate(document.date, 'withTime', null);
  const authorDisplay = document.author?.[0]?.display || null;
  const attachment = document.content?.[0]?.attachment;
  // The mime type is for the icon, not the reader; a size is worth a word.
  const contentInfo = attachment?.size ? `${Math.round(attachment.size / 1024)} KB` : null;
  const encounterDisplay = document.context?.encounter?.[0]?.display || null;

  // Line 2: date · author · size
  const subtitleParts = [dateDisplay, authorDisplay, contentInfo].filter(Boolean);

  // Line 3: encounter reference
  const tertiaryParts = [encounterDisplay].filter(Boolean);

  return (
    <Paper
      elevation={0}
      onClick={onView}
      sx={{
        cursor: onView ? 'pointer' : undefined,
        px: 1,
        py: 1.25,
        border: 'none',
        borderBottom: '1px solid',
        borderColor: 'divider',
        borderRadius: 0,
        backgroundColor: 'background.paper',
        transition: 'background-color 200ms cubic-bezier(0.2, 0.8, 0.2, 1)',
        '&:hover': {
          backgroundColor: (t) => alpha(t.palette.action.hover, 0.06),
        }
      }}
    >
      <Stack direction="row" justifyContent="space-between" alignItems="flex-start">
        <Box flex={1} sx={{ minWidth: 0 }}>
          {/* Title line: document title + status chip */}
          <Stack direction="row" alignItems="center" spacing={1}>
            {getDocumentIcon()}
            <Typography
              variant="body1"
              fontWeight={600}
              sx={{
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                flex: 1,
                minWidth: 0,
              }}
            >
              {title}
            </Typography>
            <StatusChip status={status} label={statusLabel} sx={{ flexShrink: 0 }} />
          </Stack>

          {/* Line 2: date · author · content type + size */}
          {subtitleParts.length > 0 && (
            <Typography variant="caption" color="text.secondary" sx={{ mt: 0.5, display: 'block' }}>
              {subtitleParts.join(' \u00B7 ')}
            </Typography>
          )}

          {/* Line 3: encounter reference */}
          {tertiaryParts.length > 0 && (
            <Typography variant="caption" color="text.disabled" sx={{ mt: 0.25, display: 'block' }}>
              {tertiaryParts.join(' \u00B7 ')}
            </Typography>
          )}
        </Box>

        {onEdit && (
          <IconButton size="small" aria-label="Edit" onClick={(e) => { e.stopPropagation(); onEdit(e); }} sx={{ ml: 1, flexShrink: 0 }}>
            <EditIcon fontSize="small" />
          </IconButton>
        )}
      </Stack>
    </Paper>
  );
};

// Custom comparison function to prevent unnecessary re-renders
const arePropsEqual = (prevProps, nextProps) => {
  // Only re-render if patient or patientId changes
  const prevPatientId = prevProps.patient?.id || prevProps.patientId;
  const nextPatientId = nextProps.patient?.id || nextProps.patientId;
  
  // Check if patientId has changed
  if (prevPatientId !== nextPatientId) {
    return false; // Props are not equal, re-render needed
  }
  
  // Check if scrollContainerRef has changed (this is important for scroll functionality)
  if (prevProps.scrollContainerRef !== nextProps.scrollContainerRef) {
    return false;
  }
  
  // For all other prop changes, prevent re-render
  return true; // Props are equal, no re-render needed
};

export default React.memo(ChartReviewTabOptimized, arePropsEqual);