# CheckLeaked.cc API reference (for the skill)

Full interactive docs: https://api.checkleaked.cc/docs (OpenAPI 3:
https://api.checkleaked.cc/openapi.json).

## Bases and auth

| Base | Used for | Auth |
|---|---|---|
| `https://api.checkleaked.cc/api` | searches, OSINT, tracking, k-anonymity checks | header `api-key: <bot token>` (k-anonymity routes need none) |
| `https://checkleaked.cc/api` | breach registry, news, plans, stats | none |

Bot token: https://checkleaked.cc/botLinks. The same token works for the MCP
server (`https://mcp.checkleaked.cc/mcp`, `Authorization: Bearer <token>`).

## Script commands and the routes behind them

| Command | Route | Notes |
|---|---|---|
| `email-exposure EMAIL` | `POST /public/breach/email` `{"hash": sha256(lower(email))[:24]}` | Free. Returns `found` and `sources[{name,date}]` |
| `password-exposure [-]` | `GET /public/pwned/range/{sha1[:5]}` | Free. Script compares suffixes locally → `{pwned,count}` |
| `breach NAME` | `GET checkleaked.cc/api/breaches/{name}` | Free. Title, Domain, BreachDate, PwnCount, DataClasses, Description |
| `breaches --search Q` | `POST checkleaked.cc/api/breaches` `{page,itemsPerPage,search,sortBy,sortDesc}` | Free. `{items,total}` |
| `latest-breach` | `GET checkleaked.cc/api/hibp/latest-breach` | Free |
| `news [--lang es]` | `GET checkleaked.cc/api/news/latest` | Free |
| `auth` | `GET /auth` | Key check |
| `history-settings` | `GET /search_settings` | Current account preference for API searches |
| `history-settings --save-history true` or `false` | `POST /search_settings` | Send a JSON boolean in `save_history` only after the user explicitly chooses the new setting |
| `search VALUE --type T [--page N] [--order desc]` | `GET /leak_check?check=VALUE&type=T&page=N&order=desc` | `found`, `foundWithPass`, `has_more`, `results[{line,email,password,sources,lastBreach}]`. Up to 1,000 matches per page, 10 pages; each page is a search of its own |
| `dehashed VALUE --type T [--page N]` | `POST /dehashed` `{entry,type,page}` | `entries[{entry:{email,name,address,phone,database_name,...}}]`, paginated |
| `experimental VALUE --type T` | `POST /experimental` `{entry,type}` | Snusbase. Rows with `hasMoreInfo:true` are truncated (`?loadAll=true` on Pro/Plus via `call`) |
| `crack HASH` | `POST /crack_hash` `{hash}` | `{hash, plain}`; MD5, SHA1, SHA256, NTLM... |
| `ip [IP]` | `GET /ip?ip=` | Country, region, city, ISP, ASN |
| `whois DOMAIN` | `GET /domain-whois?domain=` | Registrar, dates, name servers |
| `ghunt GMAIL` | `GET /ghunt?email=` | Pro/Plus. Google profile, Maps reviews, calendar |
| `leakradar-email VALUE` | `POST /leakradar/search/email?page=&page_size=` `{email,search}` | Plus/Pro. Infostealer credentials; 1 credit per page that opens new records |
| `domain-summary DOMAIN [--light]` | `GET /leakradar/domain/summary?domain=&light=` | Plus/Pro. Employee / customer / third-party counts |
| `track add ENTRY --type T` | `POST /tracking/new` `{entry,type}` | T = email, username, domain |
| `track list` / `track limits` | `GET /tracking/user` / `GET /tracking/limit` | |
| `investigate TERM [--type]` | `POST /worm_report` `{term,type}` | Pro. Minutes long; returns a Markdown dossier with sources |
| `call METHOD PATH [JSON]` | any route | `--query 'a=b&c=d'`, `--site` for the free base, `--no-auth` |

### API search history

`GET /search_settings` and `POST /search_settings` use the `api-key` header.
Both return `{"save_history": true}` or `{"save_history": false}`.
The account default is false. Enabling it links
future eligible LeakCheck, Dehashed, Experimental and LeakRadar API searches
to My Searches. The web and bot setting is independent. Turning API history
off leaves existing links and shared results intact.

To skip a link for one supported request, pass `save_history=false` in the
query or `{"save_history": false}` as part of the JSON body. Either opt-out
takes precedence. A per-request `true` cannot enable history for the account.
The legacy LeakCheck option `hideEntry=true` incurs a credit even if there are no matches.

The npm SDK reads the setting with `await api.searchHistory.getSettings()`.
After an explicit request to enable it, use
`await api.searchHistory.setSettings({ save_history: true })`.
Use `false` to disable it.

### Search types

- `search --type`: `auto` (detects), `email`, `username`, `keyword`, `domain`,
  `phone`, `hash`, `password`, `origin` (all accounts of a site), `phash`
  (password hash). `auto` is refused on the Free plan: pass an explicit type.
- `dehashed --type`: `email`, `username`, `ip_address`, `name`, `address`,
  `phone`, `vin`, `free` (all fields). Value 4-50 characters.
- `experimental --type`: `email`, `username`, `mass` (all fields), `lastip`,
  `password`, `name`, `hash`. Value 4-50 characters.

### Other useful routes (via `call`)

- `GET /leakradar/domain/report?domain=` — composite domain report.
- `POST /leakradar/search/advanced` — credential search with filters.
- `POST /leakradar/dark-web/search` `{query}` — dark-web posts.
- `POST /tracking/history`, `GET /tracking/history/{id}` — what a monitored entry found (entry ids come from `track list`).
- `GET /search_history`, `GET /search_history/{id}` — saved LeakCheck searches and one stored result (`history` command).
- `GET /search_history/dehashed`, `GET /search_history/dehashed/result?query=&result_page=` — saved DeHashed searches (Pro).
- `GET /search_history/experimental`, `GET /search_history/experimental/result?query=&type=&wildcard=` — saved Snusbase (Experimental) searches (Pro).
  These reads return the latest stored results without using credits. Only call `POST /search_history/clear` if the user explicitly requests deletion across all engines.
- `GET /webhook`, `POST /webhook` `{url, format}` — signed `tracking.finding` deliveries to your HTTPS endpoint;
  `format` = `json` (Zapier, Make, n8n, SIEM), `slack`, `discord`, `teams`, `google_chat` or `auto`. `POST /webhook/test` sends a sample.
- `POST /deep_report` — structured AI risk report from results you already fetched (Pro).

## Errors

The script prints `{"error": "...", "status": N}` and exits 2. When the plan caused the refusal it adds
`"upgrade": {"pricing": "<pricing link>", "note": "..."}`.

| Message / status | Meaning | What to tell the user |
|---|---|---|
| `Unauthorized` (401) | Key missing, wrong or expired | Copy the bot token again from /botLinks; check the plan is active (`auth`) |
| `daily_limit`, "Daily ... limit" (429) | Daily lookups used up | Wait for the daily reset or upgrade at https://checkleaked.cc/pricing |
| `rate_limited` (429) | Too many calls too fast | Wait a few seconds and retry once |
| Plan / "Plus or Pro" message | Feature not in the plan | Name the plan needed; link /pricing |
| `success:false` with a message (HTTP 200) | Bad input or upstream engine down | Show the message; try another engine (`dehashed`, `experimental`) |
| `Could not reach ...` (exit 1) | Network blocked | See SKILL.md section 5 |

## curl equivalents (no Python)

```bash
# Free: email exposure (send only a hash prefix)
H=$(printf '%s' 'you@example.com' | tr 'A-Z' 'a-z' | sha256sum | cut -c1-24)
curl -s -X POST https://api.checkleaked.cc/api/public/breach/email \
  -H 'content-type: application/json' -d "{\"hash\":\"$H\"}"

# Free: password exposure (match the suffix locally)
S=$(printf '%s' "$PW" | sha1sum | cut -c1-40 | tr 'a-f' 'A-F')
curl -s https://api.checkleaked.cc/api/public/pwned/range/${S:0:5} | grep -c "${S:5}"

# Paid: leaked records for an email
curl -s "https://api.checkleaked.cc/api/leak_check?check=you@example.com&type=email" \
  -H "api-key: $CHECKLEAKED_API_KEY"
```
