export interface TriangleMesh {
  positions: Float32Array;
  indices: Uint32Array;
}

export interface ParsedStl extends TriangleMesh {
  format: "binary" | "ascii";
  triangleCount: number;
}

function isBinaryStl(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 84) return false;
  const triangles = new DataView(buffer).getUint32(80, true);
  const expected = 84 + triangles * 50;
  if (buffer.byteLength === expected) return true;
  const header = new TextDecoder("ascii").decode(new Uint8Array(buffer, 0, 5));
  return !header.toLowerCase().startsWith("solid");
}

function weldVertices(raw: Float32Array): TriangleMesh {
  const positions: number[] = [];
  const indices: number[] = [];
  const seen = new Map<string, number>();
  const vertexCount = raw.length / 3;
  for (let i = 0; i < vertexCount; i += 1) {
    const x = raw[i * 3];
    const y = raw[i * 3 + 1];
    const z = raw[i * 3 + 2];
    const key = `${x},${y},${z}`;
    let index = seen.get(key);
    if (index === undefined) {
      index = positions.length / 3;
      seen.set(key, index);
      positions.push(x, y, z);
    }
    indices.push(index);
  }
  return {
    positions: Float32Array.from(positions),
    indices: Uint32Array.from(indices),
  };
}

function parseBinaryStl(buffer: ArrayBuffer): ParsedStl {
  const view = new DataView(buffer);
  const triangleCount = view.getUint32(80, true);
  const expected = 84 + triangleCount * 50;
  if (buffer.byteLength < expected) {
    throw new Error("Binary STL is truncated.");
  }
  const raw = new Float32Array(triangleCount * 9);
  let offset = 84;
  for (let i = 0; i < triangleCount; i += 1) {
    offset += 12;
    for (let v = 0; v < 9; v += 1) {
      raw[i * 9 + v] = view.getFloat32(offset, true);
      offset += 4;
    }
    offset += 2;
  }
  const welded = weldVertices(raw);
  return { ...welded, format: "binary", triangleCount };
}

function parseAsciiStl(text: string): ParsedStl {
  const vertexRegex =
    /vertex\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)/g;
  const raw: number[] = [];
  let match: RegExpExecArray | null;
  while ((match = vertexRegex.exec(text)) !== null) {
    raw.push(Number(match[1]), Number(match[2]), Number(match[3]));
  }
  if (raw.length === 0 || raw.length % 9 !== 0) {
    throw new Error("ASCII STL has no complete triangles.");
  }
  const triangleCount = raw.length / 9;
  const welded = weldVertices(Float32Array.from(raw));
  return { ...welded, format: "ascii", triangleCount };
}

export function parseStl(buffer: ArrayBuffer): ParsedStl {
  if (isBinaryStl(buffer)) return parseBinaryStl(buffer);
  return parseAsciiStl(new TextDecoder().decode(buffer));
}

function triangleNormal(
  positions: ArrayLike<number>,
  ia: number,
  ib: number,
  ic: number,
): [number, number, number] {
  const ax = positions[ia * 3];
  const ay = positions[ia * 3 + 1];
  const az = positions[ia * 3 + 2];
  const bx = positions[ib * 3];
  const by = positions[ib * 3 + 1];
  const bz = positions[ib * 3 + 2];
  const cx = positions[ic * 3];
  const cy = positions[ic * 3 + 1];
  const cz = positions[ic * 3 + 2];
  const ux = bx - ax;
  const uy = by - ay;
  const uz = bz - az;
  const vx = cx - ax;
  const vy = cy - ay;
  const vz = cz - az;
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  const length = Math.hypot(nx, ny, nz) || 1;
  nx /= length;
  ny /= length;
  nz /= length;
  return [nx, ny, nz];
}

export function writeBinaryStl(meshes: TriangleMesh[], headerText = "Fusion CAD binary STL"): ArrayBuffer {
  let triangleCount = 0;
  for (const mesh of meshes) triangleCount += mesh.indices.length / 3;
  const buffer = new ArrayBuffer(84 + triangleCount * 50);
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const header = new TextEncoder().encode(headerText.slice(0, 80));
  bytes.set(header, 0);
  view.setUint32(80, triangleCount, true);
  let offset = 84;
  for (const mesh of meshes) {
    for (let i = 0; i < mesh.indices.length; i += 3) {
      const ia = mesh.indices[i];
      const ib = mesh.indices[i + 1];
      const ic = mesh.indices[i + 2];
      const [nx, ny, nz] = triangleNormal(mesh.positions, ia, ib, ic);
      view.setFloat32(offset, nx, true);
      view.setFloat32(offset + 4, ny, true);
      view.setFloat32(offset + 8, nz, true);
      offset += 12;
      for (const index of [ia, ib, ic]) {
        view.setFloat32(offset, mesh.positions[index * 3], true);
        view.setFloat32(offset + 4, mesh.positions[index * 3 + 1], true);
        view.setFloat32(offset + 8, mesh.positions[index * 3 + 2], true);
        offset += 12;
      }
      view.setUint16(offset, 0, true);
      offset += 2;
    }
  }
  return buffer;
}

export function writeAsciiStl(meshes: TriangleMesh[], solidName = "fusioncad"): string {
  const lines = [`solid ${solidName}`];
  for (const mesh of meshes) {
    for (let i = 0; i < mesh.indices.length; i += 3) {
      const ia = mesh.indices[i];
      const ib = mesh.indices[i + 1];
      const ic = mesh.indices[i + 2];
      const [nx, ny, nz] = triangleNormal(mesh.positions, ia, ib, ic);
      lines.push(`  facet normal ${nx} ${ny} ${nz}`);
      lines.push("    outer loop");
      for (const index of [ia, ib, ic]) {
        lines.push(
          `      vertex ${mesh.positions[index * 3]} ${mesh.positions[index * 3 + 1]} ${mesh.positions[index * 3 + 2]}`,
        );
      }
      lines.push("    endloop");
      lines.push("  endfacet");
    }
  }
  lines.push(`endsolid ${solidName}`);
  return `${lines.join("\n")}\n`;
}

export function inspectBinaryStl(buffer: ArrayBuffer): {
  header: string;
  triangleCount: number;
  expectedBytes: number;
  valid: boolean;
} {
  if (buffer.byteLength < 84) {
    return { header: "", triangleCount: 0, expectedBytes: 84, valid: false };
  }
  const header = new TextDecoder("ascii").decode(new Uint8Array(buffer, 0, 80)).replace(/\0+$/g, "");
  const triangleCount = new DataView(buffer).getUint32(80, true);
  const expectedBytes = 84 + triangleCount * 50;
  return {
    header,
    triangleCount,
    expectedBytes,
    valid: buffer.byteLength === expectedBytes && triangleCount > 0,
  };
}

export function meshEdges(indices: ArrayLike<number>, positions: ArrayLike<number>): Float32Array {
  const seen = new Set<string>();
  const lines: number[] = [];
  for (let i = 0; i < indices.length; i += 3) {
    const tri = [indices[i], indices[i + 1], indices[i + 2]];
    for (let e = 0; e < 3; e += 1) {
      const a = tri[e];
      const b = tri[(e + 1) % 3];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push(
        positions[a * 3],
        positions[a * 3 + 1],
        positions[a * 3 + 2],
        positions[b * 3],
        positions[b * 3 + 1],
        positions[b * 3 + 2],
      );
    }
  }
  return Float32Array.from(lines);
}

export function meshNormals(positions: ArrayLike<number>, indices: ArrayLike<number>): Float32Array {
  const normals = new Float32Array(positions.length);
  for (let i = 0; i < indices.length; i += 3) {
    const ia = indices[i];
    const ib = indices[i + 1];
    const ic = indices[i + 2];
    const [nx, ny, nz] = triangleNormal(positions, ia, ib, ic);
    for (const index of [ia, ib, ic]) {
      normals[index * 3] += nx;
      normals[index * 3 + 1] += ny;
      normals[index * 3 + 2] += nz;
    }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
    normals[i] /= length;
    normals[i + 1] /= length;
    normals[i + 2] /= length;
  }
  return normals;
}
