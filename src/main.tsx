import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { StoreProvider } from "./store";
import "@fontsource/press-start-2p/latin.css";
import "@fontsource/silkscreen/latin-400.css";
import "./styles.css";
import { installApiHeaders } from "./gate";

installApiHeaders();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <StoreProvider>
      <App />
    </StoreProvider>
  </StrictMode>,
);
