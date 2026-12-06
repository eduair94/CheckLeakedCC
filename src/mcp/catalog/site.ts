/**
 * Keyless, read-only tools about the CheckLeaked.cc site itself: about and
 * pages, plans, FAQ, the daily briefing, the changelog and the PUBLIC breach
 * catalog (metadata only). They call open routes and never touch anyone's
 * personal data, so they work without an api key (hosted server: `tools/site.ts`).
 */
import type { CheckLeakedCC } from '../../CheckLeakedCC';
import { CheckLeakedError } from '../../errors';
import { bool, input, int, langArg, oneOf, readOnly, routes, str, type Routes, type ToolDef } from './shared';
import { mcpSiteLink } from './upsell';

export const SITE = 'https://checkleaked.cc';

const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };

/** HTML to plain text (breach descriptions come from HIBP with links). */
export function plainText(html: unknown): string {
  return String(html ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (m) => ENTITIES[m] || m)
    .replace(/\s+/g, ' ')
    .trim();
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** FAQ entries ranked by how many of the query's words they contain, at most `max`. */
export function faqMatches(items: Array<{ q: string; a: string }>, query?: string, max = 8): Array<{ q: string; a: string }> {
  const words = String(query || '')
    .toLowerCase()
    .split(/[^a-z0-9áéíóúñü]+/i)
    .filter((w) => w.length > 2);
  if (!words.length) return items.slice(0, max);
  return items
    .map((it) => {
      const hay = `${it.q} ${it.a}`.toLowerCase();
      return { it, score: words.reduce((n, w) => n + (hay.includes(w) ? 1 : 0), 0) };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map((x) => x.it);
}

/** One registry record in the catalog's shape. */
export function breachView(b: any): Record<string, unknown> {
  const name = String(b?.Name || '');
  return {
    name,
    title: b?.Title || name,
    domain: b?.Domain || null,
    breachDate: b?.BreachDate || null,
    addedDate: b?.AddedDate || null,
    accounts: typeof b?.PwnCount === 'number' ? b.PwnCount : null,
    dataClasses: Array.isArray(b?.DataClasses) ? b.DataClasses : [],
    sources: Array.isArray(b?.Sources) ? b.Sources : [],
    verified: b?.IsVerified === undefined ? null : !!b.IsVerified,
    description: clip(plainText(b?.Description), 800),
    url: name ? `${SITE}/breaches/${encodeURIComponent(name)}` : null,
  };
}

const PAGES: Array<{ name: string; url: string; what: string }> = [
  { name: 'Breach search', url: `${SITE}`, what: 'Check an email, username, phone, domain or IP against data breaches' },
  { name: 'Pricing', url: `${SITE}/pricing`, what: 'Plans and prices' },
  { name: 'FAQ', url: `${SITE}/faq`, what: 'Answers to common questions' },
  { name: 'LeakRadar', url: `${SITE}/leakradar`, what: 'Stealer-log / infostealer search' },
  { name: 'Deep Search', url: `${SITE}/deepSearch`, what: 'One-click multi-source investigation' },
  {
    name: 'Developers and AI assistants',
    url: `${SITE}/developers`,
    what: 'REST API, SDK, the MCP server, the Agent Skill (Claude Code, Codex, Gemini CLI, Cursor, Copilot) and the ChatGPT and Claude connector setup',
  },
  { name: 'Bots', url: `${SITE}/bots`, what: 'Discord, Telegram and Slack bots' },
  { name: 'WhatsApp Profile API', url: 'https://whatsapp.checkleaked.cc', what: 'WhatsApp number / profile API' },
  { name: 'Breach catalog', url: `${SITE}/breaches`, what: 'Every indexed public breach' },
  { name: 'Daily briefing', url: `${SITE}/news`, what: 'Daily security news' },
  { name: 'Changelog', url: `${SITE}/changelog`, what: 'What is new' },
  { name: 'Redeem a key', url: `${SITE}/redeem`, what: 'Apply a plan key to your account' },
  { name: 'Contact', url: `${SITE}/contact`, what: 'Contact the team' },
];

export const SITE_TOPICS = ['about', 'plans', 'faq', 'briefing', 'changelog'] as const;
type SiteTopic = (typeof SITE_TOPICS)[number];

interface SiteInfoArgs {
  topic?: SiteTopic;
  query?: string;
  lang?: string;
  limit?: number;
}

const itemsOf = (data: any): any[] => (Array.isArray(data?.items) ? data.items : []);

/** One reader per `checkleaked_site_info_get` topic. */
const SITE_TOPIC_READERS: Record<SiteTopic, (r: Routes, args: SiteInfoArgs) => Promise<unknown>> = {
  async about(r) {
    // The page list is static: a stats outage still returns it.
    let stats: Record<string, unknown> | null = null;
    try {
      const d: any = await r.getSite('landing_info');
      stats = { searches: d?.searches ?? null, indexedRecords: d?.pwnCount ? Number(d.pwnCount) : null };
    } catch (err) {
      if (!(err instanceof CheckLeakedError)) throw err;
    }
    return { stats, pages: PAGES };
  },

  async plans(r) {
    const data = await r.getSite('plans');
    const plans = (Array.isArray(data) ? data : []).map((p: any) => ({
      plan: p?.role,
      name: p?.name,
      priceUSD: p?.priceUSD,
      durationDays: p?.durationDays,
      lookupsPerDay: p?.lookups,
      trackingSlots: p?.tracking,
      searchTypes: String(p?.types || '')
        .split(',')
        .filter(Boolean),
      subscription: !!p?.subscription_available,
    }));
    return { plans, pricingPage: mcpSiteLink('/pricing', 'plans') };
  },

  async faq(r, { query }) {
    const data = await r.getSite('support/faq');
    return { matches: faqMatches(itemsOf(data), query), faqPage: `${SITE}/faq` };
  },

  async briefing(r, { lang }) {
    const p: any = itemsOf(await r.getSite('news', { limit: 1, lang }))[0];
    if (!p) return { none: true };
    return {
      date: p.date,
      title: p.title,
      summary: p.dek,
      keyTakeaways: Array.isArray(p.keyTakeaways) ? p.keyTakeaways.slice(0, 5) : [],
      stories: Array.isArray(p.stories) ? p.stories.slice(0, 8).map((s: any) => s?.title).filter(Boolean) : [],
      url: p.slug ? `${SITE}/news/${encodeURIComponent(p.slug)}` : `${SITE}/news`,
    };
  },

  async changelog(r, { limit }) {
    const entries = itemsOf(await r.getSite('changelog', { limit: limit || 5 })).map((e: any) => ({
      date: e?.date,
      kind: e?.kind,
      area: e?.area,
      title: e?.title,
      body: clip(String(e?.body || ''), 400),
    }));
    return { entries, changelogPage: `${SITE}/changelog` };
  },
};

const SITE_INFO_DESCRIPTION = [
  'Facts about the CheckLeaked.cc service itself, chosen with `topic`:',
  "about (default) = { stats: { searches, indexedRecords }, pages: [{ name, url, what }] }: two public counters and the site's pages (search, pricing, FAQ, LeakRadar, Deep Search, developers and AI setup, bots, breach catalog, news, changelog, redeem, contact) with what each is for.",
  "plans = { plans: [{ plan, name, priceUSD, durationDays, lookupsPerDay, trackingSlots, searchTypes, subscription }], pricingPage }, to tell a user which plan a search type or volume needs (the connected account's own plan comes from checkleaked_account_get).",
  'faq = FAQ answers (how searches work, payments, API keys, accounts, privacy) best matching `query`, at most 8: { matches: [{ q, a }], faqPage }.',
  'briefing = the latest daily cybersecurity briefing, security news rather than breach data: { date, title, summary, keyTakeaways, stories, url }, translated with `lang`.',
  'changelog = recent product changes to CheckLeaked, newest first: { entries: [{ date, kind, area, title, body }], changelogPage }, `limit` 1-10.',
  'Breach data lives in checkleaked_site_breach_search / checkleaked_site_breach_get. No API key, no credits.',
].join(' ');

const SORT_FIELDS = ['ModifiedDate', 'BreachDate', 'AddedDate', 'PwnCount', 'Name', 'Domain'] as const;

export function siteTools(api: CheckLeakedCC): ToolDef[] {
  const r = routes(api);
  return [
    {
      name: 'checkleaked_site_info_get',
      description: SITE_INFO_DESCRIPTION,
      inputSchema: input({
        topic: oneOf(SITE_TOPICS, 'about (default), plans, faq, briefing or changelog'),
        query: str('faq: keywords to look for (optional; omit for the first 8 answers)', { maxLength: 200 }),
        lang: langArg('briefing: language code (es, fr, de, ...) for a translated briefing'),
        limit: int('changelog: how many entries, 1-10 (default 5)', { minimum: 1, maximum: 10 }),
      }),
      annotations: readOnly('CheckLeaked site facts'),
      requiresApiKey: false,
      handler: (args) => SITE_TOPIC_READERS[(args.topic as SiteTopic) ?? 'about'](r, args),
    },
    {
      name: 'checkleaked_site_breach_search',
      description:
        'Find breaches in the public breach catalog (which companies were breached, when, how many accounts, which data types). Filter by company name or domain, or omit `query` and sort to list e.g. the largest (sortBy=PwnCount) or most recently added (sortBy=AddedDate) breaches. Paginated; returns { total, page, items: [{ name, title, domain, breachDate, addedDate, accounts, dataClasses, sources, url, summary }] }; the full record of one comes from checkleaked_site_breach_get. Catalog metadata only: to check whether a specific email, username or password was exposed use checkleaked_leaks_search or checkleaked_exposure_check. No API key, no credits.',
      inputSchema: input({
        query: str('Company name or domain to match, e.g. linkedin or adobe.com. Omit to list the whole catalog in `sortBy` order', { maxLength: 80 }),
        page: int('1-based page (default 1)', { minimum: 1 }),
        itemsPerPage: int('Breaches per page, max 50 (default 10)', { minimum: 1, maximum: 50 }),
        sortBy: oneOf(SORT_FIELDS, 'Sort field: PwnCount = size, BreachDate = when it happened, AddedDate = when it was catalogued (default ModifiedDate)'),
        sortDesc: bool('Descending order (default true)'),
        lang: langArg('Language code (es, fr, de, …) for translated descriptions where cached'),
      }),
      annotations: readOnly('Search the breach catalog'),
      requiresApiKey: false,
      handler: async ({ query, page, itemsPerPage, sortBy, sortDesc, lang }) => {
        // The route reads its filters from the POST body and treats a missing
        // page/itemsPerPage as "dump the whole registry", so both are always sent.
        const body: Record<string, unknown> = { page: page ?? 1, itemsPerPage: itemsPerPage ?? 10 };
        if (typeof query === 'string' && query.trim()) body.search = query.trim();
        if (sortBy) body.sortBy = sortBy;
        if (sortDesc !== undefined) body.sortDesc = sortDesc;
        const d: any = await r.postSite('breaches', body, { lang });
        const items = itemsOf(d).map((b: any) => {
          const { description, ...rest } = breachView(b);
          return { ...rest, summary: clip(String(description || ''), 200) };
        });
        return { total: typeof d?.total === 'number' ? d.total : items.length, page: body.page, items };
      },
    },
    {
      name: 'checkleaked_site_breach_get',
      description:
        'Full public record of ONE catalogued breach by its exact catalog name (as returned by checkleaked_site_breach_search, or a `sources` Name in a checkleaked_leaks_search result): { name, title, domain, breachDate, addedDate, accounts, dataClasses, sources, verified, description, url }. No API key, no credits.',
      inputSchema: input(
        {
          name: str('Catalog name exactly as listed by checkleaked_site_breach_search, e.g. LinkedIn or Adobe', { minLength: 1, maxLength: 120 }),
          lang: langArg('Language code (es, fr, de, …) for a translated description'),
        },
        ['name'],
      ),
      annotations: readOnly('Breach details'),
      requiresApiKey: false,
      handler: async ({ name, lang }) => breachView(await r.getSite(`breaches/${encodeURIComponent(name)}`, { lang })),
    },
  ];
}
