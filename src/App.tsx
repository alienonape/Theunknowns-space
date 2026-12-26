import { useEffect } from "react";
import { Arcade } from "./Arcade";
import { useStore } from "./store";
import { WalkIn } from "./walkin/WalkIn";
import "./walkin/walkin.css";

export function App() {
  const store = useStore();
  const playing = store.screen === "game" && store.game !== "signal";
  useEffect(() => {
    const w = window as unknown as { __openGame?: (g?: string) => void };
    w.__openGame = (g = "pilot") => {
      store.setGame(g as Parameters<typeof store.setGame>[0]);
      store.beginRun("free");
    };
    return () => { delete w.__openGame; };
  }, [store]);
  return (
    <>
      <WalkIn hidden={playing} />
      {playing ? <Arcade /> : null}
    </>
  );
}
