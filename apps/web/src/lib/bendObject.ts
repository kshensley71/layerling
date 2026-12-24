/**
 * Bending a 3D body along an axis into a circular arc: any solid, group, text or mesh can be
 * bent through an angle (-360° to +360°) along X, Y (depth/Z) or Z (height/Y), curving toward
 * either perpendicular axis, over the full body or a chosen bend region with straight ends.
 *
 * Like cylinderWrap.ts, the bend only varies along the spine axis inside the bend region, so
 * the mesh is first sliced by planes perpendicular to the spine every few degrees of arc (plus
 * exact cuts at the start and end of a partial bend region). Straight sections outside the bend
 * region move rigidly with zero distortion. When the solid kernel is available, bendObjectSolid.ts
 * slices and warps the closed body strip by strip to keep triangle counts low and meshes watertight;
 * open meshes fall back to exact shared-edge triangle plane slicing here.
 */

export type BendAxis = "x" | "y" | "z";
export type BendAnchor = "center" | "start" | "end";
export type BendVec3 = [number, number, number];
export type BendMeshInput = { vertices: BendVec3[]; faces: [number, number, number][] };

export type BendObjectOptions = {
  /** Axis along the body's length that curves ("x" = left-right, "z" = front-back, "y" = up-down). */
  axis: BendAxis;
  /** Perpendicular axis the bend curves toward (positive angle bends toward +direction, negative toward -direction). */
  direction: BendAxis;
  /** Bend angle in degrees, from -360 to 360 (non-zero). */
  angle: number;
  /** Which part of the bend region stays fixed in place and tangent ("center", "start", or "end"). */
  anchor?: BendAnchor;
  /** Start of the bend region along `axis`, as a fraction 0..1 of the body's span (default 0). */
  regionStart?: number;
  /** End of the bend region along `axis`, as a fraction 0..1 of the body's span (default 1). */
  regionEnd?: number;
  /** Maximum angular step in degrees between cut planes across the bend arc (default BEND_STEP_DEGREES). */
  stepDegrees?: number;
};

/**
 * Solid-kernel bender callback (bendObjectSolid.ts): receives the body in the canonical right-handed
 * bend frame (u along X, bend direction along +Y, bend axis along Z), the sorted cut positions along X,
 * the start/step of the cut grid for vertex snapping, the inner radius, and the point bend function.
 * Returns bent triangle positions in the canonical frame, or null to fall back to triangle-by-triangle slicing.
 */
export type BendSolidBender = (canonical: BendMeshInput & {
  cuts: number[];
  luStart: number;
  step: number;
  segments: number;
  innerRadius: number;
  bend: (point: BendVec3) => BendVec3;
  /** Full 360° bend over the whole span: ends overlap slightly so the solid kernel joins them into one closed ring. */
  fullCircle?: boolean;
}) => number[] | null;

export type BendObjectResult = {
  /** Triangles as a flat list, centred in X and Z with bottom at Y = 0 (ready for importedMesh.positions). */
  positions: number[];
  /** World-space centre of the bent bounding box on the plate (x, z). */
  worldCenter: { x: number; z: number };
  /** World-space bottom (minY) of the bent bounding box. */
  worldBottom: number;
  /** Dimensions of the bent bounding box in mm. */
  width: number;
  depth: number;
  height: number;
  /** Radius of the neutral surface (midline of thickness) in mm. */
  neutralRadius: number;
  /** Radius of the inside of the bend in mm. */
  innerRadius: number;
  /** Radius of the outside of the bend in mm. */
  outerRadius: number;
  /** Length of the bent region along the spine in mm. */
  bendLength: number;
  /** Actual bend angle applied, in degrees. */
  angle: number;
};

export type BendObjectError = "empty" | "invalidAxis" | "zeroAngle" | "invalidAngle" | "invalidRegion" | "tooTight";

/** Angle between adjacent cut planes across the arc. Two degrees keep chords smooth without excessive triangles. */
export const BEND_STEP_DEGREES = 2;
/** Coarser angular step used during interactive preview on heavy meshes so dragging stays responsive. */
export const BEND_PREVIEW_COARSE_STEP_DEGREES = 6;
/** Minimum inner radius (in mm) before the inside of a thick bend pinches or self-intersects. */
export const BEND_MIN_INNER_RADIUS_MM = 1e-3;
/** Fractional length overlap for a full 360° bend so touching ends join cleanly in the solid kernel. */
export const BEND_FULL_CIRCLE_OVERLAP = 1e-4;
const ON_PLANE_EPSILON = 1e-9;

/** Default perpendicular bend direction for a given spine axis. */
export function defaultBendDirection(axis: BendAxis): BendAxis {
  return axis === "y" ? "x" : "y";
}

/** The two perpendicular axes a body can curve toward when bending along `axis`. */
export function validBendDirections(axis: BendAxis): [BendAxis, BendAxis] {
  if (axis === "x") return ["y", "z"];
  if (axis === "z") return ["y", "x"];
  return ["x", "z"];
}

/** Picks the longest horizontal axis ("x" or "z") for a body, falling back to "x". */
export function defaultBendAxis(size: { width: number; depth: number; height: number }): BendAxis {
  if (size.depth > size.width * 1.05 && size.depth >= size.height) return "z";
  if (size.height > Math.max(size.width, size.depth) * 1.5) return "y";
  return "x";
}

function unitAxis(axis: BendAxis): BendVec3 {
  if (axis === "x") return [1, 0, 0];
  if (axis === "y") return [0, 1, 0];
  return [0, 0, 1];
}

function dot(a: BendVec3, b: BendVec3) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: BendVec3, b: BendVec3): BendVec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

/**
 * Estimates the neutral and inner bend radius for a bounding box with the given bend options,
 * useful for displaying live bend radius info in the UI before applying.
 */
export function estimateBendRadius(
  bounds: { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number },
  options: Pick<BendObjectOptions, "axis" | "direction" | "angle" | "regionStart" | "regionEnd">,
): { neutralRadius: number; innerRadius: number; outerRadius: number; bendLength: number; thickness: number; tooTight: boolean } | null {
  if (options.axis === options.direction) return null;
  const absAngle = Math.abs(options.angle);
  if (!Number.isFinite(absAngle) || absAngle < 1e-4 || absAngle > 360) return null;
  const regionStart = options.regionStart ?? 0;
  const regionEnd = options.regionEnd ?? 1;
  if (!(regionStart >= 0 && regionEnd <= 1 && regionEnd - regionStart >= 1e-4)) return null;

  const spanOf = (axis: BendAxis) =>
    axis === "x" ? bounds.maxX - bounds.minX : axis === "y" ? bounds.maxY - bounds.minY : bounds.maxZ - bounds.minZ;
  const spanU = spanOf(options.axis);
  const thickness = spanOf(options.direction);
  if (!(spanU > 1e-6)) return null;

  const bendLength = spanU * (regionEnd - regionStart);
  const isFullCircle = Math.abs(absAngle - 360) <= 1e-3 && regionStart <= 1e-6 && regionEnd >= 1 - 1e-6;
  const effectiveLength = isFullCircle ? bendLength * (1 - BEND_FULL_CIRCLE_OVERLAP) : bendLength;
  const theta = (absAngle * Math.PI) / 180;
  const neutralRadius = effectiveLength / theta;
  const halfThickness = thickness / 2;
  const innerRadius = neutralRadius - halfThickness;
  const outerRadius = neutralRadius + halfThickness;
  return {
    neutralRadius,
    innerRadius,
    outerRadius,
    bendLength,
    thickness,
    tooTight: innerRadius <= BEND_MIN_INNER_RADIUS_MM,
  };
}

export function bendMesh(
  mesh: BendMeshInput,
  options: BendObjectOptions,
  bender?: BendSolidBender,
): BendObjectResult | { error: BendObjectError } {
  if (!mesh.faces.length || !mesh.vertices.length) return { error: "empty" };
  if (options.axis === options.direction) return { error: "invalidAxis" };
  if (!Number.isFinite(options.angle) || Math.abs(options.angle) > 360) return { error: "invalidAngle" };
  const absAngle = Math.abs(options.angle);
  if (absAngle < 1e-4) return { error: "zeroAngle" };

  const regionStart = options.regionStart ?? 0;
  const regionEnd = options.regionEnd ?? 1;
  if (!Number.isFinite(regionStart) || !Number.isFinite(regionEnd) || regionStart < 0 || regionEnd > 1 || regionEnd - regionStart < 1e-4) {
    return { error: "invalidRegion" };
  }
  const anchor: BendAnchor = options.anchor ?? "center";

  // Right-handed orthonormal basis (eU, eV, eW):
  // eU runs along the spine axis; eV points toward the inside of the bend (accounting for angle sign);
  // eW = eU × eV keeps det = +1 so face winding and signed volume are always preserved.
  const sign = options.angle >= 0 ? 1 : -1;
  const eU = unitAxis(options.axis);
  const dirUnit = unitAxis(options.direction);
  const eV: BendVec3 = [dirUnit[0] * sign, dirUnit[1] * sign, dirUnit[2] * sign];
  const eW = cross(eU, eV);

  // Measure bounds in (u, v, w) over vertices referenced by faces.
  let minU = Infinity, maxU = -Infinity;
  let minV = Infinity, maxV = -Infinity;
  let minW = Infinity, maxW = -Infinity;
  for (const face of mesh.faces) {
    for (const index of face) {
      const p = mesh.vertices[index];
      const u = dot(p, eU);
      const v = dot(p, eV);
      const w = dot(p, eW);
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
      if (w < minW) minW = w;
      if (w > maxW) maxW = w;
    }
  }
  const spanU = maxU - minU;
  if (!Number.isFinite(spanU) || spanU <= 1e-6) return { error: "empty" };

  const uStart = minU + regionStart * spanU;
  const uEnd = minU + regionEnd * spanU;
  const bendLength = uEnd - uStart;
  const vNeutral = (minV + maxV) / 2;
  const halfThickness = (maxV - minV) / 2;
  const midW = (minW + maxW) / 2;

  const isFullCircle = Math.abs(absAngle - 360) <= 1e-3 && regionStart <= 1e-6 && regionEnd >= 1 - 1e-6;
  const effectiveLength = isFullCircle ? bendLength * (1 - BEND_FULL_CIRCLE_OVERLAP) : bendLength;
  const theta = (absAngle * Math.PI) / 180;
  const radius = effectiveLength / theta;
  const innerRadius = radius - halfThickness;
  if (!Number.isFinite(innerRadius) || innerRadius <= BEND_MIN_INNER_RADIUS_MM) return { error: "tooTight" };

  const u0 = anchor === "start" ? uStart : anchor === "end" ? uEnd : (uStart + uEnd) / 2;
  const luStart = uStart - u0;
  const luEnd = uEnd - u0;
  const minLu = minU - u0;
  const maxLu = maxU - u0;
  const phiStart = luStart / radius;
  const phiEnd = luEnd / radius;
  const sinStart = Math.sin(phiStart);
  const cosStart = Math.cos(phiStart);
  const sinEnd = Math.sin(phiEnd);
  const cosEnd = Math.cos(phiEnd);

  // Transform vertices into the canonical local frame (lu, lv, lw).
  const canonicalVertices: BendVec3[] = mesh.vertices.map((p) => [
    dot(p, eU) - u0,
    dot(p, eV) - vNeutral,
    dot(p, eW) - midW,
  ]);

  const stepDeg = Math.max(0.5, Math.min(30, options.stepDegrees ?? BEND_STEP_DEGREES));
  let segments = Math.max(1, Math.ceil(absAngle / stepDeg));
  if (anchor === "center" && segments % 2 === 1) segments += 1;
  const step = bendLength / segments;

  // Build sorted cut planes strictly inside the body along lu (including luStart and luEnd for partial bends).
  const cuts: number[] = [];
  for (let k = 0; k <= segments; k += 1) {
    const cut = luStart + k * step;
    if (cut > minLu + ON_PLANE_EPSILON && cut < maxLu - ON_PLANE_EPSILON) {
      cuts.push(cut);
    }
  }

  const bendPoint = ([lu, lv, lw]: BendVec3): BendVec3 => {
    const r = radius - lv;
    if (lu < luStart) {
      const ds = lu - luStart;
      return [r * sinStart + ds * cosStart, radius - r * cosStart + ds * sinStart, lw];
    }
    if (lu > luEnd) {
      const ds = lu - luEnd;
      return [r * sinEnd + ds * cosEnd, radius - r * cosEnd + ds * sinEnd, lw];
    }
    const phi = lu / radius;
    return [r * Math.sin(phi), radius - r * Math.cos(phi), lw];
  };

  let canonicalPositions = bender?.({
    vertices: canonicalVertices,
    faces: mesh.faces,
    cuts,
    luStart,
    step,
    segments,
    innerRadius,
    bend: bendPoint,
    fullCircle: isFullCircle,
  }) ?? null;

  if (!canonicalPositions) {
    canonicalPositions = [];
    const slicedFaces = cuts.length ? cutAcrossPlanes(canonicalVertices, mesh.faces, cuts) : mesh.faces;
    const bentVertices = canonicalVertices.map(bendPoint);
    for (const face of slicedFaces) {
      for (const index of face) {
        const p = bentVertices[index];
        canonicalPositions.push(p[0], p[1], p[2]);
      }
    }
  }

  // Transform back from canonical frame to world coordinates and compute world bounds.
  const worldPositions = new Array<number>(canonicalPositions.length);
  let bMinX = Infinity, bMaxX = -Infinity;
  let bMinY = Infinity, bMaxY = -Infinity;
  let bMinZ = Infinity, bMaxZ = -Infinity;
  for (let i = 0; i < canonicalPositions.length; i += 3) {
    const u = canonicalPositions[i] + u0;
    const v = canonicalPositions[i + 1] + vNeutral;
    const w = canonicalPositions[i + 2] + midW;
    const wx = u * eU[0] + v * eV[0] + w * eW[0];
    const wy = u * eU[1] + v * eV[1] + w * eW[1];
    const wz = u * eU[2] + v * eV[2] + w * eW[2];
    worldPositions[i] = wx;
    worldPositions[i + 1] = wy;
    worldPositions[i + 2] = wz;
    if (wx < bMinX) bMinX = wx;
    if (wx > bMaxX) bMaxX = wx;
    if (wy < bMinY) bMinY = wy;
    if (wy > bMaxY) bMaxY = wy;
    if (wz < bMinZ) bMinZ = wz;
    if (wz > bMaxZ) bMaxZ = wz;
  }

  if (!worldPositions.length || !Number.isFinite(bMinX)) return { error: "empty" };

  const centerX = (bMinX + bMaxX) / 2;
  const centerZ = (bMinZ + bMaxZ) / 2;
  const positions = new Array<number>(worldPositions.length);
  for (let i = 0; i < worldPositions.length; i += 3) {
    positions[i] = worldPositions[i] - centerX;
    positions[i + 1] = worldPositions[i + 1] - bMinY;
    positions[i + 2] = worldPositions[i + 2] - centerZ;
  }

  return {
    positions,
    worldCenter: { x: centerX, z: centerZ },
    worldBottom: bMinY,
    width: bMaxX - bMinX,
    depth: bMaxZ - bMinZ,
    height: bMaxY - bMinY,
    neutralRadius: radius,
    innerRadius,
    outerRadius: radius + halfThickness,
    bendLength,
    angle: options.angle,
  };
}

/**
 * Slices every face by the ascending planes x = cuts[k], sharing newly created edge vertices
 * per cut plane so neighbouring faces stay seamlessly stitched and closed meshes remain closed.
 */
function cutAcrossPlanes(vertices: BendVec3[], faces: readonly [number, number, number][], cuts: readonly number[]) {
  const edgePoints = new Map<string, number>();
  const result: [number, number, number][] = [];
  const pieces: Array<{ face: [number, number, number]; from: number }> = [];
  for (let index = faces.length - 1; index >= 0; index -= 1) {
    pieces.push({ face: [...faces[index]] as [number, number, number], from: 0 });
  }
  while (pieces.length) {
    const { face, from } = pieces.pop()!;
    const x0 = vertices[face[0]][0];
    const x1 = vertices[face[1]][0];
    const x2 = vertices[face[2]][0];
    const faceMin = Math.min(x0, x1, x2);
    const faceMax = Math.max(x0, x1, x2);
    // Binary search for the first cut plane >= from that could cross this face.
    let lo = from;
    let hi = cuts.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (cuts[mid] <= faceMin + ON_PLANE_EPSILON) lo = mid + 1;
      else hi = mid;
    }
    let split: [number, number, number][] | null = null;
    let k = lo;
    for (; k < cuts.length && cuts[k] < faceMax - ON_PLANE_EPSILON; k += 1) {
      split = cutFace(vertices, face, cuts[k], edgePoints, k);
      if (split) break;
    }
    if (!split) {
      result.push(face);
      continue;
    }
    for (let index = split.length - 1; index >= 0; index -= 1) {
      pieces.push({ face: split[index], from: k + 1 });
    }
  }
  return result;
}

/** Splits a triangle crossing the plane x = cut, or returns null if it does not straddle the plane. */
function cutFace(
  vertices: BendVec3[],
  face: [number, number, number],
  cut: number,
  edgePoints: Map<string, number>,
  plane: number,
): [number, number, number][] | null {
  const pointOnEdge = (a: number, b: number) => {
    const [i, j] = a < b ? [a, b] : [b, a];
    const key = `${plane}:${i}:${j}`;
    const known = edgePoints.get(key);
    if (known !== undefined) return known;
    const p = vertices[i];
    const q = vertices[j];
    const t = (cut - p[0]) / (q[0] - p[0]);
    vertices.push([cut, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t]);
    edgePoints.set(key, vertices.length - 1);
    return vertices.length - 1;
  };
  const side = (index: number) => {
    const offset = vertices[index][0] - cut;
    return Math.abs(offset) <= ON_PLANE_EPSILON ? 0 : Math.sign(offset);
  };

  const sides = face.map(side);
  if (!(sides.some((s) => s > 0) && sides.some((s) => s < 0))) return null;
  const zero = sides.indexOf(0);
  if (zero >= 0) {
    const a = face[zero];
    const b = face[(zero + 1) % 3];
    const c = face[(zero + 2) % 3];
    const m = pointOnEdge(b, c);
    return [[a, b, m], [a, m, c]];
  }
  const lone = sides.findIndex((s) => sides.filter((other) => other === s).length === 1);
  const a = face[lone];
  const b = face[(lone + 1) % 3];
  const c = face[(lone + 2) % 3];
  const ab = pointOnEdge(a, b);
  const ca = pointOnEdge(c, a);
  return [[a, ab, ca], [ab, b, c], [ab, c, ca]];
}
