/** 도구와 API가 같은 코드로 돌려주는 거절. `message`가 코드이고, `details`는 무엇이 틀렸는지 가리킨다. */
export class AdmiralRefusal extends Error {
  constructor(code: string, readonly details: Readonly<Record<string, unknown>> = {}) {
    super(code);
    this.name = "AdmiralRefusal";
  }
}
