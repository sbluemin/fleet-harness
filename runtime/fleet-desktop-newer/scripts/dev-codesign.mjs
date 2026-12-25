import { execFile } from "node:child_process";
import { userInfo } from "node:os";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const DEV_CODESIGN_IDENTITY_ENV = "FLEET_DEV_CODESIGN_IDENTITY";
const ADHOC = { identity: "-", label: "ad hoc" };
const CODESIGN_TIMEOUT_MS = 20_000;

export function parseCodesignIdentities(output) {
  return [...String(output).matchAll(/^\s*\d+\)\s+([0-9A-F]{40})\s+"([^"]+)"/gm)].map(([, hash, name]) => ({ hash, name }));
}

export function selectDevCodesignIdentity(identities, requested) {
  if (requested === "-") return { ...ADHOC, reason: "requested" };
  if (requested) {
    const match = identities.find((entry) => entry.hash === requested.toUpperCase() || entry.name === requested);
    return match ? { identity: match.hash, label: match.name, reason: "requested" } : { ...ADHOC, reason: "requested_identity_missing" };
  }
  const development = identities.filter((entry) => entry.name.startsWith("Apple Development:"));
  if (!development.length) return { ...ADHOC, reason: "none" };
  return { identity: development[0].hash, label: development[0].name, reason: development.length > 1 ? "first_of_many" : "found" };
}

export function signingEnv(env = process.env, account = userInfo().homedir) {
  return env.HOME === undefined || env.HOME === account ? env : { ...env, HOME: account };
}

export async function resolveDevCodesignIdentity(env = process.env, run = execFileAsync) {
  const requested = env[DEV_CODESIGN_IDENTITY_ENV]?.trim() || undefined;
  if (requested === "-") return selectDevCodesignIdentity([], requested);
  let identities = [];
  try {
    const result = await run("/usr/bin/security", ["find-identity", "-v", "-p", "codesigning"], {
      env: signingEnv(env),
      timeout: 10_000,
    });
    identities = parseCodesignIdentities(result.stdout);
  } catch {
    identities = [];
  }
  return selectDevCodesignIdentity(identities, requested);
}

export function adhocDesignatedRequirement(identifier) {
  return `designated => identifier "${identifier}"`;
}

export function designatedRequirementArgs(identity, identifier) {
  return identity === ADHOC.identity && identifier ? [`-r=${adhocDesignatedRequirement(identifier)}`] : [];
}

export async function runCodesign(args, env = process.env) {
  try {
    return await execFileAsync("/usr/bin/codesign", args, {
      env: signingEnv(env),
      timeout: CODESIGN_TIMEOUT_MS,
    });
  } catch (error) {
    const message = `${error?.stderr ?? ""} ${error?.message ?? ""}`;
    if (error?.killed || /errSecInteractionNotAllowed|User interaction is not allowed|timed out/i.test(message)) {
      const blocked = new Error(
        `codesign blocked (possible keychain confirmation prompt or locked keychain): ${message.trim()}`,
      );
      blocked.code = "KEYCHAIN_PROMPT_OR_TIMEOUT";
      throw blocked;
    }
    throw error;
  }
}

export async function codesignWithFallback(subject, choice, sign, log, { fixedRequirement = false } = {}) {
  const adhocLabel = fixedRequirement ? "an ad hoc signature (fixed to bundle ID)" : "an ad hoc signature";
  if (choice.identity !== "-") {
    try {
      await sign(choice.identity);
      log(`${subject}: signed with "${choice.label}".`);
      return choice.identity;
    } catch (error) {
      if (error?.code === "KEYCHAIN_PROMPT_OR_TIMEOUT") throw error;
      await sign("-");
      log(`${subject}: signing with "${choice.label}" failed; fell back to ${adhocLabel}.`);
      return ADHOC.identity;
    }
  }
  await sign("-");
  log(`${subject}: using ${adhocLabel} (${choice.reason}).`);
  return ADHOC.identity;
}
