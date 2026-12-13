# CheckLeaked plugin

Data-breach search and OSINT lookups from [CheckLeaked.cc](https://checkleaked.cc) inside Claude: is my email or password in a breach, which leaked records contain an account, how exposed is a company domain, what is the plaintext of a leaked hash, where is an IP.

What it contains:

- A remote MCP connector, `https://mcp.checkleaked.cc/mcp` (Streamable HTTP), with the `checkleaked_*` tools.
- One skill, `checkleaked-connector`, that tells Claude which tool to use, to run the free checks first, to mask passwords, to search only identifiers the user owns or may assess, and to confirm before many paid searches.

What it needs:

- Nothing for the free tools: email and password exposure checks, the breach catalog and the daily security briefing.
- A CheckLeaked.cc API key (bot token from https://checkleaked.cc/botLinks) for record search, OSINT lookups and monitoring. Enter it when you enable the plugin; it is stored as a sensitive value and sent only to `mcp.checkleaked.cc` as a bearer token. Plans: https://checkleaked.cc/pricing

Data handling: every lookup goes to `mcp.checkleaked.cc`, which queries CheckLeaked.cc's breach indexes. For the free email and password checks the MCP server receives the value, hashes it, and sends only a prefix onward (24 hex characters of the email's SHA-256, 5 of the password's SHA-1). Privacy policy: https://checkleaked.cc/privacyPolicy

## API search history

Ask “Is API search history enabled?” to read the setting. You can also ask to
turn it on or off. This account preference defaults to off and is separate
from the web and bot setting. Enabling it links future eligible API searches
to My Searches. Disabling it preserves earlier history. The service keeps
the shared search result in either case.

Docs: https://checkleaked.cc/developers · Support: https://checkleaked.cc/contact · License: MIT

Other ways to use CheckLeaked in AI agents: the same skill without a connector, driving a standard-library Python script instead, lives in [`skills/checkleaked`](../../skills/checkleaked) (Claude Code: `/plugin marketplace add eduair94/CheckLeakedCC`; other agents: `npx skills add eduair94/CheckLeakedCC`).
