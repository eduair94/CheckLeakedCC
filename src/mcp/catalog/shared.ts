/**
 * Building blocks shared by every catalog module: JSON-Schema helpers,
 * annotation presets, the route caller and argument utilities.
 *
 * The catalog mirrors the hosted server at mcp.checkleaked.cc (one module per
 * area, same tool names, arguments and checks), so a prompt or automation
 * written against one works against the other.
 */
import type { CheckLeakedCC } from '../../CheckLeakedCC';
import { CheckLeakedValidationError } from '../../errors';
import type { CheckLeakedTool, JsonSchema, ToolAnnotations } from '../tools';

// ---------------------------------------------------------------------------
// Schema helpers
// ---------------------------------------------------------------------------

export const str = (description: string, extra: JsonSchema = {}): JsonSchema => ({ type: 'string', description, ...extra });
export const int = (description: string, extra: JsonSchema = {}): JsonSchema => ({ type: 'integer', description, ...extra });
export const bool = (description: string): JsonSchema => ({ type: 'boolean', description });
export const historyVeto = (scope: string): JsonSchema => ({
  type: 'boolean',
  enum: [false],
  description: `${scope}. Set false to keep this search out of My Searches. The shared result is still stored. Omit to follow the API preference. This does not change the preference.`,
});
export const oneOf = (values: readonly string[], description: string): JsonSchema => ({ type: 'string', enum: values, description });
export const strList = (description: string, extra: JsonSchema = {}): JsonSchema => ({ type: 'array', items: { type: 'string' }, description, ...extra });
export const langArg = (description: string): JsonSchema => str(description, { minLength: 2, maxLength: 5 });

export function input(properties: Record<string, JsonSchema> = {}, required: string[] = []) {
  return { type: 'object' as const, properties, required, additionalProperties: false };
}

// ---------------------------------------------------------------------------
// Annotation presets (client hints, never a security boundary). Every tool
// reaches an external CheckLeaked host, so `openWorldHint` is always true. A
// tool that offers several actions takes the preset of its strongest one:
//   readOnly    a lookup that spends no credits and changes no account state
//   mutating    spends credits and/or creates or sends something
//   destructive deletes, clears, or can replace existing state
// ---------------------------------------------------------------------------

export const readOnly = (title: string): ToolAnnotations => ({ title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true });
export const mutating = (title: string): ToolAnnotations => ({ title, readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true });
export const destructive = (title: string): ToolAnnotations => ({ title, readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true });

/** One catalog entry before it is bound into a `CheckLeakedTool`. */
export type ToolDef = Omit<CheckLeakedTool, 'run' | 'title' | 'requiresApiKey'> & {
  /** False for the free public tools that work without an api key. Default true. */
  requiresApiKey?: boolean;
  handler: (args: Record<string, any>) => Promise<unknown>;
};

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export type Query = Record<string, unknown>;

/**
 * The API routes the tools call, through the client's own HTTP layer (retries,
 * timeouts, `{ error }` bodies thrown as `CheckLeakedApiError`).
 *   get / post        key-authenticated routes on the `api` host
 *   getOpen / postOpen keyless public routes on the `api` host (k-anonymity)
 *   getSite / postSite keyless open routes on the `site` host (registry, FAQ, plans)
 */
export interface Routes {
  get<T = unknown>(path: string, query?: Query): Promise<T>;
  post<T = unknown>(path: string, body?: unknown, query?: Query): Promise<T>;
  getOpen<T = unknown>(path: string, query?: Query): Promise<T>;
  getSite<T = unknown>(path: string, query?: Query): Promise<T>;
  postSite<T = unknown>(path: string, body?: unknown, query?: Query): Promise<T>;
}

export function routes(api: CheckLeakedCC): Routes {
  const http = api.http;
  return {
    get: (path, query) => http.request({ method: 'GET', path, query }),
    post: (path, body = {}, query) => http.request({ method: 'POST', path, body, query }),
    getOpen: (path, query) => http.request({ method: 'GET', path, query, auth: 'none' }),
    getSite: (path, query) => http.request({ method: 'GET', path, query, base: 'site', auth: 'none' }),
    postSite: (path, body = {}, query) => http.request({ method: 'POST', path, body, query, base: 'site', auth: 'none' }),
  };
}

// ---------------------------------------------------------------------------
// Argument utilities
// ---------------------------------------------------------------------------

/** A refusal decided before any upstream call (a missing or contradictory argument). */
export function refuse(tool: string, message: string): never {
  throw new CheckLeakedValidationError({ message: `${tool}: ${message}`, status: 0, body: { error: message }, path: tool });
}

/** Copy only the defined keys of `args` (the API treats a present-but-undefined field as sent). */
export function defined(args: Record<string, unknown>, keys?: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys ?? Object.keys(args)) {
    if (args[k] !== undefined) out[k] = args[k];
  }
  return out;
}
