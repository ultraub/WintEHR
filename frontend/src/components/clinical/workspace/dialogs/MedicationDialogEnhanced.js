/**
 * Enhanced Medication Dialog Component
 * Modern, aesthetic dialog for managing medications with full FHIR R4 support
 * Features:
 * - Dynamic medication catalog from actual prescriptions
 * - Intelligent drug search with NDC codes
 * - Dosage calculations and frequency suggestions
 * - Drug interaction checking via CDS
 * - Beautiful Material-UI design with smooth animations
 * 
 * @since 2025-01-20
 */

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  TextField,
  Box,
  Typography,
  Alert,
  Stepper,
  Step,
  StepLabel,
  IconButton,
  Chip,
  Stack,
  FormControl,
  FormLabel,
  RadioGroup,
  FormControlLabel,
  Radio,
  Paper,
  Divider,
  List,
  ListItem,
  ListItemIcon,
  ListItemText,
  ListItemSecondaryAction,
  Avatar,
  Tooltip,
  LinearProgress,
  useTheme,
  alpha,
  Autocomplete,
  InputAdornment,
  MenuItem,
  Grid,
  Card,
  CardContent,
  Collapse,
  Fade,
  Zoom,
  Switch,
  FormGroup,
  CircularProgress
} from '@mui/material';
import {
  Close as CloseIcon,
  Save as SaveIcon,
  NavigateBefore as BackIcon,
  NavigateNext as NextIcon,
  Medication as MedicationIcon,
  Search as SearchIcon,
  Warning as WarningIcon,
  CheckCircle as ActiveIcon,
  Cancel as InactiveIcon,
  AccessTime as ClockIcon,
  CalendarToday as DateIcon,
  Notes as NotesIcon,
  LocalPharmacy as PharmacyIcon,
  Science as LabIcon,
  AutoAwesome as SmartIcon,
  HealthAndSafety as SafetyIcon,
  TrendingUp as TrendingIcon,
  Schedule as ScheduleIcon,
  Numbers as DoseIcon,
  Info as InfoIcon,
  Star as StarIcon,
  Refresh as RefillIcon,
  LocalHospital as HospitalIcon,
} from '@mui/icons-material';
import { DatePicker, LocalizationProvider } from '@mui/x-date-pickers';
import { AdapterDateFns } from '@mui/x-date-pickers/AdapterDateFnsV3';
import { format, parseISO, addDays, differenceInDays } from 'date-fns';
import { motion, AnimatePresence } from 'framer-motion';

// Services
import cdsClinicalDataService from '../../../../services/cdsClinicalDataService';
import { fhirClient } from '../../../../core/fhir/services/fhirClient';
import { useFHIRResource } from '../../../../contexts/FHIRResourceContext';
import { useCDS, CDS_HOOK_TYPES } from '../../../../contexts/CDSHooksContext';
import { useClinicalWorkflow } from '../../../../contexts/ClinicalWorkflowContext';
import { useAuth } from '../../../../contexts/AuthContext';
import { useOrderSelectHook } from '../../../../hooks/cds/useCDSHooks';
import CDSCard from '../../cds/CDSCard';
import { CLINICAL_EVENTS } from '../../../../constants/clinicalEvents';
import { useDialogSave, useDialogValidation, VALIDATION_RULES } from './utils/dialogHelpers';
import { extractBundleResources } from '../../../../core/fhir/utils/bundleUtils';

// Helper functions
const getMedicationName = (medication) => {
  // FHIR R4 MedicationRequest uses medicationCodeableConcept
  return medication?.medicationCodeableConcept?.text || 
         medication?.medicationCodeableConcept?.coding?.[0]?.display || 
         medication?.code?.coding?.[0]?.display || 
         medication?.code?.text || 
         'Unknown Medication';
};

const getMedicationDosageDisplay = (dosage) => {
  if (!dosage) return '';
  const parts = [];
  if (dosage.text) return dosage.text;
  if (dosage.doseAndRate?.[0]?.doseQuantity) {
    parts.push(`${dosage.doseAndRate[0].doseQuantity.value} ${dosage.doseAndRate[0].doseQuantity.unit}`);
  }
  if (dosage.timing?.repeat?.frequency && dosage.timing?.repeat?.period) {
    parts.push(`${dosage.timing.repeat.frequency} times per ${dosage.timing.repeat.period} ${dosage.timing.repeat.periodUnit}`);
  }
  return parts.join(', ');
};

const searchMedicationsCatalog = async (query) => {
  try {
    const catalog = await cdsClinicalDataService.getDynamicMedicationCatalog();
    const searchTerm = query.toLowerCase();
    return catalog.filter(item => 
      item.display?.toLowerCase().includes(searchTerm) ||
      item.code?.toLowerCase().includes(searchTerm)
    );
  } catch (error) {
    // Error searching medications
    return [];
  }
};

const checkAllergyInteractions = async (medication, patientAllergies) => {
  // Check if the medication conflicts with patient allergies
  const conflicts = [];
  
  if (!medication || !patientAllergies || patientAllergies.length === 0) {
    return conflicts;
  }
  
  const medName = medication.toLowerCase();
  
  for (const allergy of patientAllergies) {
    const allergenName = (allergy.code?.text || allergy.code?.coding?.[0]?.display || '').toLowerCase();
    const allergenCode = allergy.code?.coding?.[0]?.code || '';
    
    // Check for direct match or drug class match
    if (allergenName && (medName.includes(allergenName) || allergenName.includes(medName))) {
      conflicts.push({
        allergen: allergy.code?.text || allergy.code?.coding?.[0]?.display,
        severity: allergy.criticality || 'unable-to-assess',
        reaction: allergy.reaction?.[0]?.manifestation?.[0]?.text || 'Unknown reaction',
        medication: medication
      });
    }
    
    // Check for known drug class allergies
    const drugClassAllergies = {
      'penicillin': ['amoxicillin', 'ampicillin', 'penicillin'],
      'sulfa': ['sulfamethoxazole', 'sulfadiazine', 'sulfasalazine'],
      'nsaid': ['ibuprofen', 'naproxen', 'aspirin', 'diclofenac'],
      'opioid': ['morphine', 'codeine', 'oxycodone', 'hydrocodone']
    };
    
    for (const [allergyClass, drugs] of Object.entries(drugClassAllergies)) {
      if (allergenName.includes(allergyClass)) {
        for (const drug of drugs) {
          if (medName.includes(drug)) {
            conflicts.push({
              allergen: allergy.code?.text || allergy.code?.coding?.[0]?.display,
              severity: allergy.criticality || 'unable-to-assess',
              reaction: allergy.reaction?.[0]?.manifestation?.[0]?.text || 'Unknown reaction',
              medication: medication,
              note: `Patient allergic to ${allergyClass} class`
            });
            break;
          }
        }
      }
    }
  }
  
  return conflicts;
};

const checkDrugInteractions = async (medications) => {
  // Basic drug interaction checking implementation
  // In production, this would call an external drug interaction API
  const interactions = [];
  
  if (!medications || medications.length < 2) {
    return interactions;
  }
  
  // Define known interaction pairs (simplified for demonstration)
  const knownInteractions = [
    { drugs: ['warfarin', 'aspirin'], severity: 'major', description: 'Increased bleeding risk' },
    { drugs: ['metformin', 'contrast'], severity: 'major', description: 'Risk of lactic acidosis' },
    { drugs: ['lisinopril', 'potassium'], severity: 'moderate', description: 'Risk of hyperkalemia' },
    { drugs: ['simvastatin', 'amiodarone'], severity: 'major', description: 'Increased risk of myopathy' },
    { drugs: ['ssri', 'nsaid'], severity: 'moderate', description: 'Increased bleeding risk' },
    { drugs: ['digoxin', 'furosemide'], severity: 'moderate', description: 'Risk of digoxin toxicity' }
  ];
  
  // Check each medication pair
  for (let i = 0; i < medications.length - 1; i++) {
    for (let j = i + 1; j < medications.length; j++) {
      const med1 = medications[i].toLowerCase();
      const med2 = medications[j].toLowerCase();
      
      // Check against known interactions
      for (const interaction of knownInteractions) {
        const drug1Lower = interaction.drugs[0].toLowerCase();
        const drug2Lower = interaction.drugs[1].toLowerCase();
        
        if ((med1.includes(drug1Lower) && med2.includes(drug2Lower)) ||
            (med1.includes(drug2Lower) && med2.includes(drug1Lower))) {
          interactions.push({
            medications: [medications[i], medications[j]],
            severity: interaction.severity,
            description: interaction.description,
            id: `${i}-${j}`
          });
        }
      }
    }
  }
  
  return interactions;
};

// Constants
const STEPS = ['Search Medication', 'Dosage & Instructions', 'Review & Prescribe'];

const STATUS_OPTIONS = [
  { value: 'active', label: 'Active', icon: <ActiveIcon />, color: 'success' },
  { value: 'on-hold', label: 'On Hold', icon: <ClockIcon />, color: 'warning' },
  { value: 'cancelled', label: 'Cancelled', icon: <InactiveIcon />, color: 'error' },
  { value: 'completed', label: 'Completed', icon: <ActiveIcon />, color: 'info' },
  { value: 'entered-in-error', label: 'Entered in Error', icon: <InactiveIcon />, color: 'error' },
  { value: 'stopped', label: 'Stopped', icon: <InactiveIcon />, color: 'default' }
];

const INTENT_OPTIONS = [
  { value: 'proposal', label: 'Proposal', description: 'Suggestion for consideration' },
  { value: 'plan', label: 'Plan', description: 'Intention to ensure happens' },
  { value: 'order', label: 'Order', description: 'Request for action', default: true },
  { value: 'instance-order', label: 'Instance Order', description: 'Request for single administration' }
];

const PRIORITY_OPTIONS = [
  { value: 'routine', label: 'Routine', color: 'default', default: true },
  { value: 'urgent', label: 'Urgent', color: 'warning' },
  { value: 'asap', label: 'ASAP', color: 'error' },
  { value: 'stat', label: 'STAT', color: 'error' }
];

const COMMON_FREQUENCIES = [
  { value: 'QD', label: 'Once daily', code: '229797004' },
  { value: 'BID', label: 'Twice daily', code: '229798009' },
  { value: 'TID', label: 'Three times daily', code: '229799001' },
  { value: 'QID', label: 'Four times daily', code: '307469008' },
  { value: 'Q4H', label: 'Every 4 hours', code: '225756002' },
  { value: 'Q6H', label: 'Every 6 hours', code: '307468000' },
  { value: 'Q8H', label: 'Every 8 hours', code: '307470009' },
  { value: 'Q12H', label: 'Every 12 hours', code: '307468000' },
  { value: 'PRN', label: 'As needed', code: '225791005' },
  { value: 'QHS', label: 'At bedtime', code: '307469008' },
  { value: 'AC', label: 'Before meals', code: '307465005' },
  { value: 'PC', label: 'After meals', code: '307466006' }
];

const ROUTE_OPTIONS = [
  { value: 'PO', label: 'Oral', code: '26643006' },
  { value: 'IV', label: 'Intravenous', code: '47625008' },
  { value: 'IM', label: 'Intramuscular', code: '78421000' },
  { value: 'SC', label: 'Subcutaneous', code: '34206005' },
  { value: 'TOP', label: 'Topical', code: '6064005' },
  { value: 'INH', label: 'Inhalation', code: '18679011000001101' },
  { value: 'PR', label: 'Rectal', code: '37161004' },
  { value: 'SL', label: 'Sublingual', code: '37839007' }
];

// Custom hook for medication search
const useMedicationSearch = (searchTerm) => {
  const [loading, setLoading] = useState(false);
  const [options, setOptions] = useState([]);
  const [cache] = useState(new Map());

  const searchMedications = useCallback(async (term) => {
    // Check cache first
    const cacheKey = term || '__all__';
    if (cache.has(cacheKey)) {
      setOptions(cache.get(cacheKey));
      return;
    }

    setLoading(true);
    try {
      // If no term or very short, load all/popular medications
      const searchTerm = (!term || term.length < 2) ? null : term;
      const results = await cdsClinicalDataService.getDynamicMedicationCatalog(searchTerm, 20);
      const formattedResults = results.map(med => ({
        ...med,
        code: med.rxnorm_code || med.id,
        display: med.generic_name || med.brand_name || med.display || 'Unknown medication',
        label: med.generic_name || med.brand_name || med.display || 'Unknown medication',
        subLabel: `RxNorm: ${med.rxnorm_code || med.id} • ${med.usage_count ? `Used ${med.usage_count} times` : 'New'} ${med.strength ? `• ${med.strength}` : ''}`
      }));
      
      cache.set(cacheKey, formattedResults);
      setOptions(formattedResults);
    } catch (error) {
      // Error searching medications
      setOptions([]);
    } finally {
      setLoading(false);
    }
  }, [cache]);

  useEffect(() => {
    // Load immediately if empty or after debounce for search
    if (!searchTerm) {
      searchMedications(searchTerm);
    } else {
      const timer = setTimeout(() => {
        searchMedications(searchTerm);
      }, 300);
      return () => clearTimeout(timer);
    }
  }, [searchTerm, searchMedications]);

  return { loading, options };
};

import { mergeEdit } from '../../../../utils/fhirEditMerge';

const MedicationDialogEnhanced = ({
  open,
  onClose,
  medication = null,
  onSave,
  onSaved, // Support both prop names for compatibility
  patientId,
  encounterId = null,
  mode = 'prescribe' // 'prescribe', 'edit', 'refill'
}) => {
  const theme = useTheme();
  const { user } = useAuth();
  const { currentPatient } = useFHIRResource();
  const { fireHook, getCards } = useCDS();
  // Pull medication-prescribe cards directly from the unified CDS store.
  // fireHook() doesn't return its result (it has internal dedup that
  // early-returns), so callers must read via getCards() after the fire.
  // Both methods share state with patient-view / order-select / etc., so
  // alerts produced here are visible to the global header badge too.
  const cdsAlerts = getCards(CDS_HOOK_TYPES.MEDICATION_PRESCRIBE);
  const { publish } = useClinicalWorkflow();
  
  // State
  const [activeStep, setActiveStep] = useState(0);
  const [patientAllergies, setPatientAllergies] = useState([]);
  const [loading, setLoading] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedMedication, setSelectedMedication] = useState(null);
  const [showAdvancedOptions, setShowAdvancedOptions] = useState(false);

  // CDS Hooks 2.0 order-select integration
  // ---------------------------------------
  // Fire order-select on the catalog-pick moment: whenever
  // selectedMedication changes to a non-null value with a code. The
  // useOrderSelectHook internally JSON-keys on the resource shape, so
  // this won't refire on parent re-renders or duplicate-pick. Coexists
  // with the existing medication-prescribe firing in handleNext —
  // both hooks are spec-allowed during medication composition.
  const orderSelectDraft = useMemo(() => {
    if (!selectedMedication?.code) return [];
    return [{
      resourceType: 'MedicationRequest',
      status: 'draft',
      intent: 'order',
      medicationCodeableConcept: {
        coding: [{
          system: 'http://www.nlm.nih.gov/research/umls/rxnorm',
          code: selectedMedication.code,
          display: selectedMedication.display || selectedMedication.label,
        }],
        text: selectedMedication.display || selectedMedication.label,
      },
      subject: { reference: `Patient/${patientId}` },
    }];
  }, [selectedMedication, patientId]);

  // useOrderSelectHook returns its own useCDSHooks instance — these
  // cards stay LOCAL to this dialog rather than landing in the shared
  // CDSHooksContext store. Coexists with cdsAlerts above (which comes
  // from the shared store via getCards() and is populated by the
  // fireHook('medication-prescribe', …) call in handleNext below).
  const { cards: orderSelectCards = [] } = useOrderSelectHook(
    patientId,
    user?.id || user?.username,
    orderSelectDraft,
    encounterId
  ) || {};
  
  // Use consistent dialog helpers
  const saveHandler = onSave || onSaved; // Support both prop names
  const { saving: isSaving, error: saveError, handleSave: performSave } = useDialogSave(saveHandler, null); // Don't auto-close, we'll handle it
  
  // Form data
  //
  // status defaults to 'draft' so newly composed orders land in an
  // unsigned state. The signing dialog (PR #85) flips draft → active on
  // explicit Sign; backend consumers (pharmacy_router.dispense_medication)
  // refuse to act on draft. PR #117's order-select draft (line 386 above)
  // is independent and already uses 'draft'.
  const [formData, setFormData] = useState({
    medicationCode: '',
    medicationDisplay: '',
    status: 'draft',
    intent: 'order',
    priority: 'routine',
    dosageQuantity: '',
    dosageUnit: 'mg',
    frequency: 'BID',
    route: 'PO',
    duration: '30',
    durationUnit: 'days',
    numberOfRepeatsAllowed: '0',
    quantityDispense: '',
    quantityUnit: 'tablets',
    daysSupply: '30',
    instructions: '',
    additionalInstructions: '',
    prn: false,
    prnReason: '',
    substitutionAllowed: true,
    substitutionReason: '',
    note: ''
  });
  
  const [errors, setErrors] = useState({});
  const [searchOptions, setSearchOptions] = useState([]);
  const [searchLoading, setSearchLoading] = useState(false);

  // Search for medications when search term changes
  useEffect(() => {
    const searchMedications = async () => {
      if (!searchTerm || searchTerm.length < 2) {
        setSearchOptions([]);
        return;
      }
      
      setSearchLoading(true);
      try {
        const results = await cdsClinicalDataService.getDynamicMedicationCatalog(searchTerm, 10);
        const formatted = results.map(med => ({
          id: med.id,
          code: med.rxnorm_code || med.id,
          display: med.generic_name || med.brand_name || med.display,
          label: `${med.generic_name || med.brand_name || med.display} ${med.strength || ''}`.trim(),
          system: med.rxnorm_code ? 'http://www.nlm.nih.gov/research/umls/rxnorm' : undefined,
          strength: med.strength,
          dosage_form: med.dosage_form,
          route: med.route,
          frequency: med.usage_count || 0,
          category: med.drug_class || 'General'
        }));
        setSearchOptions(formatted);
      } catch (error) {
        // Error searching medications
        setSearchOptions([]);
      } finally {
        setSearchLoading(false);
      }
    };

    const timeoutId = setTimeout(searchMedications, 300);
    return () => clearTimeout(timeoutId);
  }, [searchTerm]);

  // Get trending medications
  const [trendingMedications, setTrendingMedications] = useState([]);
  
  useEffect(() => {
    // Fetch trending medications on dialog open
    const fetchTrending = async () => {
      try {
        const results = await cdsClinicalDataService.getDynamicMedicationCatalog(null, 5);
        const formatted = results.map(med => ({
          code: med.rxnorm_code || med.id,
          display: med.generic_name || med.brand_name || med.display,
          frequency: med.usage_count || 0,
          common_strength: med.strength || '',
          category: med.drug_class || 'General'
        }));
        setTrendingMedications(formatted);
      } catch (error) {
        console.error('Error fetching trending medications:', error);
        // Use fallback data
        setTrendingMedications([
          { 
            code: '313782', 
            display: 'Lisinopril 10 MG Oral Tablet', 
            frequency: 156,
            common_strength: '10mg',
            category: 'Hypertension'
          },
          { 
            code: '860975', 
            display: 'Metformin hydrochloride 500 MG Oral Tablet', 
            frequency: 142,
            common_strength: '500mg',
            category: 'Diabetes'
          }
        ]);
      }
    };
    
    if (open && !medication) { // Only fetch for new prescriptions
      fetchTrending();
    }
  }, [open, medication]);

  // Fetch patient allergies when dialog opens
  useEffect(() => {
    const fetchAllergies = async () => {
      if (patientId && open) {
        try {
          const response = await fhirClient.search('AllergyIntolerance', {
            patient: `Patient/${patientId}`,
            _count: 100
          });
          const allergies = extractBundleResources(response);
          setPatientAllergies(allergies);
        } catch (error) {
          // Failed to fetch patient allergies
          setPatientAllergies([]);
        }
      }
    };
    
    fetchAllergies();
  }, [patientId, open]);

  // Initialize form for edit/refill mode
  useEffect(() => {
    if (medication && open) {
      const dosageInstruction = medication.dosageInstruction?.[0] || {};
      const timing = dosageInstruction.timing?.code?.coding?.[0]?.code || 'BID';
      const route = dosageInstruction.route?.coding?.[0]?.code || 'PO';
      const quantity = dosageInstruction.doseAndRate?.[0]?.doseQuantity;
      
      setFormData({
        medicationCode: medication.medicationCodeableConcept?.coding?.[0]?.code || '',
        medicationDisplay: getMedicationName(medication),
        status: medication.status || 'active',
        intent: medication.intent || 'order',
        priority: medication.priority || 'routine',
        dosageQuantity: quantity?.value?.toString() || '',
        dosageUnit: quantity?.unit || 'mg',
        frequency: timing,
        route: route,
        duration: medication.dispenseRequest?.expectedSupplyDuration?.value?.toString() || '30',
        durationUnit: medication.dispenseRequest?.expectedSupplyDuration?.unit || 'days',
        numberOfRepeatsAllowed: medication.dispenseRequest?.numberOfRepeatsAllowed?.toString() || '0',
        quantityDispense: medication.dispenseRequest?.quantity?.value?.toString() || '',
        quantityUnit: medication.dispenseRequest?.quantity?.unit || 'tablets',
        daysSupply: medication.dispenseRequest?.expectedSupplyDuration?.value?.toString() || '30',
        instructions: dosageInstruction.text || '',
        additionalInstructions: dosageInstruction.additionalInstruction?.[0]?.text || '',
        prn: dosageInstruction.asNeededBoolean || false,
        prnReason: dosageInstruction.asNeededCodeableConcept?.text || '',
        substitutionAllowed: medication.substitution?.allowedBoolean !== false,
        substitutionReason: medication.substitution?.reason?.text || '',
        note: medication.note?.[0]?.text || ''
      });
      
      setSelectedMedication({
        code: medication.medicationCodeableConcept?.coding?.[0]?.code,
        display: getMedicationName(medication)
      });
      
      setActiveStep(mode === 'refill' ? 2 : 1); // Skip search for edit/refill
    }
  }, [medication, open, mode]);

  // Calculate dispense quantity based on dosage and duration
  useEffect(() => {
    if (formData.dosageQuantity && formData.frequency && formData.duration) {
      const dailyDoses = {
        'QD': 1, 'BID': 2, 'TID': 3, 'QID': 4,
        'Q4H': 6, 'Q6H': 4, 'Q8H': 3, 'Q12H': 2
      };
      
      const dosesPerDay = dailyDoses[formData.frequency] || 1;
      const totalDoses = dosesPerDay * parseInt(formData.duration);
      
      setFormData(prev => ({
        ...prev,
        quantityDispense: totalDoses.toString(),
        daysSupply: formData.duration
      }));
    }
  }, [formData.dosageQuantity, formData.frequency, formData.duration]);

  // Validate current step
  const validateStep = useCallback(() => {
    const newErrors = {};
    
    switch (activeStep) {
      case 0: // Search & Select
        if (!selectedMedication) {
          newErrors.medication = 'Please select a medication';
        }
        break;
        
      case 1: // Dosage & Instructions
        if (!formData.dosageQuantity) {
          newErrors.dosageQuantity = 'Dosage is required';
        }
        if (!formData.frequency) {
          newErrors.frequency = 'Frequency is required';
        }
        if (!formData.route) {
          newErrors.route = 'Route is required';
        }
        if (!formData.duration) {
          newErrors.duration = 'Duration is required';
        }
        if (formData.prn && !formData.prnReason) {
          newErrors.prnReason = 'PRN reason is required when as-needed is selected';
        }
        break;
        
      case 2: // Review
        // Final validation
        break;
    }
    
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  }, [activeStep, selectedMedication, formData]);

  // Handle navigation
  const handleNext = async () => {
    if (!validateStep()) return;
    
    if (activeStep === 0 && selectedMedication) {
      // Update form data with selected medication
      setFormData(prev => ({
        ...prev,
        medicationCode: selectedMedication.code,
        medicationDisplay: selectedMedication.display || selectedMedication.label || 'Unknown Medication'
      }));
      
      // Evaluate CDS for drug interactions. Use the CDS Hooks 2.0
      // medication-prescribe context shape: `patientId` + `userId` +
      // `medications` (array). The previous shape (`patient` /
      // `medication` / `context: 'prescribe'`) was non-spec — built-in
      // services tolerated it, but visual-builder services that
      // reference patient.age etc. couldn't read patientId from it
      // and returned empty cards.
      //
      // Result lives in the unified CDS store; we read it via
      // getCards(MEDICATION_PRESCRIBE) above, no local state needed.
      try {
        await fireHook(CDS_HOOK_TYPES.MEDICATION_PRESCRIBE, {
          patientId,
          userId: user?.id || user?.username || 'unknown',
          medications: [selectedMedication]
        });
      } catch (error) {
        console.error('CDS evaluation error:', error);
      }
    }
    
    setActiveStep(prev => prev + 1);
  };

  const handleBack = () => {
    setActiveStep(prev => prev - 1);
  };

  // Handle save
  const handleSave = async () => {
    if (!validateStep()) return;
    
    // Check for allergy conflicts before prescribing
    const allergyConflicts = await checkAllergyInteractions(formData.medicationDisplay, patientAllergies);
    if (allergyConflicts.length > 0) {
      const conflict = allergyConflicts[0];
      const confirmPrescribe = window.confirm(
        `WARNING: Patient is allergic to ${conflict.allergen}.\n` +
        `Reaction: ${conflict.reaction}\n` +
        `Severity: ${conflict.severity}\n\n` +
        `Are you sure you want to prescribe ${formData.medicationDisplay}?`
      );
      
      if (!confirmPrescribe) {
        return;
      }
    }
    
    try {
      const fhirMedication = {
        resourceType: 'MedicationRequest',
        ...(medication?.id && { id: medication.id }),
        status: formData.status,
        intent: formData.intent,
        priority: formData.priority,
        medicationCodeableConcept: {
          coding: [{
            system: 'http://www.nlm.nih.gov/research/umls/rxnorm',
            code: formData.medicationCode,
            display: formData.medicationDisplay
          }],
          text: formData.medicationDisplay
        },
        subject: {
          reference: `Patient/${patientId}`,
          display: currentPatient?.name?.[0]?.text
        },
        ...(encounterId && {
          encounter: {
            reference: `Encounter/${encounterId}`
          }
        }),
        // An edit keeps the original prescriber and date.
        authoredOn: (mode === 'edit' && medication?.authoredOn) || new Date().toISOString(),
        requester: (mode === 'edit' && medication?.requester) || {
          reference: `Practitioner/${user?.id || 'unknown'}`,
          display: user?.name || 'Unknown Practitioner'
        },
        dosageInstruction: [{
          sequence: 1,
          text: formData.instructions || generateInstructionText(),
          ...(formData.additionalInstructions && {
            additionalInstruction: [{
              text: formData.additionalInstructions
            }]
          }),
          timing: {
            code: {
              coding: [{
                system: 'http://terminology.hl7.org/CodeSystem/v3-GTSAbbreviation',
                code: formData.frequency,
                display: COMMON_FREQUENCIES.find(f => f.value === formData.frequency)?.label
              }]
            }
          },
          ...(formData.prn && (formData.prnReason
            ? { asNeededCodeableConcept: { text: formData.prnReason } }
            : { asNeededBoolean: true }
          )),
          route: {
            coding: [{
              system: 'http://snomed.info/sct',
              code: ROUTE_OPTIONS.find(r => r.value === formData.route)?.code,
              display: ROUTE_OPTIONS.find(r => r.value === formData.route)?.label
            }]
          },
          doseAndRate: [{
            type: {
              coding: [{
                system: 'http://terminology.hl7.org/CodeSystem/dose-rate-type',
                code: 'ordered',
                display: 'Ordered'
              }]
            },
            doseQuantity: {
              value: parseFloat(formData.dosageQuantity),
              unit: formData.dosageUnit,
              system: 'http://unitsofmeasure.org',
              code: formData.dosageUnit
            }
          }]
        }],
        dispenseRequest: {
          ...(formData.numberOfRepeatsAllowed && {
            numberOfRepeatsAllowed: parseInt(formData.numberOfRepeatsAllowed)
          }),
          quantity: {
            value: parseFloat(formData.quantityDispense),
            unit: formData.quantityUnit,
            system: 'http://unitsofmeasure.org',
            code: formData.quantityUnit
          },
          expectedSupplyDuration: {
            value: parseInt(formData.daysSupply),
            unit: 'days',
            system: 'http://unitsofmeasure.org',
            code: 'd'
          }
        },
        substitution: {
          allowedBoolean: formData.substitutionAllowed,
          ...(formData.substitutionReason && {
            reason: {
              text: formData.substitutionReason
            }
          })
        },
        ...(formData.note && {
          note: [{
            text: formData.note,
            time: new Date().toISOString()
          }]
        })
      };

      // Use the consistent save handler
      const savedMedication = await performSave(mode === 'edit' ? mergeEdit(medication, fhirMedication, ['note']) : fhirMedication, `Medication ${mode === 'edit' ? 'updated' : 'prescribed'} successfully`);
      
      if (savedMedication) {
        // Publish event with the saved resource that has the ID
        const eventType = mode === 'edit' ? CLINICAL_EVENTS.MEDICATION_UPDATED : CLINICAL_EVENTS.MEDICATION_PRESCRIBED;
        publish(eventType, {
          patientId,
          medicationRequestId: savedMedication.id,
          medication: savedMedication
        });
        
        // Close dialog on success
        handleClose();
      }
    } catch (error) {
      console.error('Error preparing medication data:', error);
      // The performSave function handles its own error display
    }
  };

  const generateInstructionText = () => {
    const frequency = COMMON_FREQUENCIES.find(f => f.value === formData.frequency)?.label;
    const route = ROUTE_OPTIONS.find(r => r.value === formData.route)?.label;
    let text = `Take ${formData.dosageQuantity} ${formData.dosageUnit} ${route} ${frequency}`;
    
    if (formData.prn) {
      text += ` as needed`;
      if (formData.prnReason) {
        text += ` for ${formData.prnReason}`;
      }
    }
    
    text += ` for ${formData.duration} ${formData.durationUnit}`;
    
    return text;
  };

  const handleClose = () => {
    setActiveStep(0);
    setSearchTerm('');
    setSelectedMedication(null);
    setFormData({
      medicationCode: '',
      medicationDisplay: '',
      status: 'active',
      intent: 'order',
      priority: 'routine',
      dosageQuantity: '',
      dosageUnit: 'mg',
      frequency: 'BID',
      route: 'PO',
      duration: '30',
      durationUnit: 'days',
      numberOfRepeatsAllowed: '0',
      quantityDispense: '',
      quantityUnit: 'tablets',
      daysSupply: '30',
      instructions: '',
      additionalInstructions: '',
      prn: false,
      prnReason: '',
      substitutionAllowed: true,
      substitutionReason: '',
      note: ''
    });
    setErrors({});
    // cdsAlerts is derived from CDSHooksContext via getCards(); no local state to clear.
    setShowAdvancedOptions(false);
    onClose();
  };

  // Render step content
  const renderStepContent = () => {
    switch (activeStep) {
      case 0:
        return (
          <Fade in timeout={300}>
            <Box>
              {/* Search Input */}
              <Box sx={{ mb: 3 }}>
                <Autocomplete
                  freeSolo
                  options={searchOptions}
                  loading={searchLoading}
                  value={selectedMedication}
                  onChange={(event, newValue) => {
                    setSelectedMedication(newValue);
                    setErrors(prev => ({ ...prev, medication: null }));
                  }}
                  inputValue={searchTerm}
                  onInputChange={(event, newInputValue) => {
                    setSearchTerm(newInputValue);
                  }}
                  getOptionLabel={(option) => option.label || option.display || ''}
                  renderInput={(params) => (
                    <TextField
                      {...params}
                      label="Search Medications"
                      placeholder="Type medication name or NDC code..."
                      error={!!errors.medication}
                      helperText={errors.medication}
                      InputProps={{
                        ...params.InputProps,
                        startAdornment: <SearchIcon sx={{ mr: 1, color: 'text.secondary' }} />,
                      }}
                    />
                  )}
                  renderOption={(props, option) => (
                    <ListItem {...props}>
                      <ListItemIcon>
                        <Avatar sx={{ bgcolor: theme.palette.primary.light, width: 36, height: 36 }}>
                          <MedicationIcon fontSize="small" />
                        </Avatar>
                      </ListItemIcon>
                      <ListItemText
                        primary={option.display}
                        secondary={option.subLabel}
                      />
                      {option.frequency && (
                        <Chip
                          size="small"
                          label={`${option.frequency} Rx`}
                          color="primary"
                          variant="outlined"
                        />
                      )}
                    </ListItem>
                  )}
                  sx={{
                    '& .MuiOutlinedInput-root': {
                      '&.Mui-focused': {
                        '& .MuiOutlinedInput-notchedOutline': {
                          borderColor: theme.palette.primary.main,
                          borderWidth: 2,
                        },
                      },
                    },
                  }}
                />
              </Box>

              {/* Trending Medications */}
              {!searchTerm && (
                <motion.div
                  initial={{ opacity: 0, y: 20 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.3 }}
                >
                  <Paper elevation={0} sx={{ p: 2, bgcolor: alpha(theme.palette.primary.main, 0.05) }}>
                    <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 2 }}>
                      <TrendingIcon color="primary" />
                      <Typography variant="subtitle2" color="primary">
                        Frequently Prescribed Medications
                      </Typography>
                    </Stack>
                    
                    <Grid container spacing={1}>
                      {trendingMedications.map((med) => (
                        <Grid item xs={12} sm={6} key={med.code}>
                          <Card
                            elevation={0}
                            sx={{
                              cursor: 'pointer',
                              bgcolor: 'background.paper',
                              border: `1px solid ${theme.palette.divider}`,
                              transition: 'all 0.2s',
                              '&:hover': {
                                borderColor: theme.palette.primary.main,
                                boxShadow: theme.shadows[2],
                              },
                            }}
                            onClick={() => {
                              setSelectedMedication(med);
                              setSearchTerm(med.display);
                            }}
                          >
                            <CardContent sx={{ p: 2, '&:last-child': { pb: 2 } }}>
                              <Stack spacing={0.5}>
                                <Typography variant="body2" fontWeight="medium">
                                  {med.display}
                                </Typography>
                                <Stack direction="row" alignItems="center" spacing={1}>
                                  <Chip
                                    size="small"
                                    label={med.category}
                                    color="default"
                                    variant="outlined"
                                  />
                                  <Typography variant="caption" color="text.secondary">
                                    {med.frequency} prescriptions
                                  </Typography>
                                </Stack>
                              </Stack>
                            </CardContent>
                          </Card>
                        </Grid>
                      ))}
                    </Grid>
                  </Paper>
                </motion.div>
              )}

              {/* Selected Medication Preview */}
              {selectedMedication && (
                <motion.div
                  initial={{ opacity: 0, scale: 0.95 }}
                  animate={{ opacity: 1, scale: 1 }}
                  transition={{ duration: 0.2 }}
                >
                  <Paper
                    elevation={2}
                    sx={{
                      mt: 3,
                      p: 2,
                      bgcolor: alpha(theme.palette.success.main, 0.05),
                      border: `2px solid ${theme.palette.success.main}`,
                    }}
                  >
                    <Stack direction="row" alignItems="center" spacing={2}>
                      <Avatar sx={{ bgcolor: theme.palette.success.main }}>
                        <ActiveIcon />
                      </Avatar>
                      <Box flex={1}>
                        <Typography variant="subtitle1" fontWeight="medium">
                          {selectedMedication.display}
                        </Typography>
                        <Stack direction="row" spacing={2}>
                          <Typography variant="caption" color="text.secondary">
                            NDC: {selectedMedication.code}
                          </Typography>
                          {selectedMedication.common_strength && (
                            <Typography variant="caption" color="text.secondary">
                              Common strength: {selectedMedication.common_strength}
                            </Typography>
                          )}
                        </Stack>
                      </Box>
                    </Stack>
                  </Paper>
                </motion.div>
              )}
            </Box>
          </Fade>
        );

      case 1:
        return (
          <Fade in timeout={300}>
            <Box>
              {/* CDS Alerts — render as full CDSCards so suggestions
                  surface their action buttons and Accept executes the
                  proposed FHIR resource on the patient. Cards come from
                  the medication-prescribe firing in handleNext above
                  (`fireHook('medication-prescribe', …)`); each one
                  already has uuid + serviceId attached by
                  CDSHooksContext. patientId/userId are forwarded so the
                  feedback POST carries enough context for the runtime
                  executor (cds_hooks_router::_execute_accepted_suggestion_actions). */}
              {cdsAlerts && cdsAlerts.length > 0 && (
                <Box sx={{ mb: 3 }}>
                  <Stack spacing={1}>
                    {cdsAlerts.map((card) => (
                      <CDSCard
                        key={card.uuid}
                        card={card}
                        serviceId={card.serviceId}
                        hookInstance={card.hookInstance}
                        patientId={patientId}
                        userId={user?.id || user?.username}
                        compact={true}
                        onAcceptSuggestion={() => {}}
                        onDismiss={() => {}}
                      />
                    ))}
                  </Stack>
                </Box>
              )}

              {/* CDS Hooks 2.0 order-select cards. Fired by
                  useOrderSelectHook on selectedMedication change.
                  Coexists with medication-prescribe alerts above —
                  both hooks fire on med composition per spec. */}
              {orderSelectCards && orderSelectCards.length > 0 && (
                <Box sx={{ mb: 3 }}>
                  <Stack spacing={1}>
                    {orderSelectCards.map((card) => (
                      <CDSCard
                        key={card.uuid}
                        card={card}
                        serviceId={card.serviceId}
                        hookInstance={card.hookInstance}
                        patientId={patientId}
                        userId={user?.id || user?.username}
                        compact={true}
                        onAcceptSuggestion={() => {}}
                        onDismiss={() => {}}
                      />
                    ))}
                  </Stack>
                </Box>
              )}

              <Stack spacing={3}>
                {/* Dosage Information */}
                <Paper elevation={0} sx={{ p: 2, bgcolor: alpha(theme.palette.info.main, 0.05) }}>
                  <Typography variant="subtitle2" gutterBottom color="primary">
                    Dosage Information
                  </Typography>
                  
                  <Grid container spacing={2}>
                    <Grid item xs={12} sm={6}>
                      <TextField
                        fullWidth
                        label="Dose Quantity"
                        value={formData.dosageQuantity}
                        onChange={(e) => setFormData({ ...formData, dosageQuantity: e.target.value })}
                        error={!!errors.dosageQuantity}
                        helperText={errors.dosageQuantity}
                        InputProps={{
                          startAdornment: <DoseIcon sx={{ mr: 1, color: 'text.secondary' }} />,
                          endAdornment: (
                            <InputAdornment position="end">
                              <TextField
                                select
                                value={formData.dosageUnit}
                                onChange={(e) => setFormData({ ...formData, dosageUnit: e.target.value })}
                                variant="standard"
                                sx={{ width: 80 }}
                              >
                                <MenuItem value="mg">mg</MenuItem>
                                <MenuItem value="g">g</MenuItem>
                                <MenuItem value="mcg">mcg</MenuItem>
                                <MenuItem value="mL">mL</MenuItem>
                                <MenuItem value="units">units</MenuItem>
                              </TextField>
                            </InputAdornment>
                          ),
                        }}
                      />
                    </Grid>
                    
                    <Grid item xs={12} sm={6}>
                      <TextField
                        fullWidth
                        select
                        label="Frequency"
                        value={formData.frequency}
                        onChange={(e) => setFormData({ ...formData, frequency: e.target.value })}
                        error={!!errors.frequency}
                        helperText={errors.frequency}
                        InputProps={{
                          startAdornment: <ScheduleIcon sx={{ mr: 1, color: 'text.secondary' }} />,
                        }}
                      >
                        {COMMON_FREQUENCIES.map((freq) => (
                          <MenuItem key={freq.value} value={freq.value}>
                            {freq.label}
                          </MenuItem>
                        ))}
                      </TextField>
                    </Grid>
                    
                    <Grid item xs={12} sm={6}>
                      <TextField
                        fullWidth
                        select
                        label="Route"
                        value={formData.route}
                        onChange={(e) => setFormData({ ...formData, route: e.target.value })}
                        error={!!errors.route}
                        helperText={errors.route}
                      >
                        {ROUTE_OPTIONS.map((route) => (
                          <MenuItem key={route.value} value={route.value}>
                            {route.label}
                          </MenuItem>
                        ))}
                      </TextField>
                    </Grid>
                    
                    <Grid item xs={12} sm={6}>
                      <TextField
                        fullWidth
                        label="Duration"
                        value={formData.duration}
                        onChange={(e) => setFormData({ ...formData, duration: e.target.value })}
                        error={!!errors.duration}
                        helperText={errors.duration}
                        InputProps={{
                          startAdornment: <DateIcon sx={{ mr: 1, color: 'text.secondary' }} />,
                          endAdornment: (
                            <InputAdornment position="end">
                              <TextField
                                select
                                value={formData.durationUnit}
                                onChange={(e) => setFormData({ ...formData, durationUnit: e.target.value })}
                                variant="standard"
                                sx={{ width: 80 }}
                              >
                                <MenuItem value="days">days</MenuItem>
                                <MenuItem value="weeks">weeks</MenuItem>
                                <MenuItem value="months">months</MenuItem>
                              </TextField>
                            </InputAdornment>
                          ),
                        }}
                      />
                    </Grid>
                  </Grid>
                </Paper>

                {/* PRN Options */}
                <FormControlLabel
                  control={
                    <Switch
                      checked={formData.prn}
                      onChange={(e) => setFormData({ ...formData, prn: e.target.checked })}
                    />
                  }
                  label="As Needed (PRN)"
                />
                
                <Collapse in={formData.prn}>
                  <TextField
                    fullWidth
                    label="PRN Reason"
                    value={formData.prnReason}
                    onChange={(e) => setFormData({ ...formData, prnReason: e.target.value })}
                    error={!!errors.prnReason}
                    helperText={errors.prnReason}
                    placeholder="e.g., for pain, for nausea"
                  />
                </Collapse>

                {/* Instructions */}
                <TextField
                  fullWidth
                  multiline
                  rows={2}
                  label="Patient Instructions"
                  value={formData.instructions}
                  onChange={(e) => setFormData({ ...formData, instructions: e.target.value })}
                  placeholder={generateInstructionText()}
                  InputProps={{
                    startAdornment: <NotesIcon sx={{ mr: 1, mt: 1, color: 'text.secondary' }} />,
                  }}
                />

                {/* Dispensing Information */}
                <Paper elevation={0} sx={{ p: 2, bgcolor: alpha(theme.palette.secondary.main, 0.05) }}>
                  <Typography variant="subtitle2" gutterBottom color="secondary">
                    Dispensing Information
                  </Typography>
                  
                  <Grid container spacing={2}>
                    <Grid item xs={12} sm={4}>
                      <TextField
                        fullWidth
                        label="Quantity to Dispense"
                        value={formData.quantityDispense}
                        onChange={(e) => setFormData({ ...formData, quantityDispense: e.target.value })}
                        InputProps={{
                          endAdornment: <InputAdornment position="end">{formData.quantityUnit}</InputAdornment>,
                        }}
                      />
                    </Grid>
                    
                    <Grid item xs={12} sm={4}>
                      <TextField
                        fullWidth
                        label="Days Supply"
                        value={formData.daysSupply}
                        onChange={(e) => setFormData({ ...formData, daysSupply: e.target.value })}
                        InputProps={{
                          endAdornment: <InputAdornment position="end">days</InputAdornment>,
                        }}
                      />
                    </Grid>
                    
                    <Grid item xs={12} sm={4}>
                      <TextField
                        fullWidth
                        label="Refills"
                        value={formData.numberOfRepeatsAllowed}
                        onChange={(e) => setFormData({ ...formData, numberOfRepeatsAllowed: e.target.value })}
                        InputProps={{
                          startAdornment: <RefillIcon sx={{ mr: 1, color: 'text.secondary' }} />,
                        }}
                      />
                    </Grid>
                  </Grid>
                </Paper>

                {/* Advanced Options */}
                <Box>
                  <Button
                    onClick={() => setShowAdvancedOptions(!showAdvancedOptions)}
                    endIcon={showAdvancedOptions ? <CloseIcon /> : <InfoIcon />}
                  >
                    {showAdvancedOptions ? 'Hide' : 'Show'} Advanced Options
                  </Button>
                  
                  <Collapse in={showAdvancedOptions}>
                    <Stack spacing={2} sx={{ mt: 2 }}>
                      <FormControl component="fieldset">
                        <FormLabel component="legend">Priority</FormLabel>
                        <RadioGroup
                          row
                          value={formData.priority}
                          onChange={(e) => setFormData({ ...formData, priority: e.target.value })}
                        >
                          {PRIORITY_OPTIONS.map((option) => (
                            <FormControlLabel
                              key={option.value}
                              value={option.value}
                              control={<Radio size="small" />}
                              label={
                                <Chip
                                  size="small"
                                  label={option.label}
                                  color={option.color}
                                  variant={formData.priority === option.value ? 'filled' : 'outlined'}
                                />
                              }
                            />
                          ))}
                        </RadioGroup>
                      </FormControl>
                      
                      <FormControlLabel
                        control={
                          <Switch
                            checked={formData.substitutionAllowed}
                            onChange={(e) => setFormData({ ...formData, substitutionAllowed: e.target.checked })}
                          />
                        }
                        label="Generic Substitution Allowed"
                      />
                      
                      {!formData.substitutionAllowed && (
                        <TextField
                          fullWidth
                          label="Reason for No Substitution"
                          value={formData.substitutionReason}
                          onChange={(e) => setFormData({ ...formData, substitutionReason: e.target.value })}
                          placeholder="e.g., Patient allergy to generic formulation"
                        />
                      )}
                    </Stack>
                  </Collapse>
                </Box>
              </Stack>
            </Box>
          </Fade>
        );

      case 2:
        return (
          <Fade in timeout={300}>
            <Box>
              <Paper
                elevation={0}
                sx={{
                  p: 3,
                  bgcolor: alpha(theme.palette.primary.main, 0.02),
                  border: `1px solid ${theme.palette.divider}`,
                }}
              >
                <Stack spacing={3}>
                  {/* Medication Summary */}
                  <Box>
                    <Typography variant="h6" gutterBottom color="primary">
                      Prescription Summary
                    </Typography>
                    
                    <Stack spacing={2}>
                      <Stack direction="row" alignItems="center" spacing={2}>
                        <Avatar sx={{ bgcolor: theme.palette.primary.main }}>
                          <MedicationIcon />
                        </Avatar>
                        <Box>
                          <Typography variant="subtitle1" fontWeight="medium">
                            {formData.medicationDisplay}
                          </Typography>
                          <Typography variant="caption" color="text.secondary">
                            NDC: {formData.medicationCode}
                          </Typography>
                        </Box>
                      </Stack>

                      <Divider />

                      {/* Prescription Details */}
                      <Grid container spacing={2}>
                        <Grid item xs={12}>
                          <Paper elevation={0} sx={{ p: 2, bgcolor: 'background.paper' }}>
                            <Typography variant="subtitle2" gutterBottom color="primary">
                              Sig / Patient Instructions
                            </Typography>
                            <Typography variant="body1" fontWeight="medium">
                              {formData.instructions || generateInstructionText()}
                            </Typography>
                            {formData.additionalInstructions && (
                              <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
                                {formData.additionalInstructions}
                              </Typography>
                            )}
                          </Paper>
                        </Grid>
                        
                        <Grid item xs={6}>
                          <Stack spacing={1}>
                            <Typography variant="caption" color="text.secondary">
                              Dispense
                            </Typography>
                            <Typography variant="body2">
                              {formData.quantityDispense} {formData.quantityUnit}
                            </Typography>
                          </Stack>
                        </Grid>
                        
                        <Grid item xs={6}>
                          <Stack spacing={1}>
                            <Typography variant="caption" color="text.secondary">
                              Days Supply
                            </Typography>
                            <Typography variant="body2">
                              {formData.daysSupply} days
                            </Typography>
                          </Stack>
                        </Grid>
                        
                        <Grid item xs={6}>
                          <Stack spacing={1}>
                            <Typography variant="caption" color="text.secondary">
                              Refills
                            </Typography>
                            <Typography variant="body2">
                              {formData.numberOfRepeatsAllowed}
                            </Typography>
                          </Stack>
                        </Grid>
                        
                        <Grid item xs={6}>
                          <Stack spacing={1}>
                            <Typography variant="caption" color="text.secondary">
                              Generic Substitution
                            </Typography>
                            <Typography variant="body2">
                              {formData.substitutionAllowed ? 'Allowed' : 'Not Allowed'}
                            </Typography>
                          </Stack>
                        </Grid>
                      </Grid>

                      {/* Status Chips */}
                      <Stack direction="row" spacing={1} flexWrap="wrap">
                        <Chip
                          size="small"
                          label={PRIORITY_OPTIONS.find(p => p.value === formData.priority)?.label}
                          color={PRIORITY_OPTIONS.find(p => p.value === formData.priority)?.color}
                          variant="outlined"
                        />
                        <Chip
                          size="small"
                          label={INTENT_OPTIONS.find(i => i.value === formData.intent)?.label}
                          color="primary"
                          variant="outlined"
                        />
                        {formData.prn && (
                          <Chip
                            size="small"
                            label={`PRN - ${formData.prnReason}`}
                            color="info"
                            variant="outlined"
                          />
                        )}
                      </Stack>
                    </Stack>
                  </Box>

                  {/* Safety Check */}
                  <Alert
                    severity="info"
                    icon={<SafetyIcon />}
                    sx={{ mt: 2 }}
                  >
                    <Typography variant="body2">
                      This prescription will be sent to the pharmacy and added to the patient's medication list. 
                      Drug interaction checking has been performed.
                    </Typography>
                  </Alert>

                  {/* Notes */}
                  {formData.note && (
                    <Box sx={{ bgcolor: 'background.paper', p: 2, borderRadius: 1 }}>
                      <Stack direction="row" alignItems="flex-start" spacing={1}>
                        <NotesIcon fontSize="small" color="action" />
                        <Typography variant="body2" color="text.secondary">
                          {formData.note}
                        </Typography>
                      </Stack>
                    </Box>
                  )}
                </Stack>
              </Paper>

              {(errors.submit || saveError) && (
                <Alert severity="error" sx={{ mt: 2 }}>
                  {errors.submit || saveError}
                </Alert>
              )}
            </Box>
          </Fade>
        );

      default:
        return null;
    }
  };

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      maxWidth="md"
      fullWidth
      TransitionComponent={Zoom}
      PaperProps={{
        elevation: 8,
        sx: {
          borderRadius: 2,
          overflow: 'visible',
        },
      }}
    >
      {/* Dialog Title */}
      <DialogTitle
        sx={{
          // Neutral header, the same as every other dialog: a coloured band
          // made each resource type look like a different application.
          py: 2,
          borderBottom: 1,
          borderColor: 'divider',
        }}
      >
        <Stack direction="row" alignItems="center" justifyContent="space-between">
          <Stack direction="row" alignItems="center" spacing={2}>
            <Avatar
              sx={{
                bgcolor: 'action.hover',
                color: 'text.secondary',
              }}
            >
              <MedicationIcon />
            </Avatar>
            <Box>
              <Typography variant="h6">
                {mode === 'edit' ? 'Edit Medication' : mode === 'refill' ? 'Refill Prescription' : 'Prescribe Medication'}
              </Typography>
              {currentPatient && (
                <Typography variant="caption" sx={{ opacity: 0.8 }}>
                  Patient: {currentPatient.name?.[0]?.text || 'Unknown'}
                </Typography>
              )}
            </Box>
          </Stack>
          <IconButton
            edge="end"
            color="inherit"
            onClick={handleClose}
            sx={{
              '&:hover': {
                bgcolor: 'action.hover',
              },
            }}
          >
            <CloseIcon />
          </IconButton>
        </Stack>
      </DialogTitle>

      {/* Progress Indicator - shows loading state */}
      {(loading || isSaving) && <LinearProgress />}

      {/* Stepper */}
      <Box sx={{ px: 3, pt: 3, pb: 1 }}>
        <Stepper activeStep={activeStep}>
          {STEPS.map((label, index) => (
            <Step key={label}>
              <StepLabel
                sx={{
                  '& .MuiStepLabel-label': {
                    typography: 'body2',
                  },
                }}
              >
                {label}
              </StepLabel>
            </Step>
          ))}
        </Stepper>
      </Box>

      {/* Dialog Content */}
      <DialogContent sx={{ px: 3, py: 2, minHeight: 400 }}>
        <AnimatePresence mode="wait">
          {renderStepContent()}
        </AnimatePresence>
      </DialogContent>

      {/* Dialog Actions */}
      <DialogActions
        sx={{
          px: 3,
          py: 2,
          bgcolor: theme.palette.action.hover,
          borderTop: `1px solid ${theme.palette.divider}`,
        }}
      >
        <Stack direction="row" spacing={2} justifyContent="space-between" width="100%">
          <Button
            onClick={handleClose}
            disabled={loading || isSaving}
            sx={{ minWidth: 100 }}
          >
            Cancel
          </Button>
          
          <Stack direction="row" spacing={2}>
            {activeStep > 0 && (
              <Button
                onClick={handleBack}
                disabled={loading || isSaving}
                startIcon={<BackIcon />}
                sx={{ minWidth: 100 }}
              >
                Back
              </Button>
            )}
            
            {activeStep < STEPS.length - 1 ? (
              <Button
                variant="contained"
                onClick={handleNext}
                disabled={loading || isSaving || (activeStep === 0 && !selectedMedication)}
                endIcon={<NextIcon />}
                sx={{ minWidth: 100 }}
              >
                Next
              </Button>
            ) : (
              <Button
                variant="contained"
                onClick={handleSave}
                disabled={loading || isSaving}
                startIcon={isSaving ? <CircularProgress size={20} /> : <SaveIcon />}
                sx={{ minWidth: 100 }}
              >
                {isSaving ? 'Saving...' : mode === 'refill' ? 'Send Refill' : mode === 'edit' ? 'Save changes' : 'Prescribe'}
              </Button>
            )}
          </Stack>
        </Stack>
      </DialogActions>
    </Dialog>
  );
};

export default MedicationDialogEnhanced;