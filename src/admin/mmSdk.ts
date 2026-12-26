/* Phone fallback without Reown/WalletConnect: the official MetaMask SDK (its own relay), MetaMask app only.
   Page stays in Safari / Chrome; the SDK sends Connect and the sign request to the MetaMask app through a deep link. */
type Provider = { request: (a: { method: string; params?: unknown[] }) => Promise<unknown> };
type SDK = { init: () => Promise<unknown>; connect: () => Promise<string[]>; getProvider: () => Provider | undefined; terminate: () => Promise<void> };

const SDK_URL = "/admin-vendor/metamask-sdk.js"; // built by scripts/build-mm-sdk.mjs on the admin project only
let sdk: SDK | null = null;
let loading: Promise<SDK> | null = null;
let onLink: (href: string) => void = () => {};
export const setSdkLinkHandler = (f: (href: string) => void) => { onLink = f; };

export function loadSdk(): Promise<SDK> {
  if (sdk) return Promise.resolve(sdk);
  loading ||= import(/* @vite-ignore */ SDK_URL).then(async (m) => {
    const s = new m.MetaMaskSDK({
      dappMetadata: { name: "Unknowns admin", url: location.origin },
      headless: true,
      injectProvider: false, // never replace window.ethereum: the page picks MetaMask itself
      forceInjectProvider: false,
      useDeeplink: true, // metamask:// straight into the app
      preferDesktop: false,
      checkInstallationImmediately: false,
      enableAnalytics: false,
      extensionOnly: false,
      openDeeplink: (href: string) => onLink(href),
      logging: { sdk: false },
    }) as unknown as SDK;
    await s.init();
    sdk = s;
    return s;
  }).catch((e) => { loading = null; throw e; });
  return loading;
}

export async function sdkConnect(): Promise<string> {
  const s = await loadSdk();
  const accts = await s.connect();
  const a = String(accts?.[0] || "").toLowerCase();
  if (!a) throw new Error("MetaMask didn't share an account. Unlock MetaMask and try again.");
  return a;
}

export async function sdkSign(hex: string, address: string): Promise<string> {
  const s = await loadSdk();
  const p = s.getProvider();
  if (!p) throw new Error("MetaMask is not connected. Tap Sign in with MetaMask again.");
  return (await p.request({ method: "personal_sign", params: [hex, address] })) as string;
}

export async function sdkSignOut() { try { await sdk?.terminate(); } catch { /* ignore */ } }
