import { rinneHairProfile } from "./idle-motion.mjs";

export function withRinneHairMotion(vertexShader) {
  return vertexShader
    .replace(
      "void main() {",
      "uniform highp vec3 uHairProfile;\nuniform highp float uHairSway;\nvoid main() {",
    )
    .replace(
      "  gl_Position = vec4(position.xy * 2.0 - 1.0, 0.0, 1.0);",
      [
        "  if (uHairProfile.z != 0.0) {",
        "    float hairWeight = smoothstep(uHairProfile.x, uHairProfile.y, 1.0 - aPosition.y);",
        "    position.x += uHairSway * uHairProfile.z * hairWeight;",
        "  }",
        "  gl_Position = vec4(position.xy * 2.0 - 1.0, 0.0, 1.0);",
      ].join("\n"),
    );
}

export function createRinneHairDraw(
  gl,
  program,
  passes,
  opacityRecords,
  family,
) {
  const profileUniform = gl.getUniformLocation(program, "uHairProfile");
  const swayUniform = gl.getUniformLocation(program, "uHairSway");
  const weights = new Map();
  for (const meshes of passes.values()) {
    for (const mesh of meshes) {
      const type =
        opacityRecords[mesh.runtimeOpacityBinding?.record_index]?.type_id;
      const profile = rinneHairProfile(family, type);
      if (profile !== null) weights.set(mesh, profile);
    }
  }
  let currentProfile = null;
  let currentSway = 0;
  return {
    swayPixels: 0,
    beginPass() {
      if (currentSway === this.swayPixels) return;
      currentSway = this.swayPixels;
      gl.uniform1f(swayUniform, currentSway / 2048);
    },
    apply(mesh) {
      const profile = weights.get(mesh) ?? null;
      if (profile !== currentProfile) {
        currentProfile = profile;
        if (profile === null) gl.uniform3f(profileUniform, 0, 0, 0);
        else gl.uniform3f(profileUniform, ...profile);
      }
    },
  };
}
