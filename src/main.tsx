import React from "react";
import ReactDOM from "react-dom/client";
import { installContextMenuGuard } from "./lib/context-menu";
import { loadAppFonts } from "./lib/fonts";
import { readWindowMode } from "./lib/window-mode";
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
  } else if (mode.kind === "popout") {
    const { sessionId } = mode;
    void Promise.all([
      loadAppFonts(),
      import("./components/PopoutApp"),
      import("./components/LinkMenuLayer"),
    ]).then(([, { PopoutApp }, { LinkMenuLayer }]) => {
      root.render(
        <React.StrictMode>
          <PopoutApp sessionId={sessionId} />
          <LinkMenuLayer />
        </React.StrictMode>,
      );
    });
  } else {
    void Promise.all([
      loadAppFonts(),
      import("./App"),
      import("./components/LinkMenuLayer"),
    ]).then(([, { default: App }, { LinkMenuLayer }]) => {
      root.render(
        <React.StrictMode>
          <App />
          <LinkMenuLayer />
        </React.StrictMode>,
      );
    });
  }
}
