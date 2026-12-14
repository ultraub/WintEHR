/**
 * Starter templates for the Visual Builder wizard ("Start from a template" on
 * the first step). Each one is a complete visual-rule service in the exact
 * shape the wizard keeps in `serviceConfig`, so applying a template is a
 * state merge, not a conversion.
 *
 * The same five services are seeded into every fresh deployment by
 * `postgres-init/07_cds_visual_builder_seed.sql` so the Studio registry has
 * working examples on day one. Keep the two in step: a condition that only
 * exists here is one a student can build but never see fire; one that only
 * exists in the seed cannot be opened as a starting point.
 *
 * Conditions use codes Synthea actually emits (SNOMED problems, LOINC labs)
 * so the examples fire on the demo population. Codes are matched by the
 * VisualServiceProvider against both `coding.code` and `coding.display`.
 */

const A1C = { code: '4548-4', display: 'Hemoglobin A1c/Hemoglobin.total in Blood', system: 'http://loinc.org' };
const HYPERTENSION = { code: '59621000', display: 'Essential hypertension (disorder)', system: 'http://snomed.info/sct' };
const CKD_STAGE_3 = { code: '433144002', display: 'Chronic kidney disease stage 3 (disorder)', system: 'http://snomed.info/sct' };

const group = (operator, conditions) => [{ type: 'group', operator, conditions }];
const condition = (dataSource, operator, value, catalogSelection = null) => ({
  type: 'condition',
  dataSource,
  operator,
  value,
  catalogSelection,
});

// Rule-document template (rule_version 2): the shape the Rule Builder edits.
// Synthea orders lisinopril as the 10 mg tablet (RxNorm 314076, 53 active
// orders on the demo data); the ingredient code 29046 is listed too so the
// set reads as "lisinopril" in either form. Potassium is LOINC 2823-3.
// Until the drug-class provider lands (design §7), a set names codes, not
// a class, so a tablet strength Synthea does not use would be missed.
const ACE_INHIBITOR_POTASSIUM_RULE = {
  rule_version: 2,
  sets: {
    'ACE inhibitor orders': {
      kind: 'MedicationRequest',
      codes: { codes: [
        { system: 'http://www.nlm.nih.gov/research/umls/rxnorm', code: '314076', display: 'lisinopril 10 MG Oral Tablet' },
        { system: 'http://www.nlm.nih.gov/research/umls/rxnorm', code: '29046', display: 'lisinopril' }
      ] },
      status: ['active'],
      window: null
    },
    'Recent potassium results': {
      kind: 'Observation',
      codes: { codes: [{ system: 'http://loinc.org', code: '2823-3', display: 'Potassium [Moles/volume] in Serum or Plasma' }] },
      status: ['final', 'amended', 'corrected'],
      window: { last: 6, unit: 'months' }
    },
    // Unwindowed twin so the card can show the last result the chart does
    // hold; the windowed set above is empty whenever the card fires.
    'Potassium results': {
      kind: 'Observation',
      codes: { codes: [{ system: 'http://loinc.org', code: '2823-3', display: 'Potassium [Moles/volume] in Serum or Plasma' }] },
      status: ['final', 'amended', 'corrected'],
      window: null
    }
  },
  named: { 'Latest potassium': { select: 'latest', of: 'Potassium results' } },
  when: { all: [{ exists: 'ACE inhibitor orders' }, { not: { exists: 'Recent potassium results' } }] }
};

export const STARTER_TEMPLATES = [
  {
    id: 'ace-inhibitor-potassium',
    label: 'ACE inhibitor without a recent potassium',
    blurb: 'On an ACE inhibitor and no potassium result in six months. Built with the Rule builder.',
    config: {
      service_id: 'ace-inhibitor-potassium-check',
      name: 'Potassium monitoring on ACE inhibitors',
      description: 'Patients on an ACE inhibitor with no potassium result in the last six months.',
      service_type: 'rule-based',
      category: 'medication-safety',
      hook_type: 'patient-view',
      conditions: ACE_INHIBITOR_POTASSIUM_RULE,
      card: {
        summary: 'Potassium not checked in six months on an ACE inhibitor',
        detail: 'ACE inhibitors raise potassium. Order a basic metabolic panel. Last potassium on record: {Latest potassium.value} {Latest potassium.unit} on {Latest potassium.date}.',
        indicator: 'warning',
        source: { label: 'KDIGO / drug monitoring' },
        suggestions: [],
        links: []
      },
      display_config: { presentationMode: 'popup' },
      prefetch: {}
    }
  },
  {
    id: 'diabetes-screening-reminder',
    label: 'Diabetes screening overdue',
    blurb: 'Adults 35+ with no HbA1c in three years.',
    config: {
      service_id: 'diabetes-screening-reminder',
      name: 'Diabetes Screening Reminder',
      description: 'Adults aged 35 and over with no HbA1c result in the last three years.',
      service_type: 'condition-based',
      category: 'preventive-care',
      hook_type: 'patient-view',
      conditions: group('AND', [
        condition('patient.age', '>=', 35),
        condition('screening.gap', 'olderThanDays', 1095, A1C),
      ]),
      card: {
        summary: 'Diabetes screening is due',
        detail: 'This patient is 35 or older and has no HbA1c result in the past three years. USPSTF recommends screening every three years.',
        indicator: 'info',
        source: {
          label: 'USPSTF: Screening for Prediabetes and Type 2 Diabetes',
          url: 'https://www.uspreventiveservicestaskforce.org/uspstf/recommendation/screening-for-prediabetes-and-type-2-diabetes',
        },
        suggestions: [
          {
            label: 'Order HbA1c',
            isRecommended: true,
            actions: [{
              type: 'create',
              description: 'Order a hemoglobin A1c',
              resource: { resourceType: 'ServiceRequest', intent: 'order', code: { coding: [A1C], text: 'Hemoglobin A1c' } },
            }],
          },
        ],
        links: [],
      },
    },
  },
  {
    id: 'a1c-poor-control',
    label: 'HbA1c above 9%',
    blurb: 'Most recent HbA1c shows poor glycaemic control.',
    config: {
      service_id: 'a1c-poor-control',
      name: 'Poorly Controlled Diabetes',
      description: 'The most recent HbA1c is 9% or higher.',
      service_type: 'condition-based',
      category: 'diagnosis-support',
      hook_type: 'patient-view',
      conditions: group('AND', [
        condition('lab.value', '>=', 9, A1C),
      ]),
      card: {
        summary: 'HbA1c is 9% or above',
        detail: 'The most recent HbA1c is at or above 9%. Review the regimen, adherence and follow-up interval.',
        indicator: 'warning',
        source: { label: 'ADA Standards of Care', url: 'https://diabetesjournals.org/care' },
        suggestions: [],
        links: [],
      },
    },
  },
  {
    id: 'hypertension-followup',
    label: 'Hypertension follow-up overdue',
    blurb: 'Hypertension on the problem list and no visit in six months.',
    config: {
      service_id: 'hypertension-followup',
      name: 'Hypertension Follow-up Reminder',
      description: 'Patients with essential hypertension who have not been seen in six months.',
      service_type: 'condition-based',
      category: 'quality-improvement',
      hook_type: 'patient-view',
      conditions: group('AND', [
        condition('conditions', '==', HYPERTENSION.code, HYPERTENSION),
        condition('encounter.lastDate', 'olderThanDays', 180),
      ]),
      card: {
        summary: 'Hypertension follow-up is overdue',
        detail: 'This patient has essential hypertension on the problem list and no encounter in the last six months.',
        indicator: 'info',
        source: { label: '2017 ACC/AHA Hypertension Guideline', url: 'https://www.acc.org/guidelines/hypertension' },
        suggestions: [],
        links: [],
      },
    },
  },
  {
    id: 'ckd-nephrology-referral',
    label: 'CKD stage 3 referral',
    blurb: 'Suggest a nephrology referral for stage 3 kidney disease.',
    config: {
      service_id: 'ckd-nephrology-referral',
      name: 'CKD Stage 3 Nephrology Referral',
      description: 'Patients with chronic kidney disease stage 3 on the problem list.',
      service_type: 'condition-based',
      category: 'diagnosis-support',
      hook_type: 'patient-view',
      conditions: group('AND', [
        condition('conditions', '==', CKD_STAGE_3.code, CKD_STAGE_3),
      ]),
      card: {
        summary: 'Consider nephrology referral',
        detail: 'Chronic kidney disease stage 3 is on the problem list. KDIGO suggests nephrology involvement when eGFR is below 30 or declining rapidly; review trajectory and albuminuria.',
        indicator: 'info',
        source: { label: 'KDIGO 2024 CKD Guideline', url: 'https://kdigo.org/guidelines/ckd-evaluation-and-management/' },
        suggestions: [
          {
            label: 'Refer to nephrology',
            isRecommended: true,
            actions: [{
              type: 'create',
              description: 'Nephrology referral',
              resource: { resourceType: 'ServiceRequest', intent: 'order', code: { text: 'Referral to nephrology' } },
            }],
          },
        ],
        links: [],
      },
    },
  },
  {
    id: 'elderly-medication-safety',
    label: 'Elderly prescribing check',
    blurb: 'Patients 65+ on active medication, at prescribing time.',
    config: {
      service_id: 'elderly-medication-safety',
      name: 'Elderly Medication Safety',
      description: 'Fires when prescribing for a patient aged 65 or over who already takes medication.',
      service_type: 'condition-based',
      category: 'medication-safety',
      hook_type: 'medication-prescribe',
      conditions: group('AND', [
        condition('patient.age', '>=', 65),
        condition('medications', 'exists', ''),
      ]),
      card: {
        summary: 'Check the Beers Criteria before prescribing',
        detail: 'This patient is 65 or older and already takes medication. Check the new drug against the AGS Beers Criteria and the current list for interactions.',
        indicator: 'warning',
        source: { label: 'AGS Beers Criteria', url: 'https://www.americangeriatrics.org/programs/beers-criteria' },
        suggestions: [],
        links: [],
      },
    },
  },
];

export default STARTER_TEMPLATES;
