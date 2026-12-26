/**
 * Headers for the owner admin page (/nimda). vercel.json carries the same values (a test keeps them equal).
 * CSP: only this site's scripts; network only to this site, WalletConnect/Reown (phone sign-in through the MetaMask app)
 * and MetaMask's SDK relay; no framing, no plugins, no base/form hijacking.
 */
export const NIMDA_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://api.web3modal.org https://*.walletconnect.com https://*.walletconnect.org",
  "font-src 'self' https://fonts.reown.com",
  "connect-src 'self' https://*.walletconnect.org wss://*.walletconnect.org https://*.walletconnect.com wss://*.walletconnect.com https://api.web3modal.org https://*.reown.com wss://*.reown.com https://*.metamask.io wss://*.metamask.io",
  "frame-src https://verify.walletconnect.org https://verify.walletconnect.com",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
].join("; ");

export const NIMDA_HEADERS = {
  "Content-Security-Policy": NIMDA_CSP,
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};
