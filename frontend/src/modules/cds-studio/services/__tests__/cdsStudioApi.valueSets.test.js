import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../../services/api', () => ({ default: { request: vi.fn() } }));

import api from '../../../../services/api';
import cdsStudioApi, { VALUE_SET_PAGE } from '../cdsStudioApi';

const row = (i) => ({ vs_id: `vs-${i}`, hapi_canonical_url: `http://x/ValueSet/vs-${i}` });

describe('listAllValueSets', () => {
  beforeEach(() => api.request.mockReset());

  it('never asks for more than the endpoint allows and pages until a short page', async () => {
    // B27: the wizard asked for limit=500; the endpoint caps at 200 and
    // answers 422, so the panel never resolved anything.
    api.request
      .mockResolvedValueOnce({ data: Array.from({ length: VALUE_SET_PAGE }, (_, i) => row(i)) })
      .mockResolvedValueOnce({ data: [row(VALUE_SET_PAGE)] });

    const all = await cdsStudioApi.listAllValueSets();

    expect(all).toHaveLength(VALUE_SET_PAGE + 1);
    const urls = api.request.mock.calls.map(([cfg]) => cfg.url);
    expect(urls).toEqual([
      `/api/cds-studio/value-sets?limit=${VALUE_SET_PAGE}&skip=0`,
      `/api/cds-studio/value-sets?limit=${VALUE_SET_PAGE}&skip=${VALUE_SET_PAGE}`,
    ]);
    for (const u of urls) expect(Number(new URL(u, 'http://h').searchParams.get('limit'))).toBeLessThanOrEqual(200);
  });

  it('returns the single page when the catalog is small', async () => {
    api.request.mockResolvedValueOnce({ data: [row(1)] });
    expect(await cdsStudioApi.listAllValueSets()).toEqual([row(1)]);
    expect(api.request).toHaveBeenCalledTimes(1);
  });
});
