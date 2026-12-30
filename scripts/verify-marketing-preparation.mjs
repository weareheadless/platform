// Independent connections contend for the same synthetic preparation permissions.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import * as simulation from "./marketing-plan.mjs";

function connect(path) {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON");
  return db;
}

if (!isMainThread) {
  const { path, barrier, channel } = workerData;
  const db = connect(path);
  try {
    parentPort.postMessage("ready");
    Atomics.wait(barrier, 0, 0, 10000);
    assert.equal(Atomics.load(barrier, 0), 1);
    parentPort.postMessage(simulation.prepareAssignment(
      db, workerData.scope, `A-O1-${channel}-r2`, `${channel}-${workerData.index}`,
      "2027-01-30T10:00:00.000Z",
    ));
  } finally {
    db.close();
  }
} else {
  const dir = mkdtempSync(join(tmpdir(), "marketing-43-"));
  const path = join(dir, "jobs.sqlite");
  const workers = [];
  let db;
  try {
    db = connect(path);
    const { scope } = simulation.setupPlanSimulation(db, { now: "2027-01-30T09:00:00.000Z" });
    for (const channel of ["article", "website"]) {
      const barrier = new Int32Array(new SharedArrayBuffer(4));
      const ready = [];
      const results = [0, 1].map(index => {
        const w = new Worker(new URL(import.meta.url), { workerData: { barrier, path, channel, scope, index } });
        workers.push(w);
        return new Promise((resolve, reject) => {
          const messages = [];
          w.on("error", reject);
          w.on("message", message => {
            if (message !== "ready") return messages.push(message);
            ready.push(w);
            if (ready.length === 2) {
              Atomics.store(barrier, 0, 1);
              Atomics.notify(barrier, 0);
            }
          });
          w.on("exit", code => {
            if (code || messages.length !== 1) reject(Error(`Invalid worker exit: ${code}`));
            else resolve(messages[0]);
          });
        });
      });
      const rows = await Promise.all(results);
      assert.deepEqual(rows.map(r => r.result).sort(), ["prepared", "replay"]);
      assert.equal(rows[0].preparationId, rows[1].preparationId);
      assert.equal(rows[0].artifactRevision, rows[1].artifactRevision);
      for (const table of ["jobs", "preparations", "preparation_attempts"]) {
        const count = db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE assignment_id=?`)
          .get(`A-O1-${channel}-r2`).n;
        assert.equal(count, table === "preparation_attempts" ? 2 : 1);
      }
      console.log(`${channel}: two attempts, one preparation, one job`);
    }
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM jobs").get().n, 2);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM destination_effects").get().n, 0);
  } finally {
    await Promise.all(workers.map(w => w.terminate()));
    db?.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
