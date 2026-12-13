import { CheckLeakedCC } from '../CheckLeakedCC';
import { findTool, parseToolArgs } from '../cliTools';
import { createCheckLeakedTools } from '../mcp/tools';
import type { SearchHistoryOverride, SearchHistorySettings } from '../types';

function fixture() {
  const requests: { url: URL; method: string; body?: Record<string, unknown> }[] = [];
  let reply: unknown = { save_history: false };
  const api = new CheckLeakedCC({
    apiKey: 'fixture',
    maxRetries: 0,
    fetch: async (input, init = {}) => {
      requests.push({
        url: new URL(String(input)),
        method: init.method || 'GET',
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      });
      return new Response(JSON.stringify(reply), { headers: { 'content-type': 'application/json' } });
    },
  });
  return { api, requests, respond: (data: unknown) => { reply = data; } };
}

test('settings require and confirm an explicit boolean, with no other fields on the wire', async () => {
  const { api, requests, respond } = fixture();
  for (const save_history of [true, false]) {
    const noisy = { save_history, unrelated: 'ignored' };
    respond(noisy);
    await expect(api.searchHistory.setSettings(noisy)).resolves.toEqual({ save_history });
    await expect(api.searchHistory.getSettings()).resolves.toEqual({ save_history });
    expect(requests.slice(-2)).toMatchObject([
      { method: 'POST', body: { save_history } },
      { method: 'GET', body: undefined },
    ]);
    expect(requests[requests.length - 2].body).toEqual({ save_history });
    expect(requests.every((r) => r.url.pathname === '/api/search_settings' && !r.url.search)).toBe(true);
  }
  for (const invalid of [null, {}, { save_history: 'false' }, Object.create({ save_history: true })]) {
    await expect(api.searchHistory.setSettings(invalid as SearchHistorySettings)).rejects.toThrow(TypeError);
  }
  expect(requests).toHaveLength(4);
  respond({ save_history: 'false' });
  await expect(api.searchHistory.getSettings()).rejects.toThrow(/Invalid/);
  respond({ save_history: true });
  await expect(api.searchHistory.setSettings({ save_history: false })).rejects.toThrow(/confirmed/);
});

test('a single opt-out survives serialization and leaves the next call unchanged', async () => {
  const { api, requests } = fixture();
  const once: SearchHistoryOverride = { save_history: false };
  await api.leakCheck('example.test', 'auto', once);
  await api.leakradar.domain.summary('example.test', once);
  await api.leakradar.domain.report('example.test', false, once);
  await api.leakradar.domain.list('example.test', 'employees', once);
  await api.leakradar.domain.subdomains('example.test', once);
  await api.leakradar.domain.urls('example.test', once);
  await api.leakradar.email.search('sample@example.test', once);
  await api.leakradar.advanced.search({}, once);
  await api.leakradar.raw.search({ q: 'example.test' }, once);
  for (const req of requests) {
    expect(req.url.searchParams.get('save_history')).toBe('false');
    expect(req.body?.save_history).toBeUndefined();
  }
  await api.dehashed('example.test', 'domain', once);
  await api.experimental('example.test', 'domain', once);
  for (const req of requests.slice(-2)) expect(req.body?.save_history).toBe(false);
  await api.leakCheck('example.test');
  expect(requests[requests.length - 1].url.searchParams.has('save_history')).toBe(false);
  expect(requests.some((r) => r.url.pathname.includes('search_settings'))).toBe(false);
  expect(() => api.leakCheck('example.test', 'auto', { save_history: true } as unknown as SearchHistoryOverride)).toThrow(TypeError);
});

test('CLI history consent accepts explicit false and refuses conflicting options', () => {
  const { api } = fixture();
  const tool = findTool(createCheckLeakedTools(api), 'search-history-manage')!;
  const parse = (...flags: string[]) => parseToolArgs(tool, ['set_settings', ...flags]).args;
  for (const flags of [['--save-history=false'], ['--no-save-history'], ['--save-history', 'false']]) {
    expect(parse(...flags)).toEqual({ action: 'set_settings', save_history: false });
  }
  expect(parse('--save-history=true').save_history).toBe(true);
  expect(() => parse('--save-history', '--no-save-history')).toThrow();
  expect(() => parse('--save-history', '--json', '{"save_history":false}')).toThrow();
  expect(() => parse('--save-history=invalid')).toThrow();
});
