/**
 * The block fragment uniform struct and CPU offset table exactly as they were before the layout was
 * derived from the WGSL (commit cfad69f). Kept ONLY as a negative control: `uniform-layout-dawn.test.ts`
 * proves the readback harness catches this layout, i.e. that it would have caught the original bug.
 * Nothing in `src/` uses it.
 */

export const LEGACY_FRAGMENT_UNIFORMS_WGSL = `struct GlassParams {
    min          : f32,         // face-on glass opacity (authoredGlassMin)
    max          : f32,         // grazing glass opacity (authoredGlassMax)
    fresnelPower : f32,         // pow(1-NdotV, power)
    _pad         : f32,
};

struct FragmentUniforms {
    lightPosition : vec4f,      // 0-15
    eyePosition   : vec4f,      // 16-31
    time          : f32,        // 32
    useGlitch     : f32,        // 36
    lockPercent   : f32,        // 40
    level         : f32,        // 44
    metallic      : f32,        // 48
    roughness     : f32,        // 52
    transmission  : f32,        // 56
    ior           : f32,        // 60
    subsurface    : f32,        // 64
    clearcoat     : f32,        // 68
    anisotropic   : f32,        // 72
    dispersion    : f32,        // 76
    materialType  : u32,        // 80 (0=classic,6=lava,7=hologram)
    particleIntensity : f32,    // 84
    enablePBR     : f32,        // 88
    textureMix    : f32,        // 92
    movementFlash : f32,        // 96
    lineClearFlash: f32,        // 100
    magnetWorldX  : f32,        // 104
    magnetWorldY  : f32,        // 108
    magnetStrength: f32,        // 112
    _pad116       : u32,        // 116
    glassParams   : GlassParams, // 120-127
    padHeights    : vec4f,      // 128-143 (underwater flash timers at 128/132)
    columnHeights : array<f32, 10>, // 144
    bassLevel     : f32,        // 184
    midLevel      : f32,        // 188
    trebleLevel   : f32,        // 192
    comboEnergy   : f32,        // 196 (replaces padAudio)
    iblEnable     : f32,        // 200
    glassIor      : f32,        // 204 (authored crystal IOR for screen-space refraction)
    glassThickness: f32,        // 208 (screen-space refraction offset scale, UV units)
    refractEnable : f32,        // 212 (1 = sample captured backdrop, 0 = procedural env)
    _structPad    : f32,        // 216 (WGSL pads struct to 224B minBindingSize)
};
`;

/** `BLOCK_FRAGMENT_UNIFORM_OFFSETS` as it was (byte offsets the CPU wrote at). */
export const LEGACY_FRAGMENT_UNIFORM_OFFSETS = {
  lightPosition: 0,
  eyePosition: 16,
  time: 32,
  useGlitch: 36,
  lockPercent: 40,
  level: 44,
  metallic: 48,
  roughness: 52,
  transmission: 56,
  ior: 60,
  subsurface: 64,
  clearcoat: 68,
  anisotropic: 72,
  dispersion: 76,
  materialType: 80,
  particleIntensity: 84,
  enablePBR: 88,
  textureMix: 92,
  movementFlash: 96,
  lineClearFlash: 100,
  magnetWorldX: 104,
  magnetWorldY: 108,
  magnetStrength: 112,
  _pad116: 116,
  glassParams: 120,
  padHeights: 128,
  columnHeights: 144,
  bassLevel: 184,
  midLevel: 188,
  trebleLevel: 192,
  comboEnergy: 196,
  iblEnable: 200,
  glassIor: 204,
  glassThickness: 208,
  refractEnable: 212,
} as const;
