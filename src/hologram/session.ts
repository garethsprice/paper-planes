// Turns Looking Glass output on and off. The renderer code loads on demand,
// so nobody without the display pays for it. `npm run lookingglass` opens the
// app with `?lookingglass`: start straight away, and leave placing the window
// to the launcher instead of asking for permission to do it here.

import type * as THREE from 'three';
import type { RenderPipeline } from '../render/pipeline.ts';
import { resizePipeline } from '../render/pipeline.ts';
import type { StereoState } from '../render/stereo.ts';

export type HologramDeps = {
  pipeline: RenderPipeline;
  scene: THREE.Scene;
  button: HTMLButtonElement;
  stereo: StereoState;
  setStereo: (on: boolean) => void;
  statusEl: HTMLElement;
};

export function installHologram({ pipeline, scene, button, stereo, setStereo, statusEl }: HologramDeps): void {
  const launched = new URLSearchParams(location.search).has('lookingglass');
  const showState = (on: boolean) => {
    button.classList.toggle('on', on);
    button.setAttribute('aria-pressed', String(on));
  };
  async function start(): Promise<void> {
    button.disabled = true;
    try {
      if (pipeline.renderer.xr.isPresenting) throw new Error('Leave VR first');
      const { startHologram } = await import('./output.ts');
      if (stereo.enabled) setStereo(false);
      pipeline.hologram = await startHologram(pipeline.renderer, scene, {
        askPlacement: !launched,
        onStop() {
          pipeline.hologram = null;
          resizePipeline(pipeline, window.innerWidth, window.innerHeight);
          showState(false);
          statusEl.textContent = 'Looking Glass off';
        },
      });
      showState(true);
      statusEl.textContent = `Looking Glass on · ${pipeline.hologram.display.serial}`;
    } catch (error) {
      statusEl.textContent = `Looking Glass: ${(error as Error).message}`;
    } finally {
      button.disabled = false;
    }
  }
  button.addEventListener('click', () => {
    if (pipeline.hologram) pipeline.hologram.stop();
    else void start();
  });
  if (launched) void start();
}
