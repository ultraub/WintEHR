-- Example CDS Studio services (visual rules).
--
-- These are the same five services the Visual Builder wizard offers under
-- "Start from a template" (frontend/src/modules/cds-studio/components/builder/
-- starterTemplates.js); keep the two files in step. The condition JSON is the
-- shape VisualServiceProvider (backend/api/cds_studio/visual_service_provider.py)
-- evaluates: a group of {dataSource, operator, value, catalogSelection}.
--
-- A row alone is not a service: the Studio registry and CDS Hooks discovery
-- are built from HAPI PlanDefinitions. backend/api/cds_studio/seed_reconcile.py
-- creates the missing `vb-<service_id>` PlanDefinition for every ACTIVE row at
-- backend start-up, which is what the deploy step would have done.

-- 1. Diabetes screening overdue (patient-view)
INSERT INTO cds_visual_builder.service_configs (
    service_id, name, description, service_type, category, hook_type,
    conditions, card_config, display_config, prefetch_config,
    status, version, created_by
) VALUES (
    'diabetes-screening-reminder',
    'Diabetes Screening Reminder',
    'Adults aged 35 and over with no HbA1c result in the last three years.',
    'condition-based',
    'preventive-care',
    'patient-view',
    '[{"type": "group", "operator": "AND", "conditions": [
        {"type": "condition", "dataSource": "patient.age", "operator": ">=", "value": 35, "catalogSelection": null},
        {"type": "condition", "dataSource": "screening.gap", "operator": "olderThanDays", "value": 1095,
         "catalogSelection": {"code": "4548-4", "display": "Hemoglobin A1c/Hemoglobin.total in Blood", "system": "http://loinc.org"}}
    ]}]'::jsonb,
    '{"summary": "Diabetes screening is due",
      "detail": "This patient is 35 or older and has no HbA1c result in the past three years. USPSTF recommends screening every three years.",
      "indicator": "info",
      "source": {"label": "USPSTF: Screening for Prediabetes and Type 2 Diabetes", "url": "https://www.uspreventiveservicestaskforce.org/uspstf/recommendation/screening-for-prediabetes-and-type-2-diabetes"},
      "suggestions": [{"label": "Order HbA1c", "isRecommended": true, "actions": [{"type": "create", "description": "Order a hemoglobin A1c",
         "resource": {"resourceType": "ServiceRequest", "intent": "order", "code": {"coding": [{"code": "4548-4", "display": "Hemoglobin A1c/Hemoglobin.total in Blood", "system": "http://loinc.org"}], "text": "Hemoglobin A1c"}}}]}],
      "links": []}'::jsonb,
    '{"presentationMode": "inline"}'::jsonb,
    '{"patient": "Patient/{{context.patientId}}"}'::jsonb,
    'ACTIVE', 1, 'system'
) ON CONFLICT (service_id) DO NOTHING;

-- 2. HbA1c above 9% (patient-view)
INSERT INTO cds_visual_builder.service_configs (
    service_id, name, description, service_type, category, hook_type,
    conditions, card_config, display_config, prefetch_config,
    status, version, created_by
) VALUES (
    'a1c-poor-control',
    'Poorly Controlled Diabetes',
    'The most recent HbA1c is 9% or higher.',
    'condition-based',
    'diagnosis-support',
    'patient-view',
    '[{"type": "group", "operator": "AND", "conditions": [
        {"type": "condition", "dataSource": "lab.value", "operator": ">=", "value": 9,
         "catalogSelection": {"code": "4548-4", "display": "Hemoglobin A1c/Hemoglobin.total in Blood", "system": "http://loinc.org"}}
    ]}]'::jsonb,
    '{"summary": "HbA1c is 9% or above",
      "detail": "The most recent HbA1c is at or above 9%. Review the regimen, adherence and follow-up interval.",
      "indicator": "warning",
      "source": {"label": "ADA Standards of Care", "url": "https://diabetesjournals.org/care"},
      "suggestions": [], "links": []}'::jsonb,
    '{"presentationMode": "inline"}'::jsonb,
    '{"patient": "Patient/{{context.patientId}}"}'::jsonb,
    'ACTIVE', 1, 'system'
) ON CONFLICT (service_id) DO NOTHING;

-- 3. Hypertension follow-up overdue (patient-view)
INSERT INTO cds_visual_builder.service_configs (
    service_id, name, description, service_type, category, hook_type,
    conditions, card_config, display_config, prefetch_config,
    status, version, created_by
) VALUES (
    'hypertension-followup',
    'Hypertension Follow-up Reminder',
    'Patients with essential hypertension who have not been seen in six months.',
    'condition-based',
    'quality-improvement',
    'patient-view',
    '[{"type": "group", "operator": "AND", "conditions": [
        {"type": "condition", "dataSource": "conditions", "operator": "contains", "value": "59621000",
         "catalogSelection": {"code": "59621000", "display": "Essential hypertension (disorder)", "system": "http://snomed.info/sct"}},
        {"type": "condition", "dataSource": "encounter.lastDate", "operator": "olderThanDays", "value": 180, "catalogSelection": null}
    ]}]'::jsonb,
    '{"summary": "Hypertension follow-up is overdue",
      "detail": "This patient has essential hypertension on the problem list and no encounter in the last six months.",
      "indicator": "info",
      "source": {"label": "2017 ACC/AHA Hypertension Guideline", "url": "https://www.acc.org/guidelines/hypertension"},
      "suggestions": [], "links": []}'::jsonb,
    '{"presentationMode": "inline"}'::jsonb,
    '{"patient": "Patient/{{context.patientId}}"}'::jsonb,
    'ACTIVE', 1, 'system'
) ON CONFLICT (service_id) DO NOTHING;

-- 4. CKD stage 3 nephrology referral (patient-view)
INSERT INTO cds_visual_builder.service_configs (
    service_id, name, description, service_type, category, hook_type,
    conditions, card_config, display_config, prefetch_config,
    status, version, created_by
) VALUES (
    'ckd-nephrology-referral',
    'CKD Stage 3 Nephrology Referral',
    'Patients with chronic kidney disease stage 3 on the problem list.',
    'condition-based',
    'diagnosis-support',
    'patient-view',
    '[{"type": "group", "operator": "AND", "conditions": [
        {"type": "condition", "dataSource": "conditions", "operator": "contains", "value": "433144002",
         "catalogSelection": {"code": "433144002", "display": "Chronic kidney disease stage 3 (disorder)", "system": "http://snomed.info/sct"}}
    ]}]'::jsonb,
    '{"summary": "Consider nephrology referral",
      "detail": "Chronic kidney disease stage 3 is on the problem list. KDIGO suggests nephrology involvement when eGFR is below 30 or declining rapidly; review trajectory and albuminuria.",
      "indicator": "info",
      "source": {"label": "KDIGO 2024 CKD Guideline", "url": "https://kdigo.org/guidelines/ckd-evaluation-and-management/"},
      "suggestions": [{"label": "Refer to nephrology", "isRecommended": true, "actions": [{"type": "create", "description": "Nephrology referral",
         "resource": {"resourceType": "ServiceRequest", "intent": "order", "code": {"text": "Referral to nephrology"}}}]}],
      "links": []}'::jsonb,
    '{"presentationMode": "inline"}'::jsonb,
    '{"patient": "Patient/{{context.patientId}}"}'::jsonb,
    'ACTIVE', 1, 'system'
) ON CONFLICT (service_id) DO NOTHING;

-- 5. Elderly prescribing check (medication-prescribe)
INSERT INTO cds_visual_builder.service_configs (
    service_id, name, description, service_type, category, hook_type,
    conditions, card_config, display_config, prefetch_config,
    status, version, created_by
) VALUES (
    'elderly-medication-safety',
    'Elderly Medication Safety',
    'Fires when prescribing for a patient aged 65 or over who already takes medication.',
    'condition-based',
    'medication-safety',
    'medication-prescribe',
    '[{"type": "group", "operator": "AND", "conditions": [
        {"type": "condition", "dataSource": "patient.age", "operator": ">=", "value": 65, "catalogSelection": null},
        {"type": "condition", "dataSource": "medications", "operator": "exists", "value": "", "catalogSelection": null}
    ]}]'::jsonb,
    '{"summary": "Check the Beers Criteria before prescribing",
      "detail": "This patient is 65 or older and already takes medication. Check the new drug against the AGS Beers Criteria and the current list for interactions.",
      "indicator": "warning",
      "source": {"label": "AGS Beers Criteria", "url": "https://www.americangeriatrics.org/programs/beers-criteria"},
      "suggestions": [], "links": []}'::jsonb,
    '{"presentationMode": "inline"}'::jsonb,
    '{"patient": "Patient/{{context.patientId}}"}'::jsonb,
    'ACTIVE', 1, 'system'
) ON CONFLICT (service_id) DO NOTHING;
