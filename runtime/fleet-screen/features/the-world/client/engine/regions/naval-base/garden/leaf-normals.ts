import { ShaderChunk, type WebGLProgramParametersWithUniforms } from "three";

const bothSides = ShaderChunk.normal_fragment_begin.replace("gl_FrontFacing ? 1.0 : - 1.0", "1.0");

/** 홑면 잎의 법선은 포기 바깥을 본다. 뒷면에서 뒤집으면 잎마다 얼룩지므로 앞뒤 모두 그대로 쓴다. */
export function keepLeafNormals(shader: WebGLProgramParametersWithUniforms): void {
  shader.fragmentShader = shader.fragmentShader.replace("#include <normal_fragment_begin>", bothSides);
}
