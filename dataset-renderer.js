// Coordinates in the binary are centimetres relative to the floor. Each scan point
// carries its original RGB, semantic class and instance ID for the three aligned views.
export const categories = [
  ["Floor", "#d5cfc0", [0]], ["Ceiling", "#d4e5ef", [1]], ["Walls", "#74a5cd", [2]],
  ["Columns", "#dfad50", [3]], ["Doors", "#d67b71", [4]],
  ["Curtain wall / windows", "#52a69e", [5, 6, 7]],
  ["Stairs", "#b38bc7", [8]], ["Other", "#adb2b4", [9]]
];
const palette = [];
for (const [, hex, classIds] of categories) {
  for (const id of classIds) palette[id] = parseInt(hex.slice(1), 16);
}
const pack = (r, g, b) => (0xff000000 | (b << 16) | (g << 8) | r) >>> 0;
function color(value, light = 1) {
  return pack(((value >> 16) * light) | 0, (((value >> 8) & 255) * light) | 0, ((value & 255) * light) | 0);
}

function roomMesh({height, regions}) {
  const vertices = [], faces = [], colors = [];
  for (const {xy, rings, cap, color: rgb} of regions) {
    const base = vertices.length / 3, count = xy.length / 2;
    for (const z of [0, height]) {
      for (let i = 0; i < xy.length; i += 2) vertices.push(xy[i], xy[i+1], z);
    }
    for (let i = 0; i < cap.length; i += 3) {
      const a = base + cap[i], b = base + cap[i+1], c = base + cap[i+2];
      faces.push(a, c, b, a+count, b+count, c+count);
      colors.push(color(rgb, .88), color(rgb));
    }
    let start = 0;
    for (const length of rings) {
      for (let i = 0; i < length; ++i) {
        const a = start + i, b = start + (i+1) % length;
        const dx = xy[2*b] - xy[2*a], dy = xy[2*b+1] - xy[2*a+1];
        const shade = .73 + .12 * Math.abs(dx*.6 + dy*.8) / (Math.hypot(dx,dy) || 1);
        const u = base + a, v = base + b;
        faces.push(u, v, u+count, v, v+count, u+count);
        colors.push(color(rgb, shade), color(rgb, shade));
      }
      start += length;
    }
  }
  return {mesh: Int16Array.from(vertices), faces: Uint32Array.from(faces), faceColors: Uint32Array.from(colors)};
}

export function decode(buffer) {
  const view = new DataView(buffer);
  if (view.getUint32(0) !== 0x53334431) throw Error("Unknown dataset format");
  const length = view.getUint32(4, true);
  const data = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, length)));
  let offset = 8 + length;
  function take(Type, count) {
    offset = Math.ceil(offset / 4) * 4;
    const values = new Type(buffer, offset, count);
    offset += values.byteLength;
    return values;
  }
  const n = data.points, t = data.triangles;
  data.xyz = take(Int16Array, n * 3);
  const rgb = take(Uint8Array, n * 3);
  data.classes = take(Uint8Array, n);
  const ids = take(Uint16Array, n);
  data.mesh = take(Int16Array, data.vertices * 3);
  data.faces = take(Uint32Array, t * 3);
  data.groups = take(Uint8Array, t);
  const shade = take(Uint8Array, t);
  data.faceColors = Uint32Array.from(shade, (s, i) => color(palette[data.groups[i]], s / 255));
  data.contextColors = Uint32Array.from(shade, (s, i) =>
    color(data.groups[i] < 2 ? 0xecebe7 : 0xa8aaa7, .45 + .55 * s / 255));
  data.rooms = roomMesh(data.rooms);
  const instances = new Map([[0, 0xb9bcbf]]);
  data.pointColors = Array.from({length: 3}, () => new Uint32Array(n));
  for (let i = 0; i < n; ++i) {
    const r = rgb[i*3], g = rgb[i*3+1], b = rgb[i*3+2], id = ids[i];
    if (!instances.has(id)) {
      const hue = (id * .61803399) % 1;
      const channel = phase => Math.round(255 * (.86 - .42 * Math.max(0, Math.min(1,
        Math.min((hue * 6 + phase) % 6, 4 - (hue * 6 + phase) % 6)))));
      instances.set(id, (channel(5) << 16) | (channel(3) << 8) | channel(1));
    }
    const light = .78 + .22 * (r + g + b) / 765;
    data.pointColors[0][i] = pack(r,g,b);
    data.pointColors[1][i] = color(palette[data.classes[i]], light);
    data.pointColors[2][i] = color(instances.get(id), light);
  }
  return data;
}

export function defaultCamera(scene) {
  const yaw = scene.orientation * Math.PI/2 + .28, pitch = .76;
  const [lo, hi] = scene.bounds, dx = hi[0]-lo[0], dy = hi[1]-lo[1];
  const width = Math.abs(Math.cos(yaw))*dx + Math.abs(Math.sin(yaw))*dy;
  const depth = Math.abs(Math.sin(yaw))*dx + Math.abs(Math.cos(yaw))*dy;
  return {yaw, pitch, span: Math.max(width, 1.6*(Math.sin(pitch)*depth + 3*Math.cos(pitch))) * 1.08,
    zoom: 1, panX: 0, panY: 0};
}

// Both panels use the same projection and floor-relative cutting plane.
function projection(camera, w, h) {
  const scale = w / camera.span * camera.zoom;
  const s = Math.sin(camera.yaw), c = Math.cos(camera.yaw);
  const sp = Math.sin(camera.pitch), cp = Math.cos(camera.pitch);
  return {a: scale*c, b: -scale*s, d: -scale*sp*s, e: -scale*sp*c, f: -scale*cp,
    u: -cp*s, v: -cp*c, z: sp, x: w*(.5+camera.panX), y: h*(.5+camera.panY)+scale*cp, scale};
}

function rasterScan(scene, state, pr, surface) {
  const {w, h, ids, depth, images, pixels} = surface;
  const {xyz, classes, pointColors} = scene;
  const {visible, cut} = state;
  ids.fill(-1); depth.fill(-Infinity);
  const size = Math.max(1, Math.min(7, Math.ceil(pr.scale * .14)));
  const half = (size-1)/2;
  for (let i = 0, k = 0; i < classes.length; i++, k+=3) {
    const z = xyz[k+2];
    if (z > cut*100 || !visible[classes[i]]) continue;
    const x = xyz[k], y = xyz[k+1];
    const px = Math.round((pr.a*x+pr.b*y)*.01+pr.x-half);
    const py = Math.round((pr.d*x+pr.e*y+pr.f*z)*.01+pr.y-half);
    if (px>=w || py>=h || px+size<=0 || py+size<=0) continue;
    const dist = pr.u*x+pr.v*y+pr.z*z;
    const right = Math.min(w,px+size), bottom = Math.min(h,py+size);
    for (let row=Math.max(0,py); row<bottom; row++) {
      for (let col=Math.max(0,px); col<right; col++) {
        const j=row*w+col;
        if (dist>=depth[j]) { depth[j]=dist; ids[j]=i; }
      }
    }
  }
  const annotationColors = {semantic: 1, instance: 2}[state.mode];
  const channels = annotationColors ? [0, annotationColors] : [0];
  for (const [view, channel] of channels.entries()) {
    const target = pixels[view], colors=pointColors[channel];
    for (let j=0; j<ids.length; j++) target[j]=ids[j]<0 ? 0xffffffff : colors[ids[j]];
    surface.contexts[view].putImageData(images[view],0,0);
  }
}

function rasterMesh(geometry, state, pr, surface, projected, pixels, depth, colors, capAtCut) {
  const {w,h} = surface, {mesh,faces,groups} = geometry, cut=state.cut*100;
  depth.fill(-Infinity);
  for (let i=0;i<mesh.length;i+=3) {
    const x=mesh[i], y=mesh[i+1], z=capAtCut ? Math.min(mesh[i+2],cut) : mesh[i+2];
    projected[i]=(pr.a*x+pr.b*y)*.01+pr.x;
    projected[i+1]=(pr.d*x+pr.e*y+pr.f*z)*.01+pr.y;
    projected[i+2]=pr.u*x+pr.v*y+pr.z*z;
  }
  for (let i=0,k=0;k<faces.length;i++,k+=3) {
    if (groups && !state.visible[groups[i]]) continue;
    const a=faces[k]*3, b=faces[k+1]*3, c=faces[k+2]*3;
    const za=mesh[a+2], zb=mesh[b+2], zc=mesh[c+2];
    if (!capAtCut && za>cut && zb>cut && zc>cut) continue;
    const ax=projected[a], ay=projected[a+1], ad=projected[a+2];
    const bx=projected[b], by=projected[b+1], cx=projected[c], cy=projected[c+1];
    const x0=Math.max(0,Math.ceil(Math.min(ax,bx,cx))), x1=Math.min(w-1,Math.floor(Math.max(ax,bx,cx)));
    const y0=Math.max(0,Math.ceil(Math.min(ay,by,cy))), y1=Math.min(h-1,Math.floor(Math.max(ay,by,cy)));
    if (x0>x1 || y0>y1) continue;
    const det=(bx-ax)*(cy-ay)-(by-ay)*(cx-ax);
    if (Math.abs(det)<1e-6) continue;
    const ux=(cy-ay)/det, uy=(ax-cx)/det, vx=(ay-by)/det, vy=(bx-ax)/det;
    const db=projected[b+2]-ad, dc=projected[c+2]-ad;
    const col=colors[i];
    for (let y=y0;y<=y1;y++) {
      let u=(x0-ax)*ux+(y-ay)*uy, v=(x0-ax)*vx+(y-ay)*vy;
      for (let x=x0;x<=x1;x++,u+=ux,v+=vx) {
        if (u<0 || v<0 || u+v>1 || (!capAtCut && za+u*(zb-za)+v*(zc-za)>cut)) continue;
        const j=y*w+x, dist=ad+u*db+v*dc;
        if (dist>=depth[j]) { depth[j]=dist; pixels[j]=col; }
      }
    }
  }
}

function overlayRooms(surface) {
  const {roomDepth, roomPixels, depth} = surface, pixels = surface.pixels[1];
  for (let i = 0; i < pixels.length; ++i) {
    if (roomDepth[i] === -Infinity) continue;
    const front = roomPixels[i], back = pixels[i];
    // Keep the IFC legible through the tint and reveal rooms behind the upper slab.
    const alpha = roomDepth[i] >= depth[i] - 1 ? .73 : .28;
    const blend = shift => Math.round(((front >> shift) & 255) * alpha + ((back >> shift) & 255) * (1-alpha));
    pixels[i] = pack(blend(0), blend(8), blend(16));
  }
}

export function createRenderer(canvases) {
  const contexts=canvases.map(canvas=>canvas.getContext("2d",{alpha:false}));
  let surface, projected, projectedRooms;
  return function render(scene, state) {
    const width = Math.max(1, canvases[0].clientWidth);
    const w = Math.min(800, Math.round(width * Math.min(2, devicePixelRatio || 1)));
    const h = Math.max(1, Math.round(w * (canvases[0].clientHeight || width / 1.6) / width));
    if (!surface || surface.w !== w || surface.h !== h) {
      for (const canvas of canvases) {canvas.width=w;canvas.height=h;}
      const images=contexts.map(ctx=>ctx.createImageData(w,h));
      surface={w,h,contexts,images,pixels:images.map(im=>new Uint32Array(im.data.buffer)),
        depth:new Float32Array(w*h),ids:new Int32Array(w*h),
        roomDepth:new Float32Array(w*h),roomPixels:new Uint32Array(w*h)};
    }
    if (!projected || projected.length!==scene.mesh.length) projected=new Float32Array(scene.mesh.length);
    const pr=projection(state.camera,w,h);
    rasterScan(scene,state,pr,surface);
    const rooms = state.mode === "rooms";
    if (!rooms && state.mode !== "ifc") return;
    surface.pixels[1].fill(0xffffffff);
    rasterMesh(scene,state,pr,surface,projected,surface.pixels[1],surface.depth,
      rooms ? scene.contextColors : scene.faceColors, false);
    if (rooms && state.cut > 0) {
      if (projectedRooms?.length !== scene.rooms.mesh.length) projectedRooms = new Float32Array(scene.rooms.mesh.length);
      rasterMesh(scene.rooms,state,pr,surface,projectedRooms,surface.roomPixels,surface.roomDepth,scene.rooms.faceColors,true);
      overlayRooms(surface);
    }
    contexts[1].putImageData(surface.images[1],0,0);
  };
}
