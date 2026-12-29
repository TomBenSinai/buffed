/** Installs the service worker, and moves to a new version when that disturbs nobody. */

const JUST_OPENED_MS = 5000;

export function keepOnPhone() {
  const workers = navigator.serviceWorker;
  if (!import.meta.env.PROD || !workers) return;
  // Ask the browser not to clear the workouts that still have to be sent.
  void navigator.storage?.persist?.();

  let controlled = !!workers.controller;
  let updated = false;
  const typing = () => [...document.querySelectorAll("textarea")].some((t) => t.value !== "");
  const reload = () => {
    if (updated && !typing()) window.location.reload();
  };
  workers.addEventListener("controllerchange", () => {
    // The first time there is no older version to replace.
    updated = controlled;
    controlled = true;
    if (performance.now() < JUST_OPENED_MS) reload();
  });
  const register = () => {
    void workers
      .register("/sw.js")
      .then((registration) => {
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState !== "visible") return;
          reload();
          // An app on the home screen can stay open for days.
          registration.update().catch(() => {});
        });
      })
      .catch(() => {});
  };
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register);
}
