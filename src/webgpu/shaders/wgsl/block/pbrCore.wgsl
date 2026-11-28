// Binding-free PBR helpers. Shared verbatim with the Emscripten C++ renderer
// (embedded by scripts/generate-cpp-shaders.mjs), so nothing here may reference a
// @binding: every input is a parameter. Binding-dependent helpers (IBL sampling,
// backdrop refraction) live in pbrFunctions.wgsl, which concatenates this file.
fn distributionGGX(NdotH: f32, roughness: f32) -> f32 {
    let a = roughness * roughness;
    let a2 = a * a;
    let NdotH2 = NdotH * NdotH;
    let denom = NdotH2 * (a2 - 1.0) + 1.0;
    return a2 / (3.14159 * denom * denom);
}
fn geometrySmith(NdotV: f32, NdotL: f32, roughness: f32) -> f32 {
    let r = roughness + 1.0;
    let k = (r * r) / 8.0;
    let ggx1 = NdotV / (NdotV * (1.0 - k) + k);
    let ggx2 = NdotL / (NdotL * (1.0 - k) + k);
    return ggx1 * ggx2;
}
fn fresnelSchlick(cosTheta: f32, F0: vec3f) -> vec3f {
    let c1 = 1.0 - cosTheta;
    let c2 = c1 * c1;
    return F0 + (vec3f(1.0) - F0) * (c2 * c2 * c1);
}
fn fresnelSchlickRoughness(cosTheta: f32, F0: vec3f, roughness: f32) -> vec3f {
    let c1 = 1.0 - cosTheta;
    let c2 = c1 * c1;
    let oneMinusR = vec3f(1.0 - roughness);
    return F0 + (max(oneMinusR, F0) - F0) * (c2 * c2 * c1);
}
/// Screen-space derivatives of the shaded surface, sampled ONCE per fragment.
///
/// `dpdx`/`dpdy` must run in uniform control flow, and every shading helper below is reached
/// through branches on per-pixel values (the authored/fallback split depends on the fragment's
/// world position). So the fragment entry point calls `surfaceDerivatives()` as its very first
/// statement, before any branch, and the helpers take the result instead of the builtins.
/// Never call `dpdx`/`dpdy`/`dpdxFine`/... from a helper in this file or authoredMaterial.wgsl.
struct SurfaceDerivatives {
    dPdx  : vec3f,   // d(worldPos)/dx
    dPdy  : vec3f,   // d(worldPos)/dy
    dUVdx : vec2f,   // d(uv)/dx
    dUVdy : vec2f,   // d(uv)/dy
};

/// MUST be called from uniform control flow: the first statement of the fragment entry point.
fn surfaceDerivatives(worldPos: vec3f, uv: vec2f) -> SurfaceDerivatives {
    return SurfaceDerivatives(dpdx(worldPos), dpdy(worldPos), dpdx(uv), dpdy(uv));
}
fn tangentFromUv(surf: SurfaceDerivatives, N: vec3f) -> vec3f {
    let dp1 = surf.dPdx;
    let dp2 = surf.dPdy;
    let duv1 = surf.dUVdx;
    let duv2 = surf.dUVdy;
    let det = duv1.x * duv2.y - duv1.y * duv2.x;
    var T: vec3f;
    if (abs(det) > 1e-8) {
        T = (dp1 * duv2.y - dp2 * duv1.y) * sign(det);
    } else {
        T = dp1;
    }
    T = T - N * dot(N, T);
    let tlen = length(T);
    if (tlen < 1e-5) {
        var axis = vec3f(0.0, 1.0, 0.0);
        if (abs(dot(N, axis)) > 0.95) {
            axis = vec3f(1.0, 0.0, 0.0);
        }
        T = normalize(cross(axis, N));
    } else {
        T = T / tlen;
    }
    return T;
}
fn anisotropicSpecular(V: vec3f, L: vec3f, N: vec3f, roughness: f32, aniso: f32, surf: SurfaceDerivatives) -> f32 {
    let H = normalize(V + L);
    let T = tangentFromUv(surf, N);
    let B = normalize(cross(N, T));
    let ToH = dot(T, H);
    let BoH = dot(B, H);
    let NoH = max(dot(N, H), 0.0001);
    let a2 = roughness * roughness;
    let aspect = sqrt(1.0 - clamp(aniso, 0.0, 0.95) * 0.9);
    let ax = max(a2 / aspect, 0.001);
    let ay = max(a2 * aspect, 0.001);
    let d = ToH * ToH / ax + BoH * BoH / ay + NoH * NoH;
    return 1.0 / max(3.14159 * ax * ay * d * d, 0.001);
}
fn proceduralEnvReflect(R: vec3f, time: f32) -> vec3f {
    // Warm studio fallback (used when IBL cubemap is disabled on low-power GPUs).
    let Rn = normalize(R);
    let up = Rn.y * 0.5 + 0.5;
    var env = mix(vec3f(0.20, 0.11, 0.045), vec3f(1.25, 0.98, 0.62), up);

    let k_dot = max(dot(Rn, normalize(vec3f(0.28, 0.62, 0.72))), 0.0);
    let k2 = k_dot * k_dot;
    let k4 = k2 * k2;
    let k8 = k4 * k4;
    let k16 = k8 * k8;
    let key = k16 * k16 * k16;

    let f_dot = max(dot(Rn, normalize(vec3f(-0.55, 0.35, 0.55))), 0.0);
    let f2 = f_dot * f_dot;
    let f4 = f2 * f2;
    let fill = f4 * f4 * f4 * f2;

    let r_dot = max(dot(Rn, normalize(vec3f(0.1, 0.05, -0.9))), 0.0);
    let r2 = r_dot * r_dot;
    let r4 = r2 * r2;
    let rim = r4 * r4 * r2;

    env += vec3f(5.8, 4.6, 2.8) * key;
    env += vec3f(1.6, 1.05, 0.5) * fill;
    env += vec3f(1.1, 0.8, 0.45) * rim;
    env += vec3f(0.08, 0.05, 0.02) * (0.5 + 0.5 * sin(time * 0.15));
    return env;
}
fn octDecodeDir(uv: vec2f) -> vec3f {
    var f = uv * 2.0 - 1.0;
    var n = vec3f(f.x, f.y, 1.0 - abs(f.x) - abs(f.y));
    let t = clamp(-n.z, 0.0, 1.0);
    n.x += select(-t, t, n.x >= 0.0);
    n.y += select(-t, t, n.y >= 0.0);
    return normalize(n);
}
fn octEncodeDir(n: vec3f) -> vec2f {
    let l1 = abs(n.x) + abs(n.y) + abs(n.z);
    var o = n.xy / max(l1, 1e-5);
    if (n.z < 0.0) {
        let ox = o.x;
        o.x = (1.0 - abs(o.y)) * select(-1.0, 1.0, ox >= 0.0);
        o.y = (1.0 - abs(ox)) * select(-1.0, 1.0, o.y >= 0.0);
    }
    return o * 0.5 + 0.5;
}
fn decodeRGBM(c: vec4f) -> vec3f {
    return c.rgb * c.a * 6.0;
}
fn clearcoatSpecular(NdotH: f32, NdotV: f32, NdotL: f32, amount: f32) -> vec3f {
    let D = distributionGGX(NdotH, 0.03);
    let G = geometrySmith(NdotV, NdotL, 0.03);
    let spec = (D * G) / max(4.0 * NdotV * NdotL, 0.001);
    let F = fresnelSchlick(NdotV, vec3f(0.04));
    return F * spec * amount;
}
fn subsurfaceScattering(NdotL: f32, subsurface: f32, color: vec3f) -> vec3f {
    let w = NdotL * 0.5 + 0.5; let wrap = w * w;
    return color * wrap * subsurface;
}
