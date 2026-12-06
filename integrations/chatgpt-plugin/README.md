# ChatGPT plugin (OpenAI plugin directory)

Package for [platform.openai.com/plugins](https://platform.openai.com/plugins): the hosted MCP server
(`https://mcp.checkleaked.cc/mcp`) plus the `checkleaked-connector` skill.

- `plugin.json`: Agent Plugins 1.0.0 manifest with the listing (`extensions.com.openai.interface`) and the
  review block (5 positive and 3 negative test cases).
- `mcp.json`: the one MCP server, with no headers. Free tools answer without sign-in; the others make
  ChatGPT start the server's OAuth flow (dynamic client registration), and the user signs in to their
  CheckLeaked account and presses Allow.
- `build.py`: builds the ZIP. The skill, icon and license come from `plugins/checkleaked`.

```bash
python integrations/chatgpt-plugin/build.py --demo-url https://… --out checkleaked-chatgpt-plugin.zip
```

Without `--demo-url` the ZIP has no `demo_recording_url`; the review needs one.

Before the upload, the OpenAI organization needs a verified developer identity (Settings → General →
Verifications) and a default payment method. After the upload, the portal gives a domain-challenge
token. The MCP server serves it: set `OPENAI_APPS_CHALLENGE=<token>` in its pm2 env on the server and
restart with `--update-env` (leakcheckapi `mcp-server/AGENTS.md`); it then answers as `text/plain` at
`https://mcp.checkleaked.cc/.well-known/openai-apps-challenge`. Use `https://mcp.checkleaked.cc` as the
challenge base URL, then Verify Domain → Connect → refresh the tools → Rescan.
