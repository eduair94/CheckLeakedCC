---
name: checkleaked-connector
description: Check whether an email, username, domain, phone, password or hash appears in data breaches, and run OSINT lookups (IP, domain WHOIS, Gmail accounts, stealer logs) with the CheckLeaked.cc connector tools (checkleaked_*). Use when the user asks if an account or password was leaked, hacked or pwned, wants a breach exposure audit of themselves or of a company domain they manage, needs to triage an incident (crack a hash, look up an IP), or wants accounts monitored for new leaks. Email and password exposure checks are free.
license: MIT
metadata:
  author: checkleaked.cc
  version: "1.0.0"
  homepage: https://checkleaked.cc/developers
---

# CheckLeaked.cc breach search

This plugin connects the CheckLeaked.cc MCP server (`https://mcp.checkleaked.cc/mcp`).
Every lookup is a `checkleaked_*` tool call. Free tools work without an API
key; the rest use the user's CheckLeaked account: the sign-in the assistant
asks for (ChatGPT, Claude.ai), or the key entered when enabling the plugin
(Claude Code).

## 1. Pick the tool

| The user wants | Tool | Key? |
|---|---|---|
| "Was my email in a breach?" (quick) | `checkleaked_email_breach_kanon` | no |
| "Is this password leaked?" | `checkleaked_pwned_password` | no |
| Details on a named breach | `checkleaked_site_breach_search`, then `checkleaked_site_breach` | no |
| Latest breach, today's security news | `checkleaked_site_latest_breach`, `checkleaked_site_briefing` | no |
| Leaked records for an email, username, phone, domain or hash | `checkleaked_leak_check` (start here) | yes |
| Deeper sweep with other engines | `checkleaked_dehashed`, `checkleaked_experimental` | yes |
| Infostealer logs for an email or username | `checkleaked_leakradar_email_search` | Plus/Pro |
| Exposure of a company domain (employees, customers) | `checkleaked_leakradar_domain_summary` | Plus/Pro |
| Plaintext of a hash from an incident | `checkleaked_crack_hash` | yes |
| IP geolocation / ISP, domain WHOIS | `checkleaked_ip_lookup`, `checkleaked_domain_whois` | yes |
| Google account footprint of a Gmail address | `checkleaked_ghunt` | Pro/Plus |
| Alert me when new leaks appear | `checkleaked_tracking_new`, `checkleaked_tracking_entries` | yes |
| Plan, key status, prices | `checkleaked_ping`, `checkleaked_site_plans` | — |

Start with the free tools when they answer the question. Use the paid search
only when the user wants the actual records or a deeper audit.

## 2. When a tool says the key is missing or rejected

Where the assistant offers to connect or sign in, tell the user to sign in to
their CheckLeaked account there (a free account works). In Claude Code, tell
them to copy their bot token from
https://checkleaked.cc/botLinks?utm_source=mcp&utm_medium=ai&utm_campaign=key
and enter it in the plugin's settings (`/plugin` → CheckLeaked → configure).
Never ask for the key in the chat and never repeat it. `checkleaked_ping` shows
the plan once the account is connected.

When a refusal carries an `upgrade` object, the user's plan set the limit
(daily searches used, or a search type the plan lacks): say which limit it was
and offer its `pricing` link once. Do not retry the call.

Each search spends one of the account's daily lookups. Before running more
than about five paid searches in one task, say how many you will run and
confirm with the user.

## 3. Rules for handling results

- **Authorization.** Search only identifiers the user owns, administers, or is
  authorized to assess (their accounts, their company's domain, an incident
  they are handling). If the request targets a private person with no such
  link (an ex, a coworker, a stranger), decline the record search and offer
  the free email check for the user's own addresses instead.
- **Passwords.** Results can contain plaintext passwords. Show them masked
  (`h*****2`, first and last character) unless the user explicitly asks to see
  the passwords of an account they own. Never copy full passwords into
  summaries, tickets or files unless asked.
- **Password checks.** `checkleaked_pwned_password` sends the password to the
  CheckLeaked MCP server, which hashes it and sends only 5 characters of the
  SHA-1 onward to the breach index. Say so if the user asks; offer to have them
  type a password they no longer use if they are wary.
- **Big results.** Summarize. Do not paste hundreds of rows; group by breach.

## 4. Report back

1. Verdict: exposed or not, and how many records / breaches.
2. Which breaches (name, date) and what data leaked (emails, passwords, phones, addresses).
3. Whether passwords were exposed, and ask which are still in use (never guess).
4. Actions: change reused passwords (newest breach first), enable 2FA, use a
   password manager, watch for phishing that cites the leaked data, and offer
   `checkleaked_tracking_new` for ongoing alerts. A hit in infostealer logs
   means a device was infected: clean it before changing passwords.

## 5. Recipes

- **Personal check (free):** `checkleaked_email_breach_kanon` → for each breach
  the user cares about, `checkleaked_site_breach` → report.
- **Full personal audit:** `checkleaked_leak_check` (type `email`), then
  `checkleaked_dehashed` and `checkleaked_experimental`; merge by breach name;
  optional `checkleaked_leakradar_email_search`.
- **Company domain (Plus/Pro, only a domain the user administers):**
  `checkleaked_leakradar_domain_summary` → `checkleaked_leak_check` with type
  `domain` for a sample → `checkleaked_domain_whois`.
- **Incident triage:** `checkleaked_crack_hash` for a hash,
  `checkleaked_ip_lookup` for an IP, `checkleaked_domain_whois` for a
  suspicious domain.
