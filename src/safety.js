import fs from "node:fs/promises";
import path from "node:path";
import { stateRoot } from "./config.js";

export async function managedAccountDeleteRoot(account, env = process.env) {
  if (!account?.managed) throw new Error("Only managed accounts can be deleted");
  const root = stateRoot(env);
  const expectedParent = path.join(root, "accounts", account.id);
  const expectedHome = path.join(expectedParent, "codex-home");
  if (path.resolve(account.home) !== expectedHome) {
    throw new Error(`Refusing unsafe account path: ${account.home}`);
  }

  let canonicalRoot;
  let canonicalParent;
  let canonicalHome;
  try {
    [canonicalRoot, canonicalParent, canonicalHome] = await Promise.all([
      fs.realpath(root),
      fs.realpath(expectedParent),
      fs.realpath(expectedHome),
    ]);
  } catch (error) {
    throw new Error(`Refusing unverified account path: ${error.message}`);
  }
  const canonicalExpectedParent = path.join(canonicalRoot, "accounts", account.id);
  const canonicalExpectedHome = path.join(canonicalExpectedParent, "codex-home");
  if (canonicalParent !== canonicalExpectedParent || canonicalHome !== canonicalExpectedHome) {
    throw new Error(`Refusing account path outside router state: ${account.home}`);
  }
  return expectedParent;
}
