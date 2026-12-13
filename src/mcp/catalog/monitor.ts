/**
 * Monitoring and the saved search history (hosted server: `tools/monitor.ts`).
 * CheckLeaked re-checks a saved value on a schedule and records a snapshot
 * whenever new results appear. Two indices run monitors, each with its own
 * slots, routes and entry types (`tracking/…` and `tracking/leakradar/…`).
 */
import type { CheckLeakedCC } from '../../CheckLeakedCC';
import { CheckLeakedError } from '../../errors';
import { bool, destructive, input, int, oneOf, readOnly, refuse, routes, str, type Routes, type ToolDef } from './shared';

export const MONITOR_INDICES = ['leakcheck', 'leakradar'] as const;
type MonitorIndex = (typeof MONITOR_INDICES)[number];

const MONITOR_TYPES: Record<MonitorIndex, readonly string[]> = {
  // The API accepts exactly these; a username is tracked as `login`.
  leakcheck: ['email', 'login', 'domain'],
  leakradar: ['domain', 'raw'],
};
const ALL_MONITOR_TYPES = ['email', 'login', 'domain', 'raw'] as const;

/**
 * My Searches has one list per engine. `snusbase` is the name the other tools
 * use (checkleaked_leaks_search source=snusbase); the API and the site call it
 * Experimental.
 */
export const HISTORY_ENGINES = ['leakcheck', 'dehashed', 'snusbase'] as const;
const HISTORY_ROUTES: Record<(typeof HISTORY_ENGINES)[number], string> = {
  leakcheck: 'search_history',
  dehashed: 'search_history/dehashed',
  snusbase: 'search_history/experimental',
};

const base = (index: MonitorIndex) => (index === 'leakradar' ? 'tracking/leakradar' : 'tracking');

const typeArg = oneOf(ALL_MONITOR_TYPES, 'Entry type. leakcheck: email, login (a username) or domain. leakradar: domain or raw (a keyword found inside raw stealer logs)');

function checkType(tool: string, index: MonitorIndex, type: string | undefined): void {
  if (!type) refuse(tool, `type is required: one of ${MONITOR_TYPES[index].join(', ')}`);
  if (!MONITOR_TYPES[index].includes(type)) refuse(tool, `type=${type} cannot be monitored in index=${index}; use one of ${MONITOR_TYPES[index].join(', ')}`);
}

/** One index's slots and entries, or the reason it could not be read. */
async function readIndex(r: Routes, index: MonitorIndex): Promise<Record<string, unknown>> {
  try {
    const [limit, entries] = await Promise.all([r.get<Record<string, unknown>>(`${base(index)}/limit`), r.get(`${base(index)}/user`)]);
    return { ...limit, entries };
  } catch (err) {
    if (err instanceof CheckLeakedError) return { error: err.message };
    throw err;
  }
}

export function monitorTools(api: CheckLeakedCC): ToolDef[] {
  const r = routes(api);
  return [
    {
      name: 'checkleaked_monitor_get',
      description:
        "Read the account's monitors (values CheckLeaked re-checks on a schedule, recording a snapshot when new results appear). Three reads, chosen by the arguments given: none = every monitored value with the plan's slots, per index { limit, total, entries: [{ entry, type, email_unique_id, ... }] }; `entry` + `type` (as the monitor was added) = that monitor's snapshots [{ id, date, found, changes }]; `snapshot_id` (an id from that list) = the full breach result stored at that check. leakcheck monitors watch breach dumps for an email, login or domain; leakradar monitors watch stealer logs for a domain or raw keyword. Read it before checkleaked_monitor_update (is a slot free? which email_unique_id to remove?). No credits.",
      inputSchema: input({
        index: oneOf([...MONITOR_INDICES, 'all'], 'leakcheck, leakradar or all. Listing defaults to all; snapshots and snapshot_id default to leakcheck (all is list-only)'),
        entry: str('The monitored value, to list its snapshots (with `type`)', { minLength: 1 }),
        type: typeArg,
        snapshot_id: { type: ['string', 'integer'], description: "A snapshot id, to read that check's full result" },
      }),
      annotations: readOnly('Monitors, slots and snapshots'),
      handler: async ({ index, entry, type, snapshot_id }) => {
        const tool = 'checkleaked_monitor_get';
        if (snapshot_id !== undefined || entry !== undefined) {
          if (index === 'all') refuse(tool, 'index=all only lists monitors; give leakcheck or leakradar to read snapshots');
          const one: MonitorIndex = index ?? 'leakcheck';
          if (snapshot_id !== undefined) return r.get(`${base(one)}/history/${encodeURIComponent(String(snapshot_id))}`);
          checkType(tool, one, type);
          return r.post(`${base(one)}/history`, { entry, type });
        }
        const wanted: MonitorIndex[] = !index || index === 'all' ? [...MONITOR_INDICES] : [index];
        const read = await Promise.all(wanted.map((i) => readIndex(r, i)));
        // One index failing (e.g. a plan without LeakRadar monitors) still shows the other.
        if (read.every((d) => 'error' in d)) {
          const reason = read.map((d, n) => `${wanted[n]}: ${d.error}`).join('; ');
          throw new CheckLeakedError(`monitors unavailable (${reason})`);
        }
        return Object.fromEntries(wanted.map((i, n) => [i, read[n]]));
      },
    },
    {
      name: 'checkleaked_monitor_update',
      description:
        "Start or stop monitoring a value. action=add saves `entry` + `type` and uses one of the plan's slots (check free slots with checkleaked_monitor_get); every new finding becomes a history snapshot and is delivered to the account's webhook if one is set (checkleaked_webhook_manage). action=remove stops ONE monitor by its `email_unique_id` from checkleaked_monitor_get (not the numeric id) and frees its slot; its past snapshots stay readable but stop updating. For a one-off search use checkleaked_leaks_search instead.",
      inputSchema: input(
        {
          action: oneOf(['add', 'remove'], 'add a monitor, or remove one'),
          index: oneOf(MONITOR_INDICES, 'leakcheck (default) = breach-dump monitors for an email, login or domain; leakradar = stealer-log monitors for a domain or a raw keyword'),
          entry: str('add: the value to monitor (email, login, domain or raw keyword)', { minLength: 4 }),
          type: typeArg,
          email_unique_id: str('remove: the monitor email_unique_id, as listed by checkleaked_monitor_get', { minLength: 1 }),
        },
        ['action'],
      ),
      annotations: destructive('Add or remove a monitor'),
      handler: async ({ action, index = 'leakcheck', entry, type, email_unique_id }) => {
        const tool = 'checkleaked_monitor_update';
        if (action === 'remove') {
          // The API reads `email_unique_id` and silently does nothing without it.
          if (!email_unique_id) refuse(tool, 'action=remove needs email_unique_id (from checkleaked_monitor_get)');
          return r.post(`${base(index)}/delete`, { email_unique_id });
        }
        if (!entry) refuse(tool, 'action=add needs `entry`');
        checkType(tool, index, type);
        return r.post(`${base(index)}/new`, { entry, type });
      },
    },
    {
      name: 'checkleaked_search_history_manage',
      description:
        "Manage My Searches on checkleaked.cc. The shared query and latest result are stored either way. Only searches linked to your account appear in its history. Reading history uses no credits. " +
        'action=get_settings reads the API and MCP history preference, off by default. Only on explicit user request, use action=set_settings with boolean `save_history` to link future eligible API and MCP searches (true) or stop linking them (false). Existing history and website and bot preferences are unchanged. Never use clear to disable history. ' +
        'engine=leakcheck: action=list { items: [{ id, date, type, entry, found, foundWithPass }], pagination: { page, pageSize, rowCount, pageCount } }; action=get needs `id` from the list, returns { id, date, type, entry, result } masked for the current plan. ' +
        'engine=dehashed (Pro): action=list { engine, items: [{ query, pages, total, date }], pagination }; action=get needs `query` and optionally `result_page` (one of the item\'s `pages`, default 1), returns { engine, query, result_page, date, result }. ' +
        "engine=snusbase (the site's Experimental search, Pro): action=list { engine, items: [{ query, type, wildcard, total, date }], pagination }; action=get needs `query` and `search_type` (the item's `type`) and the item's `wildcard`, returns { engine, query, type, wildcard, date, result }. " +
        'action=list filters by substring with `entry`. action=clear deletes the WHOLE history of every engine, with the IP address and user agent stored with each; irreversible, `engine` is ignored. Monitors are separate (checkleaked_monitor_get / checkleaked_monitor_update).',
      inputSchema: input(
        {
          action: oneOf(['list', 'get', 'get_settings', 'set_settings', 'clear'], 'List or read saved results, read or change the API history preference, or clear history'),
          save_history: bool('Required only for set_settings. Link future eligible API searches to My Searches (true) or leave them unlinked (false).'),
          engine: oneOf(HISTORY_ENGINES, "leakcheck (default), dehashed or snusbase (the site's Experimental search); dehashed and snusbase need a Pro plan"),
          id: int('get, engine=leakcheck: the search id from action=list', { minimum: 1 }),
          query: str('get, engine=dehashed or snusbase: the item\'s `query` from action=list', { minLength: 1, maxLength: 320 }),
          result_page: int('get, engine=dehashed: one of the item\'s `pages` (default 1)', { minimum: 1 }),
          search_type: str('get, engine=snusbase: the item\'s `type` (email, username, ...)', { minLength: 2, maxLength: 30 }),
          wildcard: bool('get, engine=snusbase: the item\'s `wildcard` (default false)'),
          entry: str('list: only searches whose value contains this text', { minLength: 1, maxLength: 320 }),
          page: int('list: 1-based page (default 1)', { minimum: 1 }),
          page_size: int('list: searches per page, max 100 (default 20)', { minimum: 1, maximum: 100 }),
        },
        ['action'],
      ),
      annotations: destructive('Saved search history'),
      handler: async ({ action, save_history, ...fields }) => {
        const tool = 'checkleaked_search_history_manage';
        if ((action === 'get_settings' || action === 'set_settings') && Object.values(fields).some((v) => v !== undefined)) {
          refuse(tool, 'Preferences apply across engines. Omit search fields.');
        }
        if (action === 'set_settings') {
          if (typeof save_history !== 'boolean') refuse(tool, 'action=set_settings needs an explicit boolean `save_history`');
          return api.searchHistory.setSettings({ save_history });
        }
        if (save_history !== undefined) refuse(tool, '`save_history` only applies to action=set_settings');
        if (action === 'get_settings') return api.searchHistory.getSettings();
        if (action === 'clear') {
          if (Object.entries(fields).some(([key, v]) => key !== 'engine' && v !== undefined)) {
            refuse(tool, 'Clear removes all history. Omit individual search fields.');
          }
          return r.post('search_history/clear', {});
        }
        const { engine = 'leakcheck', id, query, result_page, search_type, wildcard, entry, page, page_size } = fields;
        if (action !== 'list' && action !== 'get') refuse(tool, 'Unknown history action');
        const route = HISTORY_ROUTES[engine as (typeof HISTORY_ENGINES)[number]] || HISTORY_ROUTES.leakcheck;
        if (action === 'get') {
          if (engine === 'leakcheck') {
            if (id === undefined) refuse(tool, 'action=get needs `id` (from action=list)');
            return r.get(`search_history/${id}`);
          }
          if (!query) refuse(tool, `action=get with engine=${engine} needs \`query\` (from action=list)`);
          if (engine === 'dehashed') return r.get(`${route}/result`, { query, result_page });
          if (!search_type) refuse(tool, "action=get with engine=snusbase needs `search_type` (the item's `type` from action=list)");
          return r.get(`${route}/result`, { query, type: search_type, wildcard: wildcard ? 'true' : undefined });
        }
        return r.get(route, { entry, page, page_size });
      },
    },
  ];
}
