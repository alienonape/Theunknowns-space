import { useEffect, useState, type ReactNode } from "react";
import { CHAIN_ID, shortAddr } from "./model";
import { useStore, type Connector, type Screen } from "./store";

const STARS = Array.from({ length: 46 }, (_, index) => ({
  left: `${(index * 47) % 100}%`,
  top: `${(index * 73) % 100}%`,
  size: index % 6 === 0 ? 3 : 2,
  opacity: 0.22 + (index % 4) * 0.16,
}));

const NAV: { id: Screen; label: string; test: string }[] = [
  { id: "home", label: "Play", test: "nav-play" },
  { id: "board", label: "Board", test: "nav-board" },
  { id: "pass", label: "Pass", test: "nav-pass" },
  { id: "fair", label: "Fair", test: "nav-fair" },
];

export function Shell({ children }: { children: ReactNode }) {
  const store = useStore();
  const playing = store.screen === "game";

  useEffect(() => {
    document.body.classList.toggle("modal-open", store.walletOpen);
  }, [store.walletOpen]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") store.setWalletOpen(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [store]);

  function go(id: Screen) {
    if (id === "home") {
      store.setScreen(store.profile.connected ? "gate" : "home");
      return;
    }
    store.setScreen(id);
  }

  const playActive = ["home", "gate", "game", "results"].includes(store.screen);

  return (
    <>
      <div className="stars" aria-hidden="true">
        {STARS.map((star, index) => (
          <i
            key={index}
            style={{ left: star.left, top: star.top, width: star.size, height: star.size, opacity: star.opacity }}
          />
        ))}
      </div>
      <div className="shell" data-screen={store.screen}>
        <header className="topbar">
          <button type="button" className="brand" onClick={() => store.setScreen("home")}>
            <span className="brand-mark" aria-hidden="true" />
            <span className="wordmark">
              The
              <br />
              Unknowns
            </span>
          </button>
          <nav className="top-links" aria-label="Sections">
            {NAV.map((item) => (
              <button
                key={item.test}
                type="button"
                className={(item.id === "home" ? playActive : store.screen === item.id) ? "on" : ""}
                onClick={() => go(item.id)}
              >
                {item.label}
              </button>
            ))}
          </nav>
          <div className="top-meta">
            <span className="chain-pill">Ape {CHAIN_ID}</span>
            {store.profile.connected ? (
              <button type="button" className="wallet-chip" data-testid="wallet-chip" onClick={() => store.setWalletOpen(true)}>
                {shortAddr(store.profile.address)}
                <small>{store.profile.holder ? `${store.profile.aliens} aliens` : "Visitor"}</small>
              </button>
            ) : (
              <button type="button" className="btn tiny" data-testid="connect-header" onClick={() => store.setWalletOpen(true)}>
                Connect
              </button>
            )}
          </div>
        </header>
        <main id="content">{children}</main>
        {playing ? null : <p className="preview-note">Preview only. No wallet is opened and no APE moves.</p>}
        {playing ? null : (
          <nav className="bottom-nav" aria-label="Sections">
            {NAV.map((item) => (
              <button
                key={item.test}
                type="button"
                data-testid={item.test}
                className={(item.id === "home" ? playActive : store.screen === item.id) ? "on" : ""}
                onClick={() => go(item.id)}
              >
                {item.label}
              </button>
            ))}
          </nav>
        )}
      </div>
      {store.walletOpen ? <WalletModal /> : null}
    </>
  );
}

function WalletModal() {
  const store = useStore();
  const [holder, setHolder] = useState(store.profile.holder);
  const [aliens, setAliens] = useState(store.profile.aliens || 3);
  const [connector, setConnector] = useState<Connector>(store.profile.connector);

  return (
    <div className="sheet-back" data-testid="wallet-modal" onClick={() => store.setWalletOpen(false)}>
      <div
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="wallet-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="grab" aria-hidden="true" />
        <p className="kicker">Unknowns</p>
        <h2 id="wallet-title">Connect</h2>
        <p className="dek tight">Pick a connector, then a preview profile. Nothing is signed.</p>
        <div className="connectors">
          <button
            type="button"
            className={`connector ${connector === "Glyph" ? "on" : ""}`}
            data-testid="connector-glyph"
            onClick={() => setConnector("Glyph")}
          >
            <i className="mark glyph" aria-hidden="true" />
            <span>
              <strong>Glyph</strong>
              <small>ApeChain wallet · mock</small>
            </span>
          </button>
          <button
            type="button"
            className={`connector ${connector === "WalletConnect" ? "on" : ""}`}
            data-testid="connector-wc"
            onClick={() => setConnector("WalletConnect")}
          >
            <i className="mark wc" aria-hidden="true" />
            <span>
              <strong>WalletConnect</strong>
              <small>Session link · mock</small>
            </span>
          </button>
        </div>
        <fieldset className="demo">
          <legend>Demo profile</legend>
          <div className="seg">
            <button
              type="button"
              className={holder ? "on" : ""}
              data-testid="holder-toggle"
              onClick={() => setHolder(true)}
            >
              Aliens holder ({aliens} Aliens)
            </button>
            <button
              type="button"
              className={!holder ? "on" : ""}
              data-testid="visitor-toggle"
              onClick={() => setHolder(false)}
            >
              Non-holder
            </button>
          </div>
          {holder ? (
            <div className="stepper">
              <button type="button" data-testid="alien-dec" onClick={() => setAliens((value) => Math.max(1, value - 1))} aria-label="Fewer aliens">
                −
              </button>
              <strong data-testid="alien-count">{aliens}</strong>
              <button type="button" data-testid="alien-inc" onClick={() => setAliens((value) => Math.min(3333, value + 1))} aria-label="More aliens">
                +
              </button>
              <span>Alien on Ape</span>
            </div>
          ) : (
            <p className="dek tight">Plays are $0.25 each, paid in APE or another EVM token at the live rate. Here the confirm is fake.</p>
          )}
        </fieldset>
        <button
          type="button"
          className="btn"
          data-testid="wallet-continue"
          onClick={() => store.connect(holder, aliens, connector)}
        >
          {holder ? `Continue as holder` : "Continue as visitor"}
        </button>
        {store.profile.connected ? (
          <button type="button" className="btn ghost" onClick={store.disconnect}>
            Leave preview
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function HumanCheck({ ok, onVerify }: { ok: boolean; onVerify: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className={`human ${ok ? "ok" : ""}`} data-testid="human-check" data-verified={ok ? "yes" : "no"}>
      <button
        type="button"
        className="human-box"
        disabled={ok || busy}
        aria-label={ok ? "Verified human" : "Verify you are human"}
        onClick={() => {
          setBusy(true);
          window.setTimeout(() => {
            setBusy(false);
            onVerify();
          }, 650);
        }}
      >
        {ok ? "OK" : busy ? "··" : ""}
      </button>
      <div>
        <strong>{ok ? "Verified human" : "Verify you are human"}</strong>
        <span>{busy ? "Checking this browser…" : "Preview check. Not a live captcha."}</span>
      </div>
      <b>VOID</b>
    </div>
  );
}
