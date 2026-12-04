// Town facility layout: room and shell dimensions, per-role station plans and resident spot placement.


import { ROLES, ROSTER, TOWN_LOCATIONS, type LocationId, type Role } from '../town-model';
import { locationLabel } from '../town-vocabulary';
import { roomForRole, roomToWorld } from './ship-rooms';


export const ROOM = { width: 30, depth: 30, wall: 2.9 } as const;

export const DECK = { width: 30, depth: 23, height: 0.5 } as const;
export const SHELL = { width: 52, depth: 38, wall: 5.0 } as const;

export const CONTENT = { x: 17.5, z: 17.5, y: 3.1 } as const;


export const RING = { x: 6.4, z: 3.6, startDeg: 30 } as const;


export const DAIS = { lower: 2.55, upper: 2.1, lowerHeight: 0.16, topHeight: 0.34 } as const;
export const DAIS_HEIGHT = DAIS.topHeight;


export const VISIT_OFFSET = 1.5;


export const SCALE = {

  person: 1.75,

  desk: 0.76,

  chair: 0.46,

  pad: { width: 3.3, depth: 2.8, height: 0.07 },

  partition: { height: 1.95, thickness: 0.07 },

  sign: { post: 1.9, plate: 0.5 },

  monitor: { width: 0.72, height: 0.42 },
} as const;


export interface StationPlan {
  role: Role;
  location: LocationId;

  label: string;

  view: string;
  x: number;
  z: number;

  yaw: number;
}

export function facilityPlan(): StationPlan[] {
  return ROLES.map((role): StationPlan => {
    const room = roomForRole(role);
    const { x, z } = roomToWorld(room.u, room.v);
    const location = ROSTER[role].location;
    return {
      role, location, x, z,
      yaw: role === 'coordinator' ? Math.PI * 0.25 : Math.atan2(-x, -z),
      label: locationLabel(location),
      view: TOWN_LOCATIONS[location].view,
    };
  });
}


export interface ResidentSpot { x: number; y: number; z: number; yaw: number }

export function spotFor(role: Role, location: LocationId): ResidentSpot {
  const plan = facilityPlan();
  const spot = plan.find(entry => entry.location === location)
    ?? plan.find(entry => entry.location === ROSTER[role].location)
    ?? plan[0];
  const onDais = spot.role === 'coordinator';
  const height = onDais ? DAIS_HEIGHT : 0;
  if (spot.role === role) return { x: spot.x, y: height, z: spot.z, yaw: spot.yaw };
  const side = (ROLES.indexOf(role) % 2 === 0 ? 1 : -1) * VISIT_OFFSET;
  return {
    x: spot.x + side * Math.cos(spot.yaw),
    y: height,
    z: spot.z - side * Math.sin(spot.yaw),
    yaw: spot.yaw,
  };
}


export function walkEase(t: number): number {
  const clamped = t < 0 ? 0 : t > 1 ? 1 : t;
  return clamped * clamped * (3 - 2 * clamped);
}


export const CAMERA_AZIMUTH = Math.PI / 4;

export function seatTurnFor(yaw: number): { turn: number; x: number; z: number } {
  const options = [
    { turn: -Math.PI / 2, x: 1.28, z: 0.78 },
    { turn: Math.PI / 2, x: -1.28, z: 0.78 },
  ];
  let best = options[0];
  let bestScore = -Infinity;
  for (const option of options) {

    const score = Math.cos(yaw + option.turn - CAMERA_AZIMUTH);
    if (score > bestScore) { bestScore = score; best = option; }
  }
  return best;
}
