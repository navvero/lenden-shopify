import "@shopify/ui-extensions/preact";
import { render } from "preact";
import { PaymentBlock } from "./PaymentBlock";

export default async () => {
  render(<Extension />, document.body);
};

function Extension() {
  const confirmation = shopify.orderConfirmation.value;
  return (
    <PaymentBlock
      path="/api/checkout/payment"
      orderId={confirmation?.order?.id ?? null}
      confirmationNumber={confirmation?.number ?? ""}
    />
  );
}
