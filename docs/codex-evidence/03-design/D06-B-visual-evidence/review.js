"use strict";
// This offline review has no client, credentials, network APIs or trading commands.
const find = (selector) => document.querySelector(selector);
const all = (selector) => [...document.querySelectorAll(selector)];
const menu = find(".menu");
const narrow = window.matchMedia("(max-width:850px)");
const navLinks = all(".navlink");
function updateMenu() {
  const open = narrow.matches
    ? document.body.classList.contains("mobile-open")
    : !document.body.classList.contains("shell-small");
  menu?.setAttribute("aria-expanded", String(open));
}
function closeNav() {
  document.body.classList.remove("mobile-open");
  find(".content").inert = false;
  updateMenu();
}
menu?.addEventListener("click", () => {
  if (narrow.matches) {
    document.body.classList.remove("shell-small");
    document.body.classList.toggle("mobile-open");
    if (document.body.classList.contains("mobile-open")) {
      find(".content").inert = true;
      find(".close-nav").focus();
    }
  } else document.body.classList.toggle("shell-small");
  updateMenu();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && document.body.classList.contains("mobile-open")) {
    closeNav();
    menu.focus();
  }
});
find(".scrim")?.addEventListener("click", () => {
  closeNav();
  menu.focus();
});
find(".close-nav")?.addEventListener("click", () => {
  closeNav();
  menu.focus();
});
narrow.addEventListener("change", closeNav);
updateMenu();

const search = find("#candidate-filter");
if (search)
  search.addEventListener("input", () => {
    const term = search.value.trim().toLowerCase();
    const cards = all(".candidate");
    cards.forEach((c) => {
      c.hidden = !c.dataset.search.includes(term);
    });
    const count = cards.filter((c) => !c.hidden).length;
    find("#results").textContent = count
      ? count + " candidate" + (count === 1 ? "" : "s")
      : "No matches. Clear the filter or try a family ID.";
  });
const markets = find("#market-filter");
if (markets)
  markets.addEventListener("input", () => {
    const term = markets.value.toLowerCase().trim();
    const rows = all("tbody tr");
    rows.forEach((r) => {
      r.hidden = !r.textContent.toLowerCase().includes(term);
    });
    find("#market-count").textContent =
      rows.filter((r) => !r.hidden).length + " matching instruments";
  });
for (const b of all("[data-layer]"))
  b.addEventListener("click", () => {
    const visible = b.getAttribute("aria-pressed") !== "true";
    b.setAttribute("aria-pressed", String(visible));
    document.getElementById(b.dataset.layer).style.display = visible
      ? ""
      : "none";
    b.textContent = b.dataset.title + (visible ? " · shown" : " · hidden");
  });
if (find("#next")) {
  let step = 0;
  function present() {
    all(".wiz").forEach((e, i) => {
      e.hidden = i !== step;
    });
    all(".step").forEach((e, i) => e.classList.toggle("on", i === step));
    find("#prev").disabled = step === 0;
    find("#next").disabled = step === 5;
    find("#next").textContent =
      step === 5 ? "Creation unavailable in prototype" : "Next step";
  }
  function change(delta) {
    step += delta;
    present();
    const h = find("#step-" + step + " h2");
    h.setAttribute("tabindex", "-1");
    h.focus();
  }
  find("#prev").addEventListener("click", () => change(-1));
  find("#next").addEventListener("click", () => change(1));
  present();
}
for (const theme of ["light", "dark"]) {
  const btn = find("#" + theme);
  if (btn)
    btn.addEventListener("click", () => {
      document.documentElement.classList.toggle("light", theme === "light");
      for (const t of ["light", "dark"])
        find("#" + t).setAttribute("aria-pressed", String(t === theme));
    });
}
