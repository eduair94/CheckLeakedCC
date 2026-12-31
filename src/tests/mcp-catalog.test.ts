/**
 * The MCP tool catalog against a fake `fetch`: which route each tool and mode
 * reaches with which arguments, the refusals decided before any call, the
 * former tool names, and the plan-limit `upgrade` block.
 */
import { createHash } from 'crypto';
import { CheckLeakedCC } from '../CheckLeakedCC';
import { CheckLeakedValidationError } from '../errors';
import type { FetchLike } from '../http';
import { LEGACY_TOOLS, translateLegacyCall } from '../mcp/catalog/legacy';
import { matchLeakRadarRange } from '../mcp/catalog/search';
import { faqMatches, plainText } from '../mcp/catalog/site';
import { isPlanRefusal, mcpSiteLink } from '../mcp/catalog/upsell';
import { createCheckLeakedTools, createLegacyTools, runCheckLeakedTool, type CheckLeakedTool } from '../mcp/tools';

interface Call {
  method: string;
  url: URL;
  body: any;
  headers: Record<string, string>;
}

/** A client whose requests are recorded and answered by `answer(url)`. */
function harness(answer: (url: URL, method: string) => unknown = () => ({}), apiKey: string | undefined = 'k') {
  const calls: Call[] = [];
  const fetch: FetchLike = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = String(init.method || 'GET');
    calls.push({ method, url, body: init.body ? JSON.parse(String(init.body)) : undefined, headers: (init.headers || {}) as Record<string, string> });
    return new Response(JSON.stringify(answer(url, method)), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const api = new CheckLeakedCC(apiKey ? { apiKey, fetch, maxRetries: 0 } : { allowMissingApiKey: true, fetch, maxRetries: 0 });
  const tools = createCheckLeakedTools(api);
  const run = (name: string, args: Record<string, unknown> = {}) => runCheckLeakedTool(tools, name, args);
  const last = () => calls[calls.length - 1];
  return { api, tools, calls, run, last };
}

const path = (c: Call) => c.url.pathname.replace(/^\/api/, '');

describe('catalog shape', () => {
  const { tools } = harness();

  test('the 18 hosted tools plus checkleaked_wormgpt_ask, in hosted order', () => {
    expect(tools.map((t) => t.name)).toEqual([
      'checkleaked_site_info_get',
      'checkleaked_site_breach_search',
      'checkleaked_site_breach_get',
      'checkleaked_site_plans',
      'checkleaked_site_buy_plan',
      'checkleaked_site_purchase_status',
      'checkleaked_account_get',
      'checkleaked_leaks_search',
      'checkleaked_exposure_check',
      'checkleaked_hash_crack',
      'checkleaked_stealer_search',
      'checkleaked_stealer_files_search',
      'checkleaked_osint_lookup',
      'checkleaked_monitor_get',
      'checkleaked_monitor_update',
      'checkleaked_search_history_manage',
      'checkleaked_webhook_manage',
      'checkleaked_private_bot_manage',
      'checkleaked_wormgpt_ask',
    ]);
  });

  test('keyless tools are the site tools and the exposure check', () => {
    expect(tools.filter((t) => !t.requiresApiKey).map((t) => t.name)).toEqual([
      'checkleaked_site_info_get',
      'checkleaked_site_breach_search',
      'checkleaked_site_breach_get',
      'checkleaked_site_plans',
      'checkleaked_site_buy_plan',
      'checkleaked_site_purchase_status',
      'checkleaked_exposure_check',
    ]);
  });

  test('every description names when to use the tool and every required key exists', () => {
    for (const t of tools) {
      expect(t.description.length).toBeGreaterThan(80);
      for (const r of t.inputSchema.required || []) expect(t.inputSchema.properties[r]).toBeDefined();
    }
  });
});

describe('routes and arguments', () => {
  test('leaks_search maps each source and renamed type onto its route', async () => {
    const h = harness();
    await h.run('checkleaked_leaks_search', { query: 'a@b.com' });
    expect(path(h.last())).toBe('/leak_check');
    expect(Object.fromEntries(h.last().url.searchParams)).toEqual({ check: 'a@b.com', type: 'auto' });
    await h.run('checkleaked_leaks_search', { query: 'abc123', type: 'password_hash' });
    expect(h.last().url.searchParams.get('type')).toBe('phash');
    await h.run('checkleaked_leaks_search', { query: 'example.com', type: 'domain', page: 2, order: 'desc' });
    expect(Object.fromEntries(h.last().url.searchParams)).toEqual({ check: 'example.com', type: 'domain', page: '2', order: 'desc' });
    await h.run('checkleaked_leaks_search', { query: 'john smith', source: 'dehashed', type: 'name', page: 2 });
    expect([h.last().method, path(h.last()), h.last().body]).toEqual(['POST', '/dehashed', { entry: 'john smith', type: 'name', page: 2 }]);
    await h.run('checkleaked_leaks_search', { query: 'john', source: 'snusbase', type: 'email_prefix' });
    expect([path(h.last()), h.last().body]).toEqual(['/experimental', { entry: 'john', type: 'mass' }]);
  });

  test('leaks_search refuses contradictory arguments before any call', async () => {
    const h = harness();
    await expect(h.run('checkleaked_leaks_search', { query: 'john smith', source: 'dehashed' })).rejects.toThrow(/type is required for source=dehashed/);
    await expect(h.run('checkleaked_leaks_search', { query: 'john', source: 'snusbase', type: 'vin' })).rejects.toThrow(/not searchable in source=snusbase/);
    await expect(h.run('checkleaked_leaks_search', { query: 'a@b.com', page: 11 })).rejects.toBeInstanceOf(CheckLeakedValidationError);
    await expect(h.run('checkleaked_leaks_search', { query: 'john', source: 'snusbase', type: 'username', page: 2 })).rejects.toThrow(/page applies to/);
    await expect(h.run('checkleaked_leaks_search', { query: 'john', source: 'dehashed', type: 'username', order: 'desc' })).rejects.toThrow(/order applies to/);
    expect(h.calls).toHaveLength(0);
  });

  test('exposure_check hashes locally and sends only a prefix', async () => {
    const sha1 = createHash('sha1').update('hunter2').digest('hex').toUpperCase();
    const h = harness((url) =>
      url.pathname.includes('/public/pwned/range/') ? { success: true, results: [{ suffix: sha1.slice(5), count: 7 }] } : { found: 1, sources: ['X'], fields: ['email'] },
    );
    const pw: any = await h.run('checkleaked_exposure_check', { password: 'hunter2' });
    expect(pw).toMatchObject({ pwned: true, count: 7, prefix: sha1.slice(0, 5), corpus: 'hibp' });
    expect(h.last().url.pathname).toBe(`/api/public/pwned/range/${sha1.slice(0, 5)}`);
    expect(JSON.stringify(h.calls)).not.toContain('hunter2');
    const em: any = await h.run('checkleaked_exposure_check', { email: 'A@B.com ' });
    expect(h.last().body.hash).toHaveLength(24);
    expect(em.note).toMatch(/k-anonymity/);
    await expect(h.run('checkleaked_exposure_check', { email: 'a@b.com', password: 'x' })).rejects.toThrow(/exactly one/);
  });

  test('exposure_check works without an api key', async () => {
    const h = harness(() => ({ success: true, results: [] }), undefined);
    await expect(h.run('checkleaked_exposure_check', { password: 'x' })).resolves.toMatchObject({ pwned: false, count: 0 });
    expect(h.last().headers['api-key']).toBeUndefined();
  });

  test('stealer_search modes reach their routes', async () => {
    const h = harness();
    await h.run('checkleaked_stealer_search', { query: 'a@b.com' });
    expect([path(h.last()), h.last().body]).toEqual(['/stealer', { query: 'a@b.com' }]);
    await h.run('checkleaked_stealer_search', { mode: 'credentials', query: 'bob', is_email: false, page: 2 });
    expect([path(h.last()), h.last().body]).toEqual(['/leakradar/search/email', { email: 'bob', is_email: false, page: 2 }]);
    await h.run('checkleaked_stealer_search', { mode: 'filters', url_domain: ['x.com'], force_and: true });
    expect([path(h.last()), h.last().body]).toEqual(['/leakradar/search/advanced', { url_domain: ['x.com'], force_and: true }]);
    await h.run('checkleaked_stealer_search', { mode: 'domain', domain: 'x.com', light: true });
    expect([path(h.last()), h.last().url.search]).toEqual(['/leakradar/domain/summary', '?domain=x.com&light=true']);
    await h.run('checkleaked_stealer_search', { mode: 'unlock', task_id: 't/1' });
    expect(h.last().url.pathname).toBe('/api/leakradar/tasks/t%2F1');
    await h.run('checkleaked_stealer_search', { mode: 'unlock', leak_ids: ['1', '2'] });
    expect([path(h.last()), h.last().body]).toEqual(['/leakradar/unlock', { leak_ids: ['1', '2'] }]);
    await expect(h.run('checkleaked_stealer_search', { mode: 'unlock' })).rejects.toThrow(/either leak_ids/);
    await expect(h.run('checkleaked_stealer_search', { mode: 'unlock', leak_ids: [] })).rejects.toThrow(/at least 1/);
  });

  test('stealer_files_search keeps the lines options off the forwarded body', async () => {
    const h = harness();
    await h.run('checkleaked_stealer_files_search', { q: 'pass', max_hits: 5, categories: ['stealer-logs'] });
    expect([path(h.last()), h.last().url.search, h.last().body]).toEqual(['/leakradar/search/raw/lines', '?max_hits=5', { q: 'pass', categories: ['stealer-logs'] }]);
    await h.run('checkleaked_stealer_files_search', { mode: 'read', container_id: 3, entry_path: 'a/b.txt', seq: 0, auto_unlock: false });
    expect(Object.fromEntries(h.last().url.searchParams)).toEqual({ container_id: '3', entry_path: 'a/b.txt', seq: '0', auto_unlock: 'false' });
    await expect(h.run('checkleaked_stealer_files_search', { mode: 'blocks', q: 'x', page_size: 60 })).rejects.toThrow(/up to 50/);
  });

  test('osint_lookup kinds, name on the open site route', async () => {
    const h = harness();
    await h.run('checkleaked_osint_lookup', { kind: 'ip' });
    expect([path(h.last()), h.last().url.search]).toEqual(['/ip', '']);
    await h.run('checkleaked_osint_lookup', { kind: 'whois', value: ' x.com ' });
    expect(h.last().url.searchParams.get('domain')).toBe('x.com');
    await h.run('checkleaked_osint_lookup', { kind: 'darkweb', author: 'bob', page_size: 10 });
    expect([path(h.last()), h.last().body]).toEqual(['/leakradar/dark-web/search', { author: 'bob', page_size: 10 }]);
    await h.run('checkleaked_osint_lookup', { kind: 'name', value: 'Ana', lang: 'es' });
    expect(h.last().url.origin + h.last().url.pathname).toBe('https://checkleaked.cc/api/name/insight');
    await expect(h.run('checkleaked_osint_lookup', { kind: 'google', value: 'not-an-email' })).rejects.toThrow(/Gmail/);
  });

  test('monitor_get lists both indices and survives one failing', async () => {
    const h = harness((url) => (url.pathname.includes('/tracking/leakradar/') ? { error: 'Tracking its not allowed for your current role: free' } : url.pathname.endsWith('/limit') ? { limit: 3, total: 1 } : [{ entry: 'a@b.com' }]));
    const out: any = await h.run('checkleaked_monitor_get');
    expect(out.leakcheck).toEqual({ limit: 3, total: 1, entries: [{ entry: 'a@b.com' }] });
    expect(out.leakradar.error).toMatch(/not allowed/);
    await expect(h.run('checkleaked_monitor_get', { index: 'all', entry: 'x' })).rejects.toThrow(/list-only|only lists/);
    await expect(h.run('checkleaked_monitor_update', { action: 'add', index: 'leakradar', entry: 'a@b.com', type: 'email' })).rejects.toThrow(/cannot be monitored/);
  });

  test('search_history_manage reads and changes only the API history preference', async () => {
    const tool = 'checkleaked_search_history_manage';
    const replies = [false, true, false];
    const h = harness(() => ({ save_history: replies.shift() }));
    await expect(h.run(tool, { action: 'get_settings' })).resolves.toMatchObject({ save_history: false });
    expect([h.last().method, path(h.last()), h.last().body]).toEqual(['GET', '/search_settings', undefined]);
    for (const save_history of [true, false]) {
      await h.run(tool, { action: 'set_settings', save_history });
      expect([h.last().method, path(h.last()), h.last().body]).toEqual(['POST', '/search_settings', { save_history }]);
    }
    expect(h.calls).toHaveLength(3);
  });

  test('history consent requires a literal boolean and an explicit action before making any request', async () => {
    const tool = 'checkleaked_search_history_manage';
    const h = harness();
    for (const save_history of [undefined, null, 0, 1, 'false', 'true', {}, []]) {
      await expect(h.run(tool, { action: 'set_settings', save_history })).rejects.toThrow(/save_history/);
    }
    for (const args of [{}, { action: 'invalid' }, { action: 'clear', save_history: false },
      { action: 'clear', id: 1 }, { action: 'get_settings', engine: 'leakcheck' },
      { action: 'set_settings', save_history: true, query: 'ignored' }, { action: 'get_settings', save_history: true }]) {
      await expect(h.run(tool, args)).rejects.toBeInstanceOf(CheckLeakedValidationError);
    }
    await expect(h.run(tool, Object.create({ action: 'clear' }))).rejects.toThrow(/action/);
    await expect(h.run(tool, Object.assign(Object.create({ save_history: true }), { action: 'set_settings' }))).rejects.toThrow(/save_history/);
    expect(h.calls).toHaveLength(0);
  });

  test('one-request history opt-outs do not change API settings', async () => {
    const h = harness();
    const query = 'sample@example.test';
    await h.run('checkleaked_leaks_search', { query, save_history: false });
    expect(h.last().url.searchParams.get('save_history')).toBe('false');
    for (const source of ['dehashed', 'snusbase']) {
      await h.run('checkleaked_leaks_search', { source, query, type: 'email', save_history: false });
      expect(h.last().body.save_history).toBe(false);
    }
    expect(h.calls).toHaveLength(3);
    expect(h.calls.some(c => path(c) === '/search_settings')).toBe(false);
  });

  test('eligible LeakRadar tools and their aliases keep the opt-out out of forwarded bodies', async () => {
    const h = harness();
    const calls: [string, Record<string, unknown>][] = [
      ['checkleaked_stealer_search', { mode: 'credentials', query: 'sample@example.test' }],
      ['checkleaked_stealer_search', { mode: 'domain', domain: 'example.test' }],
      ['checkleaked_stealer_search', { mode: 'filters', url_domain: ['example.test'] }],
      ['checkleaked_stealer_files_search', { mode: 'blocks', q: 'example.test' }],
      ['checkleaked_leakradar_email_search', { email: 'sample@example.test' }],
      ['checkleaked_leakradar_search', { mode: 'domain_summary', domain: 'example.test' }],
      ['checkleaked_leakradar_advanced_search', { filters: { url_domain: 'example.test' } }],
    ];
    for (const [tool, params] of calls) {
      await h.run(tool, { ...params, save_history: false });
      expect(h.last().url.searchParams.get('save_history')).toBe('false');
      expect(h.last().body?.save_history).toBeUndefined();
    }
    await h.api.mcp.runTool('checkleaked_leakradar_domain_list', { domain: 'example.test', save_history: false });
    expect(h.last().url.searchParams.get('save_history')).toBe('false');
    expect(h.calls).toHaveLength(calls.length + 1);
  });

  test('search tools cannot opt users in or accept a veto for an unsupported mode', async () => {
    const h = harness();
    for (const save_history of [true, 'false', null, 0]) {
      await expect(h.run('checkleaked_leaks_search', { query: 'sample@example.test', save_history })).rejects.toThrow(/save_history/);
    }
    for (const mode of ['sites', 'unlock']) {
      await expect(h.run('checkleaked_stealer_search', { mode, save_history: false })).rejects.toThrow(/save_history/);
    }
    for (const mode of ['lines', 'read', 'parts']) {
      await expect(h.run('checkleaked_stealer_files_search', { mode, save_history: false })).rejects.toThrow(/save_history/);
    }
    expect(h.calls).toHaveLength(0);
  });

  test('search_history_manage: list, get, clear', async () => {
    const h = harness();
    await h.run('checkleaked_search_history_manage', { action: 'list', entry: 'gmail', page_size: 5 });
    expect([path(h.last()), h.last().url.search]).toEqual(['/search_history', '?entry=gmail&page_size=5']);
    await h.run('checkleaked_search_history_manage', { action: 'get', id: 9 });
    expect(path(h.last())).toBe('/search_history/9');
    await h.run('checkleaked_search_history_manage', { action: 'clear' });
    expect([h.last().method, path(h.last())]).toEqual(['POST', '/search_history/clear']);
  });

  test('search_history_manage: the Dehashed and Snusbase lists and stored results', async () => {
    const h = harness();
    const at = () => [path(h.last()), h.last().url.search];
    await h.run('checkleaked_search_history_manage', { action: 'list', engine: 'dehashed', entry: 'b.co', page: 2 });
    expect(at()).toEqual(['/search_history/dehashed', '?entry=b.co&page=2']);
    await h.run('checkleaked_search_history_manage', { action: 'get', engine: 'dehashed', query: 'a@b.co', result_page: 3 });
    expect(at()).toEqual(['/search_history/dehashed/result', '?query=a%40b.co&result_page=3']);
    await h.run('checkleaked_search_history_manage', { action: 'list', engine: 'snusbase' });
    expect(at()).toEqual(['/search_history/experimental', '']);
    await h.run('checkleaked_search_history_manage', { action: 'get', engine: 'snusbase', query: 'bob', search_type: 'username', wildcard: true });
    expect(at()).toEqual(['/search_history/experimental/result', '?query=bob&type=username&wildcard=true']);
    await h.run('checkleaked_search_history_manage', { action: 'clear', engine: 'snusbase' });
    expect([h.last().method, path(h.last())]).toEqual(['POST', '/search_history/clear']);
    const before = h.calls.length;
    await expect(h.run('checkleaked_search_history_manage', { action: 'get', engine: 'dehashed' })).rejects.toThrow(/query/);
    await expect(h.run('checkleaked_search_history_manage', { action: 'get', engine: 'snusbase', query: 'bob' })).rejects.toThrow(/search_type/);
    expect(h.calls.length).toBe(before);
  });

  test('client.searchHistory reaches the same routes', async () => {
    const h = harness();
    const at = () => [h.last().method, path(h.last()), h.last().url.search];
    await h.api.searchHistory.list({ entry: 'gmail', pageSize: 5 });
    expect(at()).toEqual(['GET', '/search_history', '?page_size=5&entry=gmail']);
    await h.api.searchHistory.get(9);
    expect(at()).toEqual(['GET', '/search_history/9', '']);
    await h.api.searchHistory.dehashed.list({ page: 2 });
    expect(at()).toEqual(['GET', '/search_history/dehashed', '?page=2']);
    await h.api.searchHistory.dehashed.get('a@b.co');
    expect(at()).toEqual(['GET', '/search_history/dehashed/result', '?query=a%40b.co&result_page=1']);
    await h.api.searchHistory.experimental.list();
    expect(at()).toEqual(['GET', '/search_history/experimental', '']);
    await h.api.searchHistory.experimental.get('bob', 'username', true);
    expect(at()).toEqual(['GET', '/search_history/experimental/result', '?query=bob&type=username&wildcard=true']);
    await h.api.searchHistory.clear();
    expect(at()).toEqual(['POST', '/search_history/clear', '']);
  });

  test('site tools shape the open routes and need no key', async () => {
    const h = harness(
      (url) =>
        url.pathname.endsWith('/breaches')
          ? { total: 1, items: [{ Name: 'Adobe', PwnCount: 5, Description: '<a href="#">Big</a> &amp; old' }] }
          : url.pathname.endsWith('/plans')
            ? [{ role: 'pro', name: 'Pro', types: 'email,domain', lookups: 100 }]
            : {},
      undefined,
    );
    const list: any = await h.run('checkleaked_site_breach_search', { query: ' adobe ', lang: 'es' });
    expect(h.last().body).toEqual({ page: 1, itemsPerPage: 10, search: 'adobe' });
    expect(h.last().url.searchParams.get('lang')).toBe('es');
    expect(list.items[0]).toMatchObject({ name: 'Adobe', accounts: 5, summary: 'Big & old', url: 'https://checkleaked.cc/breaches/Adobe' });
    const plans: any = await h.run('checkleaked_site_info_get', { topic: 'plans' });
    expect(plans.plans[0]).toMatchObject({ plan: 'pro', searchTypes: ['email', 'domain'], lookupsPerDay: 100 });
    expect(plans.pricingPage).toContain('utm_source=mcp');
    expect(h.calls.every((c) => c.headers['api-key'] === undefined)).toBe(true);
  });

  test('about still lists the pages when the stats route fails', async () => {
    const h = harness(() => ({ error: 'down' }));
    const about: any = await h.run('checkleaked_site_info_get');
    expect(about.stats).toBeNull();
    expect(about.pages.length).toBeGreaterThan(5);
  });
});

describe('former tool names', () => {
  test('every alias points at a listed tool', () => {
    const { tools } = harness();
    const listed = new Set(tools.map((t) => t.name));
    for (const name of Object.keys(LEGACY_TOOLS)) {
      // The one old name that a listed tool took over.
      expect(listed.has(name)).toBe(name === 'checkleaked_site_plans');
      expect(listed.has(translateLegacyCall(name, {})!.name)).toBe(true);
    }
  });

  test('old calls mean what they meant', () => {
    expect(translateLegacyCall('checkleaked_leak_check', { check: 'bob', type: 'login' })).toEqual({ name: 'checkleaked_leaks_search', arguments: { query: 'bob', type: 'username', source: 'leakcheck' } });
    expect(translateLegacyCall('checkleaked_experimental', { entry: 'john', type: 'mass', loadAll: true })!.arguments).toMatchObject({ query: 'john', type: 'email_prefix', source: 'snusbase' });
    expect(translateLegacyCall('checkleaked_tracking_new', { entry: 'x.com', type: 'domain', monitor: 'leakradar' })!.arguments).toEqual({ entry: 'x.com', type: 'domain', index: 'leakradar', action: 'add' });
    expect(translateLegacyCall('checkleaked_leakradar_advanced_search', { filters: { url_domain: 'x.com', password_strength: 'weak' }, page_size: 100 })!.arguments).toEqual({
      url_domain: ['x.com'],
      password_strength: 'weak',
      page_size: 50,
      mode: 'filters',
    });
    expect(translateLegacyCall('checkleaked_leakradar_search', { mode: 'dark_web', query: 'acme' })).toEqual({ name: 'checkleaked_osint_lookup', arguments: { kind: 'darkweb', value: 'acme' } });
    expect(translateLegacyCall('checkleaked_breaches_search', { search: 'adobe', itemsPerPage: 100 })!.arguments).toEqual({ query: 'adobe', itemsPerPage: 50 });
    expect(translateLegacyCall('checkleaked_wormgpt_models', { junk: 1 })).toEqual({ name: 'checkleaked_wormgpt_ask', arguments: { mode: 'models' } });
    expect(translateLegacyCall('checkleaked_not_a_tool', {})).toBeNull();
  });

  test('an old name runs through runCheckLeakedTool and api.mcp.runTool', async () => {
    const h = harness();
    await h.run('checkleaked_leak_check', { check: 'bob', type: 'login' });
    expect(Object.fromEntries(h.last().url.searchParams)).toEqual({ check: 'bob', type: 'username' });
    await h.api.mcp.runTool('checkleaked_ping');
    expect(path(h.last())).toBe('/valid');
    await h.api.mcp.runTool('checkleaked_leakradar_domain_list', { domain: 'x.com' });
    expect(path(h.last())).toContain('/leakradar/domain/x.com');
  });

  test('aliases follow the filters: no way around an excluded tool', () => {
    const { api } = harness();
    const tools = createCheckLeakedTools(api, { exclude: ['checkleaked_leaks_search'] });
    const legacy = createLegacyTools(api, tools, { exclude: ['checkleaked_leaks_search'] }).map((t: CheckLeakedTool) => t.name);
    expect(legacy).not.toContain('checkleaked_leak_check');
    expect(legacy).toContain('checkleaked_ping');
    const only = createCheckLeakedTools(api, { include: ['checkleaked_leaks_search'] });
    expect(createLegacyTools(api, only, { include: ['checkleaked_leaks_search'] }).map((t) => t.name)).toEqual(['checkleaked_leak_check', 'checkleaked_dehashed', 'checkleaked_experimental']);
    expect(createLegacyTools(api, tools, { exclude: ['checkleaked_leaks_search', 'checkleaked_ping'] }).map((t) => t.name)).not.toContain('checkleaked_ping');
    const readOnly = createLegacyTools(api, createCheckLeakedTools(api, { readOnly: true }), { readOnly: true });
    expect(readOnly.every((t) => t.annotations.readOnlyHint)).toBe(true);
  });

  test('the stdio server lists 19 tools and still answers old names', async () => {
    const h = harness(() => ({ plan: 'pro' }));
    const server = h.api.mcp.createServer();
    const list: any = await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(list.result.tools).toHaveLength(19);
    const r: any = await server.handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'checkleaked_verify_auth', arguments: {} } });
    expect(r.result.isError).toBe(false);
    expect(JSON.parse(r.result.content[0].text)).toEqual({ plan: 'pro' });
  });
});

describe('plan limits say how to raise them', () => {
  test('a plan refusal carries the upgrade block, other errors do not', async () => {
    const h = harness((url) => (url.pathname.endsWith('/leak_check') ? { error: 'Max number of checks reached' } : { error: 'bad input' }));
    const server = h.api.mcp.createServer();
    const call = async (name: string, args: Record<string, unknown>) =>
      JSON.parse(((await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })) as any).result.content[0].text);
    const limited = await call('checkleaked_leaks_search', { query: 'a@b.com' });
    expect(limited.upgrade.pricing).toBe(mcpSiteLink('/pricing', 'plan-limit'));
    const other = await call('checkleaked_hash_crack', { hash: 'a'.repeat(32) });
    expect(other.upgrade).toBeUndefined();
  });

  test('isPlanRefusal matches the API texts', () => {
    expect(isPlanRefusal('Your plan does not include phone searches. Upgrade to Plus')).toBe(true);
    expect(isPlanRefusal('plan_required')).toBe(true);
    expect(isPlanRefusal('Invalid email')).toBe(false);
  });
});

describe('pure helpers', () => {
  test('matchLeakRadarRange accepts suffix or full hash rows', () => {
    const full = 'ABCDE' + '1'.repeat(35);
    expect(matchLeakRadarRange({ hashes: [{ suffix: '1'.repeat(35), count: 2 }] }, full)).toEqual({ pwned: true, count: 2 });
    expect(matchLeakRadarRange({ items: [{ hash: full.toLowerCase(), occurrences: '3' }] }, full)).toEqual({ pwned: true, count: 3 });
    expect(matchLeakRadarRange(null, full)).toEqual({ pwned: false, count: 0 });
  });

  test('plainText and faqMatches', () => {
    expect(plainText('<b>a</b>&nbsp;&amp; b')).toBe('a & b');
    const items = [
      { q: 'How do payments work?', a: 'Crypto and card' },
      { q: 'API key', a: 'Find your api key on botLinks' },
    ];
    expect(faqMatches(items, 'where is my api key')[0].q).toBe('API key');
    expect(faqMatches(items)).toHaveLength(2);
  });
});
