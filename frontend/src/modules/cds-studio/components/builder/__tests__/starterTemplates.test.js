/**
 * Starter templates must be complete, valid wizard state: the wizard merges
 * them straight into `serviceConfig`, and the seed SQL mirrors them.
 */
import { describe, it, expect } from 'vitest';
import { STARTER_TEMPLATES } from '../starterTemplates';
import { CDS_HOOK_TYPE_VALUES, isHookFiredByUi } from '../../../../../constants/cdsHookTypes';
import { SERVICE_TYPES, DATA_SOURCES, getRecommendedDataSources } from '../../../types/serviceTypes';
import { isRuleDocument, validateRule } from '../../builders/ruleModel';

const walk = (node) => (node.type === 'group' ? node.conditions.flatMap(walk) : [node]);

describe('starter templates', () => {
  it('are complete wizard configs with a known service type and a hook the UI fires', () => {
    const typeIds = Object.values(SERVICE_TYPES).map((t) => t.id);
    for (const tpl of STARTER_TEMPLATES) {
      const c = tpl.config;
      expect(c.service_id).toMatch(/^[a-z0-9-]+$/);
      expect(c.name).toBeTruthy();
      expect(typeIds).toContain(c.service_type);
      expect(CDS_HOOK_TYPE_VALUES).toContain(c.hook_type);
      expect(isHookFiredByUi(c.hook_type)).toBe(true);
      if (isRuleDocument(c.conditions)) {
        expect(c.service_type).toBe('rule-based');
        expect(validateRule(c.conditions)).toEqual([]);
      } else {
        expect(c.conditions).toHaveLength(1);
        expect(c.conditions[0].type).toBe('group');
      }
      expect(c.card.summary).toBeTruthy();
      expect(['info', 'warning', 'critical']).toContain(c.card.indicator);
    }
  });

  it('give every lab, vital and screening condition a coded catalog selection', () => {
    for (const tpl of STARTER_TEMPLATES) {
      if (isRuleDocument(tpl.config.conditions)) continue;
      for (const cond of walk(tpl.config.conditions[0])) {
        if (['lab.value', 'vital.value', 'screening.gap'].includes(cond.dataSource)) {
          expect(cond.catalogSelection?.code, `${tpl.id}: ${cond.dataSource}`).toBeTruthy();
        }
      }
    }
  });

  it('only use data sources the builder offers for their service type', () => {
    // A condition whose source is not in the recommended list renders blank
    // Data Source / Operator selects, so the template cannot be edited.
    const walk = (node) => (node.type === 'group' ? node.conditions.flatMap(walk) : [node]);
    for (const tpl of STARTER_TEMPLATES) {
      if (isRuleDocument(tpl.config.conditions)) continue;
      const offered = getRecommendedDataSources(tpl.config.service_type).map((ds) => ds.id);
      for (const leaf of tpl.config.conditions.flatMap(walk)) {
        expect(offered, `${tpl.id}: ${leaf.dataSource}`).toContain(leaf.dataSource);
      }
    }
  });

  it('the condition-based type offers every data source the provider evaluates', () => {
    const offered = getRecommendedDataSources('condition-based').map((ds) => ds.id).sort();
    expect(offered).toEqual(Object.values(DATA_SOURCES).map((ds) => ds.id).sort());
  });

  it('have unique ids', () => {
    const ids = STARTER_TEMPLATES.map((t) => t.config.service_id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
