// Full 3D town renderer: builds the ship scene, resident figures with poses and badges, and animates them from town state.


import * as THREE from 'three';

import { ROLES, ROSTER, type Activity, type LocationId, type Role, type TownState } from './town-model';
import type { RendererPoint, TownRenderer } from './town-renderer';
import { DESIGN, mountInto, stateWordFor } from './town-renderer';
import { CONTENT, DAIS_HEIGHT, ROOM, facilityPlan, seatTurnFor, spotFor, walkEase } from './town-world/layout';
import { createGeometryCache, createMaterials, type Materials, type Track } from './town-world/palette';
import { residentName, taskPanel, type TaskPanel } from './town-world/labels';
import { locationLabel } from './town-vocabulary';
import { buildCommandCentre, buildFacility } from './town-world/facility';
import { buildResident, type ResidentParts } from './town-world/residents';
import type { Expression } from './town-world/faces';
import { mergeStaticGeometry } from './town-world/optimize';
import { buildStation } from './town-world/workstations';
import { contactPatch } from './town-world/props';
import { exteriorTexture } from './town-world/ship-art';
import { PHYSICAL_ROOMS, roomToWorld, type PhysicalRoomId } from './town-world/ship-rooms';

const ISO = { azimuthDeg: 45, elevationDeg: 62, distance: 70 } as const;


function computeFacilityCenter(): THREE.Vector3 {
  let sumX = 0, sumZ = 0;
  for (const room of PHYSICAL_ROOMS) {
    const p = roomToWorld(room.u, room.v);
    sumX += p.x;
    sumZ += p.z;
  }
  return new THREE.Vector3(sumX / PHYSICAL_ROOMS.length, CONTENT.y / 2, sumZ / PHYSICAL_ROOMS.length);
}


const WALK_SECONDS = 0.75;
const FLASH_MS = 900;
const MAX_FRAME_SECONDS = 0.05;


const GLOW = { resting: 0.5, working: 1.7, attention: 0.9 } as const;


const CHAIR = { seat: 0.46, pad: 0.07 };


const POSE = {
  sitThigh: -1.36,
  sitKnee: 1.3,
  sitLean: 0.1,
  sitShoulder: -0.95,
  sitElbow: -0.55,
  foldShoulder: -0.72,
  foldElbow: -1.45,
  alertLean: -0.05,
} as const;

export type Pose = 'idle' | 'working' | 'waiting' | 'alert' | 'unknown';


export type Badge = 'none' | 'queued' | 'waiting' | 'alert' | 'unknown';

export interface ActivityVisual {
  pose: Pose;
  badge: Badge;

  screen: 'task' | 'dim';

  flash: boolean;
  

  face: Expression;
  


  seat: boolean;
}

const VISUALS: Readonly<Record<Activity, ActivityVisual>> = Object.freeze({
  idle: { pose: 'idle', badge: 'none', screen: 'dim', flash: false, face: 'neutral', seat: false },
  queued: { pose: 'waiting', badge: 'queued', screen: 'dim', flash: false, face: 'patient', seat: false },
  working: { pose: 'working', badge: 'none', screen: 'task', flash: false, face: 'focused', seat: true },
  waiting_approval: { pose: 'waiting', badge: 'waiting', screen: 'dim', flash: false, face: 'patient', seat: false },
  completed: { pose: 'idle', badge: 'none', screen: 'dim', flash: true, face: 'pleased', seat: false },
  failed: { pose: 'alert', badge: 'alert', screen: 'dim', flash: false, face: 'concerned', seat: false },
  blocked: { pose: 'alert', badge: 'alert', screen: 'dim', flash: false, face: 'concerned', seat: false },
  unknown: { pose: 'unknown', badge: 'unknown', screen: 'dim', flash: false, face: 'neutral', seat: false },
});


export function activityVisual(activity: Activity): ActivityVisual {
  return VISUALS[activity] ?? VISUALS.unknown;
}

const BADGE_KINDS = ['queued', 'waiting', 'alert', 'unknown'] as const;
type BadgeKind = typeof BADGE_KINDS[number];

interface Figure {
  role: Role;
  parts: ResidentParts;
  visual: ActivityVisual;
  phase: number;

  seated: boolean;

  console: boolean;

  atDesk: boolean;

  from: { x: number; y: number; z: number; yaw: number };
  to: { x: number; y: number; z: number; yaw: number };
  t: number;
  badges: Record<BadgeKind, THREE.Object3D>;
  flash: THREE.Mesh;
  flashMaterial: THREE.MeshStandardMaterial;
  flashUntil: number;
}

interface Station {
  location: LocationId;
  owner: Role;
  panel: TaskPanel;
}

export function create3DRenderer(host: HTMLElement, opts: { motion: boolean }): TownRenderer {
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'low-power' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));


  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;

  const scene = new THREE.Scene();


  scene.fog = new THREE.Fog(0x0d1b30, 100, 155);

  const target = computeFacilityCenter();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 400);
  {
    const rad = Math.PI / 180;
    const azimuth = ISO.azimuthDeg * rad;
    const elevation = ISO.elevationDeg * rad;
    const direction = new THREE.Vector3(
      Math.cos(elevation) * Math.sin(azimuth),
      Math.sin(elevation),
      Math.cos(elevation) * Math.cos(azimuth));
    camera.position.copy(direction.multiplyScalar(ISO.distance).add(target));
    camera.lookAt(target);
    camera.updateMatrixWorld(true);
  }


  const disposables: Array<{ dispose(): void }> = [];
  const track: Track = resource => { disposables.push(resource); return resource; };
  const geometry = createGeometryCache(track);
  const materials: Materials = createMaterials(track);

  const backdrop = exteriorTexture(track);
  scene.background = backdrop;

  scene.add(new THREE.HemisphereLight(0xdfe7ec, 0x3d3a30, 0.6));
  const key = new THREE.DirectionalLight(0xfff0d8, 2.75);
  key.position.set(15, 22, 11);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xa9c8e0, 0.34);
  fill.position.set(-14, 12, -11);
  scene.add(fill);


  const rim = new THREE.DirectionalLight(0xbcd8ee, 0.42);
  rim.position.set(-8, 6, -14);
  scene.add(rim);


  const plan = facilityPlan();
  const builders = { g: geometry, m: materials, track };
  const centre = plan.find(entry => entry.role === 'coordinator') ?? plan[0];

  const facility = buildFacility(builders, plan);
  scene.add(facility);
  let builtMeshes = 0;
  let mergedAway = 0;
  const mergeIn = (root: THREE.Object3D) => {
    const result = mergeStaticGeometry(root, track);
    builtMeshes += result.built;
    mergedAway += result.removed;
  };
  mergeIn(facility);

  const pickable: THREE.Object3D[] = [];
  const stations: Station[] = [];

  const roomPickMaterial = track(new THREE.MeshBasicMaterial({
    transparent: true, opacity: 0, colorWrite: false, depthWrite: false,
    side: THREE.DoubleSide,
  }));
  const roomPickables: THREE.Mesh[] = [];
  for (const room of PHYSICAL_ROOMS) {
    const mesh = new THREE.Mesh(geometry.plane(room.width - 0.34, room.depth - 0.34), roomPickMaterial);
    const p = roomToWorld(room.u, room.v);
    mesh.rotation.set(-Math.PI / 2, Math.PI / 4, 0, 'YXZ');
    mesh.position.set(p.x, 0.067, p.z);
    mesh.name = `Hermesha room hit area: ${room.label}`;
    mesh.userData.physicalRoom = room.id;
    scene.add(mesh);
    roomPickables.push(mesh);
    pickable.push(mesh);
  }


  const detailedPickables: THREE.Object3D[] = [];

  const dais = buildCommandCentre(builders, centre, track);
  const centrePanel = taskPanel(track, 2.4);


  scene.add(centrePanel.sprite);
  dais.userData.location = centre.location;
  scene.add(dais);
  mergeIn(dais);
  pickable.push(dais);
  detailedPickables.push(dais);
  stations.push({ location: centre.location, owner: 'coordinator', panel: centrePanel });

  for (const entry of plan) {
    if (entry.role === 'coordinator') continue;
    const station = buildStation({ b: builders, plan: entry, track });


    station.userData.location = entry.location;
    const panel = taskPanel(track, 2.0);
    scene.add(panel.sprite);
    scene.add(station);
    mergeIn(station);
    pickable.push(station);
    detailedPickables.push(station);
    stations.push({ location: entry.location, owner: entry.role, panel });
  }


  const badgeGeometry: Record<BadgeKind, THREE.BufferGeometry> = {
    queued: geometry.cone(0.15, 0.28, 4),
    waiting: geometry.torus(0.18, 0.045),
    alert: geometry.sphere(0.15, 4, 2),
    unknown: geometry.sphere(0.14, 6, 5),
  };
  const badgeMaterial: Record<BadgeKind, THREE.MeshStandardMaterial> = {
    queued: track(new THREE.MeshStandardMaterial({ color: 0xe8c45c, emissive: 0xe8c45c, emissiveIntensity: 0.45, roughness: 0.4 })),
    waiting: track(new THREE.MeshStandardMaterial({ color: 0xf0a45c, emissive: 0xf0a45c, emissiveIntensity: 0.5, roughness: 0.4 })),
    alert: track(new THREE.MeshStandardMaterial({ color: 0xe86a6a, emissive: 0xe86a6a, emissiveIntensity: 0.95, roughness: 0.4 })),
    unknown: track(new THREE.MeshStandardMaterial({ color: 0x93a1ad, emissive: 0x93a1ad, emissiveIntensity: 0.15, roughness: 0.5 })),
  };


  const figures: Figure[] = plan.map((entry, index) => {
    const parts = buildResident(builders, entry.role);
    const home = spotFor(entry.role, entry.location);
    parts.group.position.set(home.x, home.y, home.z);
    parts.group.rotation.y = home.yaw;
    parts.group.userData.role = entry.role;

    const name = residentName(track, entry.role);

    name.position.set(0, 2.22, 0);
    parts.group.add(name);


    const grounding = contactPatch(builders, 0.42);
    grounding.position.y = 0.016;
    parts.group.add(grounding);

    const badges = {} as Record<BadgeKind, THREE.Object3D>;
    for (const kind of BADGE_KINDS) {
      const marker = new THREE.Mesh(badgeGeometry[kind], badgeMaterial[kind]);
      marker.position.set(0, 2.38, 0);
      if (kind === 'waiting') marker.rotation.x = Math.PI / 2;
      marker.visible = false;
      parts.group.add(marker);
      badges[kind] = marker;
    }

    const flashMaterial = track(new THREE.MeshStandardMaterial({
      color: new THREE.Color(ROSTER[entry.role].accent), emissive: new THREE.Color(ROSTER[entry.role].accent),
      emissiveIntensity: 1, transparent: true, opacity: 0, depthWrite: false,
    }));
    const flash = new THREE.Mesh(geometry.torus(0.34, 0.05), flashMaterial);
    flash.rotation.x = Math.PI / 2;
    flash.position.set(0, 2.18, 0);
    flash.visible = false;
    parts.group.add(flash);

    scene.add(parts.group);
    pickable.push(parts.group);
    detailedPickables.push(parts.group);
    return {
      role: entry.role, parts, visual: activityVisual('unknown'), phase: index * 0.9, seated: false,
      console: false, atDesk: false,
      from: { x: home.x, y: home.y, z: home.z, yaw: home.yaw },
      to: { x: home.x, y: home.y, z: home.z, yaw: home.yaw },
      t: 1, badges, flash, flashMaterial, flashUntil: 0,
    };
  });


  

  const FIT = 0.98; 
  const camRight = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
  const camUp = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
  const worldPoint = new THREE.Vector3();
  let lastFrameSignature = '';


  const measureContent = () => {
    let minX = Infinity, maxX = -Infinity;
    let minY = Infinity, maxY = -Infinity;

    const heights = [-0.2, 0.045, 1.75];
    for (const room of PHYSICAL_ROOMS) {
      const halfW = room.width / 2;
      const halfD = room.depth / 2;
      const floorPadding = 0.2;

      for (const du of [-halfW - floorPadding, halfW + floorPadding]) {
        for (const dv of [-halfD - floorPadding, halfD + 1.12]) {
          for (const h of heights) {
            const pos = roomToWorld(room.u + du, room.v + dv);
            worldPoint.set(pos.x, h, pos.z).sub(target);
            const x = worldPoint.dot(camRight);
            const y = worldPoint.dot(camUp);
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
    }
    return { minX, maxX, minY, maxY };
  };

  const frameContent = (aspect: number) => {
    if (!Number.isFinite(aspect) || aspect <= 0) return;
    const { minX, maxX, minY, maxY } = measureContent();
    if (!Number.isFinite(minX) || !Number.isFinite(minY)) return;
    const midX = (minX + maxX) / 2;
    const midY = (minY + maxY) / 2;
    const width = maxX - minX;
    const height = maxY - minY;


    const halfHeight = Math.max(height / (2 * FIT), width / (2 * aspect * FIT));
    const signature = `${width.toFixed(1)}x${height.toFixed(1)}@${aspect.toFixed(2)}`;
    if (signature !== lastFrameSignature) {
      lastFrameSignature = signature;
      console.info(`town: framing ${width.toFixed(1)} x ${height.toFixed(1)} world units at aspect ${aspect.toFixed(2)}`);
    }

    camera.left = midX - halfHeight * aspect;
    camera.right = midX + halfHeight * aspect;
    camera.top = midY + halfHeight;
    camera.bottom = midY - halfHeight;
    camera.updateProjectionMatrix();
  };

  let frames = 0;
  let state: TownState | null = null;
  let motion = opts.motion;
  let handle = 0;
  let clock = 0;
  let previousFrameTime: number | null = null;

  const projected = new THREE.Vector3();
  const headWorld = new THREE.Vector3();
  const activities = new Map<Role, { state: Activity; location: LocationId; label: string }>();

  const draw = () => { renderer.render(scene, camera); frames++; };


  const restAll = () => {
    for (const figure of figures) {
      const parts = figure.parts;
      parts.group.position.set(figure.to.x, figure.to.y, figure.to.z);
      parts.group.rotation.set(0, figure.to.yaw, 0);
      parts.upper.rotation.set(0, 0, 0);
      parts.head.rotation.set(0, 0, 0);
      for (const arm of [parts.armL, parts.armR]) arm.rotation.set(0, 0, 0);
      for (const elbow of [parts.elbowL, parts.elbowR]) elbow.rotation.set(0, 0, 0);
      for (const leg of [parts.legL, parts.legR]) leg.rotation.set(0, 0, 0);
      for (const knee of [parts.kneeL, parts.kneeR]) knee.rotation.set(0, 0, 0);
      figure.seated = false;
      parts.face.set('neutral');
      for (const kind of BADGE_KINDS) figure.badges[kind].visible = false;
      figure.flash.visible = false;
    }
  };


  const chairFor = (target: { x: number; y: number; z: number }, yaw: number) => {
    const place = seatTurnFor(yaw);
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    return {
      x: target.x + (place.x * cos + place.z * sin),
      y: target.y + CHAIR.pad,
      z: target.z + (-place.x * sin + place.z * cos),
      turn: place.turn,
    };
  };

  

  const advance = (dt: number) => {
    const animate = motion;
    const now = clock / 1000;
    for (const figure of figures) {
      if (figure.t < 1) figure.t = animate ? Math.min(1, figure.t + dt / WALK_SECONDS) : 1;
      const eased = walkEase(figure.t);
      const x = figure.from.x + (figure.to.x - figure.from.x) * eased;
      const z = figure.from.z + (figure.to.z - figure.from.z) * eased;
      let y = figure.from.y + (figure.to.y - figure.from.y) * eased;
      let yaw = figure.to.yaw;
      const walking = figure.t < 1;

      const seated = figure.seated && !walking;
      let lean = 0;
      let arms = 0;
      let elbows = 0;
      let stride = 0;
      let headPitch = 0;
      let headYaw = 0;
      let shift = 0;

      if (figure.t < 1) {

        yaw = Math.atan2(figure.to.x - figure.from.x, figure.to.z - figure.from.z);
        if (animate) {
          y += Math.abs(Math.sin(figure.t * Math.PI * 3)) * 0.06;
          stride = Math.sin(figure.t * Math.PI * 6) * 0.5;
        }
      } else if (seated) {


        lean = POSE.sitLean;
        arms = POSE.sitShoulder;
        elbows = POSE.sitElbow;
        headPitch = 0.17;


        if (figure.role === 'builder') {
          if (animate) elbows += Math.sin(now * 8 + figure.phase) * 0.075;
        } else if (figure.role === 'researcher' || figure.role === 'archivist') {
          arms = -0.82;
          elbows = -0.72;
          headPitch = 0.24;
          if (animate) headPitch += Math.sin(now * 1.3 + figure.phase) * 0.045;
        } else if (figure.role === 'planner' || figure.role === 'reviewer') {
          arms = -0.72;
          elbows = -0.64;
          headPitch = 0.13;
          if (animate) elbows += Math.sin(now * 2.1 + figure.phase) * 0.035;
        } else if (figure.role === 'tester') {
          arms = -0.81;
          elbows = -0.48;
          if (animate) headPitch += Math.sin(now * 1.7 + figure.phase) * 0.035;
        } else if (animate) {
          elbows += Math.sin(now * 3 + figure.phase) * 0.045;
        }
      } else if (figure.atDesk && !walking) {


        lean = 0.2;
        arms = -0.9;
        elbows = -0.62;
        headPitch = 0.12;
        if (animate) elbows += Math.sin(now * 6 + figure.phase) * 0.05;
      } else if (figure.console && !walking) {


        lean = 0.06;
        arms = -0.55;
        elbows = -0.75;
        headPitch = -0.06;
        if (animate) elbows += Math.sin(now * 7 + figure.phase) * 0.04;
      } else if (figure.visual.pose === 'working') {

        lean = 0.06;
        arms = -0.2;
        elbows = -0.2;
      } else if (figure.visual.pose === 'waiting') {

        arms = POSE.foldShoulder;
        elbows = POSE.foldElbow;
      } else if (figure.visual.pose === 'alert') {
        lean = POSE.alertLean;
        arms = 0.06;
      } else if (figure.visual.pose === 'idle' && animate) {


        y += 0.03 + Math.sin(now * 1.4 + figure.phase) * 0.035;
        arms = Math.sin(now * 0.7 + figure.phase) * 0.1;
        elbows = -0.08 + Math.sin(now * 0.7 + figure.phase + 1) * 0.06;
        shift = Math.sin(now * 0.42 + figure.phase) * 0.022;
        headYaw = Math.sin(now * 0.33 + figure.phase) * 0.3;
        headPitch = Math.sin(now * 0.27 + figure.phase) * 0.06;
      }

      const parts = figure.parts;
      let seatTurn = 0;
      if (seated) {

        const chair = chairFor(figure.to, figure.to.yaw);
        seatTurn = chair.turn;
        parts.group.position.set(chair.x, chair.y - parts.hipHeight + CHAIR.seat, chair.z);
      } else if (figure.atDesk && !walking) {


        const place = seatTurnFor(figure.to.yaw);
        const cos = Math.cos(figure.to.yaw);
        const sin = Math.sin(figure.to.yaw);
        parts.group.position.set(
          figure.to.x + (place.x * 0.92 * cos + place.z * sin),
          figure.to.y,
          figure.to.z + (-place.x * 0.92 * sin + place.z * cos));
        seatTurn = place.turn;
      } else if (figure.console && !walking) {


        const cos = Math.cos(figure.to.yaw);
        const sin = Math.sin(figure.to.yaw);
        parts.group.position.set(figure.to.x + 0.3 * sin, figure.to.y, figure.to.z + 0.3 * cos);
      } else {
        parts.group.position.set(x + shift, y, z);
      }
      parts.upper.rotation.x = lean;
      parts.upper.rotation.z = shift * 1.6;
      parts.armL.rotation.set(arms - stride * 0.7, 0, 0.06);
      parts.armR.rotation.set(arms + stride * 0.7, 0, -0.06);
      parts.elbowL.rotation.x = elbows;
      parts.elbowR.rotation.x = elbows;
      parts.head.rotation.y = headYaw + (figure.visual.pose === 'working' || seated ? 0.12 : 0);
      parts.head.rotation.x = headPitch;
      parts.face.set(figure.visual.flash && figure.flashUntil <= clock ? 'neutral' : figure.visual.face);


      if (walking) {
        parts.legL.rotation.x = stride;
        parts.legR.rotation.x = -stride;
        parts.kneeL.rotation.x = Math.max(0, stride) * 0.6;
        parts.kneeR.rotation.x = Math.max(0, -stride) * 0.6;
      } else if (seated) {
        for (const leg of [parts.legL, parts.legR]) leg.rotation.x = POSE.sitThigh;
        for (const knee of [parts.kneeL, parts.kneeR]) knee.rotation.x = POSE.sitKnee;
      } else {
        parts.legL.rotation.x = 0.07;
        parts.legR.rotation.x = -0.05;
        parts.kneeL.rotation.x = 0.03;
        parts.kneeR.rotation.x = 0;
      }
      if (animate) {
        const wanted = figure.to.yaw + seatTurn;
        const delta = Math.atan2(Math.sin(wanted - parts.group.rotation.y), Math.cos(wanted - parts.group.rotation.y));
        parts.group.rotation.y += delta * Math.min(1, dt * 9);
      } else {
        parts.group.rotation.y = figure.to.yaw + seatTurn;
      }

      const here = activities.get(figure.role);
      if (here && figure.visual.screen === 'task') {
        const owner = stations.find(candidate => candidate.location === here.location);
        if (owner) {
          owner.panel.sprite.position.set(
            parts.group.position.x,
            parts.group.position.y + 2.9,
            parts.group.position.z);
        }
      }

      for (const kind of BADGE_KINDS) {
        const marker = figure.badges[kind];
        const shown = figure.visual.badge === kind;
        marker.visible = shown;

        const pulse = shown && animate && kind === 'waiting' ? 1 + Math.sin(now * 2.6 + figure.phase) * 0.14 : 1;
        marker.scale.setScalar(pulse);
      }

      if (animate && figure.flashUntil > clock) {
        const progress = 1 - (figure.flashUntil - clock) / FLASH_MS;
        figure.flash.visible = true;
        figure.flash.scale.setScalar(0.7 + progress * 1.7);
        figure.flashMaterial.opacity = 0.8 * (1 - progress);
      } else {
        figure.flash.visible = false;
      }
    }
  };

  

  const paintStations = () => {
    for (const station of stations) {
      const present = ROLES.find(role => activities.get(role)?.location === station.location);
      const info = present ? activities.get(present) : undefined;
      const visual = info ? activityVisual(info.state) : null;
      const showTask = !!visual && visual.screen === 'task' && !!info?.label;
      station.panel.paint(showTask ? info!.label : null, ROSTER[station.owner].accent);
    }
    for (const role of ROLES) {
      const visual = activityVisual(activities.get(role)?.state ?? 'unknown');
      materials.glow(role).emissiveIntensity = visual.pose === 'working'
        ? GLOW.working
        : visual.pose === 'waiting' || visual.pose === 'alert' ? GLOW.attention : GLOW.resting;
    }
  };

  const loop = (timestamp: number) => {
    handle = window.requestAnimationFrame(loop);
    if (document.hidden) { previousFrameTime = null; return; }


    const elapsed = previousFrameTime === null ? 0 : Math.max(0, (timestamp - previousFrameTime) / 1000);
    previousFrameTime = timestamp;
    const dt = Math.min(MAX_FRAME_SECONDS, elapsed);
    clock += dt * 1000;
    if (state) advance(dt); else restAll();
    draw();
  };

  const start = () => { if (!handle) { previousFrameTime = null; handle = window.requestAnimationFrame(loop); } };
  const stop = () => {
    if (handle) { window.cancelAnimationFrame(handle); handle = 0; }
    previousFrameTime = null;
  };

  const resize = () => {

    const rect = host.getBoundingClientRect();
    const width = Math.round(rect.width);
    const height = Math.round(rect.height);
    if (width < 2 || height < 2) return; 
    frameContent(width / height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.setSize(width, height, true);
    if (!motion) draw();
  };


  const canvas = renderer.domElement;
  canvas.setAttribute('aria-label', 'Hermes Life operations lab');
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-describedby', 'town-tooltip');

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();

  

  const hitAt = (clientX: number, clientY: number): { role?: Role; location?: LocationId; physicalRoom?: PhysicalRoomId } | null => {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    let station: LocationId | null = null;


    for (const hit of raycaster.intersectObjects(detailedPickables, true)) {
      let node: THREE.Object3D | null = hit.object;
      while (node) {

        if (typeof node.userData?.role === 'string') return { role: node.userData.role as Role };
        if (!station && typeof node.userData?.location === 'string') station = node.userData.location as LocationId;
        node = node.parent;
      }
    }
    if (station) return { location: station };
    const roomHit = raycaster.intersectObjects(roomPickables, false)[0];
    if (roomHit) {
      const roomId = roomHit.object.userData.physicalRoom as PhysicalRoomId;
      const room = PHYSICAL_ROOMS.find(r => r.id === roomId);
      if (room?.owner) return { location: ROSTER[room.owner].location };
      if (roomId === 'break_room') return { physicalRoom: roomId };
    }
    return null;
  };


  const textFor = (hit: { role?: Role; location?: LocationId; physicalRoom?: PhysicalRoomId }): string => {
    if (hit.role) {
      const info = activities.get(hit.role);
      return `${ROSTER[hit.role].name} · ${ROSTER[hit.role].title} · ${stateWordFor(info?.state ?? 'unknown')}`
        + (info?.label ? ` — ${info.label}` : '');
    }
    if (hit.physicalRoom === 'break_room') return 'Break Room · Non-operational environment';
    const name = locationLabel(hit.location!);
    const present = ROLES.find(role => activities.get(role)?.location === hit.location);
    const info = present ? activities.get(present) : undefined;
    return info
      ? `${name} · ${ROSTER[present!].name} · ${stateWordFor(info.state)} — ${info.label}`
      : `${name} · ${stateWordFor('unknown')}`;
  };

  const tooltip = document.createElement('div');
  tooltip.id = 'town-tooltip';
  tooltip.className = 'town-tooltip';
  tooltip.setAttribute('role', 'tooltip');
  tooltip.hidden = true;

  const onPointerMove = (event: PointerEvent) => {
    const hit = hitAt(event.clientX, event.clientY);
    canvas.style.cursor = hit ? 'pointer' : 'default';
    if (!hit) { tooltip.hidden = true; return; }
    tooltip.textContent = textFor(hit);
    tooltip.hidden = false;
    const rect = host.getBoundingClientRect();
    tooltip.style.left = `${event.clientX - rect.left}px`;
    tooltip.style.top = `${event.clientY - rect.top}px`;
  };
  const onPointerLeave = () => { tooltip.hidden = true; canvas.style.cursor = 'default'; };
  const onCanvasClick = (event: MouseEvent) => {
    const hit = hitAt(event.clientX, event.clientY);
    if (!hit) return;

    if (hit.role) window.dispatchEvent(new CustomEvent('town:select', { detail: { role: hit.role } }));
    else if (hit.location) window.dispatchEvent(new CustomEvent('town:building', { detail: { location: hit.location } }));
    else if (hit.physicalRoom) window.dispatchEvent(new CustomEvent('hermesha:room:select', { detail: { room: hit.physicalRoom } }));
  };
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerleave', onPointerLeave);
  canvas.addEventListener('click', onCanvasClick);

  

  const access = document.createElement('div');
  access.className = 'town-access';
  const groupOf = (label: string, entries: Array<{ text: string; run: () => void }>) => {
    const row = document.createElement('div');
    row.className = 'town-access-row';
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', label);
    for (const entry of entries) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = entry.text;
      button.addEventListener('click', entry.run);
      row.append(button);
    }
    access.append(row);
  };
  groupOf('Stations', plan.map(entry => ({
    text: locationLabel(entry.location),
    run: () => window.dispatchEvent(new CustomEvent('town:building', { detail: { location: entry.location } })),
  })));
  groupOf('Residents', ROLES.map(role => ({
    text: ROSTER[role].name,
    run: () => window.dispatchEvent(new CustomEvent('town:select', { detail: { role } })),
  })));

  mountInto(host, canvas, 'data-town-canvas');
  mountInto(host, tooltip, 'data-town-tooltip');
  mountInto(host, access, 'data-town-access');

  console.info(`town: ${builtMeshes} static meshes -> ${builtMeshes - mergedAway} after merging`);
  resize();
  restAll();
  if (motion) start(); else draw();

  return {
    kind: '3d',
    applyState(next: TownState) {
      const previous = new Map(activities);
      state = next;
      activities.clear();
      for (const role of ROLES) {
        const resident = next.residents[role];
        activities.set(role, { state: resident.state, location: resident.location, label: resident.label });
      }

      for (const figure of figures) {
        const info = activities.get(figure.role);
        if (!info) continue;
        const visual = activityVisual(info.state);
        figure.visual = visual;

        const own = info.location === ROSTER[figure.role].location;
        const hasDesk = info.location !== ROSTER.coordinator.location;
        figure.seated = visual.seat && own && hasDesk;
        figure.console = visual.pose === 'working' && own && !hasDesk;
        figure.atDesk = visual.pose === 'working' && !own;

        const spot = spotFor(figure.role, info.location);
        if (Math.abs(spot.x - figure.to.x) > 1e-4 || Math.abs(spot.z - figure.to.z) > 1e-4) {
          figure.from = { x: figure.parts.group.position.x, y: figure.to.y, z: figure.parts.group.position.z, yaw: figure.to.yaw };
          figure.to = { x: spot.x, y: spot.y, z: spot.z, yaw: spot.yaw };
          figure.t = 0;
        }

        const was = previous.get(figure.role)?.state;
        if (visual.flash && was && was !== 'completed') figure.flashUntil = clock + FLASH_MS;
        if (was && was !== 'completed' && info.state !== 'completed') figure.flashUntil = 0;
      }

      paintStations();
      if (motion) advance(0); else { restAll(); advance(0); }
      draw();
    },
    setMotion(on: boolean) {
      motion = on;
      if (on) start(); else { stop(); advance(0); draw(); }
    },
    resize,

    positions(): RendererPoint[] {
      return figures.map(figure => {
        projected.copy(figure.parts.group.position).project(camera);
        const footX = Math.round((projected.x + 1) / 2 * DESIGN.width);
        const footY = Math.round((1 - projected.y) / 2 * DESIGN.height);


        figure.parts.head.getWorldPosition(headWorld);
        projected.copy(headWorld).project(camera);
        return {
          role: figure.role,
          x: footX,
          y: footY,
          headX: Math.round((projected.x + 1) / 2 * DESIGN.width),
          headY: Math.round((1 - projected.y) / 2 * DESIGN.height),
          state: activities.get(figure.role)?.state ?? 'unknown',
          location: activities.get(figure.role)?.location ?? ROSTER[figure.role].location,
        };
      });
    },
    frames() { return frames; },
    destroy() {
      stop();
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      canvas.removeEventListener('click', onCanvasClick);
      tooltip.remove();
      access.remove();
      for (const resource of disposables) resource.dispose();
      geometry.dispose();
      backdrop.dispose();
      scene.clear();
      pickable.length = 0;
      detailedPickables.length = 0;
      roomPickables.length = 0;
      stations.length = 0;
      figures.length = 0;
      activities.clear();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
      state = null;
    },
  };
}

export { CONTENT, ROOM, DAIS_HEIGHT, facilityPlan, spotFor, walkEase };
