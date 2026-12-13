/**
 * Infostealer data: logins that malware captured on infected devices
 * (hosted server: `tools/stealer.ts`). One tool answers every question about
 * the captured credentials; a second reads the raw log files they were parsed
 * from. Dark-web posts are not stealer data and live in
 * `checkleaked_osint_lookup` (kind=darkweb).
 */
import type { CheckLeakedCC } from '../../CheckLeakedCC';
import { bool, defined, historyVeto, input, int, mutating, oneOf, refuse, routes, str, strList, type ToolDef } from './shared';

export const STEALER_MODES = ['sites', 'credentials', 'filters', 'domain', 'unlock'] as const;
export const STEALER_FILE_MODES = ['lines', 'blocks', 'parts', 'read'] as const;

/** The facets `mode=filters` sends; the array ones OR their values. */
export const FILTER_FIELDS = ['username', 'password', 'url_domain', 'url_host', 'email_domain', 'email_host', 'password_strength', 'added_from', 'added_to', 'force_and'] as const;
export const FILTER_ARRAY_FIELDS = ['username', 'password', 'url_domain', 'url_host', 'email_domain', 'email_host'] as const;

const SEARCH_DESCRIPTION = [
  'Logins captured by infostealer malware on infected devices (stealer logs). Pick `mode`:',
  "sites (default) = report for ONE email: which sites had that person's logins captured, merged from LeakCheck, Snusbase and LeakRadar; { total, partial, sources, sites: [{ host, domain, kind, software, collected, firstSeen, passwordExposed }] }, no passwords; Plus/Pro, one daily lookup when sites are found, free to reopen within 24 h.",
  'credentials = the captured credential rows themselves (url, username, password) for ONE email or username, from LeakRadar; every plan.',
  'filters = credential rows matching facets instead of one identity (every login for a site via url_domain / url_host, a username or password substring, a password_strength, an indexed-date window; each array ORs its values, force_and=true ANDs them); Plus/Pro.',
  'domain = exposure counts for ONE company `domain` (employees, customers, third parties) without credentials; light=true for headline counts; every plan, no credits.',
  'unlock = reveal rows that reached you masked, by `leak_ids` (Pro, 1 credit per row newly unlocked), or poll a background unlock by `task_id` (no credits).',
  'credentials and filters return { items: [{ id, url, username, password, password_strength, added_at }], total, page }, 1 credit per page that unlocks new rows (repeats within 30 minutes are free).',
  'Not for: breach-dump records (checkleaked_leaks_search) or the raw log files (checkleaked_stealer_files_search).',
].join(' ');

const FILES_DESCRIPTION = [
  "Search and read the raw stealer-log FILES that checkleaked_stealer_search's rows were parsed from (credential lines, cookies, autofill rows as the malware wrote them). Pick `mode`:",
  'lines (default, preferred) = search `q`, unlock the matching blocks and return only the parsed records that match, in one call; 1 credit per call.',
  'To read a whole file instead, browse in three steps: blocks = find the file blocks containing `q` or matching the filters, returning their addresses (container_id + entry_path + seq), 1 credit per page that unlocks new blocks; parts = list the sequential blocks of ONE file (container_id + entry_path), metadata only, no credits; read = the text of ONE block (container_id + entry_path + seq), plaintext when auto_unlock=true (default, 1 credit) or redacted (█) when false.',
  'Plus/Pro. For structured credential rows by email, username or site use checkleaked_stealer_search instead.',
].join(' ');

export function stealerTools(api: CheckLeakedCC): ToolDef[] {
  const r = routes(api);
  return [
    {
      name: 'checkleaked_stealer_search',
      description: SEARCH_DESCRIPTION,
      inputSchema: input({
        mode: oneOf(STEALER_MODES, 'sites (default), credentials, filters, domain or unlock; see the tool description'),
        save_history: historyVeto('Only for credentials, filters and domain'),
        query: str(
          'sites: the email, or the SHA-256 hex of the lower-cased email (64 chars, or its first 24). credentials: the email address or username. Required in both',
          { minLength: 1, maxLength: 320 },
        ),
        type: oneOf(['email', 'hash'], 'sites: email or hash; inferred from the query when omitted'),
        is_email: bool('credentials: true = match only as an email, false = only as a username, omit = both'),
        username: strList('filters: username must contain'),
        password: strList('filters: password must contain'),
        url_domain: strList('filters: domain of the site whose login was captured'),
        url_host: strList('filters: host of the site whose login was captured'),
        email_domain: strList('filters: email domain must contain'),
        email_host: strList('filters: email host must contain'),
        password_strength: oneOf(['too_weak', 'weak', 'medium', 'strong'], 'filters: password strength class'),
        added_from: str('filters: only rows indexed on/after this ISO datetime'),
        added_to: str('filters: only rows indexed on/before this ISO datetime'),
        force_and: bool('filters: require all values within each field (AND)'),
        domain: str('domain: company domain, e.g. example.com (required)'),
        light: bool('domain: headline counts only'),
        leak_ids: strList('unlock: ids of the masked rows to reveal', { minItems: 1 }),
        target_list_id: int('unlock: with leak_ids, a list id to file the unlocked rows under'),
        task_id: str('unlock: a background task id, to read its status (poll until running=false, then repeat the search)', { minLength: 1 }),
        page: int('credentials/filters: 1-based page (default 1)', { minimum: 1 }),
        page_size: int('credentials/filters: rows per page, max 50 (default 50)', { minimum: 1, maximum: 50 }),
      }),
      annotations: mutating('Search infostealer credentials'),
      handler: async (args) => {
        const tool = 'checkleaked_stealer_search';
        const mode = args.mode ?? 'sites';
        const veto = defined(args, ['save_history']);
        if (args.save_history === false && (mode === 'sites' || mode === 'unlock')) {
          refuse(tool, 'save_history applies only to credentials, filters and domain searches');
        }
        const paging = defined(args, ['page', 'page_size']);
        if (mode === 'sites') {
          if (!args.query || args.query.length < 6) refuse(tool, 'mode=sites needs `query`: an email address or its SHA-256 hex');
          return r.post('stealer', args.type ? { query: args.query, type: args.type } : { query: args.query });
        }
        if (mode === 'credentials') {
          if (!args.query) refuse(tool, 'mode=credentials needs `query` (an email address or username)');
          return r.post('leakradar/search/email', { email: args.query, ...defined(args, ['is_email']), ...paging }, veto);
        }
        if (mode === 'filters') {
          const filters = defined(args, FILTER_FIELDS);
          if (!Object.keys(filters).length) refuse(tool, `mode=filters needs at least one of ${FILTER_FIELDS.join(', ')}`);
          return r.post('leakradar/search/advanced', { ...filters, ...paging }, veto);
        }
        if (mode === 'domain') {
          if (!args.domain) refuse(tool, 'mode=domain needs `domain`');
          return r.get('leakradar/domain/summary', { domain: args.domain, ...defined(args, ['light']), ...veto });
        }
        if (!!args.leak_ids === !!args.task_id) refuse(tool, 'mode=unlock needs either leak_ids (to unlock) or task_id (to read a task status)');
        if (args.task_id) return r.get(`leakradar/tasks/${encodeURIComponent(args.task_id)}`);
        const body: Record<string, unknown> = { leak_ids: args.leak_ids };
        if (args.target_list_id !== undefined) body.target_list_id = args.target_list_id;
        return r.post('leakradar/unlock', body);
      },
    },
    {
      name: 'checkleaked_stealer_files_search',
      description: FILES_DESCRIPTION,
      inputSchema: input({
        mode: oneOf(STEALER_FILE_MODES, 'lines (default), blocks, parts or read; see the tool description'),
        save_history: historyVeto('Only for blocks'),
        q: str('lines/blocks: full-text query matched inside the raw blocks (required for lines)'),
        container_id: int('blocks: restrict to one container. parts/read: the file container id (required)'),
        entry_path: str('parts/read: the file entry path from a blocks result (required)'),
        seq: int('read: the block number to fetch (required)', { minimum: 0 }),
        categories: strList("lines/blocks: raw file categories, e.g. ['stealer-logs']"),
        file_name: strList('lines/blocks: case-insensitive wildcards the entry name must match'),
        exts: strList('blocks: file extensions to include (no leading dot)'),
        max_hits: int('lines: blocks to unlock and parse (default 100)', { minimum: 1, maximum: 100 }),
        case_sensitive: bool('lines: match q case-sensitively (default false)'),
        context_lines: int('lines: context lines around unknown-format matches (default 0)', { minimum: 0, maximum: 10 }),
        cursor: str('lines/blocks: next_cursor from a previous response, for deep pagination'),
        page: int('blocks/parts: 1-based page (default 1)', { minimum: 1 }),
        page_size: int('blocks: max 50 (default 10); parts: max 1000 (default 100)', { minimum: 1, maximum: 1000 }),
        trim_overlap: bool('read: strip the overlap carried over from the previous block'),
        overlap_chars: int('read: overlap size in characters (default 256)', { minimum: 0, maximum: 8192 }),
        auto_unlock: bool('read: unlock and return plaintext (default true, 1 credit); false = redacted block'),
      }),
      annotations: mutating('Search raw stealer-log files'),
      handler: async (args) => {
        const tool = 'checkleaked_stealer_files_search';
        const mode = args.mode ?? 'lines';
        if (args.save_history === false && mode !== 'blocks') refuse(tool, 'save_history applies only to blocks searches');
        if (mode === 'lines') {
          if (!args.q) refuse(tool, 'mode=lines needs `q`');
          // These go on the query string: the API forwards the JSON body verbatim
          // to the upstream raw search, so they must not be mixed into it.
          const query = defined(args, ['max_hits', 'case_sensitive', 'context_lines', 'cursor']);
          return r.post('leakradar/search/raw/lines', { q: args.q, ...defined(args, ['categories', 'file_name']) }, query);
        }
        if (mode === 'blocks') {
          if (args.page_size !== undefined && args.page_size > 50) refuse(tool, 'mode=blocks takes page_size up to 50');
          const body = defined(args, ['q', 'container_id', 'exts', 'categories', 'file_name', 'page', 'page_size', 'cursor']);
          if (!body.q && !body.container_id && !body.exts && !body.categories && !body.file_name) {
            refuse(tool, 'mode=blocks needs `q` or at least one filter (container_id, exts, categories, file_name)');
          }
          return r.post('leakradar/search/raw', body, defined(args, ['save_history']));
        }
        if (args.container_id === undefined || !args.entry_path) refuse(tool, `mode=${mode} needs container_id and entry_path`);
        const address = { container_id: args.container_id, entry_path: args.entry_path };
        if (mode === 'parts') return r.get('leakradar/search/raw/parts', { ...address, ...defined(args, ['page', 'page_size']) });
        if (args.seq === undefined) refuse(tool, 'mode=read needs `seq`');
        return r.get('leakradar/search/raw/part', { ...address, seq: args.seq, ...defined(args, ['trim_overlap', 'overlap_chars', 'auto_unlock']) });
      },
    },
  ];
}
