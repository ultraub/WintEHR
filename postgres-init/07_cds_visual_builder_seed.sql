-- Example CDS Studio services (rule documents).
--
-- These are the same services the Visual Builder wizard offers under
-- "Start from a template" (frontend/src/modules/cds-studio/components/builder/
-- starterTemplates.js); keep the two files in step (tests/api/cds_studio/
-- test_seed_sql_shape.py checks). `conditions` holds a rule_version 2 document
-- (docs/design/CDS_RULE_ENGINE.md §4) that the backend compiles to CQL
-- (api/cds_studio/rule_compiler.py); `cql_source` is derived, so it is not seeded.
--
-- A row alone is not a service: discovery is built from HAPI PlanDefinitions
-- and the rule runs as a HAPI Library. api/cds_studio/seed_reconcile.py
-- compiles and materialises every ACTIVE rule row that has no Library yet at
-- backend start-up, which is what the deploy step would have done.

-- 1. Potassium monitoring on ACE inhibitors (patient-view)
INSERT INTO cds_visual_builder.service_configs (
    service_id, name, description, service_type, category, hook_type,
    conditions, card_config, display_config, prefetch_config,
    status, version, created_by
) VALUES (
    'ace-inhibitor-potassium-check',
    'Potassium monitoring on ACE inhibitors',
    'Patients on an ACE inhibitor with no potassium result in the last six months.',
    'rule-based',
    'medication-safety',
    'patient-view',
    '{"rule_version": 2, "sets": {"ACE inhibitor orders": {"kind": "MedicationRequest", "codes": {"codes": [{"system": "http://www.nlm.nih.gov/research/umls/rxnorm", "code": "314076", "display": "lisinopril 10 MG Oral Tablet"}, {"system": "http://www.nlm.nih.gov/research/umls/rxnorm", "code": "29046", "display": "lisinopril"}]}, "status": ["active"], "window": null}, "Recent potassium results": {"kind": "Observation", "codes": {"codes": [{"system": "http://loinc.org", "code": "2823-3", "display": "Potassium [Moles/volume] in Serum or Plasma"}]}, "status": ["final", "amended", "corrected"], "window": {"last": 6, "unit": "months"}}, "Potassium results": {"kind": "Observation", "codes": {"codes": [{"system": "http://loinc.org", "code": "2823-3", "display": "Potassium [Moles/volume] in Serum or Plasma"}]}, "status": ["final", "amended", "corrected"], "window": null}}, "named": {"Latest potassium": {"select": "latest", "of": "Potassium results"}}, "when": {"all": [{"exists": "ACE inhibitor orders"}, {"not": {"exists": "Recent potassium results"}}]}}'::jsonb,
    '{"summary": "Potassium not checked in six months on an ACE inhibitor", "detail": "ACE inhibitors raise potassium. Order a basic metabolic panel. Last potassium on record: {Latest potassium.value} {Latest potassium.unit} on {Latest potassium.date}.", "indicator": "warning", "source": {"label": "KDIGO / drug monitoring"}, "suggestions": [], "links": []}'::jsonb,
    '{"presentationMode": "popup"}'::jsonb,
    '{}'::jsonb,
    'ACTIVE', 1, 'system'
) ON CONFLICT (service_id) DO NOTHING;

-- 2. Diabetes Screening Reminder (patient-view)
INSERT INTO cds_visual_builder.service_configs (
    service_id, name, description, service_type, category, hook_type,
    conditions, card_config, display_config, prefetch_config,
    status, version, created_by
) VALUES (
    'diabetes-screening-reminder',
    'Diabetes Screening Reminder',
    'Adults aged 35 and over with no HbA1c result in the last three years.',
    'rule-based',
    'preventive-care',
    'patient-view',
    '{"rule_version": 2, "sets": {"Hemoglobin A1c": {"kind": "Observation", "codes": {"codes": [{"system": "http://loinc.org", "code": "4548-4", "display": "Hemoglobin A1c/Hemoglobin.total in Blood"}]}, "window": {"last": 1095, "unit": "days"}}}, "named": {}, "when": {"all": [{"age": {"op": ">=", "value": 35}}, {"not": {"exists": "Hemoglobin A1c"}}]}}'::jsonb,
    '{"links": [], "detail": "This patient is 35 or older and has no HbA1c result in the past three years. USPSTF recommends screening every three years.", "source": {"url": "https://www.uspreventiveservicestaskforce.org/uspstf/recommendation/screening-for-prediabetes-and-type-2-diabetes", "label": "USPSTF: Screening for Prediabetes and Type 2 Diabetes"}, "summary": "Diabetes screening is due", "indicator": "info", "suggestions": [{"label": "Order HbA1c", "actions": [{"type": "create", "resource": {"code": {"text": "Hemoglobin A1c", "coding": [{"code": "4548-4", "system": "http://loinc.org", "display": "Hemoglobin A1c/Hemoglobin.total in Blood"}]}, "intent": "order", "resourceType": "ServiceRequest"}, "description": "Order a hemoglobin A1c"}], "isRecommended": true}]}'::jsonb,
    '{"presentationMode": "inline"}'::jsonb,
    '{}'::jsonb,
    'ACTIVE', 1, 'system'
) ON CONFLICT (service_id) DO NOTHING;

-- 3. Poorly Controlled Diabetes (patient-view)
INSERT INTO cds_visual_builder.service_configs (
    service_id, name, description, service_type, category, hook_type,
    conditions, card_config, display_config, prefetch_config,
    status, version, created_by
) VALUES (
    'a1c-poor-control',
    'Poorly Controlled Diabetes',
    'The most recent HbA1c is 9% or higher.',
    'rule-based',
    'diagnosis-support',
    'patient-view',
    '{"rule_version": 2, "sets": {"Hemoglobin A1c": {"kind": "Observation", "status": ["final", "amended", "corrected"], "codes": {"codes": [{"system": "http://loinc.org", "code": "4548-4", "display": "Hemoglobin A1c/Hemoglobin.total in Blood"}]}}}, "named": {"Latest Hemoglobin A1c": {"select": "latest", "of": "Hemoglobin A1c"}}, "when": {"compare": {"left": "Latest Hemoglobin A1c", "op": ">=", "value": 9}}}'::jsonb,
    '{"links": [], "detail": "The most recent HbA1c is at or above 9%. Review the regimen, adherence and follow-up interval.", "source": {"url": "https://diabetesjournals.org/care", "label": "ADA Standards of Care"}, "summary": "HbA1c is 9% or above", "indicator": "warning", "suggestions": []}'::jsonb,
    '{"presentationMode": "inline"}'::jsonb,
    '{}'::jsonb,
    'ACTIVE', 1, 'system'
) ON CONFLICT (service_id) DO NOTHING;

-- 4. Hypertension Follow-up Reminder (patient-view)
INSERT INTO cds_visual_builder.service_configs (
    service_id, name, description, service_type, category, hook_type,
    conditions, card_config, display_config, prefetch_config,
    status, version, created_by
) VALUES (
    'hypertension-followup',
    'Hypertension Follow-up Reminder',
    'Patients with essential hypertension who have not been seen in six months.',
    'rule-based',
    'quality-improvement',
    'patient-view',
    '{"rule_version": 2, "sets": {"Essential hypertension": {"kind": "Condition", "status": ["active"], "codes": {"codes": [{"system": "http://snomed.info/sct", "code": "59621000", "display": "Essential hypertension (disorder)"}]}}, "Encounters": {"kind": "Encounter", "window": {"last": 180, "unit": "days"}}}, "named": {}, "when": {"all": [{"exists": "Essential hypertension"}, {"not": {"exists": "Encounters"}}]}}'::jsonb,
    '{"links": [], "detail": "This patient has essential hypertension on the problem list and no encounter in the last six months.", "source": {"url": "https://www.acc.org/guidelines/hypertension", "label": "2017 ACC/AHA Hypertension Guideline"}, "summary": "Hypertension follow-up is overdue", "indicator": "info", "suggestions": []}'::jsonb,
    '{"presentationMode": "inline"}'::jsonb,
    '{}'::jsonb,
    'ACTIVE', 1, 'system'
) ON CONFLICT (service_id) DO NOTHING;

-- 5. CKD Stage 3 Nephrology Referral (patient-view)
INSERT INTO cds_visual_builder.service_configs (
    service_id, name, description, service_type, category, hook_type,
    conditions, card_config, display_config, prefetch_config,
    status, version, created_by
) VALUES (
    'ckd-nephrology-referral',
    'CKD Stage 3 Nephrology Referral',
    'Patients with chronic kidney disease stage 3 on the problem list.',
    'rule-based',
    'diagnosis-support',
    'patient-view',
    '{"rule_version": 2, "sets": {"Chronic kidney disease stage 3": {"kind": "Condition", "status": ["active"], "codes": {"codes": [{"system": "http://snomed.info/sct", "code": "433144002", "display": "Chronic kidney disease stage 3 (disorder)"}]}}}, "named": {}, "when": {"exists": "Chronic kidney disease stage 3"}}'::jsonb,
    '{"links": [], "detail": "Chronic kidney disease stage 3 is on the problem list. KDIGO suggests nephrology involvement when eGFR is below 30 or declining rapidly; review trajectory and albuminuria.", "source": {"url": "https://kdigo.org/guidelines/ckd-evaluation-and-management/", "label": "KDIGO 2024 CKD Guideline"}, "summary": "Consider nephrology referral", "indicator": "info", "suggestions": [{"label": "Refer to nephrology", "actions": [{"type": "create", "resource": {"code": {"text": "Referral to nephrology"}, "intent": "order", "resourceType": "ServiceRequest"}, "description": "Nephrology referral"}], "isRecommended": true}]}'::jsonb,
    '{"presentationMode": "inline"}'::jsonb,
    '{}'::jsonb,
    'ACTIVE', 1, 'system'
) ON CONFLICT (service_id) DO NOTHING;

-- 6. Elderly Medication Safety (medication-prescribe)
INSERT INTO cds_visual_builder.service_configs (
    service_id, name, description, service_type, category, hook_type,
    conditions, card_config, display_config, prefetch_config,
    status, version, created_by
) VALUES (
    'elderly-medication-safety',
    'Elderly Medication Safety',
    'Fires when prescribing for a patient aged 65 or over who already takes medication.',
    'rule-based',
    'medication-safety',
    'medication-prescribe',
    '{"rule_version": 2, "sets": {"Active medications": {"kind": "MedicationRequest", "status": ["active"]}}, "named": {}, "when": {"all": [{"age": {"op": ">=", "value": 65}}, {"exists": "Active medications"}]}}'::jsonb,
    '{"links": [], "detail": "This patient is 65 or older and already takes medication. Check the new drug against the AGS Beers Criteria and the current list for interactions.", "source": {"url": "https://www.americangeriatrics.org/programs/beers-criteria", "label": "AGS Beers Criteria"}, "summary": "Check the Beers Criteria before prescribing", "indicator": "warning", "suggestions": []}'::jsonb,
    '{"presentationMode": "inline"}'::jsonb,
    '{}'::jsonb,
    'ACTIVE', 1, 'system'
) ON CONFLICT (service_id) DO NOTHING;
