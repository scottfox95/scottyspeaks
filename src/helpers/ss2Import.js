/**
 * One-time import of SS2's data into SS3's own userData folder.
 *
 * SS3 has a new bundle id and data folder ("ScottySpeaks"), so it can run
 * beside SS2 ("scotty-speaks") while Scott switches over. On the first launch
 * of SS3 on a Mac that has SS2 data, and only then, this copies:
 *   - transcriptions.db (history, dictionary + aliases, snippets, style
 *     profiles, learned examples) through SQLite's online backup, which is
 *     safe while SS2 is still running;
 *   - Local Storage (preferences), pedal-config.json, .env, call notes,
 *     call agents, dictation captures and paste outcomes.
 * SS2's folder is only read, never changed or moved. Caches, logs, model
 * files and updater state are not copied.
 *
 * An imported install is Scott's, so the Advanced switch is turned on.
 * Onboarding still runs: the new signature needs a fresh Microphone and
 * Accessibility grant.
 */
const fs = require("fs");
const path = require("path");

const DB_FILE = "transcriptions.db";
const COPY_ITEMS = [
  "Local Storage",
  "pedal-config.json",
  ".env",
  "call-notes",
  "call-agents",
  "dictation-captures",
  "paste-outcomes.jsonl",
];

function exists(p) {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Decides whether to import. Pure: everything it needs is passed in.
 * Returns { import: boolean, reason }.
 */
function shouldImport({ legacyDir, targetDir, alreadyImported, targetHistoryEmpty = () => false }) {
  if (alreadyImported) return { import: false, reason: "already-imported" };
  if (!legacyDir || !exists(path.join(legacyDir, DB_FILE)))
    return { import: false, reason: "no-ss2-data" };
  if (path.resolve(legacyDir) === path.resolve(targetDir))
    return { import: false, reason: "same-folder" };
  // Never overwrite SS3 history that already exists. An SS3 database with no
  // transcriptions (left by a launch after a failed import) may be replaced,
  // so a failed history copy is retried on the next launch.
  const dbTarget = path.join(targetDir, DB_FILE);
  if (exists(dbTarget)) {
    let empty = false;
    try {
      empty = targetHistoryEmpty(dbTarget) === true;
    } catch {}
    if (!empty) return { import: false, reason: "target-has-data" };
    return { import: true, reason: "retry-empty-target" };
  }
  return { import: true, reason: "ok" };
}

/** True when an SS3 database has no transcriptions. Unknown counts as not empty. */
function historyIsEmpty(dbPath, Database) {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    return db.prepare("SELECT COUNT(*) AS n FROM transcriptions").get().n === 0;
  } finally {
    db.close();
  }
}

async function backupDatabase(source, destination, Database) {
  const db = new Database(source, { readonly: true, fileMustExist: true });
  try {
    await db.backup(destination);
  } finally {
    db.close();
  }
}

/**
 * Copies SS2's data. Each item is independent: one failure is recorded and
 * the rest still copy. The database goes to a temp name first and is renamed
 * into place only when the backup completed, so a half-written file never
 * looks like real history.
 */
async function importFromSS2({ legacyDir, targetDir, Database, log = () => {} }) {
  const copied = [];
  const failed = [];
  fs.mkdirSync(targetDir, { recursive: true });

  const dbTarget = path.join(targetDir, DB_FILE);
  const dbTemp = `${dbTarget}.importing`;
  try {
    fs.rmSync(dbTemp, { force: true });
    await backupDatabase(path.join(legacyDir, DB_FILE), dbTemp, Database);
    // Replacing an empty SS3 database: drop its WAL files so they can't be
    // replayed onto the imported history.
    fs.rmSync(`${dbTarget}-wal`, { force: true });
    fs.rmSync(`${dbTarget}-shm`, { force: true });
    fs.renameSync(dbTemp, dbTarget);
    copied.push(DB_FILE);
  } catch (error) {
    fs.rmSync(dbTemp, { force: true });
    failed.push({ item: DB_FILE, error: error.message });
  }

  for (const item of COPY_ITEMS) {
    const from = path.join(legacyDir, item);
    if (!exists(from)) continue;
    const to = path.join(targetDir, item);
    if (exists(to)) continue; // never overwrite SS3's own
    try {
      fs.cpSync(from, to, { recursive: true, errorOnExist: true, force: false });
      copied.push(item);
    } catch (error) {
      failed.push({ item, error: error.message });
    }
  }

  log("SS2 data import finished", { copied, failed: failed.map((f) => f.item) });
  return { copied, failed };
}

module.exports = { shouldImport, importFromSS2, historyIsEmpty, COPY_ITEMS, DB_FILE };
