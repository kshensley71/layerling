import type { ManifoldToplevel } from "manifold-3d";
import type { BendSolidBender } from "@/lib/bendObject";
import { disposeManifold, meshDataToManifoldMesh } from "@/lib/editorBooleans";
import { unionSplitManifoldComponents } from "@/lib/manifoldSplit";

type Solid = InstanceType<ManifoldToplevel["Manifold"]>;

/** Maximum vertex-merge tolerance when simplifying the joined bent strips. */
const MAX_TOLERANCE_MM = 2e-4;
const TOLERANCE_PER_RADIUS = 1e-5;
/** Maximum allowed relative volume drift between sum of bent strips and final joined solid. */
const MAX_VOLUME_CHANGE = 1e-3;

/**
 * Bends a closed solid strip by strip using Manifold: splits along the cut planes by binary
 * halving, warps each strip smoothly, joins them back together, and removes any zero-volume
 * internal partition shells. Mirrors cylinderWrapSolid.ts so complex bodies with holes or cutouts
 * stay watertight with compact triangle counts. Returns null when the input mesh is open or
 * fails validation, falling back to exact triangle-by-triangle plane slicing in bendObject.ts.
 */
export function solidBendBender(runtime: ManifoldToplevel): BendSolidBender {
  return ({ vertices, faces, cuts, luStart, step, segments, innerRadius, bend, fullCircle }) => {
    const created: unknown[] = [];
    const keep = <T>(value: T) => {
      created.push(value);
      return value;
    };
    try {
      const source = keep(meshDataToManifoldMesh(runtime, { name: "bent", vertices, faces }));
      source.tolerance = 0;
      const raw = keep(runtime.Manifold.ofMesh(source));
      if (raw.status() !== "NoError" || raw.isEmpty()) return null;

      // Normalize overlapping components of a plain group only if unioning actually removes overlap volume.
      const normalized = unionSplitManifoldComponents(runtime, raw);
      normalized.created.forEach(keep);
      const merged = normalized.solid;
      const rawVolume = raw.volume();
      const flat =
        merged && merged !== raw && merged.status() === "NoError" && !merged.isEmpty() && rawVolume - merged.volume() > Math.abs(rawVolume) * 1e-9
          ? merged
          : raw;

      const strips: Solid[] = [];
      const halve = (body: Solid, from: number, to: number) => {
        if (body.isEmpty()) return;
        if (from > to) {
          strips.push(body);
          return;
        }
        const middle = Math.floor((from + to) / 2);
        const [above, below] = body.splitByPlane([1, 0, 0], cuts[middle]);
        keep(above);
        keep(below);
        halve(below, from, middle - 1);
        halve(above, middle + 1, to);
      };
      halve(flat, 0, cuts.length - 1);
      if (!strips.length) return null;

      // Snap vertices lying on a cut plane onto the exact cut coordinate so adjacent strips match seamlessly.
      const snap = Math.min(1e-5, step * 1e-3);
      const bent = strips.map((strip) => keep(strip.warp((point) => {
        let u = point[0];
        if (step > 0) {
          const k = Math.round((u - luStart) / step);
          if (k >= 0 && k <= segments) {
            const cut = luStart + k * step;
            if (Math.abs(u - cut) < snap) u = cut;
          }
        }
        const [x, y, z] = bend([u, point[1], point[2]]);
        point[0] = x;
        point[1] = y;
        point[2] = z;
      })));

      let volume = bent.reduce((sum, strip) => sum + strip.volume(), 0);
      if (fullCircle && bent.length > 3) {
        const head = keep(runtime.Manifold.union(bent.slice(0, 2)));
        const tail = keep(runtime.Manifold.union(bent.slice(-2)));
        volume -= keep(head.intersect(tail)).volume();
      }

      const joined = bent.length === 1 ? bent[0] : keep(runtime.Manifold.union(bent));
      const body = keep(joined.simplify(Math.min(MAX_TOLERANCE_MM, Math.max(0.1, innerRadius) * TOLERANCE_PER_RADIUS)));
      if (body.status() !== "NoError" || body.isEmpty() || !(volume > 0) || Math.abs(body.volume() - volume) > volume * MAX_VOLUME_CHANGE) {
        return null;
      }

      // Filter out zero-volume coplanar partition shells while keeping negative-volume interior cavities.
      const parts = body.decompose();
      parts.forEach(keep);
      const least = volume * 1e-9;
      const real = parts.filter((part) => Math.abs(part.volume()) > least);
      const shells = real.length > 0 && real.length < parts.length ? real : [body];

      const positions: number[] = [];
      for (const shell of shells) {
        const { vertProperties, triVerts, numProp } = shell.getMesh();
        for (let index = 0; index < triVerts.length; index += 1) {
          const at = triVerts[index] * numProp;
          positions.push(vertProperties[at], vertProperties[at + 1], vertProperties[at + 2]);
        }
      }
      return positions;
    } catch {
      return null;
    } finally {
      [...new Set(created)].reverse().forEach(disposeManifold);
    }
  };
}
