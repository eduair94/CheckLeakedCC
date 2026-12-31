/**
 * Buying a plan from inside a conversation (hosted server: `tools/purchase.ts`).
 * The assistant proposes the plan and opens the order; the user only reads the
 * terms and pays on checkleaked.cc. The rules (prices, terms, which account gets
 * the time) are the API's: `GET /agent` describes them.
 *
 * A client with a key buys time for that key's account. Without one, the purchase
 * is a new account; with `usePurchasedKey` its key becomes this client's key, so
 * the stdio MCP server goes on with the task without a restart.
 */
import type { CheckLeakedCC } from '../../CheckLeakedCC';
import { CheckLeakedApiError, CheckLeakedValidationError } from '../../errors';
import { bool, input, int, mutating, oneOf, readOnly, refuse, str, type ToolDef } from './shared';
import { mcpSiteLink } from './upsell';

/** The whole call stays under the 60 s most MCP clients wait for a tool. */
const MAX_WAIT_SECONDS = 45;
const POLL_MS = 8_000;

/** `orderId~token` in one value, so the assistant has a single thing to keep. */
const HANDLE_RE = /^(ag_[0-9a-f]{32})~([A-Za-z0-9_-]{43})$/;

/** The states in which the payment can still arrive by itself. */
const PENDING = ['awaiting_payment', 'confirming'];

const SET_KEY = 'set it as CHECKLEAKED_API_KEY for the next calls.';

const DEAD_KEY =
  'The configured API key does not work, so the time has no account to go to. The user puts their current key (https://checkleaked.cc/botLinks) in CHECKLEAKED_API_KEY, ' +
  'or removes it to buy a new account, and restarts. Then call this tool again.';

const KEEP_ACCESS =
  'To keep the access after this process ends, the user sets CHECKLEAKED_API_KEY in the MCP server config (or the shell) to the key from the email. ' +
  'For 3 days, checkleaked_site_purchase_status with the same `purchase` also gives the access back.';

type Json = Record<string, any>;

/** The `data` of an answer. A proxy or maintenance page also answers 200, and must not read as an order. */
function dataOf(body: { data?: Json } | undefined, call: { method: string; path: string }): Json {
  if (body?.data && typeof body.data === 'object') return body.data;
  throw new CheckLeakedApiError({ message: 'CheckLeaked did not answer as expected. This call charged nothing. Try again in a minute.', status: 0, body: undefined, ...call });
}

export function purchaseTools(api: CheckLeakedCC, { usePurchasedKey = false, pollMs = POLL_MS }: { usePurchasedKey?: boolean; pollMs?: number } = {}): ToolDef[] {
  const http = api.http;
  const data = async (method: 'GET' | 'POST', path: string, body?: Json): Promise<Json> =>
    dataOf(await http.request<{ data?: Json }>({ method, path, body, auth: 'none' }), { method, path });

  return [
    {
      name: 'checkleaked_site_plans',
      requiresApiKey: false,
      annotations: readOnly('Plans to buy'),
      description:
        'Lists the CheckLeaked plans you can buy for the user from here: daily checks, and the price in USD for each number of months. ' +
        'Free, no key needed. Call it before proposing a purchase. The full plan comparison is checkleaked_site_info_get with topic=plans.',
      inputSchema: input(),
      handler: async () => {
        const guide = await data('GET', '/agent');
        return {
          currency: guide.currency,
          payment: guide.payment,
          payWith: guide.payWith,
          plans: guide.plans,
          links: { ...guide.links, pricing: mcpSiteLink('/pricing', 'agent-purchase') },
          next: http.hasApiKey
            ? 'Tell the user which plan the task needs, how many months and the price; when they agree, call checkleaked_site_buy_plan. The time is added to the account of the configured key.'
            : 'Tell the user which plan the task needs, how many months and the price; when they agree, ask for their email and call checkleaked_site_buy_plan. ' +
              'If they already have a CheckLeaked account, they set its key as CHECKLEAKED_API_KEY first (https://checkleaked.cc/botLinks), and the time then goes to that account.',
        };
      },
    },
    {
      name: 'checkleaked_site_buy_plan',
      requiresApiKey: false,
      annotations: mutating('Buy a plan'),
      description:
        'Opens an order for a CheckLeaked plan and returns a payment page for the user. Nothing is charged until the user pays on that page. ' +
        'Call it only after the user agreed to the plan, the months and the price (see checkleaked_site_plans). ' +
        'With no key configured it buys a new account with its own API key; with one, it adds time to that account.',
      inputSchema: input(
        {
          plan: oneOf(['plus', 'pro'], 'The plan, as listed by checkleaked_site_plans'),
          months: int('Months to buy, paid once. Nothing renews by itself. Default 1', { minimum: 1, maximum: 12 }),
          email: str("The user's own email, asked from them: the API key is also sent there. Required when no key is configured, ignored when one is", { maxLength: 200 }),
          pay_with: oneOf(['paypal', 'crypto'], 'How the user wants to pay. Default paypal'),
        },
        ['plan'],
      ),
      handler: async ({ plan, months = 1, email, pay_with = 'paypal' }) => {
        const apiKey = http.getApiKey();
        if (!apiKey && !email) refuse('checkleaked_site_buy_plan', '`email` is required: ask the user for theirs, the API key is sent there too');
        const body = { plan, months, payWith: pay_with, client: 'checkleakedcc', ...(apiKey ? { apiKey } : { email }) };
        const order = await data('POST', '/agent/orders', body).catch((err) => {
          if (!(err instanceof CheckLeakedApiError) || (err.body as Json | undefined)?.code !== 'API_KEY' || err.status === 429) throw err;
          throw new CheckLeakedValidationError({ message: DEAD_KEY, status: err.status, body: { error: DEAD_KEY }, path: err.path, method: err.method });
        });
        return {
          purchase: `${order.orderId}~${order.token}`,
          payUrl: order.payUrl,
          payBefore: order.payBefore,
          amount: order.amount,
          currency: order.currency,
          plan: order.plan,
          months: order.months,
          validDays: order.validDays,
          payWith: order.payWith,
          next: [
            'If amount is not the price the user agreed to, ask them again first. Then show them the amount and payUrl, and ask them to pay there. Never ask for card, PayPal or wallet details.',
            'Then call checkleaked_site_purchase_status with `purchase` until it is paid. PayPal takes seconds, crypto a few minutes.',
            order.topUp
              ? 'Once paid, the time is on the account of the configured key: go on with the task.'
              : usePurchasedKey
                ? 'Once paid, this MCP server uses the new key by itself: go on with the task.'
                : `Once paid, ask for the status with include_key and use that key: ${SET_KEY}`,
            'Keep `purchase` private: it gives access to the key.',
          ],
        };
      },
    },
    {
      name: 'checkleaked_site_purchase_status',
      requiresApiKey: false,
      annotations: readOnly('Purchase status'),
      description:
        'Says whether an order of checkleaked_site_buy_plan is paid, waiting a little for the payment to arrive. Free. ' +
        (usePurchasedKey
          ? 'Once a new account is paid, this MCP server starts using its API key: call any other tool right after, no restart.'
          : `Once a new account is paid, include_key returns its API key: ${SET_KEY}`),
      inputSchema: input(
        {
          purchase: str('The `purchase` value from checkleaked_site_buy_plan', { maxLength: 200 }),
          wait_seconds: int('How long to wait for the payment before answering. Default 25', { minimum: 0, maximum: MAX_WAIT_SECONDS }),
          include_key: bool('Also return the API key, only when the user wants to use it outside this conversation'),
        },
        ['purchase'],
      ),
      handler: async ({ purchase, wait_seconds = 25, include_key }) => {
        const handle = HANDLE_RE.exec(purchase.trim());
        if (!handle) return refuse('checkleaked_site_purchase_status', '`purchase` is the value checkleaked_site_buy_plan returned. Send it unchanged');
        const look = () => data('POST', '/agent/orders/status', { orderId: handle[1], token: handle[2] });

        const deadline = Date.now() + wait_seconds * 1000;
        let order = await look();
        while (PENDING.includes(order.status) && Date.now() + pollMs <= deadline) {
          await new Promise((resolve) => setTimeout(resolve, pollMs));
          order = await look();
        }
        if (order.status !== 'paid') return { status: order.status, note: order.note, payUrl: order.payUrl };

        // A client that was configured with a key keeps its own account.
        if (usePurchasedKey && order.apiKey && !http.hasApiKey) http.setApiKey(order.apiKey);
        const active = !!order.apiKey && http.getApiKey() === order.apiKey;
        return {
          status: 'paid',
          plan: order.plan,
          months: order.months,
          expiresAt: order.expiresAt,
          note: order.note,
          next: order.topUp
            ? 'The time is on the account this order was opened for. Go on with the task.'
            : active
              ? `The new key is in use now: go on with the task. ${KEEP_ACCESS}`
              : order.apiKey
                ? http.hasApiKey
                  ? 'Another key is configured and stays in use. The key of this purchase is in the email sent to the user.'
                  : `The key of this purchase is in the email sent to the user, and include_key returns it here: ${SET_KEY}`
                : 'This order gives no key any more. The user sets their current key (https://checkleaked.cc/botLinks) as CHECKLEAKED_API_KEY.',
          ...(include_key && order.apiKey ? { apiKey: order.apiKey } : {}),
        };
      },
    },
  ];
}
