// Town color palette, per-role kits and the shared canvas-texture materials and geometry cache for the 3D scene.


import * as THREE from 'three';

import { ROSTER, type Role } from '../town-model';

export const PALETTE = {

  floor: 0x2e3640,
  floorJoint: 0x1d242c,
  floorZone: 0x27313a,
  plaza: 0x232b33,
  floorLine: 0xff8a4a,
  kerb: 0x141a20,
  wall: 0x333d47,
  wallPanel: 0x26303a,
  wallTrim: 0x8fa4b4,
  wallDetail: 0x182028,
  slate: 0x1a222b,


  wood: 0x8a6238,
  woodDark: 0x6b4a2a,
  alu: 0xa8adb4,
  deskTop: 0x8a6238,
  deskFrame: 0x8b9299,
  seat: 0x40606a,
  shelf: 0x7d6a52,
  paper: 0xf0eade,


  housing: 0x272e35,
  screen: 0x0d1519,
  housingLight: 0x4a545e,
  led: 0x8ff0d6,
  lightBar: 0xf2f6f8,


  bone: 0xe0c3a0,
  cloth: 0x44505c,
  dark: 0x2d343c,


  background: 0x131a20,
  backgroundTop: 0x24303a,
} as const;

export type Track = <T extends { dispose(): void }>(resource: T) => T;

export const KIT: Readonly<Record<Role, { floor: number; body: number; panel: number }>> = Object.freeze({


  coordinator: { floor: 0x114a5c, body: 0x0d3a49, panel: 0x0a3140 }, // teal command
  researcher: { floor: 0x24523a, body: 0x1c4230, panel: 0x173728 }, // emerald research
  planner: { floor: 0x4a3d72, body: 0x39305a, panel: 0x2f284a }, // violet strategy
  builder: { floor: 0x7a4426, body: 0x62361e, panel: 0x522d18 }, // copper development
  tester: { floor: 0x55602e, body: 0x414a22, panel: 0x343b1b }, // chartreuse verification
  archivist: { floor: 0x5c4030, body: 0x473023, panel: 0x3a261c }, // oxblood archive
  reviewer: { floor: 0x1f5a4a, body: 0x18443a, panel: 0x133730 }, // jade review
});

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

const css = (hex: number) => `#${hex.toString(16).padStart(6, '0')}`;


function mix(a: number, b: number, t: number): string {
  const channel = (shift: number) => Math.round(((a >> shift) & 255) * (1 - t) + ((b >> shift) & 255) * t);
  return `rgb(${channel(16)},${channel(8)},${channel(0)})`;
}

function paint(size: number, draw: (context: CanvasRenderingContext2D, size: number) => void): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (context) draw(context, size);
  return canvas;
}


function tileCanvas(): HTMLCanvasElement {
  return paint(512, (context, size) => {
    const random = seeded(9001);
    const tiles = 4;
    const step = size / tiles;
    context.fillStyle = css(PALETTE.floorJoint);
    context.fillRect(0, 0, size, size);
    for (let row = 0; row < tiles; row += 1) {
      for (let column = 0; column < tiles; column += 1) {
        context.fillStyle = mix(PALETTE.floor, PALETTE.floorJoint, random() * 0.36);
        context.fillRect(column * step + 1.5, row * step + 1.5, step - 3, step - 3);
      }
    }
    for (let index = 0; index < 9000; index += 1) {
      context.fillStyle = random() > 0.5 ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.045)';
      context.fillRect(random() * size, random() * size, 1.4, 1.4);
    }
  });
}


function speckleCanvas(base: number, amount: number): HTMLCanvasElement {
  return paint(512, (context, size) => {
    const random = seeded(4242);
    context.fillStyle = css(base);
    context.fillRect(0, 0, size, size);
    for (let index = 0; index < 7000; index += 1) {
      const light = random() > 0.5;
      context.fillStyle = light ? `rgba(255,255,255,${amount * random()})` : `rgba(0,0,0,${amount * random()})`;
      context.beginPath();
      context.arc(random() * size, random() * size, 0.7 + random() * 2.4, 0, Math.PI * 2);
      context.fill();
    }
  });
}


function woodCanvas(base: number): HTMLCanvasElement {
  return paint(512, (context, size) => {
    const random = seeded(1729);
    context.fillStyle = css(base);
    context.fillRect(0, 0, size, size);
    for (let index = 0; index < 420; index += 1) {
      const y = random() * size;
      context.strokeStyle = random() > 0.45
        ? `rgba(255,255,255,${0.03 + random() * 0.05})`
        : `rgba(0,0,0,${0.05 + random() * 0.09})`;
      context.lineWidth = 1;
      context.beginPath();
      context.moveTo(0, y);
      for (let x = 0; x <= size; x += 16) {
        context.lineTo(x, y + Math.sin((x / size) * 6 + index) * 1.6 + (random() - 0.5) * 1.2);
      }
      context.stroke();
    }
    for (let index = 0; index < 16; index += 1) {
      context.fillStyle = `rgba(0,0,0,${0.08 + random() * 0.14})`;
      context.beginPath();
      context.ellipse(random() * size, random() * size, 6 + random() * 16, 2.5 + random() * 4, random() * 3, 0, Math.PI * 2);
      context.fill();
    }
  });
}


function weaveCanvas(base: number): HTMLCanvasElement {
  return paint(128, (context, size) => {
    context.fillStyle = css(base);
    context.fillRect(0, 0, size, size);
    for (let index = 0; index < size; index += 3) {
      context.fillStyle = 'rgba(255,255,255,0.055)';
      context.fillRect(index, 0, 1.4, size);
      context.fillStyle = 'rgba(0,0,0,0.075)';
      context.fillRect(0, index, size, 1.4);
    }
  });
}


function brushedCanvas(base: number): HTMLCanvasElement {
  return paint(256, (context, size) => {
    const random = seeded(31337);
    context.fillStyle = css(base);
    context.fillRect(0, 0, size, size);
    for (let index = 0; index < 700; index += 1) {
      const y = random() * size;
      context.strokeStyle = random() > 0.5
        ? `rgba(255,255,255,${0.04 + random() * 0.07})`
        : `rgba(0,0,0,${0.03 + random() * 0.06})`;
      context.lineWidth = 0.6 + random() * 1.1;
      context.beginPath();
      context.moveTo(0, y);
      context.lineTo(size, y + (random() - 0.5) * 1.2);
      context.stroke();
    }
  });
}

function interfaceCanvas(accent: number): HTMLCanvasElement {
  return paint(256, (context, size) => {
    const random = seeded(5150);
    context.fillStyle = '#0e1a20';
    context.fillRect(0, 0, size, size);
    context.fillStyle = '#16262e';
    context.fillRect(0, 0, size, 26);
    context.fillStyle = css(accent);
    context.fillRect(8, 9, 8, 8);
    context.fillStyle = '#8fb6bf';
    context.fillRect(22, 11, 54, 4);
    context.fillStyle = '#3d5b66';
    context.fillRect(size - 54, 10, 18, 5);
    context.fillRect(size - 30, 10, 18, 5);
    context.fillStyle = '#132029';
    context.fillRect(0, 26, 56, size - 26);
    for (let index = 0; index < 7; index += 1) {
      context.fillStyle = index === 2 ? css(accent) : '#2c4450';
      context.fillRect(9, 40 + index * 16, 38, 6);
    }
    for (let index = 0; index < 6; index += 1) {
      const y = 40 + index * 18;
      context.fillStyle = index % 2 ? '#132029' : '#16262e';
      context.fillRect(66, y, size - 82, 14);
      context.fillStyle = '#4f7783';
      context.fillRect(72, y + 5, 40 + random() * 52, 4);
      context.fillStyle = index % 3 === 0 ? css(accent) : '#37606c';
      context.fillRect(size - 62, y + 5, 34, 4);
    }
    context.fillStyle = '#0f1b22';
    context.fillRect(66, size - 78, size - 82, 62);
    context.strokeStyle = css(accent);
    context.lineWidth = 2;
    context.beginPath();
    for (let index = 0; index <= 10; index += 1) {
      const x = 74 + index * ((size - 100) / 10);
      const y = size - 30 - Math.abs(Math.sin(index * 0.7)) * 30 - random() * 6;
      if (index === 0) context.moveTo(x, y); else context.lineTo(x, y);
    }
    context.stroke();
    context.fillStyle = '#2f4d58';
    for (let index = 0; index < 12; index += 1) context.fillRect(74 + index * 14, size - 20, 8, 4);
  });
}


function contactCanvas(): HTMLCanvasElement {
  return paint(64, (context, size) => {
    const gradient = context.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    gradient.addColorStop(0, 'rgba(0,0,0,0.55)');
    gradient.addColorStop(0.5, 'rgba(0,0,0,0.28)');
    gradient.addColorStop(1, 'rgba(0,0,0,0)');
    context.fillStyle = gradient;
    context.fillRect(0, 0, size, size);
  });
}

type Kind = 'tile' | 'speckle' | 'wood' | 'weave' | 'brushed' | 'interface' | 'contact';

export function createGeometryCache(track: Track) {
  const cache = new Map<string, THREE.BufferGeometry>();
  const shared = <T extends THREE.BufferGeometry>(key: string, build: () => T): T => {
    let geometry = cache.get(key) as T | undefined;
    if (!geometry) {
      geometry = track(build());
      cache.set(key, geometry);
    }
    return geometry;
  };
  const n = (value: number) => Math.round(value * 1000) / 1000;

  return {
    box: (w: number, h: number, d: number) =>
      shared(`box:${n(w)}:${n(h)}:${n(d)}`, () => new THREE.BoxGeometry(w, h, d)),

    bevel: (w: number, h: number, d: number) => {
      const key = `bev:${n(w)}:${n(h)}:${n(d)}`;
      let geometry = cache.get(key);
      if (!geometry) {
        geometry = track(bevelledBox(w, h, d));
        cache.set(key, geometry);
      }
      return geometry;
    },
    cylinder: (rTop: number, rBottom: number, h: number, segments = 16) =>
      shared(`cyl:${n(rTop)}:${n(rBottom)}:${n(h)}:${segments}`, () => new THREE.CylinderGeometry(rTop, rBottom, h, segments)),
    sphere: (r: number, widthSegments = 18, heightSegments = 12) =>
      shared(`sph:${n(r)}:${widthSegments}:${heightSegments}`, () => new THREE.SphereGeometry(r, widthSegments, heightSegments)),

    dome: (r: number, thetaLength = Math.PI * 0.55, widthSegments = 16, heightSegments = 12) =>
      shared(`dome:${n(r)}:${n(thetaLength)}:${widthSegments}:${heightSegments}`,
        () => new THREE.SphereGeometry(r, widthSegments, heightSegments, 0, Math.PI * 2, 0, thetaLength)),
    cone: (r: number, h: number, segments = 14) =>
      shared(`cone:${n(r)}:${n(h)}:${segments}`, () => new THREE.ConeGeometry(r, h, segments)),
    torus: (r: number, tube: number, arc = Math.PI * 2) =>
      shared(`tor:${n(r)}:${n(tube)}:${n(arc)}`, () => new THREE.TorusGeometry(r, tube, 8, 32, arc)),
    plane: (w: number, h: number) => shared(`pln:${n(w)}:${n(h)}`, () => new THREE.PlaneGeometry(w, h)),
    capsule: (r: number, length: number) =>
      shared(`cap:${n(r)}:${n(length)}`, () => new THREE.CapsuleGeometry(r, length, 4, 12)),
    ring: (inner: number, outer: number, segments = 40) =>
      shared(`rng:${n(inner)}:${n(outer)}:${segments}`, () => new THREE.RingGeometry(inner, outer, segments)),
    dispose: () => { for (const geometry of cache.values()) geometry.dispose(); cache.clear(); },
  };
}

export type Geometry = ReturnType<typeof createGeometryCache>;

function bevelledBox(w: number, h: number, d: number): THREE.BufferGeometry {
  const geometry = new THREE.BoxGeometry(w, h, d, 2, 2, 2);
  const position = geometry.attributes.position as THREE.BufferAttribute;
  const normal = geometry.attributes.normal as THREE.BufferAttribute;
  const amount = Math.max(0.004, Math.min(w, h, d) * 0.14);
  for (let index = 0; index < position.count; index += 1) {
    const nx = normal.getX(index);
    const ny = normal.getY(index);
    const nz = normal.getZ(index);

    const edge = Math.max(Math.abs(nx), Math.abs(ny), Math.abs(nz));
    const scale = edge > 0.9 ? 1 - (amount / Math.max(w, h, d)) : 1;
    position.setXYZ(index, position.getX(index) * (Math.abs(nx) > 0.9 ? scale : 1),
      position.getY(index) * (Math.abs(ny) > 0.9 ? scale : 1),
      position.getZ(index) * (Math.abs(nz) > 0.9 ? scale : 1));
  }
  position.needsUpdate = true;
  geometry.computeVertexNormals();
  return geometry;
}

export function createMaterials(track: Track) {
  const textures = new Map<string, THREE.Texture>();


  const surface = (kind: Kind, repeatX: number, repeatY: number, tone?: number): THREE.Texture => {
    const key = `${kind}:${repeatX}:${repeatY}:${tone ?? 0}`;
    let texture = textures.get(key);
    if (!texture) {
      const canvas = kind === 'tile' ? tileCanvas()
        : kind === 'speckle' ? speckleCanvas(tone ?? PALETTE.wall, 0.055)
        : kind === 'wood' ? woodCanvas(tone ?? PALETTE.wood)
        : kind === 'weave' ? weaveCanvas(tone ?? PALETTE.seat)
        : kind === 'brushed' ? brushedCanvas(tone ?? PALETTE.alu)
        : kind === 'contact' ? contactCanvas()
        : interfaceCanvas(tone ?? 0x7fd4c1);
      texture = track(new THREE.CanvasTexture(canvas));
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.wrapS = THREE.RepeatWrapping;
      texture.wrapT = THREE.RepeatWrapping;
      texture.repeat.set(repeatX, repeatY);
      texture.anisotropy = 4;
      textures.set(key, texture);
    }
    return texture;
  };

  const standard = (params: THREE.MeshStandardMaterialParameters) => track(new THREE.MeshStandardMaterial(params));
  const accents = new Map<Role, THREE.MeshStandardMaterial>();
  const glows = new Map<Role, THREE.MeshStandardMaterial>();
  const tints = new Map<string, THREE.MeshStandardMaterial>();

  const materials = {

    floor: standard({ color: 0xffffff, map: surface('tile', 9, 7), roughness: 0.82, metalness: 0.03 }),
    floorZone: standard({ color: 0xffffff, map: surface('tile', 3, 2), roughness: 0.74, metalness: 0.05 }),
    floorLine: standard({ color: PALETTE.floorLine, roughness: 0.42, metalness: 0.24 }),
    floorSeam: standard({ color: PALETTE.floorJoint, roughness: 0.9, metalness: 0.03 }),
    plaza: standard({ color: 0xffffff, map: surface('tile', 5, 5), roughness: 0.64, metalness: 0.08 }),
    kerb: standard({ color: PALETTE.kerb, roughness: 0.8, metalness: 0.05 }),
    zonePad: standard({ color: 0xffffff, map: surface('tile', 2, 2), roughness: 0.7, metalness: 0.06 }),
    wall: standard({ color: 0xffffff, map: surface('speckle', 10, 2, PALETTE.wall), roughness: 0.9, metalness: 0.02 }),
    wallPanel: standard({ color: 0xffffff, map: surface('speckle', 4, 2, PALETTE.wallPanel), roughness: 0.84, metalness: 0.04 }),
    wallTrim: standard({ color: 0xffffff, map: surface('brushed', 6, 1, PALETTE.wallTrim), roughness: 0.42, metalness: 0.5 }),
    wallDetail: standard({ color: PALETTE.wallDetail, roughness: 0.7, metalness: 0.12 }),
    slate: standard({ color: 0xffffff, map: surface('speckle', 6, 2, PALETTE.slate), roughness: 0.76, metalness: 0.1 }),


    deskTop: standard({ color: 0xffffff, map: surface('wood', 2, 1), roughness: 0.52, metalness: 0.06 }),
    wood: standard({ color: 0xffffff, map: surface('wood', 1, 1), roughness: 0.62, metalness: 0.04 }),
    woodDark: standard({ color: 0xffffff, map: surface('wood', 1, 1, PALETTE.woodDark), roughness: 0.58, metalness: 0.06 }),
    deskFrame: standard({ color: 0xffffff, map: surface('brushed', 3, 1), roughness: 0.34, metalness: 0.7 }),
    alu: standard({ color: 0xffffff, map: surface('brushed', 3, 3), roughness: 0.38, metalness: 0.68 }),
    seat: standard({ color: 0xffffff, map: surface('weave', 2, 2, PALETTE.seat), roughness: 0.95, metalness: 0 }),
    shelf: standard({ color: 0xffffff, map: surface('wood', 1, 1, PALETTE.shelf), roughness: 0.6, metalness: 0.06 }),
    paper: standard({ color: PALETTE.paper, roughness: 0.92, metalness: 0 }),


    housing: standard({ color: PALETTE.housing, roughness: 0.4, metalness: 0.42 }),
    housingLight: standard({ color: PALETTE.housingLight, roughness: 0.42, metalness: 0.4 }),

    screen: standard({ color: 0xffffff, map: surface('interface', 1, 1), roughness: 0.18, metalness: 0.1, emissive: 0x243f47, emissiveIntensity: 0.6 }),
    led: standard({ color: PALETTE.led, emissive: PALETTE.led, emissiveIntensity: 1.3, roughness: 0.3 }),
    lightBar: standard({ color: PALETTE.lightBar, emissive: PALETTE.lightBar, emissiveIntensity: 1.6, roughness: 0.3 }),


    bone: standard({ color: PALETTE.bone, roughness: 0.64, metalness: 0.02 }),
    cloth: standard({ color: 0xffffff, map: surface('weave', 1, 1, PALETTE.cloth), roughness: 0.92, metalness: 0.02 }),
    dark: standard({ color: PALETTE.dark, roughness: 0.66, metalness: 0.12 }),

    

    glass: track(new THREE.MeshStandardMaterial({
      color: 0xbcd9e2, roughness: 0.06, metalness: 0.55, transparent: true, opacity: 0.24,
      side: THREE.DoubleSide, depthWrite: false, emissive: 0x1b2f36, emissiveIntensity: 0.4,
    })),

    holo: track(new THREE.MeshBasicMaterial({
      color: 0xffffff, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false,
    })),

    contact: track(new THREE.MeshBasicMaterial({
      map: surface('contact', 1, 1), transparent: true, depthWrite: false, opacity: 0.8,
    })),
  };

  return {
    ...materials,

    accent(role: Role): THREE.MeshStandardMaterial {
      let material = accents.get(role);
      if (!material) {
        material = standard({ color: new THREE.Color(ROSTER[role].accent), roughness: 0.48, metalness: 0.14 });
        accents.set(role, material);
      }
      return material;
    },

    glow(role: Role): THREE.MeshStandardMaterial {
      let material = glows.get(role);
      if (!material) {
        const accent = new THREE.Color(ROSTER[role].accent);
        material = standard({
          color: accent.clone().multiplyScalar(0.45), emissive: accent.clone(),
          emissiveIntensity: 1.05, roughness: 0.34, metalness: 0.1,
        });
        glows.set(role, material);
      }
      return material;
    },

    tint(hex: number, roughness = 0.72, metalness = 0.06): THREE.MeshStandardMaterial {
      const key = `${hex}:${roughness}:${metalness}`;
      let material = tints.get(key);
      if (!material) {
        material = standard({ color: hex, roughness, metalness });
        tints.set(key, material);
      }
      return material;
    },
    

    paint(hex: number, roughness = 0.55): THREE.MeshStandardMaterial {
      const key = `paint:${hex}:${roughness}`;
      let material = tints.get(key);
      if (!material) {
        material = standard({ color: 0xffffff, map: surface('weave', 1, 1, hex), roughness, metalness: 0.22 });
        tints.set(key, material);
      }
      return material;
    },

    floorTone(hex: number): THREE.MeshStandardMaterial {
      const key = `floorTone:${hex}`;
      let material = tints.get(key);
      if (!material) {
        material = standard({ color: 0xffffff, map: surface('weave', 3, 3, hex), roughness: 0.96, metalness: 0 });
        tints.set(key, material);
      }
      return material;
    },

    panelTone(hex: number): THREE.MeshStandardMaterial {
      const key = `panelTone:${hex}`;
      let material = tints.get(key);
      if (!material) {
        material = standard({ color: hex, map: surface('weave', 2, 2), roughness: 0.85, metalness: 0.06 });
        tints.set(key, material);
      }
      return material;
    },
  };
}

export type Materials = ReturnType<typeof createMaterials>;
