# Workflows

`ck` below stands for `python3 scripts/checkleaked.py`.

## Personal exposure check (free, 2 calls)

1. `ck email-exposure you@example.com` → breaches that contain the address.
2. Ask whether the user wants to test a password they use. If yes, have them
   pipe it: `printf '%s' "$PW" | ck password-exposure -`. Never echo it back.
3. For each breach the user cares about: `ck breach <Name>` → what data leaked.
4. Report: breaches by date (newest first), data types exposed, actions.

## Full personal audit (paid, ~3-4 lookups per identifier)

For each email / username the user owns:

1. `ck search you@example.com --type email --out search.json`
2. `ck dehashed you@example.com --type email --out dehashed.json`
3. `ck experimental you@example.com --type email --out experimental.json`
4. Optional (Plus/Pro): `ck leakradar-email you@example.com` for infostealer logs.
   A hit there means a device that logged into that site was infected: tell the
   user to clean the device before changing passwords.

Merge the three result files by breach name. Count distinct breaches and
distinct masked passwords. Ask the user which of the exposed passwords (shown
masked, e.g. `h*****2`) they still use; those go first in the action list.
Offer `ck track add you@example.com --type email` so new leaks trigger an alert.

## Company domain audit (Plus/Pro)

Only for a domain the user administers.

1. `ck domain-summary example.com --light` → employee / customer / third-party exposure counts.
2. `ck call GET /leakradar/domain/report --query 'domain=example.com'` → full report.
3. `ck search example.com --type domain --max-rows 20` → sample of leaked accounts.
4. `ck whois example.com` → registrar and expiry (domain hijack risk).

Report: exposure counts, the most recent leaks, which employees need a forced
password reset, whether SSO/2FA covers them, and `ck track add example.com --type domain`.

## Incident triage

- Hash found in logs or a dump: `ck crack <hash>` → plaintext if known.
  Then `ck search <hash> --type hash` to see where else it appears.
- Suspicious IP: `ck ip 203.0.113.7` (country, ISP, hosting vs residential),
  then `ck dehashed 203.0.113.7 --type ip_address` for accounts tied to it.
- Phishing domain: `ck whois suspicious-domain.tld` (age, registrar).

## Monitoring in a pipeline

```bash
export CHECKLEAKED_API_KEY=...   # from a secret store, not the repo
python3 scripts/checkleaked.py email-exposure "$EMAIL" --compact > exposure.json
found=$(python3 -c 'import json;print(json.load(open("exposure.json")).get("found",0))')
[ "$found" -gt 0 ] && echo "::warning::$EMAIL appears in $found breach records"
```

Exit codes make it script-friendly: 0 ok, 2 API refusal, 1 network/usage.
For push alerts on new leaks, prefer `track add` plus a webhook
(`ck call POST /webhook '{"url":"https://your.endpoint/hook"}'`) over polling.

## AI dossier (Pro)

`ck investigate you@example.com --type email` runs the CheckLeaked agent over
the web and every engine and returns a Markdown dossier with sources. It takes
minutes; tell the user before starting, and summarize the dossier instead of
pasting it whole.
