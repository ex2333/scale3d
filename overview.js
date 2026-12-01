const overviewScenes = document.getElementById("overview-scenes");
const tour = document.getElementById("floor-tour");
const stage = tour.querySelector(".tour-comparison");
const canvas = tour.querySelector("canvas");
const context = canvas.getContext("2d", { alpha: false });
const video = tour.querySelector("video");
const divider = tour.querySelector(".compare-range");
const toggle = tour.querySelector(".tour-toggle");
const progress = tour.querySelector(".tour-progress");
const clockLabel = tour.querySelector(".tour-clock");
const speed = tour.querySelector(".tour-speed");
const frameButtons = tour.querySelectorAll("[data-step]");
const statusLine = tour.querySelector(".tour-status");
const loadingIndicator = tour.querySelector(".tour-loading");
const leftLabel = tour.querySelector(".compare-left");
const rightLabel = tour.querySelector(".compare-right");
const tiles = {
  rgb: { col: 0, row: 0, name: "RGB Point Cloud", label: "RGB Scan" },
  ifc: { col: 1, row: 1, name: "IFC Model", label: "IFC Model" },
  semantic: { col: 1, row: 0, name: "Semantic Labels", label: "Semantic" },
  instance: { col: 0, row: 1, name: "Instance Labels", label: "Instance" },
  rooms: { col: 0, row: 2, name: "Floorplan", label: "Floorplan" }
};
const defaultLayers = { left: "rgb", right: "ifc" };
const preferredLayer = { ...defaultLayers };
const activeLayer = { ...defaultLayers };
const pickers = tour.querySelectorAll(".layer-picker");
const prefetchedOpenings = new Set();
const streamManifest = "quality.m3u8?v=2";
let poster = new Image();
let wantsPlay = !matchMedia("(prefers-reduced-motion: reduce)").matches;
let inView = true;
let frameCallback = null;
const basePlaybackRate = 2;
let framesPerSecond = 24;
let frameCount = 0;
let scrubPointer = null;
let adaptiveStream = null;
let originalSource = "";
let resumeTime = 0;
let hasStream = false;
let needsBuffer = true;

const minimap = tour.querySelector(".tour-minimap");
const mapCamera = minimap.querySelector(".minimap-camera");
const mapTrail = minimap.querySelector(".minimap-trail");
const minimaps = new Map();
const narrowMap = matchMedia("(max-width: 44rem)");
let mapTrack = null;
let mapFrame = 0;
minimap.open = !narrowMap.matches;
narrowMap.addEventListener("change", () => { minimap.open = !narrowMap.matches; });
minimap.addEventListener("toggle", () => drawMapFrame(mapFrame));

function drawMapFrame(index) {
  mapFrame = index;
  if (!mapTrack || !minimap.open) return;
  const frame = Math.max(0, Math.min(index, mapTrack.poses.length - 1));
  const [x, y, heading] = mapTrack.poses[frame];
  mapCamera.setAttribute("transform", `translate(${x} ${y}) rotate(${heading})`);
  mapTrail.setAttribute("stroke-dasharray", mapTrack.distance[frame] + " " + mapTrack.gap);
}

function showMap(track) {
  mapTrack = track;
  minimap.hidden = !track;
  if (!track) return;
  minimap.querySelector(".minimap-plan").setAttribute("viewBox", track.viewBox);
  minimap.querySelector(".minimap-floor").setAttribute("d", track.floor);
  minimap.querySelector(".minimap-walls").setAttribute("d", track.walls);
  minimap.querySelector("#minimap-route").setAttribute("points", track.route);
  const radius = 16;
  const x = radius * Math.cos(track.halfFov), y = radius * Math.sin(track.halfFov);
  minimap.querySelector(".minimap-cone").setAttribute("d", `M0 0L${x} ${-y}A${radius} ${radius} 0 0 1 ${x} ${y}Z`);
  drawMapFrame(mapFrame);
}

// The same lightweight sidecar works over HTTP and on a local file preview.
function registerWalkthroughMinimap(scene, track) {
  track.route = track.poses.map(([x, y]) => x + "," + y).join(" ");
  track.distance = new Float64Array(track.poses.length);
  for (let i = 1; i < track.poses.length; i++) {
    const [x, y] = track.poses[i];
    const [lastX, lastY] = track.poses[i - 1];
    track.distance[i] = track.distance[i - 1] + Math.hypot(x - lastX, y - lastY);
  }
  track.gap = track.distance[track.distance.length - 1] + 1;
  minimaps.set(scene, track);
  if (overviewScenes.querySelector("input:checked").value === scene) showMap(track);
}

function selectMap(choice) {
  mapFrame = 0;
  const scene = choice.value;
  showMap(minimaps.get(scene));
  if (!choice.dataset.minimap || minimaps.has(scene)) return;
  minimaps.set(scene, null);
  const script = document.createElement("script");
  script.src = choice.dataset.tour + "/" + choice.dataset.minimap;
  script.onerror = () => minimaps.delete(scene);
  document.head.append(script);
}

function formatTime(seconds) {
  const whole = Math.floor(seconds);
  return Math.floor(whole / 60) + ":" + String(whole % 60).padStart(2, "0");
}

function displayFrame(index) {
  const frame = Math.max(0, Math.min(frameCount - 1, index));
  progress.value = frame;
  const time = formatTime(frame / framesPerSecond / basePlaybackRate);
  const clock = time + " / " + (frameCount ? formatTime(video.duration / basePlaybackRate) : "–:––");
  if (clockLabel.textContent !== clock) clockLabel.textContent = clock;
  progress.setAttribute("aria-valuetext", frameCount
    ? time + ", frame " + (frame + 1) + " of " + frameCount : "Unavailable");
}

function configureTimeline() {
  frameCount = Number.isFinite(video.duration) && !video.error
    ? Math.round(video.duration * framesPerSecond) : 0;
  progress.max = Math.max(0, frameCount - 1);
  progress.disabled = !frameCount;
  for (const button of frameButtons) button.disabled = !frameCount;
  displayFrame(Math.floor(video.currentTime * framesPerSecond));
}

function seekToFrame(frame) {
  if (!frameCount) return;
  // Mid-frame seeks avoid millisecond timestamp rounding at WebM frame boundaries.
  video.currentTime = (frame + 0.5) / framesPerSecond;
  displayFrame(frame);
}

function drawComparison(frame = Math.floor(video.currentTime * framesPerSecond)) {
  // Until the first video frame arrives, show only the first-person RGB quadrant.
  const live = video.readyState >= 2 && !video.error;
  if (!live && (!stage.hasAttribute("data-preview") || !poster.complete || !poster.naturalWidth)) return;
  const source = live ? video : poster;
  const w = live ? video.videoWidth / 2 : poster.naturalWidth / (hasStream ? 1 : 2);
  // Both atlases have two columns. The optional third row contains the room pass.
  const h = w * canvas.height / canvas.width;
  if (!w || !h) return;
  if (!live) {
    context.drawImage(source, 0, 0, w, h, 0, 0, canvas.width, canvas.height);
    return;
  }
  stage.removeAttribute("data-preview");
  const cut = Math.round(canvas.width * divider.valueAsNumber / 100);
  function drawHalf(layer, start, width) {
    if (!width) return;
    const tile = tiles[layer];
    const scale = w / canvas.width;
    context.drawImage(source, tile.col * w + start * scale, tile.row * h, width * scale, h,
                      start, 0, width, canvas.height);
  }
  drawHalf(activeLayer.left, 0, cut);
  drawHalf(activeLayer.right, cut, canvas.width - cut);
  if (!video.seeking) drawMapFrame(frame);
}

function drawNextFrame(now, metadata) {
  frameCallback = null;
  if (video.paused) return;
  const mediaTime = metadata?.mediaTime;
  const frame = mediaTime !== undefined ? Math.round(mediaTime * framesPerSecond)
    : Math.floor(video.currentTime * framesPerSecond);
  drawComparison(frame);
  if (frameCount && !video.seeking && scrubPointer === null) {
    if (frame !== progress.valueAsNumber) displayFrame(frame);
  }
  frameCallback = video.requestVideoFrameCallback
    ? video.requestVideoFrameCallback(drawNextFrame) : requestAnimationFrame(drawNextFrame);
}

function updateToggle() {
  toggle.textContent = video.paused ? "Play" : "Pause";
  toggle.classList.toggle("playing", !video.paused);
}

function updateLoadingIndicator() {
  const shouldPlay = wantsPlay && inView && !document.hidden && scrubPointer === null;
  const buffering = shouldPlay && ((adaptiveStream && needsBuffer) ||
    (!video.paused && video.readyState < video.HAVE_FUTURE_DATA));
  loadingIndicator.hidden = toggle.disabled || !!video.error ||
    (video.readyState >= video.HAVE_CURRENT_DATA && !buffering);
}

function updatePlayback() {
  updateLoadingIndicator();
  if (document.hidden || !inView || !wantsPlay || scrubPointer !== null || video.error) {
    video.pause();
    return;
  }
  if (!video.src) return;
  if (adaptiveStream && needsBuffer) {
    const ahead = bufferedAhead();
    const target = bufferTarget();
    if (ahead + .05 < target || video.readyState < 2) return;
  }
  needsBuffer = false;
  updateLoadingIndicator();
  video.play().catch(error => {
    if (error.name === "NotAllowedError") wantsPlay = false;
    updateLoadingIndicator();
    updateToggle();
  });
}

function moveDivider() {
  const percent = divider.valueAsNumber;
  stage.style.setProperty("--split", percent + "%");
  divider.setAttribute("aria-valuetext", percent + "% " + tiles[activeLayer.left].name + " on the left");
  const pixels = stage.clientWidth * percent / 100;
  leftLabel.style.visibility = pixels < leftLabel.offsetWidth + 16 ? "hidden" : "";
  rightLabel.style.visibility = stage.clientWidth - pixels < rightLabel.offsetWidth + 16 ? "hidden" : "";
  drawComparison();
}

// Pointer coordinates map to the full frame, including both outer edges.
let dragging = null;
function pointToSplit(event) {
  const rect = stage.getBoundingClientRect();
  divider.value = String(100 * (event.clientX - rect.left) / rect.width);
  moveDivider();
}
divider.addEventListener("pointerdown", event => {
  if (event.button !== 0 || !event.isPrimary) return;
  event.preventDefault();
  divider.focus({ preventScroll: true });
  dragging = event.pointerId;
  divider.setPointerCapture(dragging);
  pointToSplit(event);
});
divider.addEventListener("pointermove", event => {
  if (event.pointerId === dragging) pointToSplit(event);
});
divider.addEventListener("lostpointercapture", () => { dragging = null; });
divider.addEventListener("input", moveDivider);
function updateLayers() {
  const hasRooms = !!overviewScenes.querySelector("input:checked").dataset.roomAtlas;
  for (const picker of pickers) {
    const side = picker.dataset.side;
    const wanted = preferredLayer[side];
    activeLayer[side] = wanted === "rooms" && !hasRooms ? defaultLayers[side] : wanted;
    for (const button of picker.querySelectorAll("button")) {
      button.hidden = button.dataset.layer === "rooms" && !hasRooms;
      button.setAttribute("aria-pressed", String(button.dataset.layer === activeLayer[side]));
    }
  }
  leftLabel.textContent = tiles[activeLayer.left].name;
  rightLabel.textContent = tiles[activeLayer.right].name;
  moveDivider();
}
for (const picker of pickers) {
  for (const [layer, tile] of Object.entries(tiles)) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.layer = layer;
    button.setAttribute("aria-controls", stage.id);
    button.setAttribute("aria-label", tile.name);
    button.style.setProperty("--thumb-x", (2 * tile.row + tile.col) * 25 + "%");
    const label = document.createElement("span");
    label.textContent = tile.label;
    button.append(label);
    button.addEventListener("click", () => {
      preferredLayer[picker.dataset.side] = layer;
      updateLayers();
    });
    picker.append(button);
  }
}
toggle.addEventListener("click", () => {
  wantsPlay = video.paused;
  if (wantsPlay) needsBuffer = false; // An explicit Play can skip the initial wait.
  updatePlayback();
});
frameButtons.forEach(button => button.addEventListener("click", () => {
  if (!frameCount) return;
  wantsPlay = false;
  video.pause();
  const next = (progress.valueAsNumber + Number(button.dataset.step) + frameCount) % frameCount;
  seekToFrame(next);
}));
function applyPlaybackSpeed() {
  const rate = basePlaybackRate * Number(speed.value);
  video.defaultPlaybackRate = rate;
  video.playbackRate = rate;
  if (needsBuffer) updatePlayback();
}
speed.addEventListener("change", applyPlaybackSpeed);
applyPlaybackSpeed();
progress.addEventListener("input", () => seekToFrame(progress.valueAsNumber));
progress.addEventListener("pointerdown", event => {
  if (event.button !== 0 || !event.isPrimary) return;
  scrubPointer = event.pointerId;
  progress.setPointerCapture(scrubPointer);
  video.pause();
});
progress.addEventListener("lostpointercapture", event => {
  if (event.pointerId !== scrubPointer) return;
  scrubPointer = null;
  updatePlayback();
});
video.addEventListener("durationchange", configureTimeline);
video.addEventListener("loadedmetadata", configureTimeline);
for (const event of ["loadstart", "loadeddata", "seeking", "seeked", "waiting", "canplay", "playing", "pause"]) {
  video.addEventListener(event, updateLoadingIndicator);
}
video.addEventListener("seeked", () => {
  if (video.seeking) return;
  drawComparison();
  if (frameCount) displayFrame(Math.floor(video.currentTime * framesPerSecond));
  if (needsBuffer) updatePlayback();
});
video.addEventListener("playing", () => {
  updateToggle();
  if (frameCallback === null) drawNextFrame();
});
video.addEventListener("pause", () => {
  updateToggle();
  drawComparison();
});
video.addEventListener("ended", () => {
  if (video.ended && wantsPlay) nextOverviewScene().click();
});
video.addEventListener("loadeddata", () => {
  drawComparison();
  if (needsBuffer) updatePlayback();
});
video.addEventListener("waiting", () => {
  if (!adaptiveStream || !wantsPlay || video.paused || video.seeking || bufferedAhead() > .3) return;
  needsBuffer = true;
  video.pause();
  updatePlayback();
});
function fallbackSource() {
  const next = originalSource;
  if (next) {
    originalSource = "";
    resumeTime = video.currentTime || resumeTime;
    stopAdaptiveStream();
    video.src = next;
    video.load();
    updatePlayback();
    return;
  }
  toggle.disabled = true;
  updateLoadingIndicator();
  configureTimeline();
  statusLine.textContent = "Video unavailable.";
  statusLine.hidden = false;
  updateToggle();
  drawComparison();
}
video.addEventListener("error", () => {
  if (video.error) fallbackSource();
});
video.addEventListener("loadedmetadata", () => {
  if (resumeTime > 0 && Number.isFinite(video.duration)) {
    video.currentTime = Math.min(resumeTime, video.duration);
    resumeTime = 0;
  }
});
document.addEventListener("visibilitychange", updatePlayback);
new IntersectionObserver(entries => {
  inView = entries[0].isIntersecting;
  updatePlayback();
}).observe(tour);
new ResizeObserver(moveDivider).observe(stage);

function stopAdaptiveStream() {
  if (adaptiveStream) {
    const previous = adaptiveStream;
    adaptiveStream = null;
    previous.destroy();
  }
}

function bufferedAhead() {
  const t = video.currentTime;
  for (let i = 0; i < video.buffered.length; i++) {
    if (video.buffered.start(i) <= t + .05 && video.buffered.end(i) > t)
      return video.buffered.end(i) - t;
  }
  return 0;
}

function bufferTarget() {
  const rate = video.playbackRate;
  const remaining = Number.isFinite(video.duration) ? Math.max(0, video.duration - video.currentTime) : Infinity;
  const level = adaptiveStream.levels[0];
  const bitrate = level?.averageBitrate || level?.bitrate;
  // On a slow link, bank the part of a finite tour that cannot arrive during playback.
  const supply = adaptiveStream.bandwidthEstimate * .85;
  const deficit = bitrate && Number.isFinite(remaining) && supply > 0
    ? remaining * Math.max(0, 1 - supply / (bitrate * rate)) : 0;
  return Math.min(remaining, 4 * rate + deficit);
}

function nextOverviewScene() {
  const current = overviewScenes.querySelector("input:checked");
  return current.closest("label").nextElementSibling?.control || overviewScenes.querySelector("input");
}

function prefetchOpening(choice) {
  if (!choice || choice.checked || prefetchedOpenings.has(choice) || !choice.dataset.stream
      || navigator.connection?.saveData || location.protocol === "file:") return;
  if (!Number.isFinite(video.duration) ||
      bufferedAhead() + .05 < Math.min(12 * video.playbackRate, video.duration - video.currentTime)) return;
  prefetchedOpenings.add(choice);
  const folder = choice.dataset.tour + "/" + choice.dataset.stream + "/";
  for (const path of [streamManifest, "source/index.m3u8", "source/init.mp4", "source/seg-000.m4s"]) {
    const hint = document.createElement("link");
    hint.rel = "prefetch";
    hint.href = folder + path;
    hint.fetchPriority = "low";
    document.head.append(hint);
  }
}
for (const event of ["pointerover", "focusin"]) {
  overviewScenes.addEventListener(event, e => prefetchOpening(e.target.closest("label")?.control));
}

function loadStream(folder) {
  const playlist = folder + "/" + streamManifest;
  const mediaSource = window.MediaSource || window.ManagedMediaSource;
  const codec = 'video/mp4; codecs="vp09.00.40.08"';
  if (location.protocol === "file:") {
    fallbackSource();
  } else if (window.Hls?.isSupported() && mediaSource?.isTypeSupported(codec)) {
    const stream = new Hls({
      startLevel: 0,
      // Keep fetching while paused or off screen, including the rest of these short tours.
      maxBufferLength: 150,
      maxMaxBufferLength: 180
    });
    adaptiveStream = stream;
    stream.on(Hls.Events.ERROR, (_event, data) => {
      if (data.fatal && adaptiveStream === stream) fallbackSource();
    });
    stream.on(Hls.Events.MANIFEST_PARSED, updatePlayback);
    stream.on(Hls.Events.FRAG_BUFFERED, () => {
      if (needsBuffer) updatePlayback();
      if (video.duration - video.currentTime <= bufferedAhead() + .05) {
        prefetchOpening(nextOverviewScene());
      }
    });
    stream.loadSource(playlist);
    stream.attachMedia(video);
  } else if (video.canPlayType("application/vnd.apple.mpegurl") && video.canPlayType(codec)) {
    video.src = playlist;
    video.load();
  } else {
    fallbackSource();
  }
}

function updateOverviewScene() {
  const selected = overviewScenes.querySelector("input:checked");
  const tourFolder = selected.dataset.tour;
  const streamFolder = tourFolder + "/" + selected.dataset.stream;
  hasStream = !!selected.dataset.stream;
  stopAdaptiveStream();
  video.removeAttribute("src");
  video.load();
  resumeTime = 0;
  needsBuffer = true;
  framesPerSecond = Number(selected.dataset.fps || 24);
  scrubPointer = null;
  if (frameCallback !== null) {
    if (video.cancelVideoFrameCallback) video.cancelVideoFrameCallback(frameCallback);
    else cancelAnimationFrame(frameCallback);
    frameCallback = null;
  }
  toggle.disabled = false;
  statusLine.hidden = true;
  stage.setAttribute("data-preview", "");
  selectMap(selected);
  context.clearRect(0, 0, canvas.width, canvas.height);
  poster = new Image();
  poster.onload = () => drawComparison();
  const version = selected.dataset.mediaVersion || "3";
  tour.style.setProperty("--layer-previews", `url("${tourFolder}/layers.webp?v=${version}")`);
  poster.src = (hasStream ? streamFolder : tourFolder) + "/poster.jpg?v=" + version;
  originalSource = tourFolder + "/" + (selected.dataset.roomAtlas || "tour.webm") + "?v=" + version;
  if (hasStream) loadStream(streamFolder);
  else fallbackSource();
  configureTimeline();
  updateLayers();
  updatePlayback();
}
overviewScenes.addEventListener("change", updateOverviewScene);
const query = new URLSearchParams(location.search);
const initialScene = query.get("scene");
const startTime = Number(query.get("t"));
for (const choice of overviewScenes.querySelectorAll("input")) {
  if (initialScene === choice.value) choice.checked = true;
}
if (Number.isFinite(startTime) && startTime > 0 && overviewScenes.querySelector("input:checked").value === initialScene) {
  const seekOnOpen = () => {
    if (frameCount) seekToFrame(Math.min(frameCount - 1, Math.floor(startTime * framesPerSecond)));
  };
  video.addEventListener("loadedmetadata", seekOnOpen, { once: true });
  overviewScenes.addEventListener("change", () => video.removeEventListener("loadedmetadata", seekOnOpen), { once: true });
}
updateOverviewScene();
