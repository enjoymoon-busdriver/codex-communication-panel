import { rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";

export async function atomicWrite(path, text) {
  const temp = path + "." + randomUUID();
  try {
    await writeFile(temp, text, {mode:0o600, flag:"wx"});
    await rename(temp, path);
  } finally { await rm(temp, {force:true}); }
}
