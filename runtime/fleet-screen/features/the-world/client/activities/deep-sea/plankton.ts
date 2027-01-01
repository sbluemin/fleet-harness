import { ShaderMaterial } from "three";

// The camera sits 8.6 m behind the swimmer. Fade the bell before it can pass
// between them, even while the swimmer is pressed against the edge of the lane.
export function jellyMaterial(clock: { value: number }) {
  return new ShaderMaterial({
    transparent: true, depthWrite: false, vertexColors: true,
    uniforms: { time: clock },
    vertexShader: `
      uniform float time;
      varying vec4 tint;
      void main() {
        vec3 p = position;
        float strand = smoothstep(0., .7, -p.y);
        p.x += .095 * strand * sin(time * 2.1 + p.y * 5. + p.z * 4.);
        p.z += .064 * strand * sin(time * 1.6 + p.y * 6. + p.x * 5.);
        vec4 eye = modelViewMatrix * vec4(p, 1.);
        float edge = 1. - abs(dot(normalize(normalMatrix * normal), normalize(-eye.xyz)));
        float glow = edge * edge;
        float alpha = mix(.44 + .39 * glow, .90, smoothstep(0., .15, -p.y));
        tint = vec4(color.rgb + glow * vec3(.24, .57, .68), alpha * smoothstep(5., 9., -eye.z));
        gl_Position = projectionMatrix * eye;
      }`,
    fragmentShader: `
      varying vec4 tint;
      void main() {
        gl_FragColor = tint;
        #include <colorspace_fragment>
      }`,
  });
}

// The same circular contour works at every zoom level. One instanced draw
// paints all the bubbles, including the soft rim and the off-centre glint.
export function bubbleMaterial() {
  return new ShaderMaterial({
    transparent: true, depthWrite: false,
    vertexShader: `
      varying vec3 lens;
      void main() {
        vec4 eye = modelViewMatrix * instanceMatrix * vec4(position, 1.);
        lens = vec3(position.xy / .06, smoothstep(1., 3.4, -eye.z));
        gl_Position = projectionMatrix * eye;
      }`,
    fragmentShader: `
      varying vec3 lens;
      void main() {
        float r = length(lens.xy);
        float aa = max(fwidth(r), .018);
        float mask = 1. - smoothstep(.94 - aa, .94 + aa, r);
        float rim = smoothstep(.62, .91, r);
        float glint = 1. - smoothstep(.06, .20, length(lens.xy - vec2(.38, .43)));
        gl_FragColor = vec4(.6 + .38 * glint, .96, 1., lens.z * mask * (.12 + .56 * rim + .71 * glint));
        #include <colorspace_fragment>
      }`,
  });
}
