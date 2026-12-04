// Renderer abstraction: TownRenderer interface and factory choosing the 3D or static renderer based on WebGL2 support and motion preference.


import type { Activity, LocationId, Role, TownState } from './town-model';
import { ACTIVITY_WORDS } from './town-model';
import { create3DRenderer } from './town-renderer-3d';
import { createStaticRenderer } from './town-renderer-static';
import { createV2Renderer } from './town-renderer-v2';

export type RendererKind = '3d' | 'static';


export interface RendererPoint {
  role: Role;
  x: number;
  y: number;

  headX?: number;
  headY?: number;
  state: string;
  location: LocationId;
}

export interface TownRenderer {
  readonly kind: RendererKind;

  applyState(state: TownState): void;

  setMotion(on: boolean): void;

  resize(): void;

  focusRoom?(roomKey: string): void;

  overview?(): void;

  positions(): RendererPoint[];

  frames(): number;

  destroy(): void;
}


export const DESIGN = { width: 800, height: 425 } as const;

export function stateWordFor(activity: Activity): string {
  return activity === 'unknown' ? 'Status unknown' : ACTIVITY_WORDS[activity];
}

export function mountInto(host: HTMLElement, element: Element, marker: string): void {
  host.querySelectorAll(`:scope > [${marker}]`).forEach(stale => {
    if (stale !== element) stale.remove();
  });
  element.setAttribute(marker, '');
  host.append(element);
}

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}


export function supportsWebGL2(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('webgl2');

    if (context && typeof (context as WebGL2RenderingContext).getExtension === 'function') {
      (context as WebGL2RenderingContext).getExtension('WEBGL_lose_context')?.loseContext();
    }
    return !!context;
  } catch {
    return false;
  }
}

export function createTownRenderer(host: HTMLElement, opts: { motion: boolean }): TownRenderer {
  if (supportsWebGL2()) {
    try {
      return createV2Renderer(host, opts);
    } catch (error) {
      console.warn('town: v2 renderer unavailable, falling back', error);
    }
    try {
      return create3DRenderer(host, opts);
    } catch (error) {
      console.warn('town: 3D renderer unavailable, using the static view', error);
    }
  }
  return createStaticRenderer(host, opts);
}
