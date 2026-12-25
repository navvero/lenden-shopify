import "@shopify/ui-extensions/preact";
import { render } from "preact";
import { PaymentBlock } from "./PaymentBlock";

export default async () => {
  render(<Extension />, document.body);
};

function Extension() {
  const order = shopify.order.value;
  return <PaymentBlock path="/api/account/payment" orderId={order?.id ?? null} confirmationNumber={order?.confirmationNumber ?? ""} />;
}
