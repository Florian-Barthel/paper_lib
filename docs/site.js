{
  // Map / List in the library section
  const views = {
    map: "The library as a map: hundreds of papers, each shown by its teaser figure, in coloured folders",
    list: "The library as a list: papers with their figure, conference, date and authors",
  };
  const img = document.getElementById("view");
  const buttons = document.querySelectorAll("#library .switch button");
  buttons.forEach((b) => b.addEventListener("click", () => {
    const v = b.dataset.view;
    buttons.forEach((x) => x.setAttribute("aria-pressed", x === b));
    img.srcset = `img/${v}-s.webp 1200w, img/${v}.webp 2400w`;
    img.src = `img/${v}.webp`;
    img.alt = views[v];
  }));

  // sun / moon in the section on dark mode: it turns that section, with the two pages in it
  const night = document.getElementById("dark"), modes = night.querySelectorAll(".switch button");
  modes.forEach((b) => b.addEventListener("click", () => {
    modes.forEach((x) => x.setAttribute("aria-pressed", x === b));
    night.classList.toggle("night", b.dataset.mode === "dark");
  }));

  // the recordings: each has a button to pause it; they stand still for those who asked for less motion
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  document.querySelectorAll(".film").forEach((box) => {
    const video = box.querySelector("video"), toggle = box.querySelector("button");
    const show = () => {
      toggle.classList.toggle("paused", video.paused);
      toggle.setAttribute("aria-label", video.paused ? "Play the recording" : "Pause the recording");
    };
    video.addEventListener("play", show);
    video.addEventListener("pause", show);
    toggle.addEventListener("click", () => {
      video.dataset.held = video.paused ? "" : "1";                 // (paused by hand: it stays so)
      if (video.paused) video.play(); else video.pause();
    });
    show();
  });
  const film = document.getElementById("film"), small = matchMedia("(max-width: 800px)");
  if (small.matches) film.poster = "img/citation-phone.webp";
  if (still) { film.autoplay = false; film.pause(); film.load(); }
  // the two on notes load and run only while they are in view
  if (!still) {
    const seen = new IntersectionObserver((list) => list.forEach((e) => {
      if (!e.isIntersecting) e.target.pause();
      else if (e.target.dataset.held !== "1") e.target.play().catch(() => {});
    }), { threshold: .4 });
    document.querySelectorAll(".clip").forEach((v) => seen.observe(v));
  }
  // the other cut (wide or upright) when the window changes between the two
  small.addEventListener("change", () => {
    const on = !film.paused;
    film.poster = small.matches ? "img/citation-phone.webp" : "img/citation.webp";
    film.load();
    if (on) film.play().catch(() => {});
  });

  // the buttons lead to the newest installers; without an answer from GitHub, to the page that lists them
  fetch("https://api.github.com/repos/Florian-Barthel/paper_lib/releases/latest")
    .then((r) => (r.ok ? r.json() : Promise.reject()))
    .then((d) => {
      document.querySelectorAll("[data-file]").forEach((a) => {
        const f = d.assets.find((x) => x.name.endsWith(a.dataset.file));
        if (f && f.browser_download_url.startsWith("https://github.com/")) a.href = f.browser_download_url;
      });
      document.getElementById("version").textContent = ` Version ${d.tag_name.replace(/^v/, "")}.`;
    })
    .catch(() => {});
}
