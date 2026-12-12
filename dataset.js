import {categories, createRenderer, decode, defaultCamera} from "./dataset-renderer.js?v=4";

const root = document.querySelector("#dataset-explorer");
const select = root.querySelector(".dataset-scenes");
const reset = root.querySelector(".dataset-reset");
const categoryBar = root.querySelector(".dataset-categories");
const visibleCount = root.querySelector(".dataset-visible-count");
const cards = [...root.querySelectorAll(".dataset-cards button")];
const annotationTitle = root.querySelector("#dataset-label-view figcaption span");
const canvases = [...root.querySelectorAll(".dataset-view canvas")];
const render = createRenderer(canvases);
const height = root.querySelector("#dataset-height");
const value = root.querySelector("#dataset-height-value");
const status = root.querySelector(".dataset-status");
const retry = root.querySelector(".dataset-retry");
const state = {visible: [], camera: null, cut: 2.4, mode: cards.find(card => card.getAttribute("aria-pressed") === "true").dataset.mode};
let scene, request, frame = 0;
let selected = select.querySelector(":checked");

function setViewState(phase) {
  root.dataset.viewState = phase;
  const ready = phase === "ready";
  height.disabled = reset.disabled = !ready;
  retry.hidden = phase !== "error";
  if (!ready) {
    value.value = "—";
    height.removeAttribute("aria-valuetext");
  }
  status.classList.toggle("sr-only", phase === "loading");
  status.textContent = {loading: "Loading 3D views…", error: "3D views could not be loaded.", ready: ""}[phase];
}

function invalidate() {
  if (frame || !scene) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    if (!scene) return;
    render(scene, state);
    if (root.dataset.viewState === "loading") setViewState("ready");
  });
}

function setHeight(cut) {
  height.value = cut;
  state.cut = height.valueAsNumber;
  value.value = state.cut.toFixed(2) + " m";
  height.setAttribute("aria-valuetext", value.value + " above floor");
  invalidate();
}
height.addEventListener("input", () => setHeight(height.valueAsNumber));

function resetView() {
  if (!scene) return;
  state.camera = defaultCamera(scene);
  setHeight(2.4);
}
reset.addEventListener("click", resetView);

function updateVisibleCount() {
  const count = categories.filter(([, , ids]) => state.visible[ids[0]]).length;
  visibleCount.textContent = count + " of " + categories.length + " visible";
}

categories.forEach(([label, swatch, classIds]) => {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.style.setProperty("--swatch", swatch);
  function setVisible(visible) {
    for (const id of classIds) state.visible[id] = visible;
    button.setAttribute("aria-pressed", String(visible));
  }
  setVisible(true);
  button.addEventListener("click", () => {
    setVisible(!state.visible[classIds[0]]);
    updateVisibleCount();
    invalidate();
  });
  categoryBar.append(button);
});
updateVisibleCount();

function updateAnnotation() {
  const card = cards.find(item => item.dataset.mode === state.mode);
  for (const item of cards) item.setAttribute("aria-pressed", String(item === card));
  const label = card.querySelector("span").textContent;
  annotationTitle.textContent = label;
  canvases[1].setAttribute("aria-label", label + ", interactive 3D view");
  invalidate();
}
for (const card of cards) {
  card.addEventListener("click", () => {
    state.mode = card.dataset.mode;
    updateAnnotation();
  });
}

async function showScene(choice) {
  request?.abort();
  const loading = new AbortController();
  request = loading;
  scene = null;
  selected = choice;
  const key = choice.dataset.floor;
  setViewState("loading");
  for (const card of cards) card.querySelector("img").src = `./assets/dataset/previews/${key}-${card.dataset.mode}.webp?v=${key === "04" && card.dataset.mode === "rooms" ? 3 : 2}`;
  updateAnnotation();
  try {
    const response = await fetch(`./assets/dataset/${key}.bin?v=${key === "04" ? 5 : 4}`, {signal: loading.signal});
    if (!response.ok) throw Error("Unable to load floor");
    const buffer = await response.arrayBuffer();
    if (loading.signal.aborted) return;
    const data = decode(buffer);
    scene = data;
    height.min = Math.floor(data.bounds[0][2] * 20) / 20;
    height.max = Math.ceil(data.bounds[1][2] * 20) / 20;
    resetView();
  } catch (error) {
    if (loading.signal.aborted) return;
    scene = null;
    setViewState("error");
    console.error(error);
  }
}

select.addEventListener("change", event => showScene(event.target));
retry.addEventListener("click", () => showScene(selected));
new IntersectionObserver(([entry], observer) => {
  if (!entry.isIntersecting) return;
  observer.disconnect();
  if (!request) showScene(selected);
}, {rootMargin: "400px"}).observe(root);

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
function orbit(dx, dy) {
  state.camera.yaw += dx * .008;
  state.camera.pitch = clamp(state.camera.pitch + dy * .008, -1.55, 1.55);
}
function zoom(factor) {
  const previous = state.camera.zoom;
  state.camera.zoom = clamp(previous * factor, .25, 18);
  return state.camera.zoom / previous;
}

for (const canvas of canvases) {
  const pointers = new Map();
  canvas.addEventListener("contextmenu", event => event.preventDefault());
  canvas.addEventListener("pointerdown", event => {
    if (!scene || (event.button !== 0 && event.button !== 2)) return;
    canvas.focus({preventScroll:true});
    canvas.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, {x:event.clientX, y:event.clientY, pan:event.button === 2});
    event.preventDefault();
  });
  canvas.addEventListener("pointermove", event => {
    const prev = pointers.get(event.pointerId);
    if (!scene || !prev) return;
    const dx = event.clientX - prev.x, dy = event.clientY - prev.y;
    const other = [...pointers.entries()].find(([id]) => id !== event.pointerId)?.[1];
    if (other) {
      const before = Math.hypot(prev.x-other.x, prev.y-other.y);
      const after = Math.hypot(event.clientX-other.x, event.clientY-other.y);
      if (before > 1 && after > 1) zoom(after / before);
    }
    if (prev.pan || other) {
      state.camera.panX += dx / canvas.clientWidth / (other ? 2 : 1);
      state.camera.panY += dy / canvas.clientHeight / (other ? 2 : 1);
    } else orbit(dx, dy);
    prev.x = event.clientX; prev.y = event.clientY;
    invalidate();
  });
  canvas.addEventListener("lostpointercapture", event => pointers.delete(event.pointerId));
  canvas.addEventListener("wheel", event => {
    if (!scene) return;
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? canvas.clientHeight : 1;
    const ratio = zoom(Math.exp(-event.deltaY * unit * .0015));
    const rect = canvas.getBoundingClientRect();
    // Pan is stored in viewport fractions relative to the center of either canvas.
    const x = (event.clientX - rect.left) / rect.width - .5;
    const y = (event.clientY - rect.top) / rect.height - .5;
    state.camera.panX += (1 - ratio) * (x - state.camera.panX);
    state.camera.panY += (1 - ratio) * (y - state.camera.panY);
    invalidate();
  }, {passive:false});
  canvas.addEventListener("keydown", event => {
    if (!scene) return;
    const delta = {ArrowLeft:[-10,0], ArrowRight:[10,0], ArrowUp:[0,-10], ArrowDown:[0,10]}[event.key];
    if (delta) {
      if (event.shiftKey) {
        state.camera.panX += delta[0] / canvas.clientWidth;
        state.camera.panY += delta[1] / canvas.clientHeight;
      } else orbit(...delta);
    } else if (event.key === "+" || event.key === "=") zoom(1.15);
    else if (event.key === "-") zoom(1/1.15);
    else if (event.key === "Home") resetView();
    else return;
    event.preventDefault();
    invalidate();
  });
}
new ResizeObserver(invalidate).observe(root.querySelector(".dataset-views"));
