import { useEffect, useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { LendenApi, LendenError } from "../lenden/api.server";
import { appUrl } from "../lenden/links.server";
import { DEFAULT_METHOD_NAME, getSettings, saveSettings } from "../lenden/settings.server";
import { fetchShopCurrency, setAppUrlMetafield, type AdminClient } from "../lenden/shopify-orders.server";
import { normalizeServerUrl } from "../lenden/validate";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session, admin } = await authenticate.admin(request);
  const client = admin as unknown as AdminClient;
  const shop = session.shop;

  // The checkout and order status extensions read the app's address from a shop metafield.
  const base = appUrl();
  try {
    await setAppUrlMetafield(client, base);
  } catch (error) {
    console.error(`[lenden] ${shop}: saving the app URL metafield failed:`, error);
  }
  // Only used for a warning, so the page opens without it.
  const currency = await fetchShopCurrency(client).catch(() => "");
  const settings = await getSettings(shop);
  return {
    shop,
    currency,
    serverUrl: settings?.serverUrl ?? "",
    methodName: settings?.methodName || DEFAULT_METHOD_NAME,
    sendCustomer: settings?.sendCustomer ?? true,
    hasApiKey: Boolean(settings?.apiKey),
    hasWebhookSecret: Boolean(settings?.webhookSecret),
    webhookUrl: `${base}/webhooks/lenden?shop=${encodeURIComponent(shop)}`,
    appHost: base ? new URL(base).hostname : "",
  };
};

type ActionResult = { intent: "save" | "test"; ok: boolean; message: string };

export const action = async ({ request }: ActionFunctionArgs): Promise<ActionResult> => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const form = await request.formData();
  const intent = form.get("intent") === "test" ? "test" : "save";

  if (intent === "test") {
    const settings = await getSettings(shop);
    const api = new LendenApi(settings?.serverUrl ?? "", settings?.apiKey ?? "");
    if (!api.isConfigured()) return { intent, ok: false, message: "Save the Lenden server URL and API key first." };
    try {
      await api.findPayment("lenden-connection-test");
      return { intent, ok: true, message: "Connected to Lenden." };
    } catch (error) {
      if (error instanceof LendenError && error.code === "not_found") {
        return { intent, ok: true, message: "Connected to Lenden: the API key works." };
      }
      if (error instanceof LendenError && error.code === "unauthorized") {
        return { intent, ok: false, message: "Lenden refused the API key. Copy it again from the app in Lenden (or renew it there)." };
      }
      return { intent, ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  const server = normalizeServerUrl(String(form.get("serverUrl") || ""));
  if ("error" in server) return { intent, ok: false, message: server.error };
  const methodName = String(form.get("methodName") || "").trim().slice(0, 100);
  if (!methodName) return { intent, ok: false, message: "Enter the name of the manual payment method to watch." };
  const apiKey = String(form.get("apiKey") || "").trim();
  if (apiKey && !apiKey.startsWith("lak_")) return { intent, ok: false, message: "The API key starts with lak_." };
  const webhookSecret = String(form.get("webhookSecret") || "").trim();
  if (webhookSecret && !webhookSecret.startsWith("whsec_")) {
    return { intent, ok: false, message: "The webhook secret starts with whsec_." };
  }

  const saved = await getSettings(shop);
  if (!apiKey && saved?.apiKey && saved.serverUrl !== server.url) {
    return { intent, ok: false, message: "The server URL changed: enter the API key again, so the saved key is never sent to another server." };
  }

  await saveSettings(shop, {
    serverUrl: server.url,
    apiKey,
    webhookSecret,
    methodName,
    sendCustomer: form.get("sendCustomer") === "on",
  });
  return { intent, ok: true, message: "Settings saved." };
};

export default function Settings() {
  const data = useLoaderData<typeof loader>();
  const fetcher = useFetcher<typeof action>();
  const [serverUrl, setServerUrl] = useState(data.serverUrl);
  const [apiKey, setApiKey] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [methodName, setMethodName] = useState(data.methodName);
  const [sendCustomer, setSendCustomer] = useState(data.sendCustomer);
  const busy = fetcher.state !== "idle";
  const result = fetcher.data;

  // Saved keys are never shown again; an empty field keeps the saved value. A refused save keeps what was typed.
  const [handled, setHandled] = useState(result);
  if (result !== handled) {
    setHandled(result);
    if (result?.ok && result.intent === "save") {
      setApiKey("");
      setWebhookSecret("");
    }
  }

  useEffect(() => {
    if (result?.ok) shopify.toast.show(result.message);
  }, [result]);

  const submit = (intent: "save" | "test") => {
    fetcher.submit(
      {
        intent,
        serverUrl,
        apiKey,
        webhookSecret,
        methodName,
        sendCustomer: sendCustomer ? "on" : "",
      },
      { method: "post" },
    );
  };

  const value = (event: Event) => (event.currentTarget as HTMLInputElement).value;
  const missing = !data.serverUrl || !data.hasApiKey || !data.hasWebhookSecret;

  return (
    <s-page heading="Lenden">
      <s-button slot="primary-action" variant="primary" onClick={() => submit("save")} {...(busy ? { loading: true } : {})}>
        Save
      </s-button>

      {data.currency && data.currency !== "BDT" ? (
        <s-banner tone="warning" heading="The store currency isn't Taka">
          Lenden takes payments in Taka (BDT) only. Orders in {data.currency} are left alone.
        </s-banner>
      ) : null}
      {missing ? (
        <s-banner tone="info" heading="Finish the setup">
          Fill in the Lenden server URL, API key and webhook secret, then add the manual payment method below in
          Shopify.
        </s-banner>
      ) : null}
      {result && !result.ok ? (
        <s-banner tone="critical" heading={result.intent === "save" ? "Not saved" : "Not connected"}>
          {result.message}
        </s-banner>
      ) : null}

      <s-section heading="Lenden connection">
        <s-stack gap="base">
          <s-paragraph>
            In Lenden, open Apps, add an app for this store and copy its API key and webhook secret here.
          </s-paragraph>
          <s-url-field
            label="Lenden server URL"
            placeholder="https://pay.example.com"
            details="The address of your Lenden server. Must start with https://."
            value={serverUrl}
            onInput={(e: Event) => setServerUrl(value(e))}
          />
          <s-password-field
            label="API key"
            placeholder={data.hasApiKey ? "Saved; type a new key to replace it" : "lak_…"}
            details="Lenden shows it once, when the app is made or its key is renewed."
            value={apiKey}
            onInput={(e: Event) => setApiKey(value(e))}
          />
          <s-password-field
            label="Webhook secret"
            placeholder={data.hasWebhookSecret ? "Saved; type a new secret to replace it" : "whsec_…"}
            details="Used to check that webhooks really come from your Lenden server."
            value={webhookSecret}
            onInput={(e: Event) => setWebhookSecret(value(e))}
          />
          <s-button onClick={() => submit("test")} {...(busy ? { disabled: true } : {})}>
            Test connection
          </s-button>
        </s-stack>
      </s-section>

      <s-section heading="Webhook and return address">
        <s-stack gap="base">
          <s-paragraph>Set this as the app&apos;s webhook URL in Lenden, then send a ping from Lenden to check it:</s-paragraph>
          <s-text-field label="Webhook URL" value={data.webhookUrl} readOnly />
          {data.appHost ? (
            <s-paragraph>
              If the app in Lenden lists allowed domains, add <s-text type="strong">{data.appHost}</s-text>: buyers come
              back through this app, which checks the payment and then opens the order status page.
            </s-paragraph>
          ) : null}
        </s-stack>
      </s-section>

      <s-section heading="Payment method">
        <s-stack gap="base">
          <s-paragraph>
            In Shopify, go to Settings → Payments → Manual payment methods → Create custom payment method and give it
            exactly this name. Orders placed with it get a Lenden payment.
          </s-paragraph>
          <s-text-field
            label="Manual payment method name"
            details="Compared without regard to upper or lower case."
            value={methodName}
            onInput={(e: Event) => setMethodName(value(e))}
          />
          <s-checkbox
            label="Send the buyer's name, phone and email to Lenden"
            details="Shown on your Lenden payment. Needs the app's access to protected customer data; without it the payment is made without them."
            checked={sendCustomer}
            onChange={(e: Event) => setSendCustomer((e.currentTarget as HTMLInputElement).checked)}
          />
        </s-stack>
      </s-section>

      <s-section slot="aside" heading="How buyers pay">
        <s-unordered-list>
          <s-list-item>The buyer picks the manual payment method at checkout.</s-list-item>
          <s-list-item>
            The thank-you page and the order status page show a &quot;Pay now&quot; button that opens your Lenden
            payment page.
          </s-list-item>
          <s-list-item>When Lenden confirms the payment, the order is marked as paid.</s-list-item>
          <s-list-item>
            Orders that need a look are tagged <s-text type="strong">lenden-check</s-text> with a note. When money is
            missing or doesn&apos;t match, their fulfillment is also put on hold.
          </s-list-item>
        </s-unordered-list>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
