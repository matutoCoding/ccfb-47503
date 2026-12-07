// 轨道相机:左键拖动旋转,滚轮缩放,右键平移
import { mat4LookAt, mat4Perspective, type Mat4, type Vec3 } from './mat4';

export class OrbitCamera {
  target: Vec3;
  yaw = 0.7;
  pitch = 0.78;
  distance = 340;
  fov = (55 * Math.PI) / 180;
  near = 1;
  far = 5000;
  pan: Vec3 = [0, 0, 0];

  private el: HTMLElement;
  private dragging: 0 | 1 | 2 = 0;
  private lastX = 0;
  private lastY = 0;

  constructor(el: HTMLElement, target: Vec3) {
    this.el = el;
    this.target = target;
    el.style.touchAction = 'none';
    el.addEventListener('pointerdown', this.onDown);
    window.addEventListener('pointermove', this.onMove);
    window.addEventListener('pointerup', this.onUp);
    el.addEventListener('wheel', this.onWheel, { passive: false });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  dispose(): void {
    this.el.removeEventListener('pointerdown', this.onDown);
    window.removeEventListener('pointermove', this.onMove);
    window.removeEventListener('pointerup', this.onUp);
    this.el.removeEventListener('wheel', this.onWheel);
  }

  private onDown = (e: PointerEvent) => {
    this.dragging = (e.button === 2 ? 2 : 1) as 0 | 1 | 2;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
  };
  private onUp = () => {
    this.dragging = 0;
  };
  private onMove = (e: PointerEvent) => {
    if (!this.dragging) return;
    const dx = e.clientX - this.lastX;
    const dy = e.clientY - this.lastY;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    if (this.dragging === 1) {
      this.yaw -= dx * 0.006;
      this.pitch = Math.max(0.12, Math.min(1.45, this.pitch + dy * 0.005));
    } else {
      const scale = this.distance * 0.0016;
      const fx = -Math.sin(this.yaw);
      const fz = -Math.cos(this.yaw);
      const rx = Math.cos(this.yaw);
      const rz = -Math.sin(this.yaw);
      this.pan[0] += (fx * -dy * 0.8 + rx * dx) * scale;
      this.pan[2] += (fz * -dy * 0.8 + rz * dx) * scale;
    }
  };
  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    this.distance = Math.max(60, Math.min(1400, this.distance * (1 + Math.sign(e.deltaY) * 0.1)));
  };

  eye(): Vec3 {
    const cp = Math.cos(this.pitch);
    const t: Vec3 = [this.target[0] + this.pan[0], this.target[1] + this.pan[1], this.target[2] + this.pan[2]];
    return [
      t[0] + this.distance * cp * Math.sin(this.yaw),
      t[1] + this.distance * Math.sin(this.pitch),
      t[2] + this.distance * cp * Math.cos(this.yaw),
    ];
  }

  view(): Mat4 {
    return mat4LookAt(this.eye(), [
      this.target[0] + this.pan[0],
      this.target[1] + this.pan[1],
      this.target[2] + this.pan[2],
    ], [0, 1, 0]);
  }

  proj(aspect: number): Mat4 {
    return mat4Perspective(this.fov, aspect, this.near, this.far);
  }
}
