// The shapes the parts of the 3D world are handed by the game. Types only.

import type * as THREE from 'three';
import type { Ascent } from '../ascent.ts';
import type { keyInWorld, Layout } from '../layout.ts';
import type { Target } from '../level.ts';
import type { Phase } from '../run.ts';

/** What a part of the world is built from. */
export interface Stage {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  layout: Layout;
}

/** Where a key sits in the world at shoot range, and how big it is there. */
export type KeyBox = ReturnType<typeof keyInWorld>;

/** One ship of the convoy this frame. */
export interface Ship extends Target, KeyBox {
  /** Places behind shoot range. */
  ahead: number;
  depth: number;
  /** Its finger's colour, and the colour it is drawn in. */
  color: number;
  shown: number;
  inRange: boolean;
}

/** How the game stands this frame. */
export interface FrameState {
  speed: number;
  heat: number;
  lean: number;
  phase: Phase;
  calm: boolean;
  /** A finger colour as it is drawn right now. */
  paint(hex: number): number;
  /** How lit the keyboard is, from 1 to 0. */
  legend: number;
  ascent: Ascent;
}

/** One uniform, by the value it holds. */
export type Value<T = number> = THREE.IUniform<T>;

/** A shader material whose uniforms are known by name: three's own type takes any name and value. */
export interface ShaderOf<U extends Record<string, THREE.IUniform>> extends THREE.ShaderMaterial {
  uniforms: U;
}
