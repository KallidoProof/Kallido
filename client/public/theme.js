// Sets the page theme before the first paint. Same rule as client/src/lib/theme.ts.
(function () {
  var dark = ["/docs", "/developers", "/agents", "/for-agents", "/alignment", "/dashboard", "/anchor", "/settings",
    "/billing", "/credits", "/checkout", "/fleet", "/fleets", "/admin"];
  var stored = null;
  try { stored = window.localStorage.getItem("pv-theme"); } catch (e) { /* storage is optional */ }
  var path = window.location.pathname.toLowerCase();
  var theme = stored === "light" || stored === "dark"
    ? stored
    : dark.some(function (p) { return path === p || path.indexOf(p + "/") === 0; }) ? "dark" : "light";
  var root = document.documentElement;
  root.classList.toggle("dark", theme === "dark");
  root.dataset.theme = theme;
})();
