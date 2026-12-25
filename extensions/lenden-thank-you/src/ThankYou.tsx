import "@shopify/ui-extensions/preact";
import { render } from "preact";
import { PaymentBlock } from "./PaymentBlock";

export default async () => {
  render(<Extension />, document.body);
};

function Extension() {
  const orderId = shopify.orderConfirmation.value?.order?.id ?? null;
  return <PaymentBlock path="/api/checkout/payment" orderId={orderId} />;
}
