/**
 * The CheckLeaked tool catalog: one tool per resource, each with a
 * JSON-Schema input, MCP annotations and a `run()` bound to a client.
 *
 * Used by the bundled MCP server (`npx checkleakedcc mcp`) and exportable as
 * function-calling definitions for the Claude API (`toAnthropicTools`) or
 * OpenAI-compatible APIs (`toOpenAITools`). The tools mirror the hosted server
 * at mcp.checkleaked.cc (names, arguments, checks; one module per area under
 * `catalog/`), so prompts work against either. Older tool names stay callable
 * (`createLegacyTools`, `catalog/legacy.ts`).
 */
import type { CheckLeakedCC } from '../CheckLeakedCC';
import { CheckLeakedValidationError } from '../errors';
import { integrationTools } from './catalog/integrations';
import { LEGACY_TOOLS, legacyOnlyTools, translateLegacyCall } from './catalog/legacy';
import { monitorTools } from './catalog/monitor';
import { osintTools } from './catalog/osint';
import { searchTools } from './catalog/search';
import { purchaseTools } from './catalog/purchase';
import type { ToolDef } from './catalog/shared';
import { siteTools } from './catalog/site';
import { stealerTools } from './catalog/stealer';
import { wormgptTools } from './catalog/wormgpt';

export interface JsonSchema {
  type?: string | string[];
  description?: string;
  enum?: readonly unknown[];
  items?: JsonSchema;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  default?: unknown;
  [k: string]: unknown;
}

export interface ToolAnnotations {
  title: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface CheckLeakedTool {
  name: string;
  title: string;
  description: string;
  inputSchema: JsonSchema & { type: 'object'; properties: Record<string, JsonSchema> };
  annotations: ToolAnnotations;
  /** False for free public tools that work without an api key. */
  requiresApiKey: boolean;
  /** Run against the client the catalog was created for. `args` is validated first. */
  run(args?: Record<string, unknown>): Promise<unknown>;
}

export interface CreateToolsOptions {
  /** Keep only these tool names. */
  include?: string[];
  /** Drop these tool names. */
  exclude?: string[];
  /** Keep only read-only tools (no credits spent, no state changed). */
  readOnly?: boolean;
  /**
   * A plan bought with `checkleaked_site_buy_plan` by a client without a key gives
   * that client its key. Only for a client with one user (the stdio server).
   */
  usePurchasedKey?: boolean;
}

function definitions(api: CheckLeakedCC, opts: CreateToolsOptions): ToolDef[] {
  const wanted = keep(opts);
  const purchase = purchaseTools(api, opts);
  // The three work together: without the one that opens orders, the others only lead to a tool that is not there.
  const buying = purchase.some((d) => d.name === 'checkleaked_site_buy_plan' && wanted(d.name, d.annotations)) ? purchase : [];
  return [...siteTools(api), ...buying, ...searchTools(api), ...stealerTools(api), ...osintTools(api), ...monitorTools(api), ...integrationTools(api), ...wormgptTools(api)];
}

function bind(d: ToolDef): CheckLeakedTool {
  return {
    name: d.name,
    title: d.annotations.title,
    description: d.description,
    inputSchema: d.inputSchema,
    annotations: d.annotations,
    requiresApiKey: d.requiresApiKey !== false,
    run: async (args: Record<string, unknown> = {}) => d.handler(validateArgs(d.name, d.inputSchema, args)),
  };
}

function keep(opts: CreateToolsOptions) {
  const include = opts.include ? new Set(opts.include) : null;
  const exclude = new Set(opts.exclude || []);
  return (name: string, annotations: ToolAnnotations) => (!include || include.has(name)) && !exclude.has(name) && (!opts.readOnly || annotations.readOnlyHint);
}

/**
 * Build the tool catalog bound to a client: the 18 tools of the hosted server
 * (same names and arguments) plus `checkleaked_wormgpt_ask`.
 */
export function createCheckLeakedTools(api: CheckLeakedCC, opts: CreateToolsOptions = {}): CheckLeakedTool[] {
  const wanted = keep(opts);
  return definitions(api, opts)
    .filter((d) => wanted(d.name, d.annotations))
    .map(bind);
}

const UNLISTED_SCHEMA: CheckLeakedTool['inputSchema'] = { type: 'object', properties: {}, additionalProperties: true };

/**
 * The tool names of earlier releases, callable but not listed: each one
 * rewrites its call to the tool in `tools` that replaced it, plus the few SDK
 * 2.x tools with no replacement. An alias exists only while its replacement is
 * in `tools` (so the filters that built `tools` hold) and its old name is not
 * in `exclude`; a retired tool passes the same filters as a listed one.
 */
export function createLegacyTools(api: CheckLeakedCC, tools: CheckLeakedTool[], opts: CreateToolsOptions = {}): CheckLeakedTool[] {
  const wanted = keep(opts);
  const excluded = new Set(opts.exclude || []);
  const byName = new Map(tools.map((t) => [t.name, t]));
  const aliases: CheckLeakedTool[] = [];
  for (const name of Object.keys(LEGACY_TOOLS)) {
    const target = byName.get(translateLegacyCall(name, {})!.name);
    if (!target || excluded.has(name)) continue;
    aliases.push({
      name,
      title: target.title,
      description: `Former name of ${target.name}, kept so older prompts keep working. Use ${target.name}.`,
      inputSchema: UNLISTED_SCHEMA,
      annotations: target.annotations,
      requiresApiKey: target.requiresApiKey,
      run: (args: Record<string, unknown> = {}) => runCheckLeakedTool(tools, name, args),
    });
  }
  const retired = legacyOnlyTools(api)
    .filter((d) => wanted(d.name, d.annotations))
    .map(bind);
  return [...aliases, ...retired];
}

/** Look up and run one tool by name; an old name runs the tool that replaced it. */
export async function runCheckLeakedTool(tools: CheckLeakedTool[], name: string, args?: Record<string, unknown>): Promise<unknown> {
  const call = tools.some((t) => t.name === name) ? { name, arguments: args } : translateLegacyCall(name, args);
  const tool = call && tools.find((t) => t.name === call.name);
  if (!tool) throw new CheckLeakedValidationError({ message: `Unknown tool: ${name}`, status: 0, body: undefined, path: name });
  return tool.run(call!.arguments);
}

/** Tool definitions in the Claude Messages API shape (`tools: [...]`). */
export function toAnthropicTools(tools: CheckLeakedTool[]): Array<{ name: string; description: string; input_schema: JsonSchema }> {
  return tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
}

/** Tool definitions in the OpenAI-compatible function-calling shape. */
export function toOpenAITools(
  tools: CheckLeakedTool[],
): Array<{ type: 'function'; function: { name: string; description: string; parameters: JsonSchema } }> {
  return tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } }));
}

/**
 * Light JSON-Schema check: required keys, primitive types (with numeric
 * strings coerced to integers), enums. Unknown keys are dropped.
 */
export function validateArgs(tool: string, schema: JsonSchema, args: unknown): Record<string, any> {
  const fail = (message: string) => new CheckLeakedValidationError({ message: `${tool}: ${message}`, status: 0, body: { error: message }, path: tool });
  if (args !== undefined && args !== null && (typeof args !== 'object' || Array.isArray(args))) throw fail('arguments must be an object');
  const input = (args || {}) as Record<string, unknown>;
  const props = schema.properties || {};
  const out: Record<string, any> = {};
  // A prototype must never supply an action or account preference.
  const ownValue = (key: string): unknown => Object.prototype.hasOwnProperty.call(input, key) ? input[key] : undefined;
  for (const key of schema.required || []) {
    const value = ownValue(key);
    if (value === undefined || value === null || value === '') throw fail(`"${key}" is required`);
  }
  for (const [key, prop] of Object.entries(props)) {
    let v = ownValue(key);
    // Consent must be a JSON boolean. Keep legacy string conversion for unrelated flags.
    if (key === 'save_history' && v !== undefined && typeof v !== 'boolean') throw fail('"save_history" must be a boolean');
    if (v === undefined || v === null) continue;
    const types = Array.isArray(prop.type) ? prop.type : prop.type ? [prop.type] : [];
    if (types.includes('integer') && !types.includes('string') && typeof v === 'string' && /^-?\d+$/.test(v.trim())) v = Number(v);
    if (types.includes('boolean') && typeof v === 'string' && (v === 'true' || v === 'false')) v = v === 'true';
    if (types.length && !types.some((t) => matchesType(t, v))) throw fail(`"${key}" must be ${types.join(' or ')}`);
    if (prop.enum && !prop.enum.includes(v)) throw fail(`"${key}" must be one of ${prop.enum.join(', ')}`);
    if (typeof v === 'string') {
      if (prop.minLength !== undefined && v.length < prop.minLength) throw fail(`"${key}" is too short`);
      if (prop.maxLength !== undefined && v.length > prop.maxLength) throw fail(`"${key}" is too long`);
      if (typeof prop.pattern === 'string' && !new RegExp(prop.pattern).test(v)) throw fail(`"${key}" has an invalid format`);
    }
    if (Array.isArray(v) && typeof prop.minItems === 'number' && v.length < prop.minItems) throw fail(`"${key}" needs at least ${prop.minItems} item(s)`);
    if (typeof v === 'number') {
      if (prop.minimum !== undefined && v < prop.minimum) throw fail(`"${key}" must be >= ${prop.minimum}`);
      if (prop.maximum !== undefined && v > prop.maximum) throw fail(`"${key}" must be <= ${prop.maximum}`);
    }
    out[key] = v;
  }
  return out;
}

function matchesType(t: string, v: unknown): boolean {
  switch (t) {
    case 'string':
      return typeof v === 'string';
    case 'integer':
      return typeof v === 'number' && Number.isInteger(v);
    case 'number':
      return typeof v === 'number' && Number.isFinite(v);
    case 'boolean':
      return typeof v === 'boolean';
    case 'array':
      return Array.isArray(v);
    case 'object':
      return !!v && typeof v === 'object' && !Array.isArray(v);
    default:
      return true;
  }
}
