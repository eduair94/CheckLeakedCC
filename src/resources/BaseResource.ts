import type { IHttpClient } from '../http';
import type { SearchHistoryOverride } from '../types';

/** A single request can suppress linking, never opt the account in. */
export function historyOverride(options: SearchHistoryOverride): SearchHistoryOverride {
  if (options.save_history === undefined) return {};
  if (options.save_history !== false) throw new TypeError('Per-search save_history must be false or omitted');
  return { save_history: false };
}

/**
 * Base class for every resource module. Resources collaborate with the HTTP
 * client through the `IHttpClient` interface so the transport can be swapped or
 * mocked without touching resource code.
 */
export abstract class BaseResource {
  constructor(protected readonly http: IHttpClient) {}
}
