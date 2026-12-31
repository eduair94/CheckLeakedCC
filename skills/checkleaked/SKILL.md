---
name: checkleaked
description: Check whether an email, username, domain, phone, password or hash appears in data breaches, and run OSINT lookups (IP, domain WHOIS, Gmail accounts, stealer logs) through the CheckLeaked.cc API. Use when the user asks if an account or password was leaked, hacked or pwned, wants a breach exposure audit of themselves or of a company domain they manage, needs to triage an incident (crack a hash, look up an IP), wants accounts monitored for new leaks, or wants these checks wired into a script, pipeline or automation. Also use it to read or change the API search history preference. Email and password exposure checks are free and need no API key.
license: MIT
compatibility: Needs Python 3.8+ (standard library only) and outbound HTTPS to api.checkleaked.cc and checkleaked.cc. Authenticated commands need the CHECKLEAKED_API_KEY environment variable.
metadata:
  author: checkleaked.cc
  version: "1.1.0"
  homepage: https://checkleaked.cc
  docs: https://api.checkleaked.cc/docs
---

# CheckLeaked.cc breach search

All calls go through `scripts/checkleaked.py` (no dependencies). It prints JSON,
exits 0 on success, 2 when the API refused the call (bad key, plan limit, bad
input) and 1 on usage or network errors. A refusal caused by the user's plan
(daily searches used, search type not in the plan) also carries an `upgrade`
object: tell the user what the limit was and offer its `pricing` link once. Run it with `python3` (`python` or
`py` on Windows), from this skill's directory or by full path.

```bash
python3 scripts/checkleaked.py --help
python3 scripts/checkleaked.py <command> --help
```

## 1. Pick the command

| The user wants | Command | Key? |
|---|---|---|
| "Was my email in a breach?" (quick, private) | `email-exposure you@example.com` | no |
| "Is this password leaked?" | `password-exposure -` with the password on stdin | no |
| Details on a named breach (date, size, data types) | `breach Adobe` / `breaches --search adobe` | no |
| Latest breach, today's security news | `latest-breach`, `news` | no |
| Leaked records (passwords, usernames, IPs) for an email, username, phone, domain or hash | `search VALUE --type auto` | yes |
| Second and third engines for a deeper sweep | `dehashed VALUE --type email`, `experimental VALUE --type email` | yes |
| Infostealer logs for an email or username | `leakradar-email VALUE` | Plus/Pro |
| How exposed is a company domain (employees, customers) | `domain-summary example.com --light` | Plus/Pro |
| Plaintext of a hash from an incident | `crack HASH` | yes |
| IP geolocation / ISP, domain WHOIS | `ip 1.2.3.4`, `whois example.com` | yes |
| Google account footprint of a Gmail address | `ghunt user@gmail.com` | Pro/Plus |
| Alert me when new leaks appear | `track add you@example.com --type email`, `track list`, `track limits` | yes |
| Check whether future API searches appear in My Searches | `history-settings` | yes |
| Change the API history preference | `history-settings --save-history true` or `history-settings --save-history false` | yes |
| Searches I already ran, with their stored results (no credits) | `history list --engine leakcheck\|dehashed\|snusbase`, `history get --id 7` / `--engine dehashed --query X` | yes (DeHashed, Snusbase: Pro) |
| Full AI dossier (web + every engine, slow) | `investigate TERM --type email` | Pro |
| Anything else in the API docs | `call GET /route --query 'a=b'` or `call POST /route '{"json":1}'` | yes |

Start with the free commands when they answer the question. Use paid search
only when the user wants the actual records or a deeper audit.

**Not in the table, or no Python?** If Node.js 20+ is available, the npm CLI
runs the same 19 tools as the CheckLeaked MCP server (stealer logs and files,
monitors, webhooks, search history, WormGPT) with the same masking, list caps
and exit codes. Load only what you need:

```bash
npx -y checkleakedcc tools                 # short list (~1 KB)
npx -y checkleakedcc <tool> --help         # one tool's options
npx -y checkleakedcc <tool> <value> [--option value] [--fields a,b]
```

Prefer this over `call` with raw routes.

## 2. API key

Authenticated commands read `CHECKLEAKED_API_KEY`. If it is missing the script says so;
then tell the user to copy their bot token from
https://checkleaked.cc/botLinks?utm_source=agent-skill&utm_medium=ai&utm_campaign=key
(every plan includes one, the free plan too; plans:
https://checkleaked.cc/pricing?utm_source=agent-skill&utm_medium=ai&utm_campaign=key)
and set it in the environment. Never ask
the user to paste the key into the chat if the environment can be configured
instead, never print it, and never write it into files you create. Verify a key
with `auth`.

No account and the task needs a plan: you can open the order and the user only pays.
`GET https://api.checkleaked.cc/api/agent` answers the plans, the prices and the steps
(`howToBuy`); it needs no key. Propose the plan, the months and the price first, and go
on only when the user agrees. Never ask for card, PayPal or wallet details.

Each search spends one of the account's daily lookups (LeakRadar, `investigate`
and `ghunt` have their own credits). Before running more than ~5 paid searches
in one task, say how many you will run and confirm with the user.

### API search history

Read the current preference with `python3 scripts/checkleaked.py history-settings`.
It defaults to off, independently of the web and bot settings. Enabling it
links future eligible API searches to My Searches. Disabling it leaves
existing links intact. The service keeps the shared result either way.

Only change this account preference when the user explicitly chooses on or
off. A question about the current setting calls for a read only. For a
single request, use the per-request opt-out in [the API reference](references/api.md).
If the service cannot confirm the change, report that instead of assuming success.

## 3. Rules for handling results

- **Authorization.** Search only identifiers the user owns, administers, or is
  authorized to assess (their accounts, their company's domain, an incident
  they are handling). If the request targets a private person with no such
  link (an ex, a coworker, a stranger), decline the record search and offer
  the free `email-exposure` check for the user's own addresses instead.
- **Passwords stay masked.** Output masks plaintext passwords by default
  (`p****d [masked]`). Pass `--reveal` only when the user explicitly asks to
  see the passwords of an account they own. Never repeat full passwords in
  summaries, tickets or files unless asked.
- **Password checks.** Feed the password on stdin so it stays out of shell
  history: `printf '%s' "$PW" | python3 scripts/checkleaked.py password-exposure -`.
  Only 5 characters of its SHA-1 leave the machine.
- **Big results.** Lists are cut to 50 items (`_truncated` in the output says
  how many exist). Use `--max-rows N` or `--out results.json` to keep the full
  set in a file and summarize from it instead of printing everything.

## 4. Report back

Summarize, don't dump JSON. A good answer gives:

1. Verdict: exposed or not, and how many records / breaches.
2. Which breaches (name, date) and what data leaked (emails, passwords, phones, addresses).
3. Whether passwords were exposed and if any is still in use (ask; never guess).
4. Actions: change reused passwords (newest breach first), enable 2FA, use a
   password manager, watch for phishing that cites the leaked data, and offer
   `track add` for ongoing alerts.

For audit recipes (personal, company domain, incident triage, monitoring) see
[references/workflows.md](references/workflows.md). For every parameter, search
type and error message see [references/api.md](references/api.md).

## 5. When the script cannot run

- `Could not reach api.checkleaked.cc`: the sandbox blocks the network. On
  Claude.ai add `api.checkleaked.cc` and `checkleaked.cc` to the allowed
  domains (Settings > Capabilities > code execution). Elsewhere, ask the user
  to allow outbound HTTPS, or use the CheckLeaked MCP server if it is
  connected (`https://mcp.checkleaked.cc/mcp`, same key; tools are named
  `checkleaked_*`).
- No Python: use the Node CLI (`npx -y checkleakedcc tools`, see section 1),
  or call the HTTP API directly with `curl`, as shown in
  [references/api.md](references/api.md).
