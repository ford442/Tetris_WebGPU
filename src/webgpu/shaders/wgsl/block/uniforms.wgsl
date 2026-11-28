// FragmentUniforms — the block fragment shader's per-frame state.
//
// THE CPU SIDE HAS NO OFFSET TABLE. src/webgpu/uniformBlock.ts derives every member's byte
// offset from THIS text (webgpu-utils), and the CPU writes members by name. Move, add or resize a
// member here and the CPU follows; tests/uniform-layout-dawn.test.ts proves on a real device that
// the shader reads what the CPU wrote. Byte offsets are deliberately NOT written in comments — the
// previous hand-written ones were wrong (a nested struct of four f32 is 16 bytes at 4-byte
// alignment, so every member after it sat 16 bytes later than documented, and the buffer was 16
// bytes smaller than the struct).
//
// Layout rules to keep it boring:
//   - scalars in groups of four, vec4f for packed parameters;
//   - array<vec4f, N>, never array<f32, N>: a uniform array needs a 16-byte stride, and a 4-byte one
//     is only legal with the optional uniform_buffer_standard_layout feature;
//   - no nested structs (they size/align by their own rules and hid the bug above);
//   - the struct ends on a 16-byte boundary with named `_pad*` members, so the size is explicit.
//
// `_pad*` members are reserved and never written. Every other member must be listed in
// BLOCK_FRAGMENT_FIELDS (shaders/block/uniforms.ts); a test fails if the two lists differ.
struct FragmentUniforms {
    lightPosition : vec4f,
    eyePosition   : vec4f,
    time          : f32,
    useGlitch     : f32,
    lockPercent   : f32,
    level         : f32,
    metallic      : f32,
    roughness     : f32,
    transmission  : f32,
    ior           : f32,
    subsurface    : f32,
    clearcoat     : f32,
    anisotropic   : f32,
    dispersion    : f32,
    materialType  : u32,        // 0 = classic, 6 = lava, 7 = hologram
    particleIntensity : f32,
    enablePBR     : f32,
    textureMix    : f32,
    movementFlash : f32,
    lineClearFlash: f32,
    magnetWorldX  : f32,
    magnetWorldY  : f32,
    magnetStrength: f32,
    comboEnergy   : f32,
    iblEnable     : f32,        // 1 = prefiltered IBL, 0 = procedural studio environment
    refractEnable : f32,        // 1 = sample the captured backdrop, 0 = procedural environment
    glassParams   : vec4f,      // x = face-on opacity, y = grazing opacity, z = fresnel power, w = unused
    columnHeights : array<vec4f, 3>, // topmost occupied row per column, packed 4 per vec4f (10 used)
    glassIor      : f32,        // authored crystal IOR for screen-space refraction
    glassThickness: f32,        // screen-space refraction offset scale, in UV units
    bassLevel     : f32,
    midLevel      : f32,
    trebleLevel   : f32,
    _pad0         : f32,
    _pad1         : f32,
    _pad2         : f32,
};
