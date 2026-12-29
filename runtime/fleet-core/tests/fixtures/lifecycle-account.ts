import { CONSOLE_DATA_FILES } from "@fleet-console/protocol/lifecycle/console-data";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { accountIdentity, createProviderAuthService, createRuntimeAccountStore, newRuntimeAccount } from "@fleet-console/models";

/** Select the account that the CLI stand-in will report from `auth status`. */
export async function seedClaudeAccount(dir: string): Promise<string> {
  const base = fileURLToPath(new URL("../../../../.fleet/isolated/lifecycle/", import.meta.url));
  if (path.dirname(path.resolve(dir)) !== path.resolve(base)) throw new Error("Expected an isolated lifecycle run");
  const accounts = createRuntimeAccountStore(createProviderAuthService({ authPath: path.join(path.join(dir, "root", "console"), CONSOLE_DATA_FILES.modelAuth) }));
  const snapshot = await accounts.list("claude");
  if (snapshot.rows.length) throw new Error("Expected an empty lifecycle account store");
  const email = "lifecycle@fixture.invalid";
  const row = { ...newRuntimeAccount(true), email, identity: accountIdentity(email) };
  await accounts.save("claude", snapshot, [row], row.id);
  return email;
}

// Desktop runs this fixture as a process, without importing Core or reproducing its storage format.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error("Missing lifecycle run directory");
  process.stdout.write(await seedClaudeAccount(process.argv[2]));
}
