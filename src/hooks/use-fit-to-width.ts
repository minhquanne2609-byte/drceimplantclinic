import { useEffect, useState } from "react";

// Beta: the page is laid out for a ~2000px canvas, so on a normal screen people
// had to zoom the browser out. This sets --fit (viewport width / design width,
// never above 1) on <html>; styles.css applies it to #web-root as CSS zoom on
// screen only. Exports and print are excluded in the CSS, so they are unchanged.
const DESIGN_WIDTH = 2000;
const KEY = "dc-fit-to-width";

export function useFitToWidth() {
  const [on, setOn] = useState(true);
  const [fit, setFit] = useState(1);
  useEffect(() => {
    try {
      if (localStorage.getItem(KEY) === "0") setOn(false);
    } catch {}
  }, []);
  useEffect(() => {
    const root = document.documentElement;
    const update = () => {
      const w = window.innerWidth;
      // Below tablet width, 2000px scaled down is unreadably small: keep the old behaviour.
      const fit = on && w >= 768 ? Math.min(1, w / DESIGN_WIDTH) : 1;
      root.style.setProperty("--fit", String(fit));
      setFit(fit);
    };
    update();
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("resize", update);
      root.style.setProperty("--fit", "1");
    };
  }, [on]);
  const toggle = () =>
    setOn((v) => {
      try {
        localStorage.setItem(KEY, v ? "0" : "1");
      } catch {}
      return !v;
    });
  return { fitOn: on, fit, toggleFit: toggle };
}
