import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../../services/api', () => ({ default: { request: vi.fn() } }));

import api from '../../../../services/api';
import cdsStudioApi from '../cdsStudioApi';

describe('compileRule', () => {
  beforeEach(() => api.request.mockReset());

  it('posts the rule to the compile endpoint with the backend field names', async () => {
    api.request.mockResolvedValueOnce({ data: { ok: true, cql: 'library X' } });
    const tree = [{ type: 'group', operator: 'AND', conditions: [] }];
    const res = await cdsStudioApi.compileRule({ serviceId: 'svc', hookType: 'order-select', conditions: tree, cardConfig: { summary: 's' } });
    expect(res).toEqual({ ok: true, cql: 'library X' });
    expect(api.request).toHaveBeenCalledWith({
      method: 'post',
      url: '/api/cds-visual-builder/rules/compile',
      data: { service_id: 'svc', hook_type: 'order-select', conditions: tree, card_config: { summary: 's' }, validate_on_hapi: false }
    });
  });

  it('defaults the service id and hook, and surfaces the server detail on failure', async () => {
    api.request.mockRejectedValueOnce({ response: { status: 422, data: { detail: 'bad rule' } } });
    await expect(cdsStudioApi.compileRule({ conditions: [] })).rejects.toThrow('bad rule');
    expect(api.request.mock.calls[0][0].data).toMatchObject({ service_id: 'preview', hook_type: 'patient-view', card_config: null });
  });
});
