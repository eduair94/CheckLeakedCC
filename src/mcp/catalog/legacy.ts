/**
 * Tool names of earlier releases, kept callable. SDK 2.x listed 52 tools; the
 * hosted server went 47 -> 21 (3.x) -> 15 (4.0), and this catalog follows it.
 * Old names are not listed, so new clients only see the current set, but a
 * saved prompt, a cached tool list or an automation that names an old tool
 * keeps working: its call is rewritten to the tool that replaced it, with the
 * old arguments mapped onto the new ones (renamed enum values included).
 *
 * A few SDK 2.x tools have no counterpart in the hosted set; they stay as
 * hidden tools with their old behaviour (`legacyOnlyTools`).
 */
import type { CheckLeakedCC } from '../../CheckLeakedCC';
import { FILTER_ARRAY_FIELDS, FILTER_FIELDS } from './stealer';
import { bool, historyVeto, input, int, mutating, oneOf, readOnly, str, type ToolDef } from './shared';

type Args = Record<string, unknown>;
export type LegacyCall = { name: string; arguments: Args };
type Translate = (args: Args) => LegacyCall;

const to =
  (name: string, extra: Args = {}, keep: (args: Args) => Args = (a) => a): Translate =>
  (args) => ({ name, arguments: { ...keep(args), ...extra } });

const rename = (args: Args, map: Record<string, string>): Args => {
  const out: Args = {};
  for (const [k, v] of Object.entries(args)) out[map[k] ?? k] = v;
  return out;
};

/** Lower a number to a new, smaller maximum (old tools allowed bigger pages). */
const cap = (v: unknown, max: number): unknown => (typeof v === 'number' ? Math.min(v, max) : v);

/** leak_check `type` values of 2.x, including its own legacy aliases. */
const LEAKCHECK_TYPES: Record<string, string> = {
  login: 'username',
  mass: 'keyword',
  pass_email: 'password',
  pass_login: 'password',
  domain_email: 'domain',
  hash: 'email_hash',
  phash: 'password_hash',
};
const SNUSBASE_TYPES: Record<string, string> = { mass: 'email_prefix', hash: 'password_hash' };

const mapType =
  (map: Record<string, string>) =>
  (args: Args): Args =>
    typeof args.type === 'string' && map[args.type] ? { ...args, type: map[args.type] } : args;

/** SDK 2.x tracking tools picked the index with `monitor: native | leakradar`. */
const monitorIndex = (a: Args) => (a.monitor === 'leakradar' ? 'leakradar' : a.index ?? 'leakcheck');

/** SDK 2.x advanced search took one `filters` object of scalars or arrays; the new tool takes flat arrays. */
const flatFilters = (a: Args): Args => {
  const filters = a.filters && typeof a.filters === 'object' ? (a.filters as Args) : {};
  const out: Args = {};
  for (const key of FILTER_FIELDS) {
    const v = filters[key];
    if (v === undefined || v === null) continue;
    out[key] = (FILTER_ARRAY_FIELDS as readonly string[]).includes(key) && !Array.isArray(v) ? [String(v)] : v;
  }
  return { ...out, page: a.page, page_size: cap(a.page_size, 50) };
};

/** 3.x `checkleaked_leakradar_search`: each of its modes now lives in a different tool. */
const leakradarSearch: Translate = (args) => {
  const { mode = 'email', query, ...rest } = args;
  if (mode === 'dark_web') {
    return { name: 'checkleaked_osint_lookup', arguments: { kind: 'darkweb', value: query, title: rest.title, content: rest.content, author: rest.author, page: rest.page, page_size: rest.page_size } };
  }
  if (mode === 'domain_summary') return { name: 'checkleaked_stealer_search', arguments: { mode: 'domain', domain: rest.domain, light: rest.light } };
  if (mode === 'filters') {
    const { is_email: _e, domain: _d, light: _l, title: _t, content: _c, author: _a, ...filters } = rest;
    return { name: 'checkleaked_stealer_search', arguments: { ...filters, mode: 'filters' } };
  }
  return { name: 'checkleaked_stealer_search', arguments: { mode: 'credentials', query, is_email: rest.is_email, page: rest.page, page_size: rest.page_size } };
};

const wormChat = to('checkleaked_wormgpt_ask', { mode: 'chat' });

/** Old name -> the call that replaces it. */
export const LEGACY_TOOLS: Record<string, Translate> = {
  // ---- account ----
  checkleaked_verify_auth: to('checkleaked_account_get', {}, () => ({})),
  checkleaked_ping: to('checkleaked_account_get', {}, () => ({})),
  // ---- breach indices ----
  checkleaked_leak_check: to('checkleaked_leaks_search', { source: 'leakcheck' }, (a) => mapType(LEAKCHECK_TYPES)(rename(a, { check: 'query' }))),
  checkleaked_dehashed: to('checkleaked_leaks_search', { source: 'dehashed' }, (a) => rename(a, { entry: 'query' })),
  checkleaked_experimental: to('checkleaked_leaks_search', { source: 'snusbase' }, (a) => mapType(SNUSBASE_TYPES)(rename(a, { entry: 'query' }))),
  checkleaked_stealer: to('checkleaked_stealer_search', { mode: 'sites' }),
  checkleaked_crack_hash: to('checkleaked_hash_crack'),
  checkleaked_pwned_password: to('checkleaked_exposure_check', { corpus: 'hibp' }, (a) => ({ password: a.password })),
  checkleaked_leakradar_pwned: to('checkleaked_exposure_check', { corpus: 'stealer' }, (a) => ({ password: a.password, sha1: a.sha1 })),
  checkleaked_email_breach_kanon: to('checkleaked_exposure_check', {}, (a) => ({ email: a.email })),
  // ---- LeakRadar ----
  checkleaked_leakradar_email_search: to('checkleaked_stealer_search', { mode: 'credentials' }, (a) => ({ query: a.email, is_email: a.is_email, page: a.page, page_size: cap(a.page_size, 50) })),
  checkleaked_leakradar_advanced_search: (a) => ({
    name: 'checkleaked_stealer_search',
    arguments: { ...(a.filters && typeof a.filters === 'object' ? flatFilters(a) : a), mode: 'filters' },
  }),
  checkleaked_leakradar_domain_summary: to('checkleaked_stealer_search', { mode: 'domain' }),
  checkleaked_leakradar_dark_web_search: to('checkleaked_osint_lookup', { kind: 'darkweb' }, (a) => rename(a, { query: 'value' })),
  checkleaked_leakradar_raw_search_lines: to('checkleaked_stealer_files_search', { mode: 'lines' }),
  checkleaked_leakradar_raw_search: to('checkleaked_stealer_files_search', { mode: 'blocks' }, (a) => ({ ...a, page_size: cap(a.page_size, 50) })),
  checkleaked_leakradar_raw_parts: to('checkleaked_stealer_files_search', { mode: 'parts' }),
  checkleaked_leakradar_raw_part: to('checkleaked_stealer_files_search', { mode: 'read' }),
  checkleaked_leakradar_unlock: to('checkleaked_stealer_search', { mode: 'unlock' }, (a) => ({
    leak_ids: Array.isArray(a.leak_ids) ? a.leak_ids.map(String) : a.leak_ids,
    target_list_id: a.target_list_id,
    task_id: a.task_id,
  })),
  checkleaked_leakradar_task_status: to('checkleaked_stealer_search', { mode: 'unlock' }, (a) => ({ task_id: a.task_id ?? a.id })),
  // ---- OSINT ----
  checkleaked_ip_lookup: to('checkleaked_osint_lookup', { kind: 'ip' }, (a) => ({ value: a.ip })),
  checkleaked_domain_whois: to('checkleaked_osint_lookup', { kind: 'whois' }, (a) => ({ value: a.domain })),
  checkleaked_ghunt: to('checkleaked_osint_lookup', { kind: 'google' }, (a) => ({ value: a.email })),
  checkleaked_name_insight: to('checkleaked_osint_lookup', { kind: 'name' }, (a) => ({ value: a.name, lang: a.lang })),
  // ---- monitoring ----
  checkleaked_tracking_new: to('checkleaked_monitor_update', { action: 'add' }, (a) => ({ entry: a.entry, type: a.type, index: monitorIndex(a) })),
  checkleaked_tracking_delete: to('checkleaked_monitor_update', { action: 'remove' }, (a) => ({ email_unique_id: a.email_unique_id, index: monitorIndex(a) })),
  checkleaked_tracking_entries: to('checkleaked_monitor_get', {}, (a) => ({ index: monitorIndex(a) })),
  checkleaked_tracking_limits: to('checkleaked_monitor_get', {}, (a) => ({ index: monitorIndex(a) })),
  checkleaked_tracking_history: to('checkleaked_monitor_get', {}, (a) => ({ entry: a.entry, type: a.type, index: monitorIndex(a) })),
  checkleaked_tracking_result: to('checkleaked_monitor_get', {}, (a) => ({ snapshot_id: a.id, index: monitorIndex(a) })),
  checkleaked_tracking_clean: to('checkleaked_search_history_manage', { action: 'clear' }, () => ({})),
  // ---- integrations ----
  checkleaked_webhook_get: to('checkleaked_webhook_manage', { action: 'get' }, () => ({})),
  checkleaked_webhook_set: to('checkleaked_webhook_manage', { action: 'set' }),
  checkleaked_webhook_test: to('checkleaked_webhook_manage', { action: 'test' }, () => ({})),
  checkleaked_webhook_delete: to('checkleaked_webhook_manage', { action: 'delete' }, () => ({})),
  checkleaked_private_bots_get: to('checkleaked_private_bot_manage', { action: 'get' }, () => ({})),
  checkleaked_private_bot_set: to('checkleaked_private_bot_manage', { action: 'set' }),
  checkleaked_private_bot_delete: to('checkleaked_private_bot_manage', { action: 'delete' }),
  // ---- site and breach registry (keyless) ----
  checkleaked_breach_info: to('checkleaked_site_breach_get'),
  checkleaked_site_breach: to('checkleaked_site_breach_get'),
  checkleaked_breaches_search: (a) => ({
    name: 'checkleaked_site_breach_search',
    arguments: { ...rename(a, { search: 'query' }), itemsPerPage: cap(a.itemsPerPage, 50) },
  }),
  checkleaked_site_latest_breach: to('checkleaked_site_breach_search', { sortBy: 'AddedDate', sortDesc: true, itemsPerPage: 1 }, () => ({})),
  checkleaked_news_latest: to('checkleaked_site_info_get', { topic: 'briefing' }, (a) => ({ lang: a.lang })),
  checkleaked_site_briefing: to('checkleaked_site_info_get', { topic: 'briefing' }, (a) => ({ lang: a.lang })),
  checkleaked_site_faq: to('checkleaked_site_info_get', { topic: 'faq' }, (a) => ({ query: a.query })),
  // Now the name of a listed tool: this is its answer only on a server that does not sell (`exclude`, `readOnly`).
  checkleaked_site_plans: to('checkleaked_site_info_get', { topic: 'plans' }, () => ({})),
  checkleaked_site_changelog: to('checkleaked_site_info_get', { topic: 'changelog' }, (a) => ({ limit: cap(a.limit, 10) })),
  checkleaked_site_stats: to('checkleaked_site_info_get', { topic: 'about' }, () => ({})),
  checkleaked_site_pages: to('checkleaked_site_info_get', { topic: 'about' }, () => ({})),
  // ---- AI ----
  checkleaked_ai_investigate: to('checkleaked_wormgpt_ask', { mode: 'investigate' }, (a) => ({ term: a.term, type: a.type })),
  checkleaked_wormgpt_chat: wormChat,
  checkleaked_wormgpt_usage: to('checkleaked_wormgpt_ask', { mode: 'usage' }, () => ({})),
  checkleaked_wormgpt_models: to('checkleaked_wormgpt_ask', { mode: 'models' }, () => ({})),

  // ---- hosted 3.x names that 4.0 merged again ----
  checkleaked_leakradar_search: leakradarSearch,
  checkleaked_leakradar_files_search: to('checkleaked_stealer_files_search'),
  checkleaked_monitor_list: to('checkleaked_monitor_get', {}, (a) => ({ index: a.index })),
  checkleaked_monitor_history_get: to('checkleaked_monitor_get', {}, (a) => ({ index: a.index ?? 'leakcheck', entry: a.entry, type: a.type, snapshot_id: a.snapshot_id })),
  checkleaked_search_history_clear: to('checkleaked_search_history_manage', { action: 'clear' }, () => ({})),
  checkleaked_site_faq_search: to('checkleaked_site_info_get', { topic: 'faq' }, (a) => ({ query: a.query })),
  checkleaked_site_plans_get: to('checkleaked_site_info_get', { topic: 'plans' }, () => ({})),
  checkleaked_site_updates_get: (a) => ({ name: 'checkleaked_site_info_get', arguments: { topic: a.kind === 'changelog' ? 'changelog' : 'briefing', lang: a.lang, limit: a.limit } }),
};

/** Drop keys whose value is undefined (a renamed argument the old call never sent). */
function compact(args: Args): Args {
  return Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
}

/** The current call for an old tool name, or null when `name` is not an old name. */
export function translateLegacyCall(name: string, args: unknown): LegacyCall | null {
  const translate = LEGACY_TOOLS[name];
  if (!translate) return null;
  const next = translate(args && typeof args === 'object' && !Array.isArray(args) ? (args as Args) : {});
  // Some older aliases pick fields individually. Preserve the caller's opt-out
  // even when a legacy translator doesn't know about the new privacy flag.
  const translated = compact(next.arguments);
  if (args && typeof args === 'object' && Object.prototype.hasOwnProperty.call(args, 'save_history')) {
    translated.save_history = (args as Args).save_history;
  }
  return { name: next.name, arguments: translated };
}

/** SDK 2.x tools with no counterpart in the current set: hidden, behaviour unchanged. */
export function legacyOnlyTools(api: CheckLeakedCC): ToolDef[] {
  return [
    {
      name: 'checkleaked_leakradar_domain_list',
      description: 'Leaked credentials for a domain in one bucket: employees, customers, third_parties or all.',
      inputSchema: input(
        {
          domain: str('Domain'),
          bucket: oneOf(['employees', 'customers', 'third_parties', 'all'], 'Bucket (default employees)'),
          save_history: historyVeto('Domain list'),
          page: int('Page', { minimum: 1 }),
          page_size: int('Rows per page', { minimum: 1, maximum: 100 }),
        },
        ['domain'],
      ),
      annotations: mutating('LeakRadar domain list'),
      handler: (a) => api.leakradar.domain.list(a.domain, a.bucket || 'employees', {
        page: a.page, page_size: a.page_size, save_history: a.save_history === false ? false : undefined,
      }),
    },
    {
      name: 'checkleaked_leakradar_cross_source',
      description: 'Fan-out check across LeakRadar email search + domain summary (+ dark web on Plus/Pro). Give email and/or domain.',
      inputSchema: input({ email: str('Email address'), domain: str('Domain') }),
      annotations: mutating('Cross-source check'),
      handler: (a) => api.leakradar.crossSourceCheck({ email: a.email, domain: a.domain }),
    },
    {
      name: 'checkleaked_leakradar_password_range',
      description: 'k-anonymity SHA-1 range query (first 5 hex chars) against LeakRadar.',
      inputSchema: input({ prefix: str('First 5 hex chars of the SHA-1', { minLength: 5, maxLength: 5 }), suffix_only: bool('Return suffixes only') }, ['prefix']),
      annotations: readOnly('LeakRadar password range'),
      handler: (a) => api.leakradar.password.range({ prefix: a.prefix, suffix_only: a.suffix_only }),
    },
  ];
}
