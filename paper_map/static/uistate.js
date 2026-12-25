// The page's own settings (what the scripts keep in localStorage: note colours, the reader's zoom, hidden
// folders, the last folder, …) are also kept by the server, in this computer's data folder (ui-state.json), so
// they are the same in every browser or window that shows the page. This script runs first: it puts the saved
// settings into localStorage before the other scripts read it, and sends every change back.
const UISTATE = (() => {
  const PREFIX = "paper-map-";
  const send = (body, beacon = false) => {
    const json = JSON.stringify(body);
    if (beacon && navigator.sendBeacon?.("/api/ui-state", new Blob([json], { type: "application/json" }))) return;
    fetch("/api/ui-state", { method: "POST", headers: { "Content-Type": "application/json" }, body: json, keepalive: true }).catch(() => {});
  };
  try {
    const x = new XMLHttpRequest();
    x.open("GET", "/api/ui-state", false);         // before the other scripts run: they read localStorage at once
    x.send();
    if (x.status === 200) {
      const d = JSON.parse(x.responseText), saved = d.state || {}, own = {};
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k?.startsWith(PREFIX) && !(k in saved)) own[k] = localStorage.getItem(k);
      }
      for (const [k, v] of Object.entries(saved)) if (localStorage.getItem(k) !== v) localStorage.setItem(k, v);
      // what only this browser has (its settings from before this file): added, without replacing saved ones
      if (!d.state || Object.keys(own).length) send({ set: own, keep: true });
    }
  } catch { /* without the server's copy: this browser's own */ }

  // every change to a setting is sent to the server too (a few at a time)
  let set = {}, del = new Set(), timer = 0;
  const flush = (beacon = false) => {
    clearTimeout(timer);
    timer = 0;
    if (!Object.keys(set).length && !del.size) return;
    send({ set, del: [...del] }, beacon);
    set = {};
    del = new Set();
  };
  const later = () => { if (!timer) timer = setTimeout(flush, 300); };
  const { setItem, removeItem } = Storage.prototype;
  Storage.prototype.setItem = function (k, v) {
    setItem.call(this, k, v);
    if (this === localStorage && String(k).startsWith(PREFIX)) { set[k] = String(v); del.delete(k); later(); }
  };
  Storage.prototype.removeItem = function (k) {
    removeItem.call(this, k);
    if (this === localStorage && String(k).startsWith(PREFIX)) { del.add(k); delete set[k]; later(); }
  };
  addEventListener("pagehide", () => flush(true));

  return { flush };
})();
