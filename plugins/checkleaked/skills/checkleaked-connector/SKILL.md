---
name: checkleaked-connector
description: Check whether an email, username, domain, phone, password or hash appears in data breaches or infostealer logs, read the public breach catalog, and run OSINT lookups (IP, domain WHOIS, Google account, dark-web posts) with the CheckLeaked.cc connector tools (checkleaked_*). Use when the user asks if an account or password was leaked, hacked or pwned, wants a breach exposure audit of themselves or of a company domain they manage, needs to triage an incident (crack a hash, look up an IP), wants details of a known breach, wants accounts monitored for new leaks, or asks to read or change the API search history preference.
license: MIT
metadata:
  author: checkleaked.cc
  version: "1.1.0"
  homepage: https://checkleaked.cc/developers
---

# CheckLeaked.cc breach search

This plugin connects the CheckLeaked.cc MCP server (`https://mcp.checkleaked.cc/mcp`).
Every lookup is a `checkleaked_*` tool call. The breach catalog and the site
information tools work without an account. The other tools use the user's
CheckLeaked account: the sign-in the assistant asks for (ChatGPT, Claude.ai),
or the key entered when enabling the plugin (Claude Code).

## 1. Pick the tool

| The user wants | Tool | Account? |
|---|---|---|
| Details of a named breach (date, size, data types) | `checkleaked_site_breach_search`, then `checkleaked_site_breach_get` | no |
| Latest or largest breaches | `checkleaked_site_breach_search` with `sortBy` `AddedDate` or `PwnCount` | no |
| Today's security news, site FAQ, plans, changelog | `checkleaked_site_info_get` (`topic` briefing, faq, plans, changelog) | no |
| "Was my email in a breach?" or "Is this password leaked?" (yes/no) | `checkleaked_exposure_check` | yes |
| Leaked records for an email, username, phone, domain or hash | `checkleaked_leaks_search` (default `source` leakcheck) | yes |
| Records for a full name, street address, IP, VIN or crypto address | `checkleaked_leaks_search` with `source` dehashed | yes |
| Every account that used a password, or logged in from an IP | `checkleaked_leaks_search` with `source` snusbase | yes |
| Sites where infostealer malware captured a person's logins | `checkleaked_stealer_search` (`mode` sites or credentials) | yes |
| Stealer-log exposure of a company domain | `checkleaked_stealer_search` with `mode` domain | yes |
| Raw stealer-log file lines | `checkleaked_stealer_files_search` | yes |
| Plaintext of a hash from an incident | `checkleaked_hash_crack` | yes |
| IP geolocation, domain WHOIS, Google account, dark-web posts | `checkleaked_osint_lookup` (`kind` ip, whois, google, darkweb) | yes |
| Alerts when new leaks appear | `checkleaked_monitor_get`, then `checkleaked_monitor_update` | yes |
| API history preference | `checkleaked_search_history_manage` with action `get_settings` or `set_settings` | yes |
| Past searches, webhook, private bots | `checkleaked_search_history_manage`, `checkleaked_webhook_manage`, `checkleaked_private_bot_manage` | yes |
| The connected account's plan and searches left today | `checkleaked_account_get` | yes |

Use `checkleaked_exposure_check` when a yes/no answer is enough. Use
`checkleaked_leaks_search` only when the user wants the records themselves or
a deeper audit.

## 2. When a tool says the account is missing or rejected

Where the assistant offers to connect or sign in, tell the user to sign in to
their CheckLeaked account there. In Claude Code, tell them to copy their bot
token from
https://checkleaked.cc/botLinks?utm_source=mcp&utm_medium=ai&utm_campaign=key
and enter it in the plugin's settings (`/plugin` → CheckLeaked → configure).
Never ask for the key in the chat and never repeat it.
`checkleaked_account_get` shows the plan once the account is connected.

When a refusal carries an `upgrade` object, the user's plan set the limit
(searches used for the day, or a search type the plan does not include): say
which limit it was and give its `pricing` link once. Do not retry the call.

Record searches use the account's daily searches. Before running more than
about five of them in one task, say how many you will run and confirm with the
user. Confirm before any call that changes the account: `checkleaked_monitor_update`,
`checkleaked_search_history_manage` with action `clear` or `set_settings`, and the `set` or
`delete` actions of the webhook and bot tools.

### API search history

Use `checkleaked_search_history_manage` with `{"action":"get_settings"}`
when the user asks about the current preference. It defaults to off and is
independent of the web and bot setting.

Only write after the user explicitly chooses on or off. To enable links,
send `{"action":"set_settings","save_history":true}`. To stop linking
future API searches, use `false`. Check the returned `save_history` value
before reporting success. Both choices preserve the shared result and
existing history. A request to skip one search does not authorize changing
the account preference.

## 3. Rules for handling results

- **Authorization.** Search only identifiers the user owns, administers, or is
  authorized to assess (their accounts, their company's domain, an incident
  they are handling). If the request targets a private person with no such
  link (an ex, a coworker, a stranger), decline the record search and offer
  an exposure check of the user's own addresses instead.
- **Passwords.** Results can contain plaintext passwords. Show them masked
  (`h*****2`, first and last character) unless the user explicitly asks to see
  the passwords of an account they own. Never copy full passwords into
  summaries, tickets or files unless asked.
- **Exposure checks.** `checkleaked_exposure_check` hashes the email or
  password inside the CheckLeaked MCP server and sends only a short hash
  prefix to the breach index. Say so if the user asks.
- **Never use leaked credentials** to sign in anywhere, and do not help others
  do so.
- **Big results.** Summarize. Do not paste hundreds of rows; group by breach.

## 4. Report back

1. Verdict: exposed or not, and how many records or breaches.
2. Which breaches (name, date) and what data leaked (emails, passwords, phones, addresses).
3. Whether passwords were exposed, and ask which are still in use (never guess).
4. Actions: change reused passwords (newest breach first), enable 2FA, use a
   password manager, watch for phishing that cites the leaked data, and offer
   `checkleaked_monitor_update` for ongoing alerts. A hit in infostealer logs
   means a device was infected: clean it before changing passwords.

## 5. Recipes

- **Quick personal check:** `checkleaked_exposure_check` with the email → for
  each breach the user cares about, `checkleaked_site_breach_get` → report.
- **Full personal audit:** `checkleaked_leaks_search` (type `email`), then
  `checkleaked_stealer_search` (`mode` sites); merge by breach name.
- **Company domain (only a domain the user administers):**
  `checkleaked_stealer_search` (`mode` domain) → `checkleaked_leaks_search`
  with type `domain` for a sample → `checkleaked_osint_lookup` (`kind` whois).
- **Incident triage:** `checkleaked_hash_crack` for a hash,
  `checkleaked_osint_lookup` (`kind` ip) for an IP, (`kind` whois) for a
  suspicious domain.
- **Breach research (no account):** `checkleaked_site_breach_search` by
  company name → `checkleaked_site_breach_get` → summarize date, size and
  exposed data, with the checkleaked.cc link.
