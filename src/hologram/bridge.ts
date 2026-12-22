// Minimal client for Looking Glass Bridge, the desktop app that knows which
// holographic displays are attached and how each one's lens is calibrated.

const URL_BASE = 'http://localhost:33334/';

export type HologramDisplay = {
  serial: string;
  /** Panel size in physical pixels and position on the desktop. */
  width: number; height: number; x: number; y: number;
  /** Lens pitch, tilt and centre in screen-UV units, ready for the shader. */
  pitch: number; tilt: number; center: number; subpixel: number; invert: boolean;
  /** Views are drawn as tiles of one large texture, the "quilt". */
  quilt: { width: number; height: number; columns: number; rows: number };
};

type Value<T> = { value: T };
type Device = {
  calibration: Value<string>;
  defaultQuilt: Value<string>;
  windowCoords: Value<{ x: number; y: number }>;
};

async function call(endpoint: string, body: object): Promise<any> {
  const res = await fetch(URL_BASE + endpoint, {
    method: 'PUT', body: JSON.stringify(body), signal: AbortSignal.timeout(3000),
  });
  return (await res.json()).payload?.value;
}

/** Turn Bridge's device record into display numbers; null for ordinary monitors. */
export function parseDevice(device: Device): HologramDisplay | null {
  if (!device.calibration.value) return null;
  const c = JSON.parse(device.calibration.value) as Record<string, Value<number>> & { serial: string };
  const q = JSON.parse(device.defaultQuilt.value) as { quiltX: number; quiltY: number; tileX: number; tileY: number };
  const width = c.screenW.value, height = c.screenH.value, slope = c.slope.value;
  const flip = c.flipImageX?.value ? -1 : 1;
  return {
    serial: c.serial, width, height,
    x: device.windowCoords.value.x, y: device.windowCoords.value.y,
    pitch: c.pitch.value * width / c.DPI.value * Math.cos(Math.atan(1 / slope)),
    tilt: height / (width * slope) * flip,
    center: c.center.value,
    subpixel: flip / (width * 3),
    invert: c.invView.value !== 0,
    quilt: { width: q.quiltX, height: q.quiltY, columns: q.tileX, rows: q.tileY },
  };
}

export type Bridge = {
  display: HologramDisplay;
  /** Bridge's own always-on-top window would cover ours; hide or restore it. */
  showWindow(visible: boolean): Promise<void>;
};

export async function connectBridge(): Promise<Bridge> {
  let devices: Record<string, Value<Device>>;
  let orchestration: string;
  try {
    orchestration = await call('enter_orchestration', { name: 'default' });
    devices = await call('available_output_devices', { orchestration });
  } catch {
    throw new Error('Looking Glass Bridge is not running');
  }
  const display = Object.values(devices ?? {}).map((d) => parseDevice(d.value)).find((d) => d !== null);
  if (!display) throw new Error('No Looking Glass display is attached');
  return {
    display,
    async showWindow(visible) {
      await call('show_window', { orchestration, show_window: visible, head_index: -1 }).catch(() => { /* cosmetic */ });
    },
  };
}
