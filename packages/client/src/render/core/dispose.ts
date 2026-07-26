import type { BufferGeometry, Material, Mesh, Object3D, Scene, WebGLRenderer } from "three";

/** Dispose an object's geometry and material(s), if it has them. */
export function disposeObject3D(obj: Object3D): void {
  const mesh = obj as Partial<Mesh> & Object3D;
  (mesh.geometry as BufferGeometry | undefined)?.dispose?.();
  if (mesh.material) {
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) (m as Material).dispose?.();
  }
}

/**
 * Full WebGL teardown: traverse and dispose the scene tree, dispose the renderer,
 * then force a context loss and detach the canvas.
 *
 * The forced context loss is the important part. Browsers allow only a handful of
 * live WebGL contexts, and without this every hot reload or route change leaks
 * one — after a few edits the canvas simply stops drawing. Ported verbatim from
 * the predecessor, which learned this the hard way.
 */
export function disposeScene(scene: Scene, renderer: WebGLRenderer | undefined): void {
  scene.traverse((o) => disposeObject3D(o));
  renderer?.dispose();
  renderer?.forceContextLoss();
  renderer?.domElement.remove();
}
