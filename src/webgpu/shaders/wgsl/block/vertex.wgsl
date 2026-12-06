// Instanced block vertex stage. One draw renders every block of a board: the cube comes from
// vertex buffers 0..2, the per-block record (shared/blockInstanceLayout.json) from buffer 3
// (stepMode 'instance'). The view-projection matrix is per frame (@group(0) = frame rate).
struct VertexUniforms {
    viewProjectionMatrix : mat4x4<f32>
};
@binding(0) @group(0) var<uniform> vUniforms : VertexUniforms;

struct VertexOutput {
    @builtin(position) Position : vec4f,
    @location(0) vWorldPos      : vec4f,
    @location(1) vNormal        : vec3f,
    @location(2) vColor         : vec4f,
    @location(3) vUV            : vec2f,
    // Clip-space position, forwarded so the fragment stage can derive screen-space
    // UVs for backdrop refraction without a viewport-size uniform.
    @location(4) vClipPos       : vec4f
};

@vertex
fn main(
    @location(0) position      : vec4<f32>,
    @location(1) normal        : vec4<f32>,
    @location(2) uv            : vec2<f32>,
    @location(3) instancePos   : vec3<f32>,
    @location(4) instanceColor : vec4<f32>,
    @location(5) instanceScale : vec2<f32>
) -> VertexOutput {
    var out: VertexOutput;
    // model = translate(instancePos) * scale(instanceScale.x, instanceScale.y, 1); the normal
    // matrix was identity for every block, so the normal passes through.
    let worldPos = vec4f(
        position.x * instanceScale.x + instancePos.x,
        position.y * instanceScale.y + instancePos.y,
        position.z + instancePos.z,
        position.w
    );
    out.vWorldPos        = worldPos;
    out.vNormal          = normal.xyz;
    out.Position         = vUniforms.viewProjectionMatrix * worldPos;
    out.vClipPos         = out.Position;
    out.vColor           = instanceColor;
    out.vUV              = uv;
    return out;
}
