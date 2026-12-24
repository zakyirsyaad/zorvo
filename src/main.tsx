import React from "react";
import ReactDOM from "react-dom/client";
import { installContextMenuGuard } from "./lib/context-menu";
import { loadAppFonts } from "./lib/fonts";
import { readWindowMode } from "./lib/window-mode";
import { WindowBoundary, WindowProblem } from "./components/WindowProblem";
import "@fontsource-variable/geist-mono";
import "./styles/globals.css";

// Release builds show WebKit's menu only for text; dev builds keep it everywhere, with Inspect Element.
// Popout windows load this file too, so they get the same rule.
if (import.meta.env.PROD) {
  installContextMenuGuard(document);
}

const rootElement = document.getElementById("root");
const mode = readWindowMode(window.location.search);

if (rootElement) {
  const root = ReactDOM.createRoot(rootElement);
  if (mode.kind === "pill") {
    // The pill is one line and a button: no session, no links, no menu, and no code font to wait on.
    void import("./components/computer-use/ComputerUsePill").then(({ ComputerUsePill }) => {
      root.render(
        <React.StrictMode>
          <ComputerUsePill />
        </React.StrictMode>,
      );
    });
  } else {
    const isPopout = mode.kind === "popout";
    const drawWindow =
      mode.kind === "popout"
        ? import("./components/PopoutApp").then(({ PopoutApp }) => <PopoutApp sessionId={mode.sessionId} />)
        : import("./App").then(({ default: App }) => <App />);
    Promise.all([drawWindow, import("./components/LinkMenuLayer"), loadAppFonts()])
      .then(([app, { LinkMenuLayer }]) => {
        root.render(
          <React.StrictMode>
            <WindowBoundary isPopout={isPopout}>
              {app}
              <LinkMenuLayer />
            </WindowBoundary>
          </React.StrictMode>,
        );
      })
      .catch((error: unknown) => {
        console.error("Zorvo's window could not be loaded", error);
        root.render(<WindowProblem isPopout={isPopout} />);
      });
  }
}
