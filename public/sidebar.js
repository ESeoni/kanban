function syncNavButton() {
  const button = document.getElementById("navbtn");
  if (!button) return;

  const isOpen = document.body.classList.contains("nav-open");
  button.onclick = isOpen ? closeNav : openNav;
  button.innerText = isOpen ? "×" : "☰";
  button.setAttribute("aria-expanded", String(isOpen));
}

function openNav() {
  document.body.classList.add("nav-open");
  syncNavButton();
}

function closeNav() {
  document.body.classList.remove("nav-open");
  syncNavButton();
}

// The HTML starts with the sidebar open. Keep layout transitions off
// until the browser has painted that settled state; otherwise a
// refresh can occasionally leave the board halfway under the nav.
syncNavButton();
requestAnimationFrame(() => {
  requestAnimationFrame(() => {
    document.body.classList.add("nav-ready");
  });
});

// Re-sync after back/forward-cache restores as well as normal loads.
window.addEventListener("pageshow", syncNavButton);
