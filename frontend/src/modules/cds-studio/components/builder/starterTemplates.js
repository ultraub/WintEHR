/**
 * Starter templates for the Visual Builder wizard ("Start from a template" on
 * the first step). Each one is a complete rule-based service in the exact
 * shape the wizard keeps in `serviceConfig`, so applying a template is a
 * state merge, not a conversion. `conditions` is a rule_version 2 document
 * (docs/design/CDS_RULE_ENGINE.md §4) that the backend compiles to CQL.
 *
 * The same six services are seeded into every fresh deployment by
 * `postgres-init/07_cds_visual_builder_seed.sql`, which is generated from
 * this module; backend/tests/api/cds_studio/test_seed_sql_shape.py keeps the
 * two in step. Every code below is one the Synthea demo patients carry.
 */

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
      service_type: 'rule-based',
      category: 'preventive-care',
      hook_type: 'patient-view',
      conditions: {
        rule_version: 2,
        sets: {
          'Hemoglobin A1c': {
            kind: 'Observation',
            codes: {
              codes: [
                {
                  system: 'http://loinc.org',
                  code: '4548-4',
                  display: 'Hemoglobin A1c/Hemoglobin.total in Blood',
                },
              ],
            },
            window: {
              last: 1095,
              unit: 'days',
            },
          },
        },
        named: {},
        when: {
          all: [
            {
              age: {
                op: '>=',
                value: 35,
              },
            },
            {
              not: {
                exists: 'Hemoglobin A1c',
              },
            },
          ],
        },
      },
      card: {
        links: [],
        detail: 'This patient is 35 or older and has no HbA1c result in the past three years. USPSTF recommends screening every three years.',
        source: {
          url: 'https://www.uspreventiveservicestaskforce.org/uspstf/recommendation/screening-for-prediabetes-and-type-2-diabetes',
          label: 'USPSTF: Screening for Prediabetes and Type 2 Diabetes',
        },
        summary: 'Diabetes screening is due',
        indicator: 'info',
        suggestions: [
          {
            label: 'Order HbA1c',
            actions: [
              {
                type: 'create',
                resource: {
                  code: {
                    text: 'Hemoglobin A1c',
                    coding: [
                      {
                        code: '4548-4',
                        system: 'http://loinc.org',
                        display: 'Hemoglobin A1c/Hemoglobin.total in Blood',
                      },
                    ],
                  },
                  intent: 'order',
                  resourceType: 'ServiceRequest',
                },
                description: 'Order a hemoglobin A1c',
              },
            ],
            isRecommended: true,
          },
        ],
      },
      display_config: {
        presentationMode: 'inline',
      },
      prefetch: {},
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
      service_type: 'rule-based',
      category: 'diagnosis-support',
      hook_type: 'patient-view',
      conditions: {
        rule_version: 2,
        sets: {
          'Hemoglobin A1c': {
            kind: 'Observation',
            status: ['final', 'amended', 'corrected'],
            codes: {
              codes: [
                {
                  system: 'http://loinc.org',
                  code: '4548-4',
                  display: 'Hemoglobin A1c/Hemoglobin.total in Blood',
                },
              ],
            },
          },
        },
        named: {
          'Latest Hemoglobin A1c': {
            select: 'latest',
            of: 'Hemoglobin A1c',
          },
        },
        when: {
          compare: {
            left: 'Latest Hemoglobin A1c',
            op: '>=',
            value: 9.0,
          },
        },
      },
      card: {
        links: [],
        detail: 'The most recent HbA1c is at or above 9%. Review the regimen, adherence and follow-up interval.',
        source: {
          url: 'https://diabetesjournals.org/care',
          label: 'ADA Standards of Care',
        },
        summary: 'HbA1c is 9% or above',
        indicator: 'warning',
        suggestions: [],
      },
      display_config: {
        presentationMode: 'inline',
      },
      prefetch: {},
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
      service_type: 'rule-based',
      category: 'quality-improvement',
      hook_type: 'patient-view',
      conditions: {
        rule_version: 2,
        sets: {
          'Essential hypertension': {
            kind: 'Condition',
            status: ['active'],
            codes: {
              codes: [
                {
                  system: 'http://snomed.info/sct',
                  code: '59621000',
                  display: 'Essential hypertension (disorder)',
                },
              ],
            },
          },
          Encounters: {
            kind: 'Encounter',
            window: {
              last: 180,
              unit: 'days',
            },
          },
        },
        named: {},
        when: {
          all: [
            {
              exists: 'Essential hypertension',
            },
            {
              not: {
                exists: 'Encounters',
              },
            },
          ],
        },
      },
      card: {
        links: [],
        detail: 'This patient has essential hypertension on the problem list and no encounter in the last six months.',
        source: {
          url: 'https://www.acc.org/guidelines/hypertension',
          label: '2017 ACC/AHA Hypertension Guideline',
        },
        summary: 'Hypertension follow-up is overdue',
        indicator: 'info',
        suggestions: [],
      },
      display_config: {
        presentationMode: 'inline',
      },
      prefetch: {},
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
      service_type: 'rule-based',
      category: 'diagnosis-support',
      hook_type: 'patient-view',
      conditions: {
        rule_version: 2,
        sets: {
          'Chronic kidney disease stage 3': {
            kind: 'Condition',
            status: ['active'],
            codes: {
              codes: [
                {
                  system: 'http://snomed.info/sct',
                  code: '433144002',
                  display: 'Chronic kidney disease stage 3 (disorder)',
                },
              ],
            },
          },
        },
        named: {},
        when: {
          exists: 'Chronic kidney disease stage 3',
        },
      },
      card: {
        links: [],
        detail: 'Chronic kidney disease stage 3 is on the problem list. KDIGO suggests nephrology involvement when eGFR is below 30 or declining rapidly; review trajectory and albuminuria.',
        source: {
          url: 'https://kdigo.org/guidelines/ckd-evaluation-and-management/',
          label: 'KDIGO 2024 CKD Guideline',
        },
        summary: 'Consider nephrology referral',
        indicator: 'info',
        suggestions: [
          {
            label: 'Refer to nephrology',
            actions: [
              {
                type: 'create',
                resource: {
                  code: {
                    text: 'Referral to nephrology',
                  },
                  intent: 'order',
                  resourceType: 'ServiceRequest',
                },
                description: 'Nephrology referral',
              },
            ],
            isRecommended: true,
          },
        ],
      },
      display_config: {
        presentationMode: 'inline',
      },
      prefetch: {},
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
      service_type: 'rule-based',
      category: 'medication-safety',
      hook_type: 'medication-prescribe',
      conditions: {
        rule_version: 2,
        sets: {
          'Active medications': {
            kind: 'MedicationRequest',
            status: ['active'],
          },
        },
        named: {},
        when: {
          all: [
            {
              age: {
                op: '>=',
                value: 65,
              },
            },
            {
              exists: 'Active medications',
            },
          ],
        },
      },
      card: {
        links: [],
        detail: 'This patient is 65 or older and already takes medication. Check the new drug against the AGS Beers Criteria and the current list for interactions.',
        source: {
          url: 'https://www.americangeriatrics.org/programs/beers-criteria',
          label: 'AGS Beers Criteria',
        },
        summary: 'Check the Beers Criteria before prescribing',
        indicator: 'warning',
        suggestions: [],
      },
      display_config: {
        presentationMode: 'inline',
      },
      prefetch: {},
    },
  },
];
