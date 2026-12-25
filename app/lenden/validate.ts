/** Checks shared by the settings page and the order code (nothing from the server, so any module can load them). */

const DEV_HOST = /^(localhost|127\.0\.0\.1|\[::1\])$|\.(localhost|test)$/;

/**
 * The server URL as it will be saved, or an error message. https:// only; plain http:// is
 * accepted for localhost and .test addresses while the app runs in development.
 */
export function normalizeServerUrl(raw: string): { url: string } | { error: string } {
  const value = raw.trim().replace(/\/+$/, "");
  if (!value) return { url: "" };
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { error: "Enter the full address of your Lenden server, for example https://pay.example.com." };
  }
  const host = parsed.hostname.toLowerCase();
  const devHttp = parsed.protocol === "http:" && DEV_HOST.test(host) && process.env.NODE_ENV !== "production";
  if ((parsed.protocol !== "https:" && !devHttp) || !host || parsed.username || parsed.password) {
    return { error: "The Lenden server URL must start with https://. The API key must never travel unencrypted." };
  }
  if (parsed.search || parsed.hash) {
    return { error: "Enter only the server address, without ? or # parts." };
  }
  return { url: `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}` };
}

/** Same comparison everywhere: trimmed, case-insensitive. */
export function isLendenGateway(gatewayNames: string[], methodName: string) {
  const wanted = methodName.trim().toLowerCase();
  return wanted !== "" && gatewayNames.some((name) => name.trim().toLowerCase() === wanted);
}
