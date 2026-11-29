function selectView(selectedTab) {
  for (const tab of selectedTab.parentElement.querySelectorAll("button")) {
    const active = tab === selectedTab;
    const panel = document.getElementById(tab.getAttribute("aria-controls"));
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
    if (!active && !panel.hidden) {
      if (panel.matches("[data-walkthrough]")) pauseWalkthrough(panel);
      panel.querySelectorAll("[data-walkthrough]").forEach(pauseWalkthrough);
    }
    panel.hidden = !active;
    if (active && panel.matches("[data-walkthrough]")) panel.dispatchEvent(new Event("walkthroughshow"));
  }
}

function pauseWalkthrough(viewer) {
  viewer.dispatchEvent(new Event("walkthroughhide"));
}

function setupTabs(tabList) {
  const tabs = Array.from(tabList.querySelectorAll("button"));
  tabList.setAttribute("role", "tablist");
  for (const [index, tab] of tabs.entries()) {
    const panel = document.getElementById(tab.getAttribute("aria-controls"));
    tab.setAttribute("role", "tab");
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", tab.id);
    panel.tabIndex = 0;
    tab.addEventListener("click", () => selectView(tab));
    tab.addEventListener("keydown", (event) => {
      const destinations = {
        ArrowRight: (index + 1) % tabs.length,
        ArrowLeft: (index + tabs.length - 1) % tabs.length,
        Home: 0,
        End: tabs.length - 1,
      };
      if (!Object.hasOwn(destinations, event.key)) return;
      event.preventDefault();
      const nextTab = tabs[destinations[event.key]];
      selectView(nextTab);
      nextTab.focus();
    });
  }
  selectView(tabList.querySelector("[data-initial]") || tabs[0]);
  tabList.hidden = false;
}
document.querySelectorAll(".view-tabs").forEach(setupTabs);

// Older previews linked directly to the former video section.
function openDatasetFromOldLink() {
  if (location.hash !== "#walkthroughs") return;
  location.replace("#dataset");
}
window.addEventListener("hashchange", openDatasetFromOldLink);
openDatasetFromOldLink();

const nav = document.querySelector(".topbar");
const links = Array.from(nav.querySelectorAll(".nav-links a"));
const sections = Array.from(document.querySelectorAll("main > section[id]"));

function updateNavigation() {
  const threshold = nav.offsetHeight + 38;
  let current = 0;
  for (const [index, section] of sections.entries()) {
    if (section.getBoundingClientRect().top <= threshold) current = index;
  }
  if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) {
    current = sections.length - 1;
  }
  for (const link of links) {
    if (link.hash === "#" + sections[current].id) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  }
}
window.addEventListener("scroll", updateNavigation, { passive: true });
window.addEventListener("resize", updateNavigation);
window.addEventListener("pageshow", updateNavigation);
updateNavigation();
