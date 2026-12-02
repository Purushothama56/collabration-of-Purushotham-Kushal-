// Deadlock Detection and Prevention System - Backend
// Stack: Node.js + Express + PostgreSQL
// Detection: Wait-for graph cycle detection
// Prevention: Rejects a resource request if granting it would create a cycle.

const express = require("express");
const { Pool } = require("pg");

const app = express();
app.use(express.json());

const pool = new Pool({
  host: process.env.DB_HOST || "localhost",
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_USER || "postgres",
  password: process.env.DB_PASSWORD || "your_password",
  database: process.env.DB_NAME || "deadlock_db",
});

async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS processes (
      id TEXT PRIMARY KEY,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS resources (
      id TEXT PRIMARY KEY,
      total_instances INTEGER NOT NULL CHECK (total_instances > 0)
    );
    CREATE TABLE IF NOT EXISTS allocations (
      process_id TEXT REFERENCES processes(id) ON DELETE CASCADE,
      resource_id TEXT REFERENCES resources(id) ON DELETE CASCADE,
      instances INTEGER NOT NULL CHECK (instances > 0),
      PRIMARY KEY (process_id, resource_id)
    );
    CREATE TABLE IF NOT EXISTS requests (
      process_id TEXT REFERENCES processes(id) ON DELETE CASCADE,
      resource_id TEXT REFERENCES resources(id) ON DELETE CASCADE,
      instances INTEGER NOT NULL CHECK (instances > 0),
      PRIMARY KEY (process_id, resource_id)
    );
  `);
}

// Build a wait-for graph: P1 -> P2 means P1 is waiting for a resource held by P2.
async function buildWaitForGraph(client = pool) {
  const { rows } = await client.query(`
    SELECT q.process_id AS waiter, a.process_id AS holder
    FROM requests q
    JOIN allocations a ON a.resource_id = q.resource_id
    WHERE q.process_id <> a.process_id
  `);

  const graph = {};
  for (const { waiter, holder } of rows) {
    if (!graph[waiter]) graph[waiter] = [];
    if (!graph[waiter].includes(holder)) graph[waiter].push(holder);
    if (!graph[holder]) graph[holder] = [];
  }
  return graph;
}

function findCycle(graph) {
  const visiting = new Set();
  const visited = new Set();
  const path = [];

  function dfs(node) {
    if (visiting.has(node)) {
      const start = path.indexOf(node);
      return [...path.slice(start), node];
    }
    if (visited.has(node)) return null;

    visiting.add(node);
    path.push(node);

    for (const next of graph[node] || []) {
      const cycle = dfs(next);
      if (cycle) return cycle;
    }

    path.pop();
    visiting.delete(node);
    visited.add(node);
    return null;
  }

  for (const node of Object.keys(graph)) {
    const cycle = dfs(node);
    if (cycle) return cycle;
  }
  return null;
}

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", service: "Deadlock Detection and Prevention API" });
});

app.post("/api/processes", async (req, res) => {
  try {
    const { id } = req.body;
    if (!id) return res.status(400).json({ error: "Process id is required." });
    await pool.query("INSERT INTO processes(id) VALUES($1)", [String(id)]);
    res.status(201).json({ message: "Process created.", process: id });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post("/api/resources", async (req, res) => {
  try {
    const { id, totalInstances } = req.body;
    if (!id || !Number.isInteger(totalInstances) || totalInstances < 1) {
      return res.status(400).json({ error: "Provide id and totalInstances (positive integer)." });
    }
    await pool.query(
      "INSERT INTO resources(id, total_instances) VALUES($1, $2)",
      [String(id), totalInstances]
    );
    res.status(201).json({ message: "Resource created.", resource: id, totalInstances });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Allocate currently available instances to a process.
app.post("/api/allocate", async (req, res) => {
  const client = await pool.connect();
  try {
    const { processId, resourceId, instances = 1 } = req.body;
    if (!processId || !resourceId || !Number.isInteger(instances) || instances < 1) {
      return res.status(400).json({ error: "Provide processId, resourceId and positive instances." });
    }

    await client.query("BEGIN");
    const resource = await client.query(
      "SELECT total_instances FROM resources WHERE id=$1 FOR UPDATE", [resourceId]
    );
    if (!resource.rowCount) throw new Error("Resource not found.");
    const allocated = await client.query(
      "SELECT COALESCE(SUM(instances),0)::int AS used FROM allocations WHERE resource_id=$1",
      [resourceId]
    );
    const available = resource.rows[0].total_instances - allocated.rows[0].used;
    if (instances > available) throw new Error(`Insufficient instances. Available: ${available}.`);

    await client.query(`
      INSERT INTO allocations(process_id, resource_id, instances)
      VALUES($1,$2,$3)
      ON CONFLICT(process_id, resource_id)
      DO UPDATE SET instances = allocations.instances + EXCLUDED.instances
    `, [processId, resourceId, instances]);

    await client.query("COMMIT");
    res.json({ message: "Resource allocated.", processId, resourceId, instances });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(400).json({ error: err.message });
  } finally {
    client.release();
  }
});

// Request a resource. If granting it would create a wait-for cycle, reject it.
app.post("/api/request", async (req, res) => {
  const client = await pool.connect();
  try {
    const { processId, resourceId, instances = 1 } = req.body;
    if (!processId || !resourceId || !Number.isInteger(instances) || instances < 1) {
      return res.status(400).json({ error: "Provide processId, resourceId and positive instances." });
    }

    await client.query("BEGIN");
    const processCheck = await client.query("SELECT id FROM processes WHERE id=$1", [processId]);
    const resourceCheck = await client.query(
      "SELECT total_instances FROM resources WHERE id=$1 FOR UPDATE", [resourceId]
    );
    if (!processCheck.rowCount) throw new Error("Process not found.");
    if (!resourceCheck.rowCount) throw new Error("Resource not found.");

    const allocated = await client.query(
      "SELECT COALESCE(SUM(instances),0)::int AS used FROM allocations WHERE resource_id=$1",
      [resourceId]
    );
    const available = resourceCheck.rows[0].total_instances - allocated.rows[0].used;

    if (instances <= available) {
      await client.query(`
        INSERT INTO allocations(process_id, resource_id, instances) VALUES($1,$2,$3)
        ON CONFLICT(process_id, resource_id)
        DO UPDATE SET instances = allocations.instances + EXCLUDED.instances
      `, [processId, resourceId, instances]);
      await client.query("DELETE FROM requests WHERE process_id=$1 AND resource_id=$2", [processId, resourceId]);
      await client.query("COMMIT");
      return res.json({ granted: true, message: "Request granted immediately.", availableAfter: available - instances });
    }

    await client.query(`
      INSERT INTO requests(process_id, resource_id, instances) VALUES($1,$2,$3)
      ON CONFLICT(process_id, resource_id)
      DO UPDATE SET instances = EXCLUDED.instances
    `, [processId, resourceId, instances]);

    const graph = await buildWaitForGraph(client);
    const cycle = findCycle(graph);

    if (cycle) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        granted: false,
        prevented: true,
        message: "Request rejected because it would create a deadlock cycle.",
        detectedCycle: cycle
      });
    }

    await client.query("COMMIT");
    res.status(202).json({
      granted: false,
      waiting: true,
      message: "Request queued. No deadlock cycle detected.",
      waitForGraph: graph
    });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(400).json({ error: err.message });
  } finally {
    client.release();
  }
});

// Release allocated instances.
app.post("/api/release", async (req, res) => {
  const client = await pool.connect();
  try {
    const { processId, resourceId, instances = 1 } = req.body;
    if (!processId || !resourceId || !Number.isInteger(instances) || instances < 1) {
      return res.status(400).json({ error: "Provide processId, resourceId and positive instances." });
    }

    await client.query("BEGIN");
    const result = await client.query(
      "SELECT instances FROM allocations WHERE process_id=$1 AND resource_id=$2 FOR UPDATE",
      [processId, resourceId]
    );
    if (!result.rowCount || result.rows[0].instances < instances) {
      throw new Error("Requested release exceeds the process allocation.");
    }

    const remaining = result.rows[0].instances - instances;
    if (remaining === 0) {
      await client.query("DELETE FROM allocations WHERE process_id=$1 AND resource_id=$2", [processId, resourceId]);
    } else {
      await client.query(
        "UPDATE allocations SET instances=$3 WHERE process_id=$1 AND resource_id=$2",
        [processId, resourceId, remaining]
      );
    }

    await client.query("COMMIT");
    res.json({ message: "Resource released.", processId, resourceId, released: instances });
  } catch (err) {
    await client.query("ROLLBACK");
    res.status(400).json({ error: err.message });
  } finally {
    client.release();
  }
});

// Run deadlock detection on the current system state.
app.get("/api/detect", async (_req, res) => {
  try {
    const graph = await buildWaitForGraph();
    const cycle = findCycle(graph);
    res.json({
      deadlockDetected: Boolean(cycle),
      cycle,
      waitForGraph: graph
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Return processes, resources, allocations, and pending requests.
app.get("/api/status", async (_req, res) => {
  try {
    const [processes, resources, allocations, requests] = await Promise.all([
      pool.query("SELECT * FROM processes ORDER BY id"),
      pool.query("SELECT * FROM resources ORDER BY id"),
      pool.query("SELECT * FROM allocations ORDER BY process_id, resource_id"),
      pool.query("SELECT * FROM requests ORDER BY process_id, resource_id")
    ]);
    res.json({
      processes: processes.rows,
      resources: resources.rows,
      allocations: allocations.rows,
      pendingRequests: requests.rows
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const PORT = Number(process.env.PORT || 5000);
initializeDatabase()
  .then(() => app.listen(PORT, () => console.log(`Backend running on http://localhost:${PORT}`)))
  .catch((err) => {
    console.error("Database initialization failed:", err.message);
    process.exit(1);
  });
