#!/usr/bin/env python3
"""CheckLeaked.cc command line for AI agents and scripts.

Standard library only (Python 3.8+), so it runs in Claude, ChatGPT/Codex,
Gemini CLI, Cursor or any sandbox that can reach https://api.checkleaked.cc.

The API key is read from the CHECKLEAKED_API_KEY environment variable
(get one at https://checkleaked.cc/botLinks). Free commands work without it.

Output is JSON on stdout. Plaintext passwords in results are masked unless
--reveal is passed. Exit codes: 0 ok, 1 usage or network error, 2 the API
answered with an error (bad key, plan limit, invalid input...).

Run `python3 checkleaked.py --help` for the command list.
"""
import argparse
import getpass
import hashlib
import http.client
import json
import os
import re
import socket
import sys
import urllib.error
import urllib.parse
import urllib.request

VERSION = "1.0.0"
API_URL = os.environ.get("CHECKLEAKED_API_URL", "https://api.checkleaked.cc/api").rstrip("/")
SITE_URL = os.environ.get("CHECKLEAKED_SITE_URL", "https://checkleaked.cc/api").rstrip("/")
USER_AGENT = "checkleaked-skill/" + VERSION
KEY_ENV = "CHECKLEAKED_API_KEY"

# Field names whose values are plaintext secrets. Hashes stay visible: they are
# what the user needs for crack_hash, and they are not usable as a password.
SECRET_FIELDS = re.compile(r"^(password|pass|passwd|plaintext|cleartext|clear_password|plain_password|pwd)$", re.I)


class ApiError(Exception):
    def __init__(self, message, status=None, body=None):
        super().__init__(message)
        self.status = status
        self.body = body


def api_key(required):
    key = (os.environ.get(KEY_ENV) or os.environ.get("CHECKLEAKED_KEY") or "").strip()
    if required and not key:
        raise ApiError(
            "This command needs an API key. Set the %s environment variable to the bot token "
            "from https://checkleaked.cc/botLinks?utm_source=agent-skill&utm_medium=ai&utm_campaign=key "
            "(every plan includes one, the free plan too; free commands: email-exposure, "
            "password-exposure, breach, breaches, latest-breach, news)." % KEY_ENV
        )
    return key


def request(method, path, query=None, body=None, base=None, auth=True, timeout=120):
    url = (base or API_URL) + path
    if query:
        clean = {k: v for k, v in query.items() if v is not None and v != ""}
        if clean:
            url += "?" + urllib.parse.urlencode(clean)
    headers = {"Accept": "application/json", "User-Agent": USER_AGENT}
    data = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    if auth:
        headers["api-key"] = api_key(required=True)
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            raw = res.read().decode("utf-8", "replace")
            status = res.status
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", "replace")
        status = e.code
    except urllib.error.URLError as e:
        raise ApiError(
            "Could not reach %s (%s). If you run inside a sandbox, allow outbound HTTPS to "
            "api.checkleaked.cc and checkleaked.cc." % (urllib.parse.urlsplit(url).netloc, e.reason)
        )
    except socket.timeout:
        raise ApiError("No answer from %s within %ds. Retry, or raise --timeout on `call`." % (url, timeout))
    except (http.client.HTTPException, ValueError, OSError) as e:
        raise ApiError("Request to %s failed: %s" % (url, e))
    # /worm_report sends newline heartbeats before the JSON body.
    text = raw.strip()
    try:
        payload = json.loads(text) if text else {}
    except ValueError:
        if status >= 400:
            raise ApiError("HTTP %d: %s" % (status, text[:300]), status)
        payload = {"text": text}
    if status >= 400:
        raise ApiError(error_message(payload) or "HTTP %d" % status, status, payload)
    # Business errors come back as HTTP 200 with {"error": ...} or {"success": false}.
    if isinstance(payload, dict):
        err = payload.get("error")
        if err and not payload.get("success"):
            raise ApiError(error_message(payload), status, payload)
        if payload.get("success") is False:
            raise ApiError(error_message(payload) or "The API answered success=false", status, payload)
        # Some routes wrap the payload as {"success": <payload>, "error": null}.
        if set(payload.keys()) <= {"success", "error"} and isinstance(payload.get("success"), (dict, list)):
            return payload["success"]
    return payload


def error_message(payload):
    if not isinstance(payload, dict):
        return None
    err = payload.get("error") or payload.get("message")
    if isinstance(err, dict):
        err = err.get("message") or json.dumps(err)
    return str(err) if err else None


# Refusals a paid plan lifts (the API's own English texts, sent as HTTP 200).
PLAN_REFUSAL = re.compile(
    r"max number of checks reached|your plan does not include|free accounts can run|^plan_required$"
    r"|pro / plus access|not allowed for your current role|max amount of entries in tracking",
    re.IGNORECASE,
)
PRICING_URL = "https://checkleaked.cc/pricing?utm_source=agent-skill&utm_medium=ai&utm_campaign=plan-limit"


def upgrade_hint(message):
    """An `upgrade` block for a refusal the user's plan caused, else None."""
    if not PLAN_REFUSAL.search((message or "").strip()):
        return None
    return {
        "pricing": PRICING_URL,
        "note": "The user's CheckLeaked plan sets this limit. Paid plans raise the daily "
                "searches and add search types. Tell the user and share the link if they want more.",
    }


def mask(value):
    s = str(value)
    if len(s) <= 2:
        return "*" * len(s)
    return s[0] + "*" * (len(s) - 2) + s[-1] + " [masked]"


def mask_line(line, secrets):
    """Combo lines look like `email:password` or `url:login:password`."""
    for s in secrets:
        if len(s) >= 1 and line.endswith(":" + s):
            return line[: -len(s)] + mask(s)
    head, sep, tail = line.rpartition(":")
    if sep and head and tail and not tail.startswith("//") and "*" not in tail:
        return head + ":" + mask(tail)
    return line


def mask_secrets(node):
    if isinstance(node, dict):
        secrets = [str(v) for k, v in node.items()
                   if isinstance(v, (str, int)) and v != "" and SECRET_FIELDS.match(str(k))]
        out = {}
        for k, v in node.items():
            if isinstance(v, (str, int)) and v != "" and SECRET_FIELDS.match(str(k)):
                out[k] = mask(v)
            elif isinstance(v, str) and str(k).lower() in ("line", "combo", "raw", "credential"):
                out[k] = mask_line(v, secrets)
            else:
                out[k] = mask_secrets(v)
        return out
    if isinstance(node, list):
        return [mask_secrets(x) for x in node]
    return node


def truncate_lists(node, max_rows, path, notes):
    if isinstance(node, list):
        if max_rows and len(node) > max_rows:
            notes[path or "$"] = "showing %d of %d" % (max_rows, len(node))
            node = node[:max_rows]
        return [truncate_lists(x, max_rows, path + "[]", notes) for x in node]
    if isinstance(node, dict):
        return {k: truncate_lists(v, max_rows, (path + "." if path else "") + str(k), notes)
                for k, v in node.items()}
    return node


# ---------------------------------------------------------------- free (no key)

def cmd_email_exposure(a):
    email = a.email.strip().lower()
    digest = hashlib.sha256(email.encode("utf-8")).hexdigest()[:24]
    res = request("POST", "/public/breach/email", body={"hash": digest}, auth=False)
    res = dict(res) if isinstance(res, dict) else {"result": res}
    res["note"] = "k-anonymity: only 24 hex chars of SHA-256(email) were sent. Lists breach sources, not records."
    return res


def read_password(a):
    if a.password and a.password != "-":
        return a.password
    if a.password == "-" or not sys.stdin.isatty():
        line = sys.stdin.readline()
        return line.rstrip("\r\n")
    return getpass.getpass("Password to check (not echoed): ")


def cmd_password_exposure(a):
    pw = read_password(a)
    if not pw:
        raise ApiError("Empty password.")
    sha1 = hashlib.sha1(pw.encode("utf-8")).hexdigest().upper()
    prefix, suffix = sha1[:5], sha1[5:]
    res = request("GET", "/public/pwned/range/" + prefix, auth=False)
    count = 0
    for row in (res.get("results") or []) if isinstance(res, dict) else []:
        if str(row.get("suffix", "")).upper() == suffix:
            count = int(row.get("count") or 0)
            break
    return {
        "pwned": count > 0,
        "count": count,
        "note": "k-anonymity: only the first 5 hex chars of SHA-1(password) were sent; the match ran locally.",
    }


def cmd_breach(a):
    res = request("GET", "/breaches/" + urllib.parse.quote(a.name.strip(), safe=""),
                  query={"lang": a.lang}, base=SITE_URL, auth=False)
    if not res:
        raise ApiError("No breach named %r in the registry. Find the exact name with: "
                       "breaches --search %s" % (a.name, a.name), 404)
    return res


def cmd_breaches(a):
    body = {"page": a.page, "itemsPerPage": a.limit, "search": a.search,
            "sortBy": a.sort, "sortDesc": True}
    return request("POST", "/breaches", query={"lang": a.lang}, body=body, base=SITE_URL, auth=False)


def cmd_latest_breach(a):
    return request("GET", "/hibp/latest-breach", base=SITE_URL, auth=False)


def cmd_news(a):
    return request("GET", "/news/latest", query={"lang": a.lang}, base=SITE_URL, auth=False)


# ---------------------------------------------------------------- key required

def cmd_auth(a):
    return request("GET", "/auth")


def cmd_search(a):
    return request("GET", "/leak_check", query={"check": a.value, "type": a.type,
                                                "page": a.page if a.page > 1 else None, "order": a.order})


def cmd_dehashed(a):
    return request("POST", "/dehashed", query={"enrichIps": "true" if a.enrich_ips else None},
                   body={"entry": a.value, "type": a.type, "page": a.page})


def cmd_experimental(a):
    return request("POST", "/experimental", query={"enrichIps": "true" if a.enrich_ips else None},
                   body={"entry": a.value, "type": a.type})


def cmd_crack(a):
    return request("POST", "/crack_hash", body={"hash": a.hash.strip()})


def cmd_ip(a):
    return request("GET", "/ip", query={"ip": a.ip})


def cmd_whois(a):
    return request("GET", "/domain-whois", query={"domain": a.domain})


def cmd_ghunt(a):
    return request("GET", "/ghunt", query={"email": a.email}, timeout=180)


def cmd_leakradar_email(a):
    return request("POST", "/leakradar/search/email",
                   query={"page": a.page, "page_size": a.page_size},
                   body={"email": a.value, "search": a.filter})


def cmd_domain_summary(a):
    return request("GET", "/leakradar/domain/summary",
                   query={"domain": a.domain, "light": "true" if a.light else None})


def cmd_track(a):
    if a.action == "add":
        if not a.entry or not a.type:
            raise ApiError("track add needs <entry> and --type email|username|domain")
        return request("POST", "/tracking/new", body={"entry": a.entry, "type": a.type})
    if a.action == "list":
        return request("GET", "/tracking/user")
    if a.action == "limits":
        return request("GET", "/tracking/limit")
    raise ApiError("Unknown track action: " + a.action)


HISTORY_ROUTES = {"leakcheck": "/search_history", "dehashed": "/search_history/dehashed",
                  "snusbase": "/search_history/experimental"}


def cmd_history_settings(a):
    """Read the API preference by default. Only an explicit boolean updates it."""
    enabled = {"true": True, "false": False, None: None}[a.save_history]
    if enabled is None:
        result = request("GET", "/search_settings")
    else:
        result = request("POST", "/search_settings", body={"save_history": enabled})
    if not isinstance(result, dict) or not isinstance(result.get("save_history"), bool):
        raise ApiError("The API did not return a valid history preference")
    if enabled is not None and result["save_history"] != enabled:
        raise ApiError("The API did not confirm the requested history preference")
    return {"save_history": result["save_history"]}


def cmd_history(a):
    """Read linked searches and their latest stored results without using credits."""
    route = HISTORY_ROUTES[a.engine]
    if a.action == "list":
        return request("GET", route, query={"page": a.page, "page_size": a.page_size, "entry": a.entry})
    if a.engine == "leakcheck":
        if not a.id:
            raise ApiError("history get needs --id (from history list)")
        return request("GET", "%s/%d" % (route, a.id))
    if not a.query:
        raise ApiError("history get --engine %s needs --query (from history list)" % a.engine)
    if a.engine == "dehashed":
        return request("GET", route + "/result", query={"query": a.query, "result_page": a.result_page})
    if not a.type:
        raise ApiError("history get --engine snusbase needs --type (the item's type from history list)")
    return request("GET", route + "/result",
                   query={"query": a.query, "type": a.type, "wildcard": "true" if a.wildcard else None})


def cmd_investigate(a):
    body = {"term": a.term}
    if a.type:
        body["type"] = a.type
    return request("POST", "/worm_report", body=body, timeout=600)


def cmd_call(a):
    body = None
    if a.json:
        try:
            body = json.loads(a.json)
        except ValueError as e:
            raise ApiError("Invalid JSON body: %s" % e)
    path = a.path if a.path.startswith("/") else "/" + a.path
    query = dict(urllib.parse.parse_qsl(a.query)) if a.query else None
    return request(a.method.upper(), path, query=query, body=body,
                   base=SITE_URL if a.site else API_URL, auth=not a.no_auth, timeout=a.timeout)


# ---------------------------------------------------------------- parser

LEAKCHECK_TYPES = ["auto", "email", "username", "keyword", "domain", "phone", "hash", "password", "origin", "phash"]
DEHASHED_TYPES = ["email", "username", "ip_address", "name", "address", "phone", "vin", "free"]
EXPERIMENTAL_TYPES = ["email", "username", "mass", "lastip", "password", "name", "hash"]


def build_parser():
    p = argparse.ArgumentParser(
        prog="checkleaked.py",
        description="CheckLeaked.cc breach search and OSINT from the command line. "
                    "Key: set %s (https://checkleaked.cc/botLinks)." % KEY_ENV,
    )
    p.add_argument("--version", action="version", version="%(prog)s " + VERSION)
    p.add_argument("--reveal", action="store_true", help="show plaintext passwords in results (masked by default)")
    p.add_argument("--compact", action="store_true", help="print JSON on one line")
    p.add_argument("--max-rows", type=int, default=50,
                   help="cut every list in the printed output to N items (default 50, 0 = no limit)")
    p.add_argument("--out", metavar="FILE", help="also write the full (untruncated) JSON result to FILE")
    # Same flags after the command name too ("search x --reveal"); SUPPRESS keeps
    # a value given before the command from being reset to its default.
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--reveal", action="store_true", default=argparse.SUPPRESS, help=argparse.SUPPRESS)
    common.add_argument("--compact", action="store_true", default=argparse.SUPPRESS, help=argparse.SUPPRESS)
    common.add_argument("--max-rows", type=int, default=argparse.SUPPRESS, help=argparse.SUPPRESS)
    common.add_argument("--out", default=argparse.SUPPRESS, help=argparse.SUPPRESS)
    sub = p.add_subparsers(dest="command", metavar="<command>")
    sub.required = True

    def add(name, fn, help_text):
        sp = sub.add_parser(name, help=help_text, description=help_text, parents=[common])
        sp.set_defaults(fn=fn)
        return sp

    sp = add("email-exposure", cmd_email_exposure, "FREE. Which breaches contain an email (k-anonymity, no records)")
    sp.add_argument("email")
    sp = add("password-exposure", cmd_password_exposure,
             "FREE. Has a password been leaked? (k-anonymity). Pass '-' or pipe it on stdin to keep it out of shell history")
    sp.add_argument("password", nargs="?")
    sp = add("breach", cmd_breach, "FREE. Registry record for one breach by name (e.g. Adobe)")
    sp.add_argument("name")
    sp.add_argument("--lang")
    sp = add("breaches", cmd_breaches, "FREE. Search the breach registry by name, domain or description")
    sp.add_argument("--search")
    sp.add_argument("--page", type=int, default=1)
    sp.add_argument("--limit", type=int, default=20)
    sp.add_argument("--sort", default="AddedDate",
                    choices=["ModifiedDate", "BreachDate", "AddedDate", "PwnCount", "Name", "Domain"])
    sp.add_argument("--lang")
    add("latest-breach", cmd_latest_breach, "FREE. Most recently added public breach")
    sp = add("news", cmd_news, "FREE. Today's cybersecurity briefing")
    sp.add_argument("--lang")

    add("auth", cmd_auth, "Check the API key: plan (role) and expiry")
    sp = add("search", cmd_search, "LeakCheck search: leaked records for an email, username, domain, phone, hash...")
    sp.add_argument("value")
    sp.add_argument("--type", default="auto", choices=LEAKCHECK_TYPES)
    sp.add_argument("--page", type=int, default=1, choices=range(1, 11), metavar="1-10",
                    help="next 1,000 matches, when the answer says has_more")
    sp.add_argument("--order", choices=["asc", "desc"], help="desc = newest data first (slower on large domains)")
    sp = add("dehashed", cmd_dehashed, "Dehashed search (paginated)")
    sp.add_argument("value")
    sp.add_argument("--type", default="email", choices=DEHASHED_TYPES)
    sp.add_argument("--page", type=int, default=1)
    sp.add_argument("--enrich-ips", action="store_true", help="add geolocation for every IP in the results")
    sp = add("experimental", cmd_experimental, "Experimental (Snusbase) search")
    sp.add_argument("value")
    sp.add_argument("--type", default="email", choices=EXPERIMENTAL_TYPES)
    sp.add_argument("--enrich-ips", action="store_true")
    sp = add("crack", cmd_crack, "Look up the plaintext of a password hash (MD5, SHA1, SHA256, NTLM...)")
    sp.add_argument("hash")
    sp = add("ip", cmd_ip, "IP geolocation, ISP and network")
    sp.add_argument("ip", nargs="?")
    sp = add("whois", cmd_whois, "Domain WHOIS (registrar, dates, name servers)")
    sp.add_argument("domain")
    sp = add("ghunt", cmd_ghunt, "Google account OSINT for a @gmail.com address (Pro/Plus)")
    sp.add_argument("email")
    sp = add("leakradar-email", cmd_leakradar_email, "LeakRadar stealer-log leaks for an email or username (Plus/Pro, uses credits)")
    sp.add_argument("value")
    sp.add_argument("--filter", help="free-text filter inside the results (e.g. a site)")
    sp.add_argument("--page", type=int, default=1)
    sp.add_argument("--page-size", type=int, default=50)
    sp = add("domain-summary", cmd_domain_summary, "LeakRadar exposure counts for a domain: employees, customers, third parties (Plus/Pro)")
    sp.add_argument("domain")
    sp.add_argument("--light", action="store_true", help="headline counts only")
    sp = add("track", cmd_track, "Monitoring: add an entry, list entries or show slot limits")
    sp.add_argument("action", choices=["add", "list", "limits"])
    sp.add_argument("entry", nargs="?")
    sp.add_argument("--type", choices=["email", "username", "domain"])
    sp = add("history-settings", cmd_history_settings, "Read the API history preference or explicitly change it for future requests")
    sp.allow_abbrev = False
    sp.add_argument("--save-history", choices=["true", "false"],
                    help="link eligible API searches to My Searches (true) or stop adding links (false)")
    sp = add("history", cmd_history, "Your saved searches (LeakCheck; DeHashed and Snusbase on Pro) and their stored results, no credits")
    sp.add_argument("action", choices=["list", "get"])
    sp.add_argument("--engine", choices=["leakcheck", "dehashed", "snusbase"], default="leakcheck")
    sp.add_argument("--entry", help="list: only searches whose value contains this text")
    sp.add_argument("--page", type=int)
    sp.add_argument("--page-size", type=int)
    sp.add_argument("--id", type=int, help="get, leakcheck: the search id from the list")
    sp.add_argument("--query", help="get, dehashed/snusbase: the item's query from the list")
    sp.add_argument("--result-page", type=int, help="get, dehashed: one of the item's pages (default 1)")
    sp.add_argument("--type", help="get, snusbase: the item's type from the list")
    sp.add_argument("--wildcard", action="store_true", help="get, snusbase: the item was a wildcard search")
    sp = add("investigate", cmd_investigate, "AI web + leak investigation, returns a Markdown dossier (Pro, slow: up to 10 min)")
    sp.add_argument("term")
    sp.add_argument("--type", help="email, username, domain, phone, ip or name")
    sp = add("call", cmd_call, "Call any API route from https://api.checkleaked.cc/docs")
    sp.add_argument("method", choices=["GET", "POST", "get", "post"])
    sp.add_argument("path", help="route under the API base, e.g. /tracking/limit")
    sp.add_argument("json", nargs="?", help="JSON body for POST")
    sp.add_argument("--query", help="query string, e.g. 'domain=example.com&light=true'")
    sp.add_argument("--site", action="store_true", help="use the free site base (https://checkleaked.cc/api)")
    sp.add_argument("--no-auth", action="store_true", help="do not send the API key")
    sp.add_argument("--timeout", type=int, default=120)
    return p


def main(argv=None):
    # Breach descriptions carry non-ASCII text; a Windows console defaults to cp1252.
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except (AttributeError, ValueError):
            pass
    args = build_parser().parse_args(argv)
    indent = None if args.compact else 2
    try:
        result = args.fn(args)
    except ApiError as e:
        out = {"error": str(e)}
        if e.status:
            out["status"] = e.status
        hint = upgrade_hint(str(e))
        if hint:
            out["upgrade"] = hint
        print(json.dumps(out, indent=indent, ensure_ascii=False))
        return 2 if e.status else 1
    except KeyboardInterrupt:
        return 130
    if not args.reveal:
        result = mask_secrets(result)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as fh:
            json.dump(result, fh, indent=2, ensure_ascii=False)
    notes = {}
    shown = truncate_lists(result, args.max_rows, "", notes)
    if notes:
        hint = ("full result written to %s" % args.out) if args.out else \
            "rerun with --max-rows 0 for everything, or --out FILE to save it"
        if isinstance(shown, dict):
            shown = dict(shown)
            shown["_truncated"] = dict(notes, hint=hint)
        else:
            shown = {"items": shown, "_truncated": dict(notes, hint=hint)}
    print(json.dumps(shown, indent=indent, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
