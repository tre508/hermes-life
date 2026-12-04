// Human-readable labels and purposes for town locations and roles, and the role-to-location mapping.


import { ROSTER, type LocationId, type Role } from './town-model';


export const LAB_NAME = 'Hermesha Command Centre';


export const LOCATION_LABEL: Readonly<Record<LocationId, string>> = Object.freeze({
  town_square: 'Control Room',
  library: 'Research Station',
  planning_house: 'Director Office',
  workshop: 'Dev Station',
  testing_lab: 'Lab',
  archive: 'Archive',
  review_office: 'Review Station',
});


export const LOCATION_PURPOSE: Readonly<Record<LocationId, string>> = Object.freeze({
  town_square: 'Coordination and dispatch: what the system is doing right now.',
  library: 'Discovery scans, curiosity questions and investigation research.',
  planning_house: 'Formulation and approved investigation plans.',
  workshop: 'Isolated candidate implementation and revisions.',
  testing_lab: 'Baseline and candidate test runs, acceptance verification.',
  archive: 'Memory extraction, reflection and recorded outcomes.',
  review_office: 'Candidate adjudication, revision requests and host application.',
});


export function locationLabel(location: LocationId): string {
  return LOCATION_LABEL[location] ?? location;
}


export function locationPurpose(location: LocationId): string {
  return LOCATION_PURPOSE[location] ?? '';
}


export function locationFor(role: Role): LocationId {
  return ROSTER[role].location;
}


export function roleFunction(role: Role): string {
  return locationPurpose(locationFor(role));
}
