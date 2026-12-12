import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { basename, relative } from "node:path";
import { pathToFileURL } from "node:url";

const shared = /^(?:runtime\/fleet-protocol\/|patches\/)|(?:^|\/)(?:shared|contracts)\/|\.d\.ts$|(?:^|\/)(?:package\.json|pnpm-(?:lock\.yaml|workspace\.yaml)|tsconfig[^/]*\.json|[^/]+\.config\.[^/]+)$/u;
const docs = /^docs\/[^\n]+\.md$/u;
// Root-level release fragments go through the separate Changelog Fragment
// check and release compiler; runtime checks do not consume them.
const releaseFragment = /^\.changelog\.d\/[a-z0-9]+(?:-[a-z0-9]+)*\.md$/u;
const isNonRuntimeFile = (file) => docs.test(file) || releaseFragment.test(file);
// Scripts Tests owns skills. These two fixtures also have workspace test consumers.
const skillFixtures = new Map([
  [".claude/skills/console-e2e/scripts/fake-claude.mjs", "@fleet-console/core"],
  [".claude/skills/console-e2e/scripts/claude-auth-fixture.mjs", "@fleet-console/screen"],
]);
const isSkill = (file) => file.startsWith(".claude/skills/");
const full = (reason) => ({ mode: "all", reason });

// The Console package assembles the Web/Core dist. Core's server and release tests
// consume that output, without a dependency from Core back to the Console package.
// The Desktop lifecycle suite also reads Core's fixtures directly.
const sourceConsumers = {
  "@dotobokuri/fleet-console": ["@fleet-console/core"],
  "@fleet-console/core": ["@dotobokuri/fleet-desktop"],
};

export function selectImpact(changes, projects) {
  if (!changes.length) return full("empty diff");
  if (changes.some(([status, file]) => !/^[ADM]$/u.test(status) || !file || file.includes("�"))) {
    return full("unclassified Git change");
  }
  const files = changes.map(([, file]) => file).filter((file) => !isNonRuntimeFile(file));
  if (!files.length) return { mode: "docs", reason: "only docs Markdown or release fragments changed" };
  if (files.some((file) => shared.test(file))) return full("shared contract or workspace configuration");

  // Never narrow a mixed runtime diff that used to take the full fallback.
  if (files.every(isSkill)) {
    const packages = [...new Set(files.map((file) => skillFixtures.get(file)).filter(Boolean))].sort();
    return packages.length
      ? { mode: "affected", packages, reason: "workspace tests consume skill fixtures" }
      : { mode: "docs", reason: "skill changes covered by Scripts Tests" };
  }

  const affected = new Set();
  for (const file of files) {
    // Parent packages can include a nested workspace's source in their tests or tsconfig.
    const owners = projects.filter(({ dir }) => file.startsWith(`${dir}/`));
    if (!owners.length) return full(`no workspace owns ${JSON.stringify(file)}`);
    for (const { name } of owners) affected.add(name);
  }
  const names = new Set(projects.map(({ name }) => name));
  if (names.size !== projects.length || Object.entries(sourceConsumers)
    .some(([source, consumers]) => !names.has(source) || consumers.some((name) => !names.has(name)))) {
    return full("unrecognized workspace graph");
  }
  for (const name of affected) {
    for (const consumer of sourceConsumers[name] ?? []) affected.add(consumer);
    for (const project of projects) if (project.deps.has(name)) affected.add(project.name);
  }
  return { mode: "affected", packages: [...affected].sort(), reason: "workspace and source-consumer closure" };
}

function workspaceProjects() {
  const list = JSON.parse(execFileSync("pnpm", ["-r", "list", "--depth", "-1", "--json"], { encoding: "utf8" }));
  const projects = list.filter(({ path }) => relative(process.cwd(), path) !== "").map(({ name, path }) => {
    const dir = relative(process.cwd(), path);
    if (!dir.startsWith("runtime/") || !/^@[\w.-]+\/[\w.-]+$/u.test(name)) throw Error("Unrecognized workspace");
    const manifest = JSON.parse(readFileSync(`${dir}/package.json`, "utf8"));
    return { name, dir, manifest, deps: new Set() };
  });
  const names = new Set(projects.map(({ name }) => name));
  for (const { manifest, deps } of projects) {
    for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
      for (const [name, spec] of Object.entries(manifest[field] ?? {})) {
        // Plain ranges may resolve to local packages too. Workspace aliases and
        // relative links need explicit support before we can safely narrow them.
        if (/^(?:file:|link:|portal:)/u.test(spec) ||
            (spec.startsWith("workspace:") && (!names.has(name) || !/^workspace:[*~^]$/u.test(spec)))) {
          throw Error(`Unresolved local dependency: ${name}`);
        }
        if (names.has(name)) deps.add(name);
      }
    }
  }
  return projects;
}

function plan(base) {
  try {
    // The checkout is the commit being checked, not the PR head in isolation.
    // If the base is absent or isn't an ancestor (shallow history, retarget, etc.),
    // there is no trustworthy narrowed diff. Run everything instead.
    if (!/^[a-f0-9]{40}$/u.test(base ?? "")) return full("missing base revision");
    const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
    git("merge-base", "--is-ancestor", base, "HEAD");
    const records = git("diff", "--no-ext-diff", "--no-renames", "--name-status", "-z", base, "HEAD", "--").split("\0");
    if (records.pop() !== "" || records.length % 2 !== 0) return full("incomplete Git diff");
    const changes = [];
    for (let i = 0; i < records.length; i += 2) changes.push(records.slice(i, i + 2));
    if (changes.every(([, file]) => isNonRuntimeFile(file) || isSkill(file))) return selectImpact(changes, []);
    return selectImpact(changes, workspaceProjects());
  } catch (error) {
    console.warn(error.message);
    return full("impact resolution failed");
  }
}

function run(scope) {
  const pnpm = (...args) => execFileSync("pnpm", args, { stdio: "inherit" });
  if (scope.mode === "docs") {
    console.log(`No workspace checks: ${scope.reason}.`);
  } else if (scope.mode === "all") {
    // postinstall already built dependencies. Keep the phase barrier, but don't
    // wait for dependency checks to finish before starting their consumers.
    const all = ["-r", "--filter=!fleet-harness", "--no-sort"];
    pnpm(...all, "--workspace-concurrency=4", "run", "typecheck");
    // Each Vitest process also fans out across the runner's CPUs.
    pnpm(...all, "--workspace-concurrency=2", "--no-bail", "run", "test");
  } else if (scope.mode === "affected" && Array.isArray(scope.packages) && scope.packages.length) {
    const manifests = new Map(workspaceProjects().map(({ name, manifest }) => [name, manifest]));
    for (const check of ["typecheck", "test"]) {
      const filters = [];
      for (const name of scope.packages) {
        const manifest = manifests.get(name);
        if (!manifest) throw Error(`Selected package not present: ${name}`);
        if (typeof manifest.scripts?.[check] === "string") filters.push("--filter", name);
        else console.log(`${name}: no ${check} script`);
      }
      if (filters.length) pnpm("-r", "--fail-if-no-match", ...filters, "run", check);
      else console.log(`No selected package declares ${check}.`);
    }
  } else {
    throw Error("Missing or invalid impact verdict");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, argument] = process.argv.slice(2);
  if (command === "plan") {
    const scope = plan(argument);
    console.log(JSON.stringify(scope));
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `mode=${scope.mode}\nscope=${JSON.stringify(scope)}\n`);
  } else if (command === "run") {
    run(JSON.parse(argument));
  } else {
    throw Error(`Usage: ${basename(process.argv[1])} plan <base SHA> | run <scope JSON>`);
  }
}
