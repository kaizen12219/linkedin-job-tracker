import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const BUSY_RENAME_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
const RETRY_DELAYS = [25, 50, 100, 200, 400, 400, 400, 400];
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const exhaustedReplacements = new WeakSet();
const UNSUPPORTED_DIRECTORY_SYNC_CODES = new Set(["EINVAL", "ENOTSUP", "ENOSYS", "EISDIR", "EBADF"]);

function storageError(message, cause) {
  return Object.assign(new Error(message, { cause }), { code: "ATOMIC_STATE_CORRUPT" });
}

function dataBuffer(contents) {
  if (typeof contents === "string") return Buffer.from(contents, "utf8");
  if (contents instanceof Uint8Array) return Buffer.from(contents);
  throw new TypeError("Atomic file contents must be text or bytes.");
}

function checksum(contents) {
  return crypto.createHash("sha256").update(contents).digest("hex");
}

function validateJson(contents, validate) {
  const parsed = JSON.parse(contents.toString("utf8"));
  if (validate && validate(parsed) === false) throw new Error("The JSON state failed validation.");
  return parsed;
}

function recoveryEnvelope(contents) {
  return Buffer.from(JSON.stringify({ version: 1, sha256: checksum(contents), bytes: contents.length,
    data: contents.toString("base64") }), "utf8");
}

function decodeEnvelope(contents, validate, json) {
  const parsed = JSON.parse(contents.toString("utf8"));
  if (parsed?.version !== 1 || !/^[a-f0-9]{64}$/u.test(parsed.sha256 || "") ||
    !Number.isSafeInteger(parsed.bytes) || parsed.bytes < 0 || typeof parsed.data !== "string") {
    throw new Error("The recovery generation is invalid.");
  }
  const data = Buffer.from(parsed.data, "base64");
  if (data.toString("base64") !== parsed.data || data.length !== parsed.bytes || checksum(data) !== parsed.sha256) {
    throw new Error("The recovery generation checksum does not match.");
  }
  if (json) validateJson(data, validate);
  return data;
}

export function isRetryableAtomicReplaceError(error) {
  const seen = new Set();
  for (let current = error; current && typeof current === "object" && seen.size < 8 && !seen.has(current);) {
    if (exhaustedReplacements.has(current)) return true;
    seen.add(current);
    const cause = Object.getOwnPropertyDescriptor(current, "cause");
    current = cause && Object.hasOwn(cause, "value") ? cause.value : null;
  }
  return false;
}

export function createAtomicFileWriter({ fileSystem = fs, wait = pause, platform = process.platform } = {}) {
  const tails = new Map();

  async function readOptional(file) {
    try { return await fileSystem.readFile(file); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
  }

  async function syncDirectory(directory) {
    let handle;
    try {
      handle = await fileSystem.open(directory, "r");
      await handle.sync();
    } catch (error) {
      if (!UNSUPPORTED_DIRECTORY_SYNC_CODES.has(error.code) &&
        !(platform === "win32" && ["EPERM", "EACCES"].includes(error.code))) throw error;
    } finally {
      if (handle) await handle.close();
    }
  }

  async function replace(file, data) {
    const temporary = `${file}.${crypto.randomUUID()}.tmp`;
    let handle;
    try {
      handle = await fileSystem.open(temporary, "wx", 0o600);
      await handle.writeFile(data);
      await handle.sync();
      await handle.close();
      handle = null;
      if (!(await fileSystem.readFile(temporary)).equals(data)) {
        throw storageError("The flushed temporary state does not match the intended contents.");
      }
      for (let attempt = 0; ; attempt++) {
        try { await fileSystem.rename(temporary, file); break; }
        catch (error) {
          if (!BUSY_RENAME_CODES.has(error.code)) throw error;
          if (attempt >= RETRY_DELAYS.length) { exhaustedReplacements.add(error); throw error; }
          await wait(RETRY_DELAYS[attempt]);
        }
      }
      await syncDirectory(path.dirname(file));
      if (!(await fileSystem.readFile(file)).equals(data)) {
        throw storageError("The committed state does not match its flushed contents.");
      }
    } finally {
      if (handle) await handle.close().catch(() => {});
      await fileSystem.unlink(temporary).catch(() => {});
    }
  }

  function ordered(destination, operation) {
    const file = path.resolve(destination);
    const pending = (tails.get(file) || Promise.resolve()).catch(() => {}).then(() => operation(file));
    const tail = pending.catch(() => {});
    tails.set(file, tail);
    void tail.then(() => { if (tails.get(file) === tail) tails.delete(file); });
    return pending;
  }

  const writer = function atomicWriteFile(destination, contents, { validate } = {}) {
    return ordered(destination, async file => {
      const data = dataBuffer(typeof contents === "function" ? contents() : contents);
      const json = path.extname(file).toLowerCase() === ".json" || Boolean(validate);
      if (json) validateJson(data, validate);
      await fileSystem.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      const current = await readOptional(file);
      const recoveryFile = `${file}.recovery.json`;
      const backupFile = `${file}.backup.json`;
      const recovery = await readOptional(recoveryFile);
      let previous;
      try {
        if (recovery) {
          previous = decodeEnvelope(recovery, validate, json);
        } else if (await readOptional(backupFile)) {
          throw new Error("The latest recovery generation is missing.");
        } else if (current) {
          if (json) validateJson(current, validate);
          previous = current;
        }
      } catch (cause) {
        throw storageError("The stored state needs recovery before it can be replaced.", cause);
      }
      if (recovery && !current?.equals(previous)) {
        if (current) await replace(`${file}.corrupt.${crypto.randomUUID()}`, current);
        await replace(file, previous);
      }
      if (previous && !previous.equals(data)) {
        const generation = recovery || recoveryEnvelope(previous);
        if (!recovery) await replace(recoveryFile, generation);
        await replace(backupFile, generation);
      }
      const latest = recoveryEnvelope(data);
      await replace(recoveryFile, latest);
      if (!(await readOptional(backupFile))) await replace(backupFile, latest);
      await replace(file, data);
    });
  };

  writer.readJsonFile = function readJsonFile(destination, { validate } = {}) {
    return ordered(destination, async file => {
      const primary = await readOptional(file);
      const recovery = await readOptional(`${file}.recovery.json`);
      if (recovery) {
        let latest;
        try { latest = decodeEnvelope(recovery, validate, true); }
        catch (cause) { throw storageError("The latest recovery generation is invalid. Earlier state cannot be restored automatically.", cause); }
        if (!primary?.equals(latest)) {
          if (primary) await replace(`${file}.corrupt.${crypto.randomUUID()}`, primary);
          await replace(file, latest);
        }
        return validateJson(latest, validate);
      }
      if (await readOptional(`${file}.backup.json`)) {
        throw storageError("The latest recovery generation is missing. Earlier state cannot be restored automatically.");
      }
      if (primary) {
        try { return validateJson(primary, validate); }
        catch (cause) { throw storageError("The primary state is invalid and has no verified recovery generation.", cause); }
      }
      return validateJson(await fileSystem.readFile(file), validate);
    });
  };

  return writer;
}

// All service instances in this worker share the same per-file ordering.
export const atomicWriteFile = createAtomicFileWriter();

export function readJsonFile(destination, options = {}) {
  const writer = typeof options.writeAtomic?.readJsonFile === "function" ? options.writeAtomic :
    options.fileSystem ? createAtomicFileWriter({ fileSystem: options.fileSystem }) : atomicWriteFile;
  return writer.readJsonFile(destination, options);
}
