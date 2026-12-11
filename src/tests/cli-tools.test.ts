/**
 * The CLI's tool commands: names, generated help, flag parsing, output
 * shaping and exit codes. The catalog is the real one, so a new tool argument
 * that clashes with a CLI flag fails here.
 */
import { CheckLeakedCC } from '../CheckLeakedCC';
import {
  findTool,
  flagName,
  GLOBAL_TOOL_FLAGS,
  maskSecrets,
  parseMaxRows,
  parseToolArgs,
  shapeResult,
  shortToolName,
  toolFailure,
  toolHelp,
  toolList,
} from '../cliTools';
import { CheckLeakedApiError, CheckLeakedNetworkError, CheckLeakedValidationError } from '../errors';
import { createCheckLeakedTools, type CheckLeakedTool } from '../mcp/tools';

const tools = createCheckLeakedTools(new CheckLeakedCC({ allowMissingApiKey: true, maxRetries: 0 }));
const tool = (name: string): CheckLeakedTool => {
  const t = findTool(tools, name);
  if (!t) throw new Error(`no tool ${name}`);
  return t;
};

describe('tool names and flags', () => {
  it('shortens MCP names and finds tools by either form', () => {
    expect(shortToolName('checkleaked_leaks_search')).toBe('leaks-search');
    expect(tool('leaks-search').name).toBe('checkleaked_leaks_search');
    expect(tool('leaks_search').name).toBe('checkleaked_leaks_search');
    expect(tool('checkleaked_leaks_search').name).toBe('checkleaked_leaks_search');
    expect(findTool(tools, 'mcp')).toBeUndefined();
  });

  it('never collides with a CLI command or a CLI flag', () => {
    const commands = ['mcp', 'call', 'ask', 'investigate', 'tools', 'mcp-config', 'help'];
    for (const t of tools) {
      expect(commands).not.toContain(shortToolName(t.name));
      const flags = Object.keys(t.inputSchema.properties).map(flagName);
      expect(new Set(flags).size).toBe(flags.length);
      for (const f of flags) {
        expect(GLOBAL_TOOL_FLAGS as readonly string[]).not.toContain(f);
        expect(f.startsWith('no-')).toBe(false);
      }
    }
  });

  it('kebab-cases camelCase and snake_case arguments', () => {
    expect(flagName('itemsPerPage')).toBe('items-per-page');
    expect(flagName('is_email')).toBe('is-email');
    expect(flagName('query')).toBe('query');
  });
});

describe('help', () => {
  it('lists every tool in a short catalog', () => {
    const text = toolList(tools);
    expect(text).toContain('leaks-search');
    expect(text).toContain('--help');
    expect(text.length).toBeLessThan(2500);
  });

  it('gives one tool far fewer bytes than the full MCP schema dump', () => {
    const full = JSON.stringify(tools.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations })), null, 2);
    const help = toolHelp(tool('leaks-search'));
    expect(help).toContain('Usage: checkleakedcc leaks-search <query>');
    expect(help).toContain('--source <leakcheck|dehashed|snusbase>');
    expect(help).toContain('3-320 chars');
    expect(help).toContain('Exit codes');
    expect(help.length * 5).toBeLessThan(full.length);
  });

  it('marks free tools and shows booleans without a value', () => {
    const help = toolHelp(tool('site-breach-search'));
    expect(help).toMatch(/^site-breach-search \(free, no api key\)/);
    expect(help).toContain('[--sort-desc]');
    expect(help).toContain('--items-per-page <n>');
  });
});

describe('parseToolArgs', () => {
  it('maps positionals to required arguments and flags to the rest', () => {
    const { args } = parseToolArgs(tool('leaks-search'), ['a@b.com', '--type', 'email', '--page=2']);
    expect(args).toEqual({ query: 'a@b.com', type: 'email', page: 2 });
  });

  it('coerces booleans, negations and arrays', () => {
    const t = tool('stealer-search');
    const { args } = parseToolArgs(t, ['--light', '--no-force-and', '--username', 'a,b', '--username', 'c', '--page-size', '5']);
    expect(args).toEqual({ light: true, force_and: false, username: ['a', 'b', 'c'], page_size: 5 });
    expect(parseToolArgs(t, ['--light=false']).args).toEqual({ light: false });
  });

  it('accepts camelCase names as typed in the schema', () => {
    expect(parseToolArgs(tool('site-breach-search'), ['--itemsPerPage', '3']).args).toEqual({ itemsPerPage: 3 });
  });

  it('separates CLI flags from tool arguments', () => {
    const { args, globals } = parseToolArgs(tool('leaks-search'), ['x@y.z', '--reveal', '--max-rows', '5', '--fields', 'email,source', '--compact']);
    expect(args).toEqual({ query: 'x@y.z' });
    expect(globals).toEqual({ reveal: true, 'max-rows': '5', fields: 'email,source', compact: true });
  });

  it('reads a "-" value from stdin, once', () => {
    const { args } = parseToolArgs(tool('exposure-check'), ['--password', '-'], () => 'hunter2\n');
    expect(args).toEqual({ password: 'hunter2' });
    expect(() => parseToolArgs(tool('exposure-check'), ['--password', '-', '--email', '-'], () => 'x')).toThrow(/only one value/);
  });

  it('merges --json under explicit flags', () => {
    const { args } = parseToolArgs(tool('leaks-search'), ['--json', '{"query":"a","type":"email"}', '--type', 'username']);
    expect(args).toEqual({ query: 'a', type: 'username' });
    expect(() => parseToolArgs(tool('leaks-search'), ['--json', '[1]'])).toThrow(/JSON object/);
  });

  it('refuses unknown options, bad numbers and extra positionals with a pointer to --help', () => {
    expect(() => parseToolArgs(tool('leaks-search'), ['--nope', '1'])).toThrow(/unknown option --nope .*--query.*checkleakedcc leaks-search --help/);
    expect(() => parseToolArgs(tool('leaks-search'), ['--page', 'two'])).toThrow(/needs a number/);
    expect(() => parseToolArgs(tool('leaks-search'), ['a', 'b'])).toThrow(/unexpected argument "b"/);
    expect(() => parseToolArgs(tool('leaks-search'), ['--type'])).toThrow(/needs a value/);
  });
});

describe('output shaping', () => {
  it('masks passwords and combo lines unless revealed', () => {
    const result = { rows: [{ email: 'a@b.c', password: 'hunter2', line: 'a@b.c:hunter2' }] };
    expect(maskSecrets(result)).toEqual({ rows: [{ email: 'a@b.c', password: 'h*****2 [masked]', line: 'a@b.c:h*****2 [masked]' }] });
    expect(shapeResult(result, { reveal: true })).toEqual(result);
  });

  it('caps lists and says what was cut', () => {
    const out = shapeResult({ result: Array.from({ length: 60 }, (_, i) => ({ i })) }) as any;
    expect(out.result).toHaveLength(50);
    expect(out._truncated.result).toBe('showing 50 of 60');
    expect(shapeResult([1, 2, 3], { maxRows: 2 })).toEqual({ items: [1, 2], _truncated: { $: 'showing 2 of 3', hint: expect.any(String) } });
    expect(shapeResult([1, 2, 3], { maxRows: 0 })).toEqual([1, 2, 3]);
  });

  it('keeps only the asked fields of listed objects', () => {
    const out = shapeResult({ found: 2, result: [{ email: 'a', source: { name: 'X' }, ip: '1' }] }, { fields: ['email', 'source'] });
    expect(out).toEqual({ found: 2, result: [{ email: 'a', source: { name: 'X' } }] });
  });

  it('parses --max-rows', () => {
    expect(parseMaxRows(undefined)).toBe(50);
    expect(parseMaxRows('0')).toBe(0);
    expect(() => parseMaxRows('-1')).toThrow();
    expect(() => parseMaxRows(true)).toThrow();
  });
});

describe('exit codes', () => {
  it('2 for API refusals, with the upgrade block on plan limits', () => {
    const plan = toolFailure(new CheckLeakedApiError({ message: 'Max number of checks reached', status: 0, body: {} }));
    expect(plan.code).toBe(2);
    expect(plan.body.upgrade).toBeDefined();
    const auth = toolFailure(new CheckLeakedApiError({ message: 'Invalid api key', status: 401, body: {} }));
    expect(auth).toEqual({ code: 2, body: { error: 'Invalid api key', status: 401 } });
  });

  it('1 for local argument errors and network failures', () => {
    expect(toolFailure(new CheckLeakedValidationError({ message: 'x: "query" is required', status: 0, body: {} })).code).toBe(1);
    expect(toolFailure(new CheckLeakedNetworkError('offline')).code).toBe(1);
  });
});
