#!/usr/bin/env node
/**
 * `checkleakedcc` command line.
 *
 *   npx -y checkleakedcc mcp                     MCP server over stdio (Claude Desktop, Cursor, VS Code…)
 *   npx -y checkleakedcc <tool> [value] [--flags] run one tool (flags come from its schema)
 *   npx -y checkleakedcc <tool> --help           that tool's options only
 *   npx -y checkleakedcc call <tool> ['<json>']  run any tool with raw JSON, print the raw result
 *   npx -y checkleakedcc ask "<question>"        stream a WormGPT answer
 *   npx -y checkleakedcc investigate <subject>   WormGPT OSINT dossier (markdown)
 *   npx -y checkleakedcc tools                   short list of the tools
 *   npx -y checkleakedcc mcp-config <client>     print an MCP client config
 *
 * The api key comes from CHECKLEAKED_API_KEY (preferred) or --api-key.
 */
import { readFileSync } from 'fs';
import { API_KEY_ENV, CheckLeakedCC } from './CheckLeakedCC';
import { findTool, parseMaxRows, parseToolArgs, shapeResult, toolFailure, toolHelp, toolList } from './cliTools';
import { CheckLeakedApiError, CheckLeakedError } from './errors';
import { claudeCodeMcpCommand, KEY_PLACEHOLDER, mcpConfig, type McpClientName } from './mcp/config';
import { createCheckLeakedTools, validateArgs, type CheckLeakedTool } from './mcp/tools';
import { SDK_VERSION } from './version';

const HELP = `checkleakedcc ${SDK_VERSION} — CheckLeaked.cc SDK command line

Usage:
  checkleakedcc tools                              Short list of the tools (start here)
  checkleakedcc <tool> --help                      One tool's options, e.g. checkleakedcc leaks-search --help
  checkleakedcc <tool> [value] [--option value]    Run one tool, e.g. checkleakedcc leaks-search you@example.com --type email
      Output is JSON: passwords masked (--reveal), lists cut to 50 (--max-rows N, 0 = all),
      --fields a,b to keep fewer keys, --compact for one line (the default when piped).
      Exit codes: 0 ok, 2 refused by the API (key, plan, input), 1 usage or network error.
  checkleakedcc mcp [--read-only] [--include a,b] [--exclude a,b]
      Run the MCP server over stdio. Configure your client with:
        { "command": "npx", "args": ["-y", "checkleakedcc", "mcp"],
          "env": { "${API_KEY_ENV}": "<your key>" } }
  checkleakedcc call <tool> ['<json arguments>']   Run a tool by its MCP name with raw JSON; prints the unmodified result
  checkleakedcc ask "<question>" [--tools] [--model <id>] [--system "<prompt>"]
                                                   Stream a WormGPT answer (--tools = agent mode)
  checkleakedcc investigate <subject> [--type email|username|domain|phone|ip|name]
                                                   WormGPT OSINT dossier (Pro), printed as markdown
  checkleakedcc tools --json                       Every tool's full schema (large: prefer <tool> --help)
  checkleakedcc mcp-config <claude-desktop|claude-code|cursor|vscode|windsurf> [--local]
                                                   Print a ready-to-paste MCP client config
  checkleakedcc --version | --help

Api key: set ${API_KEY_ENV} (get one at https://checkleaked.cc/botLinks), or pass --api-key <key>.
Free tools (breach registry, news, plans, k-anonymity checks) work without a key.
`;

interface Parsed {
  positional: string[];
  flags: Record<string, string | boolean>;
}

function parseArgs(argv: string[]): Parsed {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  const valued = new Set(['api-key', 'include', 'exclude', 'model', 'system', 'type', 'base-url']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const key = eq === -1 ? a.slice(2) : a.slice(2, eq);
      if (eq !== -1) flags[key] = a.slice(eq + 1);
      else if (valued.has(key) && i + 1 < argv.length) flags[key] = argv[++i];
      else flags[key] = true;
    } else if (a === '-h') flags.help = true;
    else if (a === '-v') flags.version = true;
    else positional.push(a);
  }
  return { positional, flags };
}

function list(v: string | boolean | undefined): string[] | undefined {
  return typeof v === 'string' ? v.split(',').map((x) => x.trim()).filter(Boolean) : undefined;
}

function client(flags: Record<string, string | boolean | undefined>): CheckLeakedCC {
  const env = process.env;
  const apiKey = (typeof flags['api-key'] === 'string' ? flags['api-key'] : '') || env[API_KEY_ENV] || env.CHECKLEAKED_KEY || '';
  return new CheckLeakedCC({
    // A config pasted with the placeholder still in it has no key.
    apiKey: apiKey.trim() === KEY_PLACEHOLDER ? '' : apiKey,
    allowMissingApiKey: true,
    baseUrl: typeof flags['base-url'] === 'string' ? flags['base-url'] : env.CHECKLEAKED_API_URL,
    siteUrl: env.CHECKLEAKED_SITE_URL,
    wormgptUrl: env.CHECKLEAKED_WORMGPT_URL,
    userAgent: `checkleakedcc-cli/${SDK_VERSION}`,
  });
}

function printError(err: unknown): void {
  if (err instanceof CheckLeakedApiError) {
    process.stderr.write(`Error: ${err.message}${err.code ? ` [${err.code}]` : ''}${err.status ? ` (HTTP ${err.status})` : ''}\n`);
  } else if (err instanceof CheckLeakedError) {
    process.stderr.write(`Error: ${err.message}\n`);
  } else {
    process.stderr.write(`Error: ${(err as Error)?.message || String(err)}\n`);
  }
}

const NO_KEY = `This tool needs a CheckLeaked API key. Set ${API_KEY_ENV} (get one at https://checkleaked.cc/botLinks) or pass --api-key <key>. No account? Run: checkleakedcc site-plans`;

/** `checkleakedcc <tool> …`: flags from the tool's schema, shaped JSON out, exit 0 / 1 / 2. */
async function runToolCommand(api: CheckLeakedCC, tool: CheckLeakedTool, argv: string[], helpAsked: boolean): Promise<number> {
  let compact = !process.stdout.isTTY;
  const print = (value: unknown, stream: NodeJS.WriteStream = process.stdout) =>
    stream.write(JSON.stringify(value, null, compact ? undefined : 2) + '\n');
  try {
    const { args, globals } = parseToolArgs(tool, argv, () => readFileSync(0, 'utf8'));
    if (globals.help || helpAsked) {
      process.stdout.write(toolHelp(tool));
      return 0;
    }
    if (globals.compact) compact = true;
    const maxRows = parseMaxRows(globals['max-rows']);
    const fields = typeof globals.fields === 'string' ? list(globals.fields) : undefined;
    if (tool.requiresApiKey && !api.http.hasApiKey) {
      print({ error: NO_KEY }, process.stderr);
      return 1;
    }
    // Argument errors are usage errors (exit 1), checked before anything is sent.
    const result = await tool.run(validateArgs(tool.name, tool.inputSchema, args));
    print(shapeResult(result, { reveal: !!globals.reveal, maxRows, fields }));
    return 0;
  } catch (err) {
    const { code, body } = toolFailure(err);
    print(body, process.stderr);
    return code;
  }
}

async function main(argv: string[]): Promise<number> {
  const { positional, flags } = parseArgs(argv);
  const [cmd, ...rest] = positional;
  if (flags.version) {
    process.stdout.write(SDK_VERSION + '\n');
    return 0;
  }
  // --api-key / --base-url anywhere on the line are already in `flags`.
  const api = client(flags);
  const tools = createCheckLeakedTools(api);
  const tool = cmd ? findTool(tools, cmd) : undefined;
  if (tool) return runToolCommand(api, tool, argv.slice(argv.indexOf(cmd) + 1), !!flags.help);
  if (cmd === 'help' && rest[0]) {
    const named = findTool(tools, rest[0]);
    if (!named) throw new CheckLeakedError(`Unknown tool "${rest[0]}". Run: checkleakedcc tools`);
    process.stdout.write(toolHelp(named));
    return 0;
  }
  if (flags.help || !cmd || cmd === 'help') {
    process.stdout.write(HELP);
    return cmd || flags.help ? 0 : 1;
  }

  switch (cmd) {
    case 'mcp': {
      const api = client(flags);
      const log = (m: string) => process.stderr.write(`[checkleakedcc] ${m}\n`);
      if (!api.http.hasApiKey) log(`no ${API_KEY_ENV} set: only free tools will work`);
      await api.mcp.serveStdio({ readOnly: !!flags['read-only'], include: list(flags.include), exclude: list(flags.exclude), log });
      return 0;
    }
    case 'call': {
      const [tool, json] = rest;
      if (!tool) throw new CheckLeakedError('Usage: checkleakedcc call <tool> [\'<json arguments>\']');
      let args: Record<string, unknown> = {};
      if (json) {
        try {
          args = JSON.parse(json);
        } catch {
          throw new CheckLeakedError('Arguments must be a JSON object, e.g. \'{"domain":"example.com"}\'');
        }
      }
      const result = await client(flags).mcp.runTool(tool, args);
      process.stdout.write(JSON.stringify(result, null, 2) + '\n');
      return 0;
    }
    case 'ask': {
      const prompt = rest.join(' ').trim();
      if (!prompt) throw new CheckLeakedError('Usage: checkleakedcc ask "<question>"');
      const api = client(flags);
      const messages = [
        ...(typeof flags.system === 'string' ? [{ role: 'system' as const, content: flags.system }] : []),
        { role: 'user' as const, content: prompt },
      ];
      for await (const ev of api.wormgpt.stream({ messages, tools_enabled: !!flags.tools, model: typeof flags.model === 'string' ? flags.model : undefined })) {
        if (ev.type === 'content') process.stdout.write(ev.delta);
        else if (ev.type === 'tool_start') process.stderr.write(`\n[tool: ${ev.tool}]\n`);
      }
      process.stdout.write('\n');
      return 0;
    }
    case 'investigate': {
      const term = rest.join(' ').trim();
      if (!term) throw new CheckLeakedError('Usage: checkleakedcc investigate <subject>');
      process.stderr.write('Investigating (this can take a few minutes)…\n');
      const res = await client(flags).ai.investigate(term, { type: typeof flags.type === 'string' ? flags.type : undefined });
      process.stdout.write(res.report.markdown + '\n');
      if (res.report.sources?.length) {
        process.stdout.write('\nSources:\n' + res.report.sources.map((s) => `- ${s.title ? `${s.title} — ` : ''}${s.url}`).join('\n') + '\n');
      }
      return 0;
    }
    case 'tools': {
      const tools = createCheckLeakedTools(client(flags));
      if (flags.json) {
        process.stdout.write(JSON.stringify(tools.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations })), null, 2) + '\n');
      } else {
        process.stdout.write(toolList(tools));
      }
      return 0;
    }
    case 'mcp-config': {
      const target = (rest[0] || 'claude-desktop') as McpClientName;
      const valid: McpClientName[] = ['claude-desktop', 'claude-code', 'cursor', 'vscode', 'windsurf'];
      if (!valid.includes(target)) throw new CheckLeakedError(`Unknown client "${target}". Use one of: ${valid.join(', ')}`);
      const key = client(flags).http.getApiKey() || KEY_PLACEHOLDER;
      const mode = flags.local ? 'local' : 'remote';
      if (target === 'claude-code') process.stdout.write(claudeCodeMcpCommand(key, { mode }) + '\n');
      else process.stdout.write(JSON.stringify(mcpConfig(target, key, { mode }), null, 2) + '\n');
      return 0;
    }
    default:
      process.stderr.write(`Unknown command "${cmd}".\n\n${HELP}`);
      return 1;
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    printError(err);
    process.exitCode = 1;
  },
);
