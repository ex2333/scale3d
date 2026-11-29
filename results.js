for (const group of document.querySelectorAll(".benchmark-scenes")) {
  const tabs = group.querySelector(".scene-switcher");
  for (const scene of group.querySelectorAll("[data-result-scene]")) {
    scene.id = scene.parentElement.id + "-" + scene.dataset.resultScene;
    const tab = document.createElement("button");
    tab.type = "button";
    tab.id = scene.id + "-tab";
    tab.setAttribute("aria-controls", scene.id);
    tab.textContent = scene.querySelector("figcaption").textContent;
    tabs.append(tab);
  }
  setupTabs(tabs);
}
