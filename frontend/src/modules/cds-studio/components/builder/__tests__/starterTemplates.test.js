import { describe, it, expect } from 'vitest';
import { STARTER_TEMPLATES } from '../starterTemplates';
import { SERVICE_TYPES } from '../../../types/serviceTypes';
import { CDS_HOOK_TYPE_VALUES, isHookFiredByUi } from '../../../../../constants/cdsHookTypes';
import { isRuleDocument, validateRule, cardPlaceholders } from '../../builders/ruleModel';

describe('starter templates', () => {
  it('are complete wizard configs: a known type, a hook the UI fires, a valid rule document and a card', () => {
    const typeIds = Object.values(SERVICE_TYPES).map((t) => t.id);
    expect(STARTER_TEMPLATES.length).toBeGreaterThanOrEqual(6);
    for (const tpl of STARTER_TEMPLATES) {
      const c = tpl.config;
      expect(tpl.id).toBe(c.service_id.replace(/-check$/, ''));
      expect(c.service_id).toMatch(/^[a-z0-9-]+$/);
      expect(c.name).toBeTruthy();
      expect(typeIds).toContain(c.service_type);
      expect(c.service_type).toBe('rule-based');
      expect(CDS_HOOK_TYPE_VALUES).toContain(c.hook_type);
      expect(isHookFiredByUi(c.hook_type)).toBe(true);
      expect(isRuleDocument(c.conditions)).toBe(true);
      expect(validateRule(c.conditions), tpl.id).toEqual([]);
      expect(c.card.summary).toBeTruthy();
      expect(['info', 'warning', 'critical']).toContain(c.card.indicator);
    }
  });

  it('only put placeholders in card text that the rule can fill', () => {
    for (const tpl of STARTER_TEMPLATES) {
      const offered = cardPlaceholders(tpl.config.conditions);
      const used = `${tpl.config.card.summary} ${tpl.config.card.detail || ''}`.match(/\{[^{}]+\}/g) || [];
      for (const ph of used) expect(offered, `${tpl.id}: ${ph}`).toContain(ph);
    }
  });

  it('have distinct ids and service ids', () => {
    const ids = STARTER_TEMPLATES.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    const sids = STARTER_TEMPLATES.map((t) => t.config.service_id);
    expect(new Set(sids).size).toBe(sids.length);
  });
});
