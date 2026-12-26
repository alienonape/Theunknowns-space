// Mud Run (Mudwater x AoA): WalletConnect sign-in via Reown AppKit 1.8.24 (core/basic mode, no adapters).
// Same Reown project and AppKit version as alienonape.com (vendor/walletconnect), rebuilt only so the modal metadata
// and theme say Mud Run, and so the page can ask the connected wallet for ONE free personal_sign (EIP-191) login
// message. No transactions, no chain switching; email/social, swaps, onramp, send and analytics are off.
import { createAppKit } from '@reown/appkit/core'
import { apeChain, mainnet } from '@reown/appkit/networks'
import { ConnectionController, SnackController } from '@reown/appkit-controllers'

export function initWalletConnect({ projectId, metadata, themeVariables, onAddress, onDisconnect, onProblem }) {
  const appKit = createAppKit({
    projectId,
    networks: [apeChain, mainnet],
    defaultNetwork: apeChain,
    metadata,
    themeMode: 'dark',
    themeVariables: { '--w3m-z-index': 10000, ...(themeVariables || {}) },
    enableNetworkSwitch: false,
    allowUnsupportedChain: true,
    enableWalletGuide: false,
    features: {
      email: false, socials: false, emailShowWallets: false,
      swaps: false, onramp: false, send: false, receive: false, pay: false,
      history: false, analytics: false, smartSessions: false, reownAuthentication: false, legalCheckbox: false
    }
  })
  let last = null
  appKit.subscribeAccount((s) => {
    const a = s?.isConnected ? s.address : null
    if (a === last) return
    last = a
    if (a) onAddress?.(a); else onDisconnect?.()
  }, 'eip155')
  try { SnackController.subscribeKey?.('message', (m) => { if (m && SnackController.state.variant === 'error') onProblem?.(String(m)) }) } catch (e) {}
  // personal_sign through the WalletConnect session, on whichever EVM chain the wallet approved (the signature is chain-free)
  async function personalSign(hexMsg, address) {
    const up = await appKit.getUniversalProvider()
    if (!up?.session) throw new Error('WalletConnect is not connected')
    const accts = up.session.namespaces?.eip155?.accounts || []
    const hit = accts.find((x) => x.toLowerCase().endsWith(':' + address.toLowerCase())) || accts[0]
    const chain = hit ? hit.split(':').slice(0, 2).join(':') : 'eip155:33139'
    return up.request({ method: 'personal_sign', params: [hexMsg, address] }, chain)
  }
  return {
    appKit,
    ready: () => appKit.ready?.(),
    open: async () => { await appKit.ready?.(); return appKit.open() },
    close: () => appKit.close(),
    disconnect: async () => { try { await appKit.disconnect() } finally { last = null } },
    address: () => last,
    personalSign,
    // [2026-11-01] MetaMask option on a phone: start the WalletConnect pairing WITHOUT the AppKit modal (AppKit's own connect
    // logic, so the account still arrives through subscribeAccount); the page deep-links metamask://wc?uri=<pairing uri>.
    pairWc: async () => { await appKit.ready?.(); return ConnectionController.connectWalletConnect({ cache: 'never' }) },
    wcUri: () => ConnectionController.state.wcUri || null,
    diag: () => ({ wcUri: !!ConnectionController.state.wcUri, wcError: !!ConnectionController.state.wcError, state: appKit.getState() })
  }
}
