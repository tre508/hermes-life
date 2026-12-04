// Tests HA-017 facility framing at measured aspects without cropping, and HA-035 screen-space constant name plates with a HUD toggle.


import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

import {
    frameBounds, GRID_AZIMUTH, FOCUS_AZIMUTH, OVERVIEW_AZIMUTH,
    OVERVIEW_ELEVATION, OVERVIEW_MARGIN,
    type Bounds, type CameraPose, type Vec3,
} from '../src/town-camera.ts';
import { ROOMS, facilityBounds } from '../src/town-renderer-v2.ts';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '..', 'src');
const v2 = readFileSync(join(src, 'town-renderer-v2.ts'), 'utf8');
const residents = readFileSync(join(src, 'town-world', 'residents.ts'), 'utf8');

const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: Vec3, b: Vec3): Vec3 =>
    ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const norm = (v: Vec3): Vec3 => {
    const l = Math.hypot(v.x, v.y, v.z) || 1;
    return { x: v.x / l, y: v.y / l, z: v.z / l };
};

function projectFill(bounds: Bounds, pose: CameraPose, aspect: number): { h: number; v: number } {
    const tanY = Math.tan(pose.fov * Math.PI / 180 / 2);
    const tanX = tanY * aspect;
    const toCam = { x: pose.position.x - pose.target.x, y: pose.position.y - pose.target.y, z: pose.position.z - pose.target.z };
    const dist = Math.hypot(toCam.x, toCam.y, toCam.z);
    const dir = norm(toCam);
    const fwd = { x: -dir.x, y: -dir.y, z: -dir.z };
    let right = cross(fwd, { x: 0, y: 1, z: 0 });
    if (Math.hypot(right.x, right.y, right.z) < 1e-6) right = { x: 1, y: 0, z: 0 };
    right = norm(right);
    const up = norm(cross(right, fwd));

    let h = 0;
    let v = 0;
    for (const x of [bounds.minX, bounds.maxX]) {
        for (const y of [bounds.minY, bounds.maxY]) {
            for (const z of [bounds.minZ, bounds.maxZ]) {
                const r = { x: x - pose.target.x, y: y - pose.target.y, z: z - pose.target.z };
                const depth = dist - dot(r, dir);
                assert.ok(depth > 0, 'corner is in front of the camera');
                h = Math.max(h, Math.abs(dot(r, right)) / (depth * tanX));
                v = Math.max(v, Math.abs(dot(r, up)) / (depth * tanY));
            }
        }
    }
    return { h, v };
}

const FACILITY = facilityBounds(ROOMS);

const ASPECTS: Array<[string, number]> = [
    ['16:9', 16 / 9], ['21:9', 21 / 9], ['2.6', 2.6], ['2.85', 2.85],
];

const overviewFill = (aspect: number): { h: number; v: number } =>
    projectFill(FACILITY, frameBounds(FACILITY, {
        aspect, margin: OVERVIEW_MARGIN, elevationDeg: OVERVIEW_ELEVATION, azimuthDeg: GRID_AZIMUTH,
    }), aspect);

test('HA-017 the facility fills the drawing area at every measured aspect — and never crops', () => {
    const measured: string[] = [];
    for (const [label, aspect] of ASPECTS) {
        const { h, v } = overviewFill(aspect);
        measured.push(`${label} width=${h.toFixed(3)} height=${v.toFixed(3)}`);


        assert.ok(h <= 1 && v <= 1, `${label} fill ${h.toFixed(3)}/${v.toFixed(3)} exceeds 1.0 — cropping`);


        assert.ok(h >= 0.9, `${label} width fill ${h.toFixed(3)} must reach the canvas edges`);


        assert.ok(v >= 0.6, `${label} height fill ${v.toFixed(3)} must stay near full`);
    }
    console.log('HA-017 fill fractions (≤ 1.0, closer to 1 is fuller):', measured.join(' | '));
});

test('HA-017 the pre-fix framing measured — the audited baseline this replaces', () => {


    const old = projectFill(FACILITY, frameBounds(FACILITY, {
        aspect: 2.85, margin: 1.03, elevationDeg: 38, azimuthDeg: -22,
    }), 2.85);
    console.log(`HA-017 baseline 2.85: width=${old.h.toFixed(3)} height=${old.v.toFixed(3)}`);
    assert.ok(old.h <= 0.5, `baseline width fill ${old.h.toFixed(3)} documents the audited ~47%`);
    assert.ok(overviewFill(2.85).h >= 1.8 * old.h, 'the new framing must far exceed the audited baseline');
});

test('HA-017 the overview eye is square to the room grid (the diagonal band stays gone)', () => {


    assert.ok(Math.abs(GRID_AZIMUTH) <= 8, `GRID_AZIMUTH ${GRID_AZIMUTH} must stay on the room grid`);
    assert.ok(Math.abs(FOCUS_AZIMUTH) <= 8, `FOCUS_AZIMUTH ${FOCUS_AZIMUTH} must stay on the room grid`);
    assert.match(v2, /azimuthDeg:\s*GRID_AZIMUTH/);

    assert.equal(OVERVIEW_AZIMUTH, -22);
});

test('HA-017 the canvas takes the full host box — the MAX_ASPECT letterbox is gone', () => {


    assert.ok(!/const MAX_ASPECT|drawW/.test(v2), 'the draw-width cap must be gone: it letterboxed wide viewports');
    assert.match(v2, /canvas\.style\.width = `\$\{width\}px`/, 'the canvas gets the full host width');
    assert.match(v2, /renderer\.setSize\(width, height, true\)/);
});

test('HA-035 name plates are screen-space constant size above the residents', () => {

    assert.match(residents, /export function namePlate\(/);
    assert.match(residents, /sizeAttenuation:\s*false/, 'the plate must be screen-space constant size');
    assert.match(residents, /sprite\.renderOrder = 3/);

    assert.match(v2, /namePlate\(track, ROSTER\[role\]\.name, FIGURE_SCALE\)/);
    assert.match(v2, /plate\.position\.set\(0, 2\.35, 0\)/, 'the plate floats above the head and badge');
});

test('HA-035 name plates toggle from the existing HUD', () => {


    assert.match(v2, /document\.querySelector<HTMLElement>\('\.town-hud'\)/);
    assert.match(v2, /labelsButton\.id = 'town-labels'/);
    assert.match(v2, /'hermes-life-town-labels'/);
    assert.match(v2, /figure\.plate\.visible = platesVisible/);
});
