// Light or dark (the moon / sun button in the top bar). The stylesheets name their colours by what they are for
// (--panel, --page, --ink, ...) and give those names other values in the dark. What the scripts colour (folders,
// notes) gets both sets of colours here, and the stylesheet picks one; pages of a paper and the parts of them shown
// in notes come from the server in dark, with their images as they are. Runs in the head: no flash of white.
const THEME = (() => {
  const KEY = "paper-map-theme", root = document.documentElement;
  const saved = () => { try { return localStorage.getItem(KEY) === "dark"; } catch { return false; } };
  let dark = false;
  const show = (on) => {
    dark = on;
    root.dataset.theme = on ? "dark" : "light";
    const b = document.getElementById("btn-theme");
    if (!b) return;
    b.title = on ? "Light mode" : "Dark mode: also the papers, white on black";
    b.setAttribute("aria-label", on ? "Light mode" : "Dark mode");
  };
  show(saved());

  // the pictures on the page that come in both
  const swap = () => {
    document.querySelectorAll('img[src*="/region?"], img[src*="cut=1"]').forEach((img) => { img.src = themedSrc(img.getAttribute("src")); });
    if (typeof turnPages === "function") turnPages();
  };
  const set = (on) => {
    if (on === dark) return;
    show(on);
    swap();
  };
  addEventListener("storage", (e) => { if (e.key === KEY) set(saved()); });       // changed in another tab
  return {
    get dark() { return dark; },
    // once the settings kept by the server are here (uistate.js) and the page is there
    ready() {
      show(saved());
      document.getElementById("btn-theme").addEventListener("click", () => {
        set(!dark);
        try { localStorage.setItem(KEY, dark ? "dark" : "light"); } catch { /* private window */ }
      });
    },
  };
})();

// the address of a picture made from a page, for the mode shown now
const themedSrc = (src) => src.replace(/[?&]dark=1\b/, "") + (THEME.dark ? (src.includes("?") ? "&" : "?") + "dark=1" : "");

// ---- the dark counterpart of a light colour: the same hue at the lightness and colourfulness wanted (OKLCH)
const darkShade = (() => {
  const known = new Map();
  const lin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const gam = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
  return (hex, L, C) => {
    const id = hex + L + "," + C;
    if (known.has(id)) return known.get(id);
    const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16) / 255));
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b),
      s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    let A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    const c0 = Math.hypot(A, B) || 1, c = C * Math.min(1, c0 / 0.06);              // a grey stays grey
    A *= c / c0; B *= c / c0;
    const l1 = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3, m1 = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3, s1 = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
    const out = "#" + [4.0767416621 * l1 - 3.3077115913 * m1 + 0.2309699292 * s1, -1.2684380046 * l1 + 2.6097574011 * m1 - 0.3413193965 * s1,
      -0.0041960863 * l1 - 0.7034186147 * m1 + 1.707614701 * s1].map((v) => Math.round(gam(Math.min(1, Math.max(0, v))) * 255).toString(16).padStart(2, "0")).join("");
    known.set(id, out);
    return out;
  };
})();

// a folder's colours [background, line, text] as CSS variables, for both modes
const groupVars = (c) => (c ? `--gl-bg:${c[0]};--gl-line:${c[1]};--gl-ink:${c[2]};` +
  `--gd-bg:${darkShade(c[1], 0.27, 0.036)};--gd-line:${darkShade(c[1], 0.47, 0.07)};--gd-ink:${darkShade(c[1], 0.87, 0.065)};` : "");
