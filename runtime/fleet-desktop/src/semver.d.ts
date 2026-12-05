declare module "semver" {
  export interface SemVer {
    readonly version: string;
  }
  export function parse(version: string | SemVer | null | undefined): SemVer | null;
  export function gt(v1: string | SemVer, v2: string | SemVer): boolean;
  const semver: {
    readonly parse: typeof parse;
    readonly gt: typeof gt;
  };
  export default semver;
}
