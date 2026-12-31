import * as THREE from 'three';

export const valueNoise = /* glsl */ `
  float visualHash(vec2 cell) {
    vec3 p = fract(vec3(cell.xyx) * 0.1031);
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
  }

  float visualNoise(vec2 p) {
    vec2 cell = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(visualHash(cell), visualHash(cell + vec2(1.0, 0.0)), u.x),
      mix(visualHash(cell + vec2(0.0, 1.0)), visualHash(cell + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }
`;

export function makeSky(haze: THREE.Color, tuning: boolean, sunDirection: THREE.Vector3) {
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      horizon: { value: haze },
      zenith: { value: new THREE.Color(tuning ? 0x223a63 : 0x263958) },
      cloudLight: { value: new THREE.Color(tuning ? 0xc1e2ec : 0xffd9aa) },
      cloudShade: { value: new THREE.Color(tuning ? 0x5e7897 : 0xa9787f) },
      solarTint: { value: new THREE.Color(tuning ? 0xc4edff : 0xffc478) },
      sunDir: { value: sunDirection },
    },
    vertexShader: /* glsl */ `
      varying vec3 direction;
      void main() {
        direction = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 direction;
      uniform vec3 horizon;
      uniform vec3 zenith;
      uniform vec3 cloudLight;
      uniform vec3 cloudShade;
      uniform vec3 solarTint;
      uniform vec3 sunDir;

      ${valueNoise}

      void main() {
        vec3 ray = normalize(direction);
        float gradient = 1.0 - exp(-max(ray.y + 0.014, 0.0) * 4.4);
        vec3 color = mix(horizon, zenith, gradient);
        float facing = max(0.0, dot(ray, sunDir));
        color += solarTint * (0.14 * pow(facing, 10.0) + 0.34 * pow(facing, 72.0));
        float sunDisk = smoothstep(0.99929, 0.99958, facing);
        color = mix(color, mix(solarTint, vec3(1.0), 0.66), sunDisk);

        // A stretched noise field adds high cloud streaks without a skybox asset.
        vec2 plane = ray.xz / max(0.15, ray.y + 0.25);
        vec2 cloudUV = vec2(plane.x * 1.3 + plane.y * 0.64, plane.y * 5.1);
        float broad = visualNoise(cloudUV);
        float cloud = broad * 0.66
          + visualNoise(cloudUV * 2.14 + vec2(7.2, 3.4)) * 0.25
          + visualNoise(cloudUV * 5.2) * 0.09;
        float coverage = smoothstep(0.47, 0.70, cloud) * smoothstep(0.005, 0.13, ray.y);
        float light = smoothstep(0.46, 0.76, cloud) * 0.68 + facing * facing * 0.29;
        color = mix(color, mix(cloudShade, cloudLight, light), coverage * (1.0 - sunDisk * 0.77));
        gl_FragColor = vec4(color, 1.0);
        #include <colorspace_fragment>
      }
    `,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(680, 32, 20), material);
  sky.renderOrder = 10;
  return sky;
}
