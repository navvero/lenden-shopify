/**
 * The few Admin GraphQL calls the app makes on orders.
 */
import { addNoteLine, numericId, orderGid } from "./format";

export interface AdminClient {
  graphql: (query: string, options?: { variables?: Record<string, unknown> }) => Promise<Response>;
}

class ShopifyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ShopifyError";
  }
}

/** `partial`: accept an answer in which Shopify refused some of the fields (they are null then). */
async function gql<T>(admin: AdminClient, query: string, variables: Record<string, unknown>, partial = false): Promise<T> {
  let body: { data?: T; errors?: unknown };
  try {
    const response = await admin.graphql(query, { variables });
    body = (await response.json()) as { data?: T; errors?: unknown };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new ShopifyError(`Shopify Admin API request failed: ${message}`);
  }
  if (!body.data || (body.errors && !partial)) {
    throw new ShopifyError(`Shopify Admin API returned errors: ${JSON.stringify(body.errors ?? "no data")}`);
  }
  return body.data;
}

function throwUserErrors(errors: { message: string }[] | undefined, what: string) {
  if (errors && errors.length) {
    throw new ShopifyError(`${what}: ${errors.map((e) => e.message).join("; ")}`);
  }
}

export interface ShopifyOrder {
  id: string;
  orderId: string;
  name: string;
  /** Random code shown to the buyer (not a counter): the extensions send it to prove which order they are on. */
  confirmationNumber: string | null;
  cancelledAt: string | null;
  paymentGatewayNames: string[];
  displayFinancialStatus: string | null;
  canMarkAsPaid: boolean;
  outstanding: { amount: string; currencyCode: string };
}

// Only fields that `read_orders` covers: one refused field would fail every order. Fields that need
// more access (the buyer's details, the status page) have their own queries, which may come back empty.
const ORDER_QUERY = `#graphql
  query LendenOrder($id: ID!) {
    order(id: $id) {
      id
      name
      confirmationNumber
      cancelledAt
      paymentGatewayNames
      displayFinancialStatus
      canMarkAsPaid
      totalOutstandingSet { shopMoney { amount currencyCode } }
    }
  }`;

interface OrderQueryResult {
  order: null | {
    id: string;
    name: string;
    confirmationNumber: string | null;
    cancelledAt: string | null;
    paymentGatewayNames: string[];
    displayFinancialStatus: string | null;
    canMarkAsPaid: boolean;
    totalOutstandingSet: { shopMoney: { amount: string; currencyCode: string } };
  };
}

export async function fetchOrder(admin: AdminClient, orderId: string): Promise<ShopifyOrder | null> {
  const data = await gql<OrderQueryResult>(admin, ORDER_QUERY, { id: orderGid(orderId) });
  const o = data.order;
  if (!o) return null;
  return {
    id: o.id,
    orderId: numericId(o.id) ?? orderId,
    name: o.name,
    confirmationNumber: o.confirmationNumber,
    cancelledAt: o.cancelledAt,
    paymentGatewayNames: o.paymentGatewayNames ?? [],
    displayFinancialStatus: o.displayFinancialStatus,
    canMarkAsPaid: o.canMarkAsPaid,
    outstanding: o.totalOutstandingSet.shopMoney,
  };
}

/**
 * Shopify's order status page for the buyer, or null. The address counts as protected customer
 * data, so Shopify refuses it to an app without that access.
 */
export async function fetchStatusPageUrl(admin: AdminClient, orderId: string): Promise<string | null> {
  try {
    const data = await gql<{ order: { statusPageUrl: string } | null }>(
      admin,
      `#graphql
        query LendenStatusPage($id: ID!) { order(id: $id) { statusPageUrl } }`,
      { id: orderGid(orderId) },
    );
    return data.order?.statusPageUrl || null;
  } catch {
    return null;
  }
}

interface BuyerContact {
  name?: string;
  phone?: string;
  email?: string;
}

/**
 * The buyer's name, phone and email. These are protected customer data: if the app hasn't been
 * given access to some of them, Shopify refuses those and the payment is made without them.
 */
export async function fetchBuyerContact(admin: AdminClient, orderId: string): Promise<BuyerContact> {
  try {
    const data = await gql<{
      order: null | {
        email: string | null;
        phone: string | null;
        billingAddress: { name: string | null; phone: string | null } | null;
        shippingAddress: { name: string | null; phone: string | null } | null;
      };
    }>(
      admin,
      `#graphql
        query LendenBuyer($id: ID!) {
          order(id: $id) {
            email
            phone
            billingAddress { name phone }
            shippingAddress { name phone }
          }
        }`,
      { id: orderGid(orderId) },
      true,
    );
    const o = data.order;
    if (!o) return {};
    return {
      name: o.billingAddress?.name || o.shippingAddress?.name || undefined,
      phone: o.phone || o.billingAddress?.phone || o.shippingAddress?.phone || undefined,
      email: o.email || undefined,
    };
  } catch {
    return {};
  }
}

/** Record the outstanding amount as paid (a manual sale transaction). */
export async function markOrderAsPaid(admin: AdminClient, orderGidValue: string) {
  const data = await gql<{ orderMarkAsPaid: { userErrors: { field: string[] | null; message: string }[] } }>(
    admin,
    `#graphql
      mutation LendenMarkAsPaid($input: OrderMarkAsPaidInput!) {
        orderMarkAsPaid(input: $input) {
          order { id displayFinancialStatus }
          userErrors { field message }
        }
      }`,
    { input: { id: orderGidValue } },
  );
  throwUserErrors(data.orderMarkAsPaid.userErrors, "orderMarkAsPaid");
}

/**
 * Add a line to the order's note (Shopify has no API for timeline comments). The buyer's own note
 * stays at the top; Lenden lines are added below it.
 */
export async function appendOrderNote(admin: AdminClient, orderGidValue: string, line: string) {
  const current = await gql<{ order: { note: string | null } | null }>(
    admin,
    `#graphql
      query LendenOrderNote($id: ID!) { order(id: $id) { note } }`,
    { id: orderGidValue },
  );
  const data = await gql<{ orderUpdate: { userErrors: { message: string }[] } }>(
    admin,
    `#graphql
      mutation LendenOrderUpdate($input: OrderInput!) {
        orderUpdate(input: $input) { userErrors { field message } }
      }`,
    { input: { id: orderGidValue, note: addNoteLine(current.order?.note, line) } },
  );
  throwUserErrors(data.orderUpdate.userErrors, "orderUpdate");
}

export async function addOrderTags(admin: AdminClient, orderGidValue: string, tags: string[]) {
  const data = await gql<{ tagsAdd: { userErrors: { message: string }[] } }>(
    admin,
    `#graphql
      mutation LendenTagsAdd($id: ID!, $tags: [String!]!) {
        tagsAdd(id: $id, tags: $tags) { userErrors { field message } }
      }`,
    { id: orderGidValue, tags },
  );
  throwUserErrors(data.tagsAdd.userErrors, "tagsAdd");
}

/** Save the buyer's payment link on the order (metafield lenden.payment_url, usable in emails). */
export async function setPaymentUrlMetafield(admin: AdminClient, orderGidValue: string, url: string) {
  const data = await gql<{ metafieldsSet: { userErrors: { message: string }[] } }>(
    admin,
    `#graphql
      mutation LendenMetafields($metafields: [MetafieldsSetInput!]!) {
        metafieldsSet(metafields: $metafields) { userErrors { field message } }
      }`,
    { metafields: [{ ownerId: orderGidValue, namespace: "lenden", key: "payment_url", type: "url", value: url }] },
  );
  throwUserErrors(data.metafieldsSet.userErrors, "metafieldsSet");
}

/**
 * Put the order's open fulfillment orders on hold so nothing ships until the owner has checked
 * the payment. Returns how many were held. Tries every one before it reports a failure, and skips
 * those already on hold, so it can be run again.
 */
export async function holdFulfillment(admin: AdminClient, orderGidValue: string, reason: string) {
  const data = await gql<{
    order: { fulfillmentOrders: { nodes: { id: string; supportedActions: { action: string }[] }[] } } | null;
  }>(
    admin,
    `#graphql
      query LendenFulfillmentOrders($id: ID!) {
        order(id: $id) {
          fulfillmentOrders(first: 20) { nodes { id supportedActions { action } } }
        }
      }`,
    { id: orderGidValue },
  );
  let held = 0;
  let failure: unknown;
  for (const fo of data.order?.fulfillmentOrders.nodes ?? []) {
    if (!fo.supportedActions.some((a) => a.action === "HOLD")) continue;
    try {
      const result = await gql<{ fulfillmentOrderHold: { userErrors: { message: string }[] } }>(
        admin,
        `#graphql
          mutation LendenHold($id: ID!, $fulfillmentHold: FulfillmentOrderHoldInput!) {
            fulfillmentOrderHold(id: $id, fulfillmentHold: $fulfillmentHold) { userErrors { field message } }
          }`,
        { id: fo.id, fulfillmentHold: { reason: "OTHER", reasonNotes: reason.slice(0, 255) } },
      );
      throwUserErrors(result.fulfillmentOrderHold.userErrors, "fulfillmentOrderHold");
      held += 1;
    } catch (error) {
      failure = error;
    }
  }
  if (failure) throw failure;
  return held;
}

/** Save the app's address on the shop, where the checkout and order status extensions read it. */
export async function setAppUrlMetafield(admin: AdminClient, url: string) {
  const shop = await gql<{ shop: { id: string; metafield: { value: string } | null } }>(
    admin,
    `#graphql
      query LendenShop { shop { id metafield(namespace: "$app:lenden", key: "app_url") { value } } }`,
    {},
  );
  if (shop.shop.metafield?.value === url) return;
  const data = await gql<{ metafieldsSet: { userErrors: { message: string }[] } }>(
    admin,
    `#graphql
      mutation LendenAppUrl($metafields: [MetafieldsSetInput!]!) {
        metafieldsSet(metafields: $metafields) { userErrors { field message } }
      }`,
    {
      metafields: [
        { ownerId: shop.shop.id, namespace: "$app:lenden", key: "app_url", type: "single_line_text_field", value: url },
      ],
    },
  );
  throwUserErrors(data.metafieldsSet.userErrors, "metafieldsSet");
}

export async function fetchShopCurrency(admin: AdminClient) {
  const data = await gql<{ shop: { currencyCode: string } }>(
    admin,
    `#graphql
      query LendenShopCurrency { shop { currencyCode } }`,
    {},
  );
  return data.shop.currencyCode;
}
