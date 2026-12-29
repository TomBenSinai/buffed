import "@fontsource/barlow-condensed/latin-600.css";
import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";

// The iPhone keyboard covers the page instead of resizing it, so follow the visible part.
const viewport = window.visualViewport;
if (viewport) {
  const fit = () => {
    document.documentElement.style.setProperty("--visible-height", `${viewport.height}px`);
    document.documentElement.classList.toggle(
      "keyboard",
      window.innerHeight - viewport.height > 150,
    );
    window.scrollTo(0, 0);
  };
  viewport.addEventListener("resize", fit);
  viewport.addEventListener("scroll", fit);
  fit();
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
