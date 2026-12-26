// Unknowns Arcade /admin: WalletConnect (Reown AppKit core, same project as the main site) for the owner login.
// Used ONLY for: read the address, then one personal_sign of the login message (nonce + expiry). No transactions.
import { createAppKit } from '@reown/appkit/core'
import { apeChain, mainnet } from '@reown/appkit/networks'
import { ConnectionController, SnackController } from '@reown/appkit-controllers'

export function initWalletConnect({ projectId, onProblem }) {
  const appKit = createAppKit({
    projectId,
    networks: [apeChain, mainnet],
    defaultNetwork: apeChain,
    metadata: { name: 'Unknowns Arcade admin', description: 'Owner admin login: sign a message, no transactions.', url: location.origin, icons: [location.origin + '/favicon.svg'] },
    themeMode: 'dark',
    themeVariables: { '--w3m-accent': '#21e6a1', '--w3m-z-index': 10000 },
    enableNetworkSwitch: false,
    allowUnsupportedChain: true,
    enableWalletGuide: false,
    features: { email: false, socials: false, emailShowWallets: false, swaps: false, onramp: false, send: false, receive: false, pay: false, history: false, analytics: false, smartSessions: false, reownAuthentication: false, legalCheckbox: false }
  })
  try { SnackController.subscribeKey?.('message', (m) => { if (m && SnackController.state.variant === 'error') onProblem?.(String(m)) }) } catch (e) {}
  const address = () => { try { const a = appKit.getAddress?.('eip155') || appKit.getAccount?.('eip155')?.address; return a || null } catch { return null } }
  return {
    appKit,
    address,
    open: async () => { await appKit.ready?.(); return appKit.open() },
    close: () => appKit.close(),
    disconnect: () => appKit.disconnect().catch(() => {}),
    waitAddress: (ms = 180000) => new Promise((res) => { const t0 = Date.now(); const iv = setInterval(() => { const a = address(); const open = appKit.getState?.()?.open; if (a || Date.now() - t0 > ms || (Date.now() - t0 > 3000 && !open && !ConnectionController.state.wcUri)) { clearInterval(iv); res(a) } }, 500) }),
    signMessage: async (message, addr) => {
      const p = appKit.getProvider?.('eip155') || appKit.getWalletProvider?.()
      if (!p) throw new Error('WalletConnect provider not ready')
      const hex = '0x' + Array.from(new TextEncoder().encode(message)).map((b) => b.toString(16).padStart(2, '0')).join('')
      const chain = appKit.getCaipNetwork?.('eip155')?.caipNetworkId || 'eip155:33139'
      return p.request.length >= 2 ? p.request({ method: 'personal_sign', params: [hex, addr] }, chain) : p.request({ method: 'personal_sign', params: [hex, addr] })
    }
  }
}
