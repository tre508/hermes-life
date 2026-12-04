// Builds resident face geometry and expression poses (neutral, focused, pleased and more) for the 3D characters.


import * as THREE from 'three';

import type { Track } from './palette';

export type Expression = 'neutral' | 'focused' | 'patient' | 'pleased' | 'concerned' | 'confused';

export interface Face {

  set(expression: Expression): void;

  readonly current: Expression;
}


interface Pose {

  brow: number;

  browY: number;

  browAsymmetry: number;

  mouth: number;

  curve: number;

  pupil: number;

  pitch: number;
}

const POSES: Readonly<Record<Expression, Pose>> = Object.freeze({
  neutral: { brow: 0, browY: 0, browAsymmetry: 0, mouth: 1, curve: 0, pupil: 1, pitch: 0 },
  focused: { brow: -0.22, browY: -0.02, browAsymmetry: 0, mouth: 0.78, curve: -0.08, pupil: 0.9, pitch: 0.16 },
  patient: { brow: 0.08, browY: 0.015, browAsymmetry: 0, mouth: 0.9, curve: 0.06, pupil: 1, pitch: 0 },
  pleased: { brow: 0.16, browY: 0.02, browAsymmetry: 0, mouth: 1.16, curve: 0.5, pupil: 1.05, pitch: 0 },
  concerned: { brow: 0.34, browY: 0.01, browAsymmetry: 0, mouth: 0.86, curve: -0.42, pupil: 0.85, pitch: 0.04 },
  confused: { brow: 0.1, browY: 0, browAsymmetry: 0.34, mouth: 0.92, curve: -0.16, pupil: 1, pitch: 0.02 },
});

export function createFace(
  track: Track,
  geometry: {
    sphere: (r: number, w?: number, h?: number) => THREE.BufferGeometry;
    box: (w: number, h: number, d: number) => THREE.BufferGeometry;
  },
  head: THREE.Group,
  radius: number,
  skinTone = 0xe0c3a0,
): Face {


  const unit = radius;

  const eyeWhiteMaterial = track(new THREE.MeshStandardMaterial({ color: 0xf3efe6, roughness: 0.35, metalness: 0 }));
  const pupilMaterial = track(new THREE.MeshStandardMaterial({ color: 0x1d2329, roughness: 0.28, metalness: 0.05 }));
  const browMaterial = track(new THREE.MeshStandardMaterial({ color: 0x2a2320, roughness: 0.72, metalness: 0 }));
  const lipMaterial = track(new THREE.MeshStandardMaterial({ color: 0x9b5f57, roughness: 0.6, metalness: 0 }));

  const face = new THREE.Group();
  head.add(face);

  const eyes: THREE.Object3D[] = [];
  const pupils: THREE.Object3D[] = [];

  for (const side of [-1, 1]) {
    const eye = new THREE.Mesh(geometry.sphere(0.21 * unit, 12, 10), eyeWhiteMaterial);
    eye.position.set(side * 0.38 * unit, 0.06 * unit, 0.94 * unit);
    eye.scale.set(1, 0.84, 0.62);
    face.add(eye);
    eyes.push(eye);
    const pupil = new THREE.Mesh(geometry.sphere(0.1 * unit, 10, 8), pupilMaterial);
    pupil.position.set(side * 0.38 * unit, 0.06 * unit, 1.055 * unit);
    face.add(pupil);
    pupils.push(pupil);
  }

  const brows: THREE.Object3D[] = [];
  for (const side of [-1, 1]) {
    const brow = new THREE.Mesh(geometry.box(0.44 * unit, 0.075 * unit, 0.07 * unit), browMaterial);
    brow.position.set(side * 0.38 * unit, 0.34 * unit, 0.98 * unit);
    face.add(brow);
    brows.push(brow);
  }


  const lips: THREE.Object3D[] = [];
  for (const side of [-1, 1]) {
    const lip = new THREE.Mesh(geometry.box(0.3 * unit, 0.09 * unit, 0.07 * unit), lipMaterial);
    lip.position.set(side * 0.15 * unit, -0.38 * unit, 0.97 * unit);
    face.add(lip);
    lips.push(lip);
  }

  const skinDetail = track(new THREE.MeshStandardMaterial({ color: skinTone, roughness: 0.77 }));
  const nose = new THREE.Mesh(geometry.sphere(0.12 * unit, 10, 8), skinDetail);
  nose.scale.set(0.85, 1.15, 1.1);
  nose.position.set(0, -0.17 * unit, 1.04 * unit);
  face.add(nose);
  for (const side of [-1, 1]) {
    const ear = new THREE.Mesh(geometry.sphere(0.2 * unit, 10, 8), skinDetail);
    ear.scale.set(0.4, 0.9, 0.52);
    ear.position.set(side * 1.02 * unit, -0.08 * unit, 0);
    head.add(ear);
  }

  let current: Expression | null = null;


  const apply = (expression: Expression) => {
    const pose = POSES[expression] ?? POSES.neutral;
    face.rotation.x = -pose.pitch;
    brows.forEach((brow, index) => {
      const side = index === 0 ? -1 : 1;
      const extra = side === 1 ? pose.browAsymmetry : 0;
      brow.rotation.z = side * (pose.brow + extra);
      brow.position.y = (0.34 + pose.browY + (side === 1 ? pose.browAsymmetry * 0.5 : 0)) * unit;
    });
    lips.forEach((lip, index) => {
      const side = index === 0 ? -1 : 1;
      lip.rotation.z = side * pose.curve;
      lip.position.x = side * 0.14 * pose.mouth * unit;
      lip.scale.x = pose.mouth;
      lip.position.y = (-0.38 + Math.abs(pose.curve) * 0.1) * unit;
    });
    pupils.forEach(pupil => pupil.scale.setScalar(pose.pupil));
    current = expression;
  };

  const api: Face = {
    get current() { return current ?? 'neutral'; },
    set(expression: Expression) {
      if (expression === current) return;
      apply(expression);
    },
  };
  apply('neutral');
  return api;
}
