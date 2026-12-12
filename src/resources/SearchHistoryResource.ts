import { BaseResource } from './BaseResource';
import type { IHttpClient } from '../http';
import type {
  DehashedHistoryItem,
  DehashedHistoryResult,
  EngineHistoryList,
  ExperimentalHistoryItem,
  ExperimentalHistoryResult,
  SearchHistoryEntry,
  SearchHistoryList,
  SearchHistoryListOptions,
} from '../types';

const listQuery = (opts: SearchHistoryListOptions = {}) => ({ page: opts.page, page_size: opts.pageSize, entry: opts.entry });

/**
 * The saved Dehashed searches (Pro): `client.searchHistory.dehashed`.
 * Each item lists the results `pages` that were opened; read one with {@link get}.
 */
export class DehashedHistoryResource extends BaseResource {
  /** Saved Dehashed searches, newest first. */
  list(opts: SearchHistoryListOptions = {}): Promise<EngineHistoryList<DehashedHistoryItem>> {
    return this.http.request({ method: 'GET', path: '/search_history/dehashed', query: listQuery(opts) });
  }

  /** One saved results page of a Dehashed search, as stored when it ran. No credits. */
  get(query: string, resultPage = 1): Promise<DehashedHistoryResult> {
    return this.http.request({ method: 'GET', path: '/search_history/dehashed/result', query: { query, result_page: resultPage } });
  }
}

/**
 * The saved Experimental (Snusbase) searches (Pro): `client.searchHistory.experimental`.
 * Pass an item's `query`, `type` and `wildcard` to {@link get}.
 */
export class ExperimentalHistoryResource extends BaseResource {
  /** Saved Experimental searches, newest first. */
  list(opts: SearchHistoryListOptions = {}): Promise<EngineHistoryList<ExperimentalHistoryItem>> {
    return this.http.request({ method: 'GET', path: '/search_history/experimental', query: listQuery(opts) });
  }

  /** One saved Experimental search, as stored when it ran. No credits. */
  get(query: string, type: string, wildcard = false): Promise<ExperimentalHistoryResult> {
    return this.http.request({
      method: 'GET',
      path: '/search_history/experimental/result',
      query: { query, type, wildcard: wildcard ? 'true' : undefined },
    });
  }
}

/**
 * The account's saved search history (My Searches on checkleaked.cc). Every
 * search is saved automatically; reading it never spends credits.
 *
 * ```ts
 * await api.searchHistory.list({ entry: 'example.com' });       // LeakCheck
 * await api.searchHistory.get(7);
 * await api.searchHistory.dehashed.list();                      // Pro
 * await api.searchHistory.dehashed.get('john@example.com', 2);
 * await api.searchHistory.experimental.get('john', 'username');  // Pro
 * ```
 */
export class SearchHistoryResource extends BaseResource {
  /** Saved Dehashed searches (Pro). */
  public readonly dehashed: DehashedHistoryResource;
  /** Saved Experimental (Snusbase) searches (Pro). */
  public readonly experimental: ExperimentalHistoryResource;

  constructor(http: IHttpClient) {
    super(http);
    this.dehashed = new DehashedHistoryResource(http);
    this.experimental = new ExperimentalHistoryResource(http);
  }

  /** Saved LeakCheck searches, newest first. */
  list(opts: SearchHistoryListOptions = {}): Promise<SearchHistoryList> {
    return this.http.request({ method: 'GET', path: '/search_history', query: listQuery(opts) });
  }

  /** One saved LeakCheck search by its `id`, with the stored result masked for your plan. */
  get(id: number): Promise<SearchHistoryEntry> {
    return this.http.request({ method: 'GET', path: `/search_history/${encodeURIComponent(String(id))}` });
  }

  /**
   * Delete the WHOLE history (LeakCheck, Dehashed and Experimental searches,
   * with the IP address and user agent stored with each). Irreversible.
   */
  clear(): Promise<{ success: boolean; [k: string]: unknown }> {
    return this.http.request({ method: 'POST', path: '/search_history/clear', body: {} });
  }
}
