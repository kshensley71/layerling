import Module, { type ManifoldToplevel } from "manifold-3d";
import { beforeAll, describe, expect, it } from "vitest";
import {
  bendMesh,
  defaultBendAxis,
  defaultBendDirection,
  estimateBendRadius,
  validBendDirections,
  type BendAxis,
  type BendMeshInput,
} from "@/lib/bendObject";
import { solidBendBender } from "@/lib/bendObjectSolid";
import { validateClosedSolidTriangleSoup } from "@/lib/svgImport";

let runtime: ManifoldToplevel;
beforeAll(async () => {
  runtime = await Module();
  runtime.setup();
});

/** Closed box in world space, faces wound outward. */
function makeBox(
  width: number,
  height: number,
  depth: number,
  at = { x: 0, y: 0, z: 0 },
): BendMeshInput {
  const [x0, x1] = [at.x - width / 2, at.x + width / 2];
  const [y0, y1] = [at.y, at.y + height];
  const [z0, z1] = [at.z - depth / 2, at.z + depth / 2];
  const vertices: BendMeshInput["vertices"] = [
    [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1],
    [x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1],
  ];
  const faces: BendMeshInput["faces"] = [
    [0, 1, 2], [0, 2, 3], // bottom (-y)
    [4, 6, 5], [4, 7, 6], // top (+y)
    [0, 4, 5], [0, 5, 1], // back (-z)
    [3, 2, 6], [3, 6, 7], // front (+z)
    [0, 3, 7], [0, 7, 4], // left (-x)
    [1, 5, 6], [1, 6, 2], // right (+x)
  ];
  return { vertices, faces };
}

function signedVolume(positions: number[]) {
  let volume = 0;
  for (let i = 0; i < positions.length; i += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = positions.slice(i, i + 9);
    volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
  }
  return volume;
}

function openEdges(positions: number[]) {
  const point = (at: number) => `${positions[at].toFixed(5)},${positions[at + 1].toFixed(5)},${positions[at + 2].toFixed(5)}`;
  const count = new Map<string, number>();
  for (let i = 0; i < positions.length; i += 9) {
    const corners = [point(i), point(i + 3), point(i + 6)];
    corners.forEach((corner, index) => {
      const key = [corner, corners[(index + 1) % 3]].sort().join("|");
      count.set(key, (count.get(key) ?? 0) + 1);
    });
  }
  return [...count.values()].filter((value) => value !== 2).length;
}

function worldPositionsOf(result: { positions: number[]; worldCenter: { x: number; z: number }; worldBottom: number }) {
  const out = new Array<number>(result.positions.length);
  for (let i = 0; i < result.positions.length; i += 3) {
    out[i] = result.positions[i] + result.worldCenter.x;
    out[i + 1] = result.positions[i + 1] + result.worldBottom;
    out[i + 2] = result.positions[i + 2] + result.worldCenter.z;
  }
  return out;
}

function meshOf(solid: InstanceType<ManifoldToplevel["Manifold"]>): BendMeshInput {
  const mesh = solid.getMesh();
  const vertices: BendMeshInput["vertices"] = [];
  for (let index = 0; index < mesh.vertProperties.length; index += mesh.numProp) {
    vertices.push([mesh.vertProperties[index], mesh.vertProperties[index + 1], mesh.vertProperties[index + 2]]);
  }
  const faces: BendMeshInput["faces"] = [];
  for (let index = 0; index < mesh.triVerts.length; index += 3) {
    faces.push([mesh.triVerts[index], mesh.triVerts[index + 1], mesh.triVerts[index + 2]]);
  }
  return { vertices, faces };
}

describe("bendObject geometry engine", () => {
  it("preserves closure, positive volume, and outward normals across all 6 axis-direction pairs and both signs", () => {
    const pairs: Array<[BendAxis, BendAxis]> = [
      ["x", "y"], ["x", "z"],
      ["z", "y"], ["z", "x"],
      ["y", "x"], ["y", "z"],
    ];
    for (const [axis, direction] of pairs) {
      for (const angle of [90, -90, 180]) {
        // Long along `axis`, thin along `direction`.
        const width = axis === "x" ? 80 : direction === "x" ? 4 : 16;
        const height = axis === "y" ? 80 : direction === "y" ? 4 : 16;
        const depth = axis === "z" ? 80 : direction === "z" ? 4 : 16;
        const box = makeBox(width, height, depth, { x: 10, y: 2, z: -5 });
        const expectedVolume = width * height * depth;

        const tri = bendMesh(box, { axis, direction, angle });
        if ("error" in tri) throw new Error(`${axis}->${direction} ${angle}: ${tri.error}`);
        expect(() => validateClosedSolidTriangleSoup(tri.positions, "bent-tri")).not.toThrow();
        expect(openEdges(tri.positions)).toBe(0);
        expect(signedVolume(tri.positions)).toBeGreaterThan(0);
        // Neutral axis at midpoint preserves volume closely for a symmetric cross-section.
        expect(Math.abs(signedVolume(tri.positions) / expectedVolume - 1)).toBeLessThan(1e-2);

        const solid = bendMesh(box, { axis, direction, angle }, solidBendBender(runtime));
        if ("error" in solid) throw new Error(`${axis}->${direction} ${angle} solid: ${solid.error}`);
        expect(openEdges(solid.positions)).toBe(0);
        expect(signedVolume(solid.positions)).toBeGreaterThan(0);
        expect(Math.abs(signedVolume(solid.positions) / signedVolume(tri.positions) - 1)).toBeLessThan(1e-3);
        expect(Math.abs(solid.width - tri.width)).toBeLessThan(1e-3);
        expect(Math.abs(solid.depth - tri.depth)).toBeLessThan(1e-3);
        expect(Math.abs(solid.height - tri.height)).toBeLessThan(1e-3);
      }
    }
  });

  it("bends a horizontal bar upward (+90°) and downward (-90°) keeping the bottom at y = 0 for +90° center anchor", () => {
    const bar = makeBox(100, 4, 20, { x: 0, y: 0, z: 0 });
    const up = bendMesh(bar, { axis: "x", direction: "y", angle: 90, anchor: "center" });
    if ("error" in up) throw new Error(up.error);
    expect(up.worldBottom).toBeCloseTo(0, 5);
    expect(up.depth).toBeCloseTo(20, 5);
    expect(up.height).toBeGreaterThan(15);
    expect(up.width).toBeLessThan(100);
    // Neutral radius R = 100 / (pi/2) ≈ 63.662, inner = R - 2 ≈ 61.662
    expect(up.neutralRadius).toBeCloseTo(200 / Math.PI, 4);
    expect(up.innerRadius).toBeCloseTo(200 / Math.PI - 2, 4);

    const down = bendMesh(bar, { axis: "x", direction: "y", angle: -90, anchor: "center" });
    if ("error" in down) throw new Error(down.error);
    // Downward bend keeps the top center at y = 4 while curling ends below y = 0.
    expect(down.worldBottom + down.height).toBeCloseTo(4, 5);
    expect(down.worldBottom).toBeLessThan(-10);
  });

  it("keeps straight legs rigid and exact on a partial bend region (L-bracket with start anchor)", () => {
    const bar = makeBox(100, 4, 16, { x: 0, y: 0, z: 0 });
    const result = bendMesh(
      bar,
      { axis: "x", direction: "y", angle: 90, anchor: "start", regionStart: 0.4, regionEnd: 0.6 },
      solidBendBender(runtime),
    );
    if ("error" in result) throw new Error(result.error);
    expect(openEdges(result.positions)).toBe(0);
    expect(Math.abs(signedVolume(result.positions) / (100 * 4 * 16) - 1)).toBeLessThan(1e-2);

    // Start anchor at x = -50 + 40 = -10: everything in [-50, -10] stays flat on y in [0, 4]!
    const world = worldPositionsOf(result);
    let minX = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < world.length; i += 3) {
      if (world[i] < minX) minX = world[i];
      if (world[i] > maxX) maxX = world[i];
      if (world[i + 1] > maxY) maxY = world[i + 1];
      if (world[i] < -10.5) {
        expect(world[i + 1]).toBeGreaterThanOrEqual(-1e-4);
        expect(world[i + 1]).toBeLessThanOrEqual(4 + 1e-4);
      }
    }
    expect(minX).toBeCloseTo(-50, 4);
    // Bent leg turns straight upward: arc radius R = 20 / (pi/2) ≈ 12.732, outer x = -10 + R + 2 ≈ 4.732.
    const R = 20 / (Math.PI / 2);
    expect(maxX).toBeCloseTo(-10 + R + 2, 2);
    // Top of vertical leg: y = 2 + R + 40 (remaining 40 mm straight leg!).
    expect(maxY).toBeCloseTo(2 + R + 40, 2);
  });

  it("pins the far end when anchor is end", () => {
    const bar = makeBox(100, 4, 16, { x: 0, y: 0, z: 0 });
    const result = bendMesh(bar, { axis: "x", direction: "y", angle: 90, anchor: "end", regionStart: 0.3, regionEnd: 0.5 });
    if ("error" in result) throw new Error(result.error);
    const world = worldPositionsOf(result);
    let maxX = -Infinity;
    for (let i = 0; i < world.length; i += 3) {
      if (world[i] > maxX) maxX = world[i];
      if (world[i] > 0.5) {
        expect(world[i + 1]).toBeGreaterThanOrEqual(-1e-4);
        expect(world[i + 1]).toBeLessThanOrEqual(4 + 1e-4);
      }
    }
    expect(maxX).toBeCloseTo(50, 4);
  });

  it("joins a full 360° bend over the whole span into a single closed ring in the solid kernel", () => {
    const bar = makeBox(100, 4, 12, { x: 0, y: 0, z: 0 });
    const ring = bendMesh(bar, { axis: "x", direction: "y", angle: 360 }, solidBendBender(runtime));
    if ("error" in ring) throw new Error(ring.error);
    expect(openEdges(ring.positions)).toBe(0);
    const mesh = new runtime.Mesh({
      numProp: 3,
      vertProperties: Float32Array.from(ring.positions),
      triVerts: Uint32Array.from({ length: ring.positions.length / 3 }, (_, index) => index),
    });
    mesh.merge();
    const solid = runtime.Manifold.ofMesh(mesh);
    expect(solid.decompose().length).toBe(1);
    expect(solid.genus()).toBe(1);
    solid.delete();
  });

  it("preserves a hollow interior cavity cleanly without stray internal partition shells", () => {
    const outer = runtime.Manifold.cube([80, 10, 16], true);
    const inner = runtime.Manifold.cube([60, 4, 10], true);
    const hollow = outer.subtract(inner);
    const bent = bendMesh(meshOf(hollow), { axis: "x", direction: "y", angle: 90 }, solidBendBender(runtime));
    outer.delete();
    inner.delete();
    hollow.delete();
    if ("error" in bent) throw new Error(bent.error);
    expect(openEdges(bent.positions)).toBe(0);
    expect(Math.abs(signedVolume(bent.positions) / (80 * 10 * 16 - 60 * 4 * 10) - 1)).toBeLessThan(1e-2);
  });

  it("falls back to triangle-by-triangle slicing for an open mesh", () => {
    const box = makeBox(60, 4, 12);
    const open: BendMeshInput = { vertices: box.vertices, faces: box.faces.slice(2) };
    const withoutSolid = bendMesh(open, { axis: "x", direction: "y", angle: 90 });
    const withSolid = bendMesh(open, { axis: "x", direction: "y", angle: 90 }, solidBendBender(runtime));
    if ("error" in withoutSolid || "error" in withSolid) throw new Error("expected fallback result");
    expect(withSolid.positions).toEqual(withoutSolid.positions);
  });

  it("reports clean validation errors for invalid inputs and bends too tight for thickness", () => {
    const bar = makeBox(40, 20, 10);
    expect(bendMesh({ vertices: [], faces: [] }, { axis: "x", direction: "y", angle: 90 })).toEqual({ error: "empty" });
    expect(bendMesh(bar, { axis: "x", direction: "x", angle: 90 })).toEqual({ error: "invalidAxis" });
    expect(bendMesh(bar, { axis: "x", direction: "y", angle: 0 })).toEqual({ error: "zeroAngle" });
    expect(bendMesh(bar, { axis: "x", direction: "y", angle: 400 })).toEqual({ error: "invalidAngle" });
    expect(bendMesh(bar, { axis: "x", direction: "y", angle: 90, regionStart: 0.7, regionEnd: 0.5 })).toEqual({ error: "invalidRegion" });
    // Thickness 20 mm (half = 10 mm) bent 180° over 20 mm -> R = 20 / pi ≈ 6.37 < 10 -> tooTight!
    expect(bendMesh(bar, { axis: "x", direction: "y", angle: 180, regionStart: 0.25, regionEnd: 0.75 })).toEqual({ error: "tooTight" });
  });

  it("estimates bend radius and picks sensible defaults", () => {
    expect(defaultBendAxis({ width: 100, depth: 20, height: 4 })).toBe("x");
    expect(defaultBendAxis({ width: 20, depth: 100, height: 4 })).toBe("z");
    expect(defaultBendAxis({ width: 10, depth: 10, height: 80 })).toBe("y");
    expect(defaultBendDirection("x")).toBe("y");
    expect(defaultBendDirection("z")).toBe("y");
    expect(defaultBendDirection("y")).toBe("x");
    expect(validBendDirections("x")).toEqual(["y", "z"]);
    expect(validBendDirections("z")).toEqual(["y", "x"]);
    expect(validBendDirections("y")).toEqual(["x", "z"]);

    const info = estimateBendRadius(
      { minX: -50, maxX: 50, minY: 0, maxY: 4, minZ: -10, maxZ: 10 },
      { axis: "x", direction: "y", angle: 90, regionStart: 0, regionEnd: 1 },
    );
    expect(info).not.toBeNull();
    expect(info!.tooTight).toBe(false);
    expect(info!.innerRadius).toBeCloseTo(200 / Math.PI - 2, 4);

    const tight = estimateBendRadius(
      { minX: -20, maxX: 20, minY: 0, maxY: 20, minZ: -5, maxZ: 5 },
      { axis: "x", direction: "y", angle: 180, regionStart: 0.25, regionEnd: 0.75 },
    );
    expect(tight?.tooTight).toBe(true);
  });
});
