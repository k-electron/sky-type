import * as THREE from 'three';

/** Ring buffer of instances. `spec` is attribute name -> size. */
export class Pool<Name extends string> {
  // `declare`: the constructor assigns these, and a plain field would define each as undefined first.
  declare count: number;
  declare next: number;
  declare first: number;
  declare wrote: number;
  declare geo: THREE.InstancedBufferGeometry;
  declare a: Record<Name, THREE.InstancedBufferAttribute>;
  declare list: THREE.InstancedBufferAttribute[];
  declare mesh: THREE.Mesh;
  declare until: number;

  constructor(
    scene: THREE.Object3D,
    base: THREE.BufferGeometry,
    count: number,
    spec: Record<Name, number>,
    material: THREE.Material,
    order: number,
  ) {
    this.count = count;
    this.next = 0;
    this.first = Infinity;
    this.wrote = 0;
    this.geo = new THREE.InstancedBufferGeometry();
    this.geo.index = base.index;
    for (const k in base.attributes) this.geo.setAttribute(k, base.attributes[k]);
    this.geo.instanceCount = count;
    this.a = {} as Record<Name, THREE.InstancedBufferAttribute>; // one for each name in spec
    this.list = [];
    for (const [name, size] of Object.entries<number>(spec)) {
      const at = new THREE.InstancedBufferAttribute(new Float32Array(count * size), size);
      at.setUsage(THREE.DynamicDrawUsage);
      if (name === 'aLife') for (let i = 0; i < count; i++) at.array[i * size] = -1e3; // long dead
      if (name === 'aLife') for (let i = 0; i < count; i++) at.array[i * size + 1] = 1;
      this.geo.setAttribute(name, at);
      this.a[name as Name] = at;
      this.list.push(at);
    }
    this.mesh = new THREE.Mesh(this.geo, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = order;
    this.until = 0;
    scene.add(this.mesh);
  }

  take(diesAt: number) {
    const i = this.next;
    this.next = (i + 1) % this.count;
    this.wrote++;
    this.until = Math.max(this.until, diesAt);
    return i;
  }

  flush(now: number) {
    this.mesh.visible = now < this.until;
    if (!this.wrote) return;
    const n = Math.min(this.wrote, this.count);
    const start = (this.next - n + this.count) % this.count;
    for (const at of this.list) {
      at.clearUpdateRanges();
      const head = Math.min(n, this.count - start);
      at.addUpdateRange(start * at.itemSize, head * at.itemSize);
      if (head < n) at.addUpdateRange(0, (n - head) * at.itemSize);
      at.needsUpdate = true;
    }
    this.wrote = 0;
  }
}
