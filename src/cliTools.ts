/**
 * Tool commands of the `checkleakedcc` CLI: every MCP tool is also a
 * subcommand with flags generated from its input schema, so an agent with a
 * shell can discover one tool at a time instead of loading the whole MCP
 * catalog into its context.
 *
 *   checkleakedcc tools                          short list (~1.5 KB)
 *   checkleakedcc leaks-search --help            one tool's options
 *   checkleakedcc leaks-search a@b.com --type email
 *
 * Everything here is pure (no I/O) so it can be unit-tested; `cli.ts` wires it
 * to argv, stdin and stdout.
 */
import { CheckLeakedApiError, CheckLeakedError, CheckLeakedValidationError } from './errors';
import { isPlanRefusal, planUpgrade } from './mcp/catalog/upsell';
import type { CheckLeakedTool, JsonSchema } from './mcp/tools';

const PREFIX = 'checkleaked_';

/** Flags the CLI owns in a tool command. No tool argument may use these names. */
export const GLOBAL_TOOL_FLAGS = ['api-key', 'base-url', 'reveal', 'max-rows', 'fields', 'compact', 'json', 'help'] as const;
const VALUED_GLOBALS = new Set(['api-key', 'base-url', 'max-rows', 'fields', 'json']);

/** Default cap on every list in a tool command's output (`--max-rows 0` = no cap). */
export const DEFAULT_MAX_ROWS = 50;

/** `checkleaked_leaks_search` → `leaks-search`. */
export function shortToolName(name: string): string {
  return (name.startsWith(PREFIX) ? name.slice(PREFIX.length) : name).replace(/_/g, '-');
}

/** The tool a command names: its short name (`leaks-search`, `leaks_search`) or its full MCP name. */
export function findTool(tools: CheckLeakedTool[], command: string): CheckLeakedTool | undefined {
  const wanted = command.toLowerCase();
  return tools.find((t) => t.name === wanted || shortToolName(t.name) === wanted.replace(/_/g, '-'));
}

/** `itemsPerPage` → `items-per-page`, `is_email` → `is-email`. */
export function flagName(prop: string): string {
  return prop
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/_/g, '-')
    .toLowerCase();
}

function types(schema: JsonSchema): string[] {
  return Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
}

function isBooleanProp(schema: JsonSchema): boolean {
  const t = types(schema);
  return t.length === 1 && t[0] === 'boolean';
}

// ---------------------------------------------------------------- help

function placeholder(prop: string, schema: JsonSchema): string {
  if (isBooleanProp(schema)) return '';
  if (schema.enum && schema.enum.length <= 8) return ` <${schema.enum.join('|')}>`;
  const t = types(schema);
  if (t.includes('array')) return ` <${prop},…>`;
  if (t.length === 1 && (t[0] === 'integer' || t[0] === 'number')) return ' <n>';
  return ` <${prop}>`;
}

function limits(schema: JsonSchema): string[] {
  const out: string[] = [];
  // Long enums go in the notes, unless the description already names every value.
  const described = (v: unknown) => (schema.description || '').includes(String(v));
  if (schema.enum && schema.enum.length > 8 && !schema.enum.every(described)) out.push(`one of: ${schema.enum.join(', ')}`);
  if (schema.minLength !== undefined && schema.maxLength !== undefined) out.push(`${schema.minLength}-${schema.maxLength} chars`);
  else if (schema.minLength !== undefined) out.push(`at least ${schema.minLength} chars`);
  else if (schema.maxLength !== undefined) out.push(`at most ${schema.maxLength} chars`);
  if (schema.minimum !== undefined && schema.maximum !== undefined) out.push(`${schema.minimum}-${schema.maximum}`);
  else if (schema.minimum !== undefined) out.push(`>= ${schema.minimum}`);
  else if (schema.maximum !== undefined) out.push(`<= ${schema.maximum}`);
  if (schema.default !== undefined) out.push(`default ${JSON.stringify(schema.default)}`);
  if (types(schema).includes('array')) out.push('repeat the flag or separate with commas');
  return out;
}

/** What a tool costs: `free` (no api key), `read` (key, read-only) or `spend` (may use credits or change state). */
export function toolTag(tool: CheckLeakedTool): 'free' | 'read' | 'spend' {
  if (!tool.requiresApiKey) return 'free';
  return tool.annotations.readOnlyHint ? 'read' : 'spend';
}

/** One tool's help: usage, description and every option, built from its schema. */
export function toolHelp(tool: CheckLeakedTool): string {
  const short = shortToolName(tool.name);
  const props = tool.inputSchema.properties || {};
  const required = tool.inputSchema.required || [];
  const optional = Object.keys(props).filter((p) => !required.includes(p));
  const usage = [
    `checkleakedcc ${short}`,
    ...required.map((p) => `<${p}>`),
    ...optional.map((p) => `[--${flagName(p)}${placeholder(p, props[p])}]`),
  ].join(' ');
  const tag = toolTag(tool);
  const lines = [
    `${short} (${tag}${tag === 'free' ? ', no api key' : ''}): ${tool.title}`,
    '',
    `Usage: ${usage}`,
    '',
    tool.description.trim(),
  ];
  const names = [...required, ...optional];
  if (names.length) {
    lines.push('', 'Options:');
    for (const p of names) {
      const s = props[p];
      const head = `  --${flagName(p)}${placeholder(p, s)}`;
      const notes = [required.includes(p) ? 'required, or give it as the first argument' : '', ...limits(s)].filter(Boolean);
      const desc = [s.description?.trim(), notes.length ? `(${notes.join('; ')})` : ''].filter(Boolean).join(' ');
      lines.push(head, ...(desc ? [`      ${desc}`] : []));
    }
  }
  lines.push(
    '',
    'Output: JSON on stdout. Passwords are masked (--reveal shows them), lists are cut to',
    `${DEFAULT_MAX_ROWS} items (--max-rows N, 0 = all), --fields a,b keeps only those keys of listed objects,`,
    '--compact prints one line. A value of "-" is read from stdin (keeps secrets out of shell history).',
    'Exit codes: 0 ok, 2 refused by the API (key, plan, input), 1 usage or network error.',
    `Raw JSON: checkleakedcc ${short} --json '{"${names[0] || 'arg'}":"…"}'`,
    '',
  );
  return lines.join('\n');
}

/** The short catalog `checkleakedcc tools` prints. */
export function toolList(tools: CheckLeakedTool[]): string {
  const rows = tools.map((t) => ({ name: shortToolName(t.name), tag: toolTag(t), title: t.title }));
  const width = Math.max(...rows.map((r) => r.name.length));
  return [
    ...rows.map((r) => `${r.name.padEnd(width)}  ${r.tag.padEnd(5)}  ${r.title}`),
    '',
    `${tools.length} tools. free = no api key; read = needs a key; spend = may use credits or change account state.`,
    'Next: checkleakedcc <tool> --help (one tool\'s options), then checkleakedcc <tool> <value> [--flags].',
    '',
  ].join('\n');
}

// ---------------------------------------------------------------- arguments

export interface ToolInvocation {
  /** Tool arguments, coerced to the schema's types (still validated by the tool). */
  args: Record<string, unknown>;
  /** CLI flags (api key, output shaping). */
  globals: Partial<Record<(typeof GLOBAL_TOOL_FLAGS)[number], string | true>>;
}

function usageError(tool: CheckLeakedTool, message: string): CheckLeakedError {
  return new CheckLeakedError(`${shortToolName(tool.name)}: ${message}. Run: checkleakedcc ${shortToolName(tool.name)} --help`);
}

function coerce(tool: CheckLeakedTool, prop: string, schema: JsonSchema, raw: string): unknown {
  const t = types(schema);
  if (t.includes('array')) {
    const itemTypes = schema.items ? types(schema.items) : [];
    const parts = raw.split(',').map((x) => x.trim()).filter(Boolean);
    return itemTypes.length === 1 && (itemTypes[0] === 'integer' || itemTypes[0] === 'number') ? parts.map(Number) : parts;
  }
  if (t.length === 1 && (t[0] === 'integer' || t[0] === 'number')) {
    const n = Number(raw);
    if (raw.trim() === '' || !Number.isFinite(n)) throw usageError(tool, `--${flagName(prop)} needs a number, got "${raw}"`);
    return n;
  }
  if (t.length === 1 && t[0] === 'boolean') {
    if (/^(true|1|yes)$/i.test(raw)) return true;
    if (/^(false|0|no)$/i.test(raw)) return false;
    throw usageError(tool, `--${flagName(prop)} takes true or false, got "${raw}"`);
  }
  return raw;
}

/**
 * Turns `argv` (everything after the tool name) into tool arguments and CLI
 * flags. `--flag value`, `--flag=value`, `--bool` / `--no-bool`, repeated or
 * comma-separated arrays, and positional values for the required arguments in
 * order. `readStdin` supplies the value of an argument given as `-`.
 */
export function parseToolArgs(tool: CheckLeakedTool, argv: string[], readStdin: () => string = () => ''): ToolInvocation {
  const props = tool.inputSchema.properties || {};
  const byFlag = new Map<string, string>();
  for (const p of Object.keys(props)) {
    byFlag.set(flagName(p), p);
    byFlag.set(p.toLowerCase(), p);
  }
  const args: Record<string, unknown> = {};
  const globals: ToolInvocation['globals'] = {};
  const positional: string[] = [];
  let stdinUsed = false;
  const value = (raw: string): string => {
    if (raw !== '-') return raw;
    if (stdinUsed) throw usageError(tool, 'only one value can be read from stdin');
    stdinUsed = true;
    return readStdin().replace(/\r?\n$/, '');
  };
  const set = (prop: string, raw: string) => {
    const v = coerce(tool, prop, props[prop], value(raw));
    args[prop] = Array.isArray(v) && Array.isArray(args[prop]) ? [...(args[prop] as unknown[]), ...v] : v;
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (a === '-h') {
      globals.help = true;
      continue;
    }
    if (!a.startsWith('--')) {
      positional.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    const key = (eq === -1 ? a.slice(2) : a.slice(2, eq)).toLowerCase();
    const inline = eq === -1 ? undefined : a.slice(eq + 1);
    const next = (): string => {
      if (inline !== undefined) return inline;
      if (i + 1 >= argv.length) throw usageError(tool, `--${key} needs a value`);
      return argv[++i];
    };
    if ((GLOBAL_TOOL_FLAGS as readonly string[]).includes(key)) {
      globals[key as (typeof GLOBAL_TOOL_FLAGS)[number]] = VALUED_GLOBALS.has(key) ? next() : true;
      continue;
    }
    const prop = byFlag.get(key);
    if (prop) {
      // History consent accepts both --save-history=false and --save-history false.
      if (prop === 'save_history' && prop in args) throw usageError(tool, 'specify --save-history only once');
      if (prop === 'save_history' && inline === undefined && /^(true|false)$/i.test(argv[i + 1] || '')) set(prop, next());
      else if (isBooleanProp(props[prop]) && inline === undefined) args[prop] = true;
      else set(prop, next());
      continue;
    }
    const negated = key.startsWith('no-') ? byFlag.get(key.slice(3)) : undefined;
    if (negated && isBooleanProp(props[negated]) && inline === undefined) {
      if (negated === 'save_history' && negated in args) throw usageError(tool, 'specify --save-history only once');
      args[negated] = false;
      continue;
    }
    const known = Object.keys(props).map((p) => `--${flagName(p)}`);
    throw usageError(tool, `unknown option --${key}${known.length ? ` (options: ${known.join(', ')})` : ''}`);
  }

  if (typeof globals.json === 'string') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(globals.json);
    } catch {
      throw usageError(tool, '--json must be a JSON object');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw usageError(tool, '--json must be a JSON object');
    if ('save_history' in parsed && 'save_history' in args) throw usageError(tool, 'specify save_history only once');
    for (const [k, v] of Object.entries(parsed)) if (!(k in args)) args[k] = v;
  }

  const open = (tool.inputSchema.required || []).filter((p) => args[p] === undefined);
  for (const raw of positional) {
    const prop = open.shift();
    if (!prop) throw usageError(tool, `unexpected argument "${raw}"`);
    set(prop, raw);
  }
  return { args, globals };
}

// ---------------------------------------------------------------- output

const SECRET_FIELDS = /^(password|pass|passwd|plaintext|cleartext|clear_password|plain_password|pwd)$/i;
const LINE_FIELDS = new Set(['line', 'combo', 'raw', 'credential']);

/** `hunter2` → `h*****2 [masked]`. */
export function maskValue(value: unknown): string {
  const s = String(value);
  if (s.length <= 2) return '*'.repeat(s.length);
  return `${s[0]}${'*'.repeat(s.length - 2)}${s[s.length - 1]} [masked]`;
}

/** Combo lines look like `email:password` or `url:login:password`. */
function maskLine(line: string, secrets: string[]): string {
  for (const s of secrets) if (s && line.endsWith(`:${s}`)) return line.slice(0, -s.length) + maskValue(s);
  const cut = line.lastIndexOf(':');
  const head = line.slice(0, cut);
  const tail = line.slice(cut + 1);
  if (cut > 0 && tail && !tail.startsWith('//') && !tail.includes('*')) return `${head}:${maskValue(tail)}`;
  return line;
}

const isSecret = (k: string, v: unknown) => (typeof v === 'string' || typeof v === 'number') && v !== '' && SECRET_FIELDS.test(k);

/** Masks plaintext passwords anywhere in a result (same rules as the Agent Skill's Python CLI). */
export function maskSecrets(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(maskSecrets);
  if (!node || typeof node !== 'object') return node;
  const entries = Object.entries(node as Record<string, unknown>);
  const secrets = entries.filter(([k, v]) => isSecret(k, v)).map(([, v]) => String(v));
  const out: Record<string, unknown> = {};
  for (const [k, v] of entries) {
    if (isSecret(k, v)) out[k] = maskValue(v);
    else if (typeof v === 'string' && LINE_FIELDS.has(k.toLowerCase())) out[k] = maskLine(v, secrets);
    else out[k] = maskSecrets(v);
  }
  return out;
}

/** Keeps only `fields` on objects that sit in a list (objects with none of them are left whole). */
export function pickFields(node: unknown, fields: string[], inList = false): unknown {
  if (Array.isArray(node)) return node.map((x) => pickFields(x, fields, true));
  if (!node || typeof node !== 'object') return node;
  const obj = node as Record<string, unknown>;
  if (inList && fields.some((f) => f in obj)) {
    return Object.fromEntries(fields.filter((f) => f in obj).map((f) => [f, obj[f]]));
  }
  return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, pickFields(v, fields)]));
}

/** Cuts every list to `maxRows`, noting in `notes` (by JSON path) what was cut. */
export function truncateLists(node: unknown, maxRows: number, notes: Record<string, string>, path = ''): unknown {
  if (Array.isArray(node)) {
    let list = node;
    if (maxRows > 0 && list.length > maxRows) {
      notes[path || '$'] = `showing ${maxRows} of ${list.length}`;
      list = list.slice(0, maxRows);
    }
    return list.map((x) => truncateLists(x, maxRows, notes, `${path}[]`));
  }
  if (!node || typeof node !== 'object') return node;
  return Object.fromEntries(Object.entries(node as Record<string, unknown>).map(([k, v]) => [k, truncateLists(v, maxRows, notes, path ? `${path}.${k}` : k)]));
}

export interface ShapeOptions {
  reveal?: boolean;
  maxRows?: number;
  fields?: string[];
}

/** What a tool command prints: masked, field-picked and list-capped, with a `_truncated` note when cut. */
export function shapeResult(result: unknown, opts: ShapeOptions = {}): unknown {
  let out = opts.reveal ? result : maskSecrets(result);
  if (opts.fields?.length) out = pickFields(out, opts.fields);
  const notes: Record<string, string> = {};
  out = truncateLists(out, opts.maxRows ?? DEFAULT_MAX_ROWS, notes);
  if (!Object.keys(notes).length) return out;
  const note = { ...notes, hint: 'rerun with --max-rows 0 for everything, or --fields a,b to keep fewer keys' };
  return out && typeof out === 'object' && !Array.isArray(out) ? { ...out, _truncated: note } : { items: out, _truncated: note };
}

/** Parses `--max-rows`: a whole number >= 0. */
export function parseMaxRows(raw: string | true | undefined): number {
  if (raw === undefined) return DEFAULT_MAX_ROWS;
  const n = Number(raw);
  if (raw === true || !Number.isInteger(n) || n < 0) throw new CheckLeakedError('--max-rows takes a whole number (0 = no limit)');
  return n;
}

// ---------------------------------------------------------------- errors

/**
 * Exit code and stderr payload for a failed tool command: 2 when the API (or
 * the tool's own argument check) refused the call, 1 for usage or network
 * errors. A refusal a paid plan lifts carries the `upgrade` block.
 */
export function toolFailure(err: unknown): { code: 1 | 2; body: Record<string, unknown> } {
  const message = (err as Error)?.message || String(err);
  if (err instanceof CheckLeakedApiError) {
    const body: Record<string, unknown> = { error: message };
    if (err.status) body.status = err.status;
    if (err.code) body.code = err.code;
    if (isPlanRefusal(message)) body.upgrade = planUpgrade();
    return { code: err instanceof CheckLeakedValidationError && !err.status ? 1 : 2, body };
  }
  return { code: 1, body: { error: message } };
}
