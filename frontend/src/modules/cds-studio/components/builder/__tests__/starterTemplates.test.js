/**
 * Starter templates must be complete, valid wizard state: the wizard merges
 * them straight into `serviceConfig`, and the seed SQL mirrors them.
 */
import { describe, it, expect } from 'vitest';
import { STARTER_TEMPLATES } from '../starterTemplates';
import { CDS_HOOK_TYPE_VALUES, isHookFiredByUi } from '../../../../../constants/cdsHookTypes';
import { SERVICE_TYPES } from '../../../types/serviceTypes';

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
      expect(c.conditions).toHaveLength(1);
      expect(c.conditions[0].type).toBe('group');
      expect(c.card.summary).toBeTruthy();
      expect(['info', 'warning', 'critical']).toContain(c.card.indicator);
    }
  });

  it('give every lab, vital and screening condition a coded catalog selection', () => {
    for (const tpl of STARTER_TEMPLATES) {
      for (const cond of walk(tpl.config.conditions[0])) {
        if (['lab.value', 'vital.value', 'screening.gap'].includes(cond.dataSource)) {
          expect(cond.catalogSelection?.code, `${tpl.id}: ${cond.dataSource}`).toBeTruthy();
        }
      }
    }
  });

  it('have unique ids', () => {
    const ids = STARTER_TEMPLATES.map((t) => t.config.service_id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
