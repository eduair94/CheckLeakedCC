/** Buying a plan through the tools, against a fake API: who gets the time, which key is used after, and what is refused. */
import { CheckLeakedCC } from '../CheckLeakedCC';
import type { FetchLike } from '../http';
import { purchaseTools } from '../mcp/catalog/purchase';
import { createCheckLeakedTools, runCheckLeakedTool } from '../mcp/tools';

const ORDER_ID = `ag_${'a'.repeat(32)}`;
const TOKEN = 'T'.repeat(43);
const PURCHASE = `${ORDER_ID}~${TOKEN}`;
const KEY = 'BOUGHT-KEY';

/** An API whose order goes through `states`, the last one forever. */
function shop(states: Array<Record<string, unknown>> = [{ status: 'paid', apiKey: KEY, plan: 'plus', months: 1 }]) {
  const calls: Array<{ path: string; body: any; key?: string }> = [];
  const fetch: FetchLike = async (input, init = {}) => {
    const path = new URL(String(input)).pathname;
    calls.push({ path, body: init.body ? JSON.parse(String(init.body)) : undefined, key: (init.headers as Record<string, string>)['api-key'] });
    const data =
      path === '/api/agent'
        ? { currency: 'USD', plans: [{ plan: 'plus' }], links: { terms: 't' } }
        : path === '/api/agent/orders'
          ? { orderId: ORDER_ID, token: TOKEN, payUrl: 'https://checkleaked.cc/agent-order/x', amount: 12, topUp: !!calls[calls.length - 1].body.apiKey }
          : states.length > 1
            ? states.shift()
            : states[0];
    return new Response(JSON.stringify({ success: true, data }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { calls, fetch };
}

const client = (fetch: FetchLike, apiKey?: string) => new CheckLeakedCC({ apiKey, allowMissingApiKey: true, fetch, maxRetries: 0 });

test('the stdio server sells, uses the bought key at once, and never sends it on the way', async () => {
  const s = shop();
  const api = client(s.fetch);
  const server = api.mcp.createServer({ usePurchasedKey: true });
  const call = async (name: string, args: object = {}) =>
    ((await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })) as any).result;

  const refused = await call('checkleaked_account_get');
  expect(refused.isError).toBe(true);
  expect(refused.content[0].text).toContain('checkleaked_site_buy_plan');
  expect(s.calls).toHaveLength(0);

  const order = JSON.parse((await call('checkleaked_site_buy_plan', { plan: 'plus', email: 'ana@example.com' })).content[0].text);
  expect(order).toMatchObject({ purchase: PURCHASE, amount: 12 });
  expect(s.calls[0]).toEqual({ path: '/api/agent/orders', key: undefined, body: { plan: 'plus', months: 1, payWith: 'paypal', client: 'checkleakedcc', email: 'ana@example.com' } });

  const paid = await call('checkleaked_site_purchase_status', { purchase: PURCHASE });
  expect(paid.content[0].text).not.toContain(KEY);
  expect(JSON.parse(paid.content[0].text).next).toMatch(/in use now/);
  await call('checkleaked_account_get');
  expect(s.calls[s.calls.length - 1].key).toBe(KEY);
});

test('a configured key gets the time, and stays the key in use', async () => {
  const s = shop();
  const api = client(s.fetch, 'MY-KEY');
  const tools = createCheckLeakedTools(api, { usePurchasedKey: true });
  await runCheckLeakedTool(tools, 'checkleaked_site_buy_plan', { plan: 'pro', months: 3, pay_with: 'crypto', email: 'x@example.com' });
  expect(s.calls[0].body).toEqual({ plan: 'pro', months: 3, payWith: 'crypto', client: 'checkleakedcc', apiKey: 'MY-KEY' });
  expect(await runCheckLeakedTool(tools, 'checkleaked_site_purchase_status', { purchase: PURCHASE })).toMatchObject({ next: expect.stringMatching(/stays in use/) });
  expect(api.http.getApiKey()).toBe('MY-KEY');
});

test('a client that serves other people does not take the key of one buyer; include_key hands it over', async () => {
  const api = client(shop().fetch);
  const tools = api.mcp.tools();
  const status = (args = {}) => runCheckLeakedTool(tools, 'checkleaked_site_purchase_status', { purchase: PURCHASE, ...args });
  expect(await status()).not.toHaveProperty('apiKey');
  expect(await status({ include_key: true })).toMatchObject({ apiKey: KEY });
  expect(api.http.hasApiKey).toBe(false);
});

test('waits for the payment, but not for an order that is over', async () => {
  const waiting = { status: 'awaiting_payment', payUrl: 'u' };
  const run = (states: Array<Record<string, unknown>>, wait_seconds: number) => {
    const s = shop(states);
    const status = purchaseTools(client(s.fetch), { pollMs: 1 }).find((t) => t.name === 'checkleaked_site_purchase_status')!;
    return status.handler({ purchase: PURCHASE, wait_seconds }).then((answer) => ({ answer, looks: s.calls.length }));
  };
  expect(await run([waiting, { status: 'confirming' }, { status: 'paid' }], 5)).toMatchObject({ answer: { status: 'paid' }, looks: 3 });
  expect(await run([waiting], 0)).toEqual({ answer: { status: 'awaiting_payment', note: undefined, payUrl: 'u' }, looks: 1 });
  expect(await run([{ status: 'closed', note: 'late' }], 5)).toMatchObject({ answer: { status: 'closed', note: 'late' }, looks: 1 });
});

test('a dead configured key: says how to go on, and buys nothing for somebody else', async () => {
  const fetch: FetchLike = async () => new Response(JSON.stringify({ success: false, error: 'Leave it out', code: 'API_KEY' }), { status: 400 });
  const buy = runCheckLeakedTool(createCheckLeakedTools(client(fetch, 'REVOKED')), 'checkleaked_site_buy_plan', { plan: 'plus', email: 'a@example.com' });
  await expect(buy).rejects.toThrow(/removes it to buy a new account/);
});

test('a paid order whose key was replaced sends the user to their current key', async () => {
  const tools = createCheckLeakedTools(client(shop([{ status: 'paid', plan: 'plus' }]).fetch), { usePurchasedKey: true });
  const { next } = (await runCheckLeakedTool(tools, 'checkleaked_site_purchase_status', { purchase: PURCHASE })) as { next: string };
  expect(next).toContain('https://checkleaked.cc/botLinks');
  expect(next).not.toMatch(/email/);
});

test('the server names only the ways to a key that it has', async () => {
  const refusal = async (opts: object) => {
    const server = client(shop().fetch).mcp.createServer(opts);
    const answer: any = await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'checkleaked_account_get' } });
    return answer.result.content[0].text as string;
  };
  expect(await refusal({ usePurchasedKey: true })).toMatch(/uses the new key at once/);
  expect(await refusal({})).not.toMatch(/at once/);
  expect(await refusal({ exclude: ['checkleaked_site_buy_plan'] })).not.toMatch(/buy_plan/);
  const names = (opts: object) => createCheckLeakedTools(client(shop().fetch), opts).map((t) => t.name);
  const some = { include: ['checkleaked_account_get', 'checkleaked_site_buy_plan'], usePurchasedKey: true };
  expect(await refusal(some)).not.toMatch(/buy_plan/);
  for (const opts of [{ readOnly: true }, { exclude: ['checkleaked_site_buy_plan'] }, some]) {
    expect(names(opts).filter((n) => /plans|purchase|buy/.test(n))).toEqual([]);
  }
});

test('where nothing is sold, checkleaked_site_plans answers as in 2.x', async () => {
  const s = shop();
  const server = client(s.fetch).mcp.createServer({ readOnly: true });
  await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'checkleaked_site_plans', arguments: {} } });
  expect(s.calls.map((c) => c.path)).toEqual(['/api/plans']);
});

test('a page in place of the answer is an error, never an order', async () => {
  const page: FetchLike = async () => new Response('<html>Back soon</html>', { status: 200, headers: { 'content-type': 'text/html' } });
  const tools = createCheckLeakedTools(client(page));
  await expect(runCheckLeakedTool(tools, 'checkleaked_site_plans')).rejects.toThrow(/did not answer as expected/);
  await expect(runCheckLeakedTool(tools, 'checkleaked_site_buy_plan', { plan: 'plus', email: 'ana@example.com' })).rejects.toThrow(/did not answer as expected/);
  await expect(runCheckLeakedTool(tools, 'checkleaked_site_purchase_status', { purchase: PURCHASE })).rejects.toThrow(/did not answer as expected/);
});

test('refuses before any call: no email to buy with, a changed purchase value', async () => {
  const s = shop();
  const tools = createCheckLeakedTools(client(s.fetch));
  await expect(runCheckLeakedTool(tools, 'checkleaked_site_buy_plan', { plan: 'plus' })).rejects.toThrow(/email/);
  await expect(runCheckLeakedTool(tools, 'checkleaked_site_purchase_status', { purchase: 'nope' })).rejects.toThrow(/unchanged/);
  expect(s.calls).toHaveLength(0);
});
