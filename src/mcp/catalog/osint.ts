/**
 * Context about a value that is not a leaked-credential search
 * (hosted server: `tools/osint.ts`).
 */
import type { CheckLeakedCC } from '../../CheckLeakedCC';
import { defined, input, int, langArg, mutating, oneOf, refuse, routes, str, type ToolDef } from './shared';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const OSINT_KINDS = ['ip', 'whois', 'google', 'name', 'darkweb'] as const;

const DESCRIPTION = [
  'Context about a value that is not a leaked-credential search, chosen with `kind`:',
  "ip = geolocation and network owner of an IPv4/IPv6 address (country, city, coordinates, ISP, ASN, WHOIS), e.g. to place a lastip from a breach record; omit `value` for the caller's own address; no credits.",
  "whois = a domain's registration record { domain, found, whois } (registrar, created/expiry dates, name servers); no credits.",
  'google = Google-account OSINT for a Gmail / Workspace address (GHunt: account id, name, photo, which Google services expose public data); Plus/Pro/Unlock.',
  'name = likely gender, origin and meaning of a personal name (dictionary + Wikidata), never a people search; no credits.',
  'darkweb = dark-web forum and market posts mentioning `value` (or matching title / content / author), returned as { items: [{ id, title, content, author, source_name, published_at, truncated }], total, page, page_size }; posts, not credentials; pass `post_id` (an id from those items) to read one post in full when it came back truncated; Plus/Pro.',
  "To find accounts tied to an IP, a domain or an email use checkleaked_leaks_search; for a domain's infostealer exposure use checkleaked_stealer_search (mode=domain).",
].join(' ');

export function osintTools(api: CheckLeakedCC): ToolDef[] {
  const r = routes(api);
  return [
    {
      name: 'checkleaked_osint_lookup',
      description: DESCRIPTION,
      inputSchema: input(
        {
          kind: oneOf(OSINT_KINDS, 'ip, whois, google, name or darkweb; see the tool description'),
          value: str(
            'The IP, domain, Gmail address, personal name or dark-web search term. Required except for kind=ip, and for kind=darkweb when title, content or author is given',
          ),
          lang: langArg('kind=name: language code for the answer'),
          title: str('kind=darkweb: search in post titles only'),
          content: str('kind=darkweb: search in post text only'),
          author: str('kind=darkweb: exact author'),
          post_id: str('kind=darkweb: one post id from a previous result, to read it in full', { minLength: 1 }),
          page: int('kind=darkweb: 1-based page (default 1)', { minimum: 1 }),
          page_size: int('kind=darkweb: posts per page, max 100 (default 25)', { minimum: 1, maximum: 100 }),
        },
        ['kind'],
      ),
      annotations: mutating('OSINT lookup'),
      handler: async (args) => {
        const tool = 'checkleaked_osint_lookup';
        const { kind, lang } = args;
        const v: string | undefined = typeof args.value === 'string' ? args.value.trim() || undefined : undefined;
        if (kind === 'ip') return r.get('ip', v ? { ip: v } : {});
        if (kind === 'darkweb') {
          if (args.post_id) return r.get(`leakradar/dark-web/post/${encodeURIComponent(args.post_id)}`);
          const post = { ...(v ? { query: v } : {}), ...defined(args, ['title', 'content', 'author']) };
          if (!Object.keys(post).length) refuse(tool, 'kind=darkweb needs `value`, or one of title, content, author');
          return r.post('leakradar/dark-web/search', { ...post, ...defined(args, ['page', 'page_size']) });
        }
        if (!v) refuse(tool, `kind=${kind} needs \`value\``);
        if (kind === 'whois') return r.get('domain-whois', { domain: v });
        if (kind === 'google') {
          if (!EMAIL_RE.test(v)) refuse(tool, 'kind=google needs a Gmail or Google Workspace email address');
          return r.get('ghunt', { email: v });
        }
        return r.getSite('name/insight', lang ? { name: v, lang } : { name: v });
      },
    },
  ];
}
