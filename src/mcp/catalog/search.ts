/**
 * The account, breach-dump records, the privacy-first exposure check and hash
 * cracking (hosted server: `tools/search.ts`).
 */
import type { CheckLeakedCC } from '../../CheckLeakedCC';
import { digestHex } from '../../crypto';
import { matchPwnedRange, PWNED_PREFIX_LENGTH } from '../../resources/KanonResource';
import { historyVeto, input, int, mutating, oneOf, readOnly, refuse, routes, str, type ToolDef } from './shared';

/** The three breach-dump indices and the `type` values each accepts. */
export const LEAK_SOURCES = ['leakcheck', 'dehashed', 'snusbase'] as const;
export type LeakSource = (typeof LEAK_SOURCES)[number];

export const LEAK_TYPES: Record<LeakSource, readonly string[]> = {
  leakcheck: ['auto', 'email', 'username', 'phone', 'domain', 'origin', 'keyword', 'password', 'email_hash', 'password_hash'],
  dehashed: ['email', 'username', 'phone', 'name', 'address', 'ip_address', 'vin', 'license_plate', 'cryptocurrency_address', 'free'],
  snusbase: ['email', 'username', 'name', 'password', 'password_hash', 'lastip', 'email_prefix'],
};

/** The API serves the first 10,000 matches of a LeakCheck search, 1,000 a page. */
const LEAKCHECK_MAX_PAGE = 10;

const ALL_LEAK_TYPES = [...new Set(Object.values(LEAK_TYPES).flat())];

/** The tool spells one thing one way across indices; each route reads its own names. */
const API_TYPE: Record<LeakSource, Record<string, string>> = {
  leakcheck: { email_hash: 'hash', password_hash: 'phash' },
  dehashed: {},
  snusbase: { password_hash: 'hash', email_prefix: 'mass' },
};

const LEAKS_DESCRIPTION = [
  'Find the leaked records (breach-dump rows) that contain an email, username, phone, domain, name, address, IP, password or hash, in one of three breach indices chosen with `source`.',
  'leakcheck (default, start here): LeakCheck merged with HIBP breach names; returns { found, foundWithPass, has_more, results: [{ email, username, password, name, phone, ip, address, dob, sources: [{ Name, BreachDate }] }] }. One answer holds up to 1,000 matches: when has_more is true, pass `page` for the next ones, or `order=desc` for the newest first; each page is a search of its own. Free plan: email and username only, every other field masked; Plus adds phone and password, Pro every type, both unmasked.',
  "dehashed: for a person's full name, a street address, an IP, a vehicle VIN or plate, or a crypto address; returns { entries: [...], results, pages, page } (pass `page`). Live queries need Plus or Pro.",
  'snusbase: reverse pivots: every account that used a password or password hash, or last logged in from an IP (lastip); passwords and hashes masked below Plus.',
  'Each search uses one daily lookup only when something is found (see checkleaked_account_get for lookups left).',
  'Not for: logins captured by infostealer malware (checkleaked_stealer_search), a yes/no that never sends the value (checkleaked_exposure_check), or breach metadata by company (checkleaked_site_breach_search).',
].join(' ');

const EXPOSURE_DESCRIPTION =
  'Privacy-first yes/no exposure check that never sends the value: the hash is computed inside this process and only a short prefix leaves it. Give exactly one of: `email` -> { found, sources[], fields[] } (which breaches hold it and which data types leaked, no records; SHA-256 prefix of 24 hex chars sent); `password` or `sha1` -> { pwned, count, prefix } (5-char SHA-1 prefix sent, suffix matched locally), against the public HIBP Pwned Passwords list (corpus=hibp, default) or the LeakRadar infostealer password corpus (corpus=stealer, needs an api key). No credits, every plan; the value and its full hash never appear in the output. For the leaked records themselves use checkleaked_leaks_search; to turn a hash back into a password use checkleaked_hash_crack.';

export const PWNED_KANON_NOTE = 'k-anonymity: only the 5-char SHA-1 prefix left this process';
export const EMAIL_KANON_NOTE = 'k-anonymity: only the first 24 hex chars of SHA-256(lowercased email) left this process';

/**
 * Find a password hash in a LeakRadar `password-range` answer: rows of
 * `{ hash | suffix, count | occurrences }` under `hashes` (or `items`), each
 * carrying the 35-char suffix or the full 40-char hash. A malformed answer
 * means "not found", never a throw.
 */
export function matchLeakRadarRange(range: unknown, fullHash: string): { pwned: boolean; count: number } {
  const r = range as { hashes?: unknown; items?: unknown } | null;
  const rows = Array.isArray(range) ? range : Array.isArray(r?.hashes) ? r!.hashes : Array.isArray(r?.items) ? r!.items : [];
  const full = fullHash.toUpperCase();
  const suffix = full.slice(PWNED_PREFIX_LENGTH);
  for (const row of rows as Array<Record<string, unknown> | null>) {
    if (!row) continue;
    const h = String(row.hash ?? row.suffix ?? '').toUpperCase();
    if (h !== full && h !== suffix) continue;
    const raw = row.count ?? row.occurrences;
    const count = typeof raw === 'number' && Number.isFinite(raw) ? raw : Number(raw) || 0;
    return { pwned: count > 0, count };
  }
  return { pwned: false, count: 0 };
}

export function searchTools(api: CheckLeakedCC): ToolDef[] {
  const r = routes(api);
  return [
    {
      name: 'checkleaked_account_get',
      description:
        'The connected account: confirms the API key is accepted and returns { plan, lookups: { limit, used, remaining }, message: "Pong", time } (plan is free / plus / pro, with "(Unlock Role)" when an Unlock pass is active; lookups are today\'s searches). A missing, wrong or revoked key comes back as an Unauthorized error. Call it at the start of a session, or when a tool fails with an auth or limit error; what each plan includes comes from checkleaked_site_info_get (topic=plans). No credits.',
      inputSchema: input(),
      annotations: readOnly('Account, plan and lookups left'),
      handler: () => r.get('valid'),
    },
    {
      name: 'checkleaked_leaks_search',
      description: LEAKS_DESCRIPTION,
      inputSchema: input(
        {
          query: str('Value to look up (an email, username, phone, domain, name, address, IP, password or hash). dehashed and snusbase take 4-50 characters', {
            minLength: 3,
            maxLength: 320,
          }),
          source: oneOf(LEAK_SOURCES, 'Breach index: leakcheck (default), dehashed or snusbase'),
          type: oneOf(
            ALL_LEAK_TYPES,
            'What `query` is; each source accepts its own set. leakcheck: auto (default, detects email/phone/hash/username), email, username, phone, domain (every account on that email domain), origin (credentials leaked FROM that website), keyword (substring), password, email_hash (SHA-256 of an email, may be cut to 24 chars), password_hash (SHA-256). dehashed (required): email, username, phone, name, address, ip_address, vin, license_plate, cryptocurrency_address, free (raw query across all fields). snusbase (required): email, username, name, password, password_hash, lastip (last login IP), email_prefix (emails starting with `query`)',
          ),
          page: int('Result page, 1-based. leakcheck: 1-10, use when the response says has_more. dehashed: see `pages` in its response. Not for snusbase', { minimum: 1 }),
          order: oneOf(['asc', 'desc'], 'leakcheck only: desc = newest data first, asc = oldest first. Slower on large domains; leave it out otherwise'),
          save_history: historyVeto('All sources'),
        },
        ['query'],
      ),
      annotations: mutating('Search leaked records'),
      handler: async ({ query, source = 'leakcheck', type, page, order, save_history }) => {
        const tool = 'checkleaked_leaks_search';
        const src = source as LeakSource;
        const allowed = LEAK_TYPES[src];
        const picked: string | undefined = type ?? (src === 'leakcheck' ? 'auto' : undefined);
        if (!picked) refuse(tool, `type is required for source=${src}: one of ${allowed.join(', ')}`);
        if (!allowed.includes(picked)) refuse(tool, `type=${picked} is not searchable in source=${src}; use one of ${allowed.join(', ')}`);
        if (src !== 'leakcheck' && (query.length < 4 || query.length > 50)) refuse(tool, `source=${src} takes a query of 4-50 characters`);
        if (page !== undefined && src === 'snusbase') refuse(tool, 'page applies to source=leakcheck and source=dehashed only');
        if (page !== undefined && src === 'leakcheck' && page > LEAKCHECK_MAX_PAGE) refuse(tool, `source=leakcheck has pages 1 to ${LEAKCHECK_MAX_PAGE}`);
        if (order !== undefined && src !== 'leakcheck') refuse(tool, 'order applies to source=leakcheck only');
        const apiType = API_TYPE[src][picked] ?? picked;
        const veto = save_history === false ? { save_history: false } : {};
        if (src === 'leakcheck') return r.get('leak_check', { check: query, type: apiType, ...(page ? { page } : {}), ...(order ? { order } : {}), ...veto });
        if (src === 'dehashed') return r.post('dehashed', { entry: query, type: apiType, ...(page ? { page } : {}), ...veto });
        return r.post('experimental', { entry: query, type: apiType, ...veto });
      },
    },
    {
      name: 'checkleaked_exposure_check',
      description: EXPOSURE_DESCRIPTION,
      inputSchema: input({
        email: str('Email address to check (hashed locally, never sent)', { minLength: 3 }),
        password: str('Password to check (hashed locally, never sent)', { minLength: 1 }),
        sha1: str("A password's SHA-1 as 40 hex chars, instead of the password (only its first 5 are sent)", { pattern: '^[0-9a-fA-F]{40}$' }),
        corpus: oneOf(['hibp', 'stealer'], 'For a password: hibp = public HIBP Pwned Passwords (default); stealer = passwords captured by infostealer malware (LeakRadar)'),
      }),
      annotations: readOnly('Exposure check (k-anonymity)'),
      requiresApiKey: false,
      handler: async ({ email, password, sha1, corpus = 'hibp' }) => {
        const given = [email, password, sha1].filter((v) => v !== undefined).length;
        if (given !== 1) refuse('checkleaked_exposure_check', 'give exactly one of email, password or sha1');
        if (email !== undefined) {
          const res = await api.kanon.emailBreach(email);
          return res && typeof res === 'object' ? { ...res, note: EMAIL_KANON_NOTE } : res;
        }
        const full = sha1 ? String(sha1).toUpperCase() : (await digestHex('SHA-1', password)).toUpperCase();
        const prefix = full.slice(0, PWNED_PREFIX_LENGTH);
        if (corpus === 'stealer') {
          const range = await api.leakradar.password.range({ prefix });
          return { ...matchLeakRadarRange(range, full), prefix, corpus, note: PWNED_KANON_NOTE };
        }
        const bucket = await api.kanon.passwordRange(prefix);
        return { ...matchPwnedRange(bucket?.results, full.slice(PWNED_PREFIX_LENGTH)), prefix, corpus, note: PWNED_KANON_NOTE };
      },
    },
    {
      name: 'checkleaked_hash_crack',
      description:
        'Turn a password hash back into its plaintext by looking it up in a table of hashes already cracked from breach data (no brute force). Takes hex hashes such as MD5, NTLM, SHA-1 or SHA-256. Returns { hash, plain } or a not_found error. Plus/Pro/Unlock; no lookup is spent. To check whether a known password is leaked use checkleaked_exposure_check instead.',
      inputSchema: input({ hash: str('The hash, at least 32 characters (e.g. a 32-char MD5/NTLM or 40-char SHA-1 hex string)', { minLength: 32, maxLength: 100 }) }, ['hash']),
      annotations: mutating('Crack a hash'),
      handler: ({ hash }) => r.post('crack_hash', { hash }),
    },
  ];
}
