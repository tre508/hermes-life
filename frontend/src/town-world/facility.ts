// Assembles the command-centre facility group from per-role station plans.


import * as THREE from 'three';

import { ROSTER } from '../town-model';
import { DAIS, type StationPlan } from './layout';
import { floorDecal, textSprite } from './labels';
import { buildShipRooms } from './ship-rooms';
import type { Track } from './palette';
import {
  consoleUnit, contactPatch, group, put, wallScreen, type Builders,
} from './props';

export function buildCommandCentre(b: Builders, plan: StationPlan, track: Track): THREE.Group {
  const node = group();
  put(node, b.g.cylinder(DAIS.upper, DAIS.lower, DAIS.lowerHeight, 48), b.m.wallDetail, 0, DAIS.lowerHeight / 2, 0);
  put(node, b.g.cylinder(DAIS.upper - 0.45, DAIS.upper, DAIS.topHeight - DAIS.lowerHeight, 48), b.m.plaza, 0, DAIS.lowerHeight + (DAIS.topHeight - DAIS.lowerHeight) / 2, 0);
  const rim = new THREE.Mesh(b.g.ring(DAIS.upper - 0.16, DAIS.upper, 56), b.m.glow(plan.role));
  rim.rotation.x = -Math.PI / 2;
  rim.position.y = DAIS.topHeight + 0.005;
  node.add(rim);
  const outerRim = new THREE.Mesh(b.g.ring(DAIS.lower - 0.1, DAIS.lower, 56), b.m.wallTrim);
  outerRim.rotation.x = -Math.PI / 2;
  outerRim.position.y = DAIS.lowerHeight + 0.005;
  node.add(outerRim);


  for (const angle of [200, 250, 290, 340]) {
    const radians = (angle * Math.PI) / 180;
    const console_ = consoleUnit(b, plan.role, { width: 1.0, depth: 0.62 });
    console_.position.set(Math.cos(radians) * 1.62, DAIS.topHeight - 0.04, Math.sin(radians) * 1.62);
    console_.rotation.y = -radians + Math.PI / 2;
    node.add(console_);
  }

  const lectern = group(0.8 * Math.sin(plan.yaw), 0, 0.8 * Math.cos(plan.yaw));
  lectern.rotation.y = plan.yaw;
  put(lectern, b.g.bevel(1.24, 1.0, 0.5), b.m.housing, 0, DAIS.topHeight + 0.5, 0);
  put(lectern, b.g.bevel(1.3, 0.05, 0.54), b.m.alu, 0, DAIS.topHeight + 1.02, 0);
  put(lectern, b.g.box(0.86, 0.035, 0.2), b.m.wallTrim, 0, DAIS.topHeight + 1.05, -0.12);
  for (let index = 0; index < 5; index += 1) {
    put(lectern, b.g.box(0.72, 0.012, 0.014), b.m.glow(plan.role), 0, DAIS.topHeight + 1.07, -0.18 + index * 0.03);
  }
  node.add(lectern);


  const frame = group(0, 0, -1.05);
  put(frame, b.g.box(2.6, 0.09, 0.5), b.m.deskFrame, 0, 1.1, 0);
  for (const dx of [-1, 1]) put(frame, b.g.box(0.09, 1.15, 0.12), b.m.deskFrame, dx * 1.25, 0.55, 0);
  const status = wallScreen(b, plan.role, { width: 2.3, height: 1.2 });
  status.position.set(0, 1.72, -1.0);
  node.add(status);
  node.add(frame);

  const holo = textSprite(track, 'HERMES', {
    width: 3.0, colour: '#8ce8ff', signage: true, large: true,
  });
  holo.position.set(0, 2.72, -1.3);
  node.add(holo);

  for (let index = 0; index < 12; index += 1) {
    const radians = (index / 12) * Math.PI * 2;
    put(node, b.g.cylinder(0.035, 0.035, 0.03, 8), b.m.led,
      Math.cos(radians) * (DAIS.upper - 0.3), DAIS.topHeight + 0.012, Math.sin(radians) * (DAIS.upper - 0.3));
  }


  const decal = floorDecal(track, plan.label, ROSTER.coordinator.accent, 2.2);
  decal.position.set(0, 0.078, 2.9);
  node.add(decal);


  const grounding = contactPatch(b, DAIS.lower + 0.5);
  grounding.position.y = 0.02;
  node.add(grounding);

  return node;
}


export function buildFacility(b: Builders, plan: StationPlan[]): THREE.Group {


  void plan;
  return buildShipRooms(b, b.track);
}

function place(node: THREE.Object3D, x: number, y: number, z: number): THREE.Object3D {
  node.position.set(x, y, z);
  return node;
}