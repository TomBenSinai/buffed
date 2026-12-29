import "@fontsource/barlow-condensed/latin-600.css";
import "./styles.css";
import "./workout.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { keepOnPhone } from "./offline";

// The iPhone keyboard covers the page instead of resizing it, so follow the visible part.
const viewport = window.visualViewport;
if (viewport) {
  const root = document.documentElement;
  const fit = () => {
    const wasOpen = root.classList.contains("keyboard");
    const open = window.innerHeight - viewport.height > 150;
    root.style.setProperty("--visible-height", `${viewport.height}px`);
    root.classList.toggle("keyboard", open);
    window.scrollTo(0, 0);
    root.style.setProperty("--visible-top", `${viewport.offsetTop}px`);
    // The layout just changed, so the field being typed in may have moved out of view.
    if (open && !wasOpen) document.activeElement?.scrollIntoView({ block: "nearest" });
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

keepOnPhone();
