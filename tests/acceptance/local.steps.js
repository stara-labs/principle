import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { After, Given, Then, When } from "@cucumber/cucumber";
import { chromium } from "playwright";

const project = process.env.PRINCIPLE_TEST_PROJECT;
assert.match(project ?? "", /^principle-test-[a-f0-9-]{36}$/);

function compose(...args) {
  return execFileSync(
    "docker",
    [
      "compose",
      "--env-file",
      "/dev/null",
      "-f",
      "compose.yml",
      "-p",
      project,
      ...args,
    ],
    { encoding: "utf8", timeout: 130_000 },
  ).trim();
}

function verifyDatabase() {
  const container = compose("ps", "-q", "db");
  assert.ok(container);
  const [db] = JSON.parse(
    execFileSync("docker", ["inspect", container], {
      encoding: "utf8",
      timeout: 5_000,
    }),
  );
  const volumeName = `${project}_data`;
  assert.equal(db.Config.Labels["com.docker.compose.project"], project);
  assert.equal(db.Config.Labels["com.docker.compose.service"], "db");
  assert.ok(
    db.Mounts.some(
      (mount) =>
        mount.Type === "volume" &&
        mount.Name === volumeName &&
        mount.Destination === "/var/lib/postgresql/data",
    ),
  );
  const [volume] = JSON.parse(
    execFileSync("docker", ["volume", "inspect", volumeName], {
      encoding: "utf8",
      timeout: 5_000,
    }),
  );
  assert.equal(volume.Labels["com.docker.compose.project"], project);
  assert.equal(volume.Labels["com.docker.compose.volume"], "data");
  return volume;
}

function sql(statement) {
  verifyDatabase();
  return compose(
    "exec",
    "-T",
    "db",
    "psql",
    "-XAt",
    "-v",
    "ON_ERROR_STOP=1",
    "-U",
    "principle_local",
    "-d",
    "principle_local",
    "-c",
    statement,
  );
}

function origin(service, port) {
  const address = compose("port", service, port);
  assert.match(address, /^127\.0\.0\.1:\d+$/);
  return `http://${address}`;
}

function apiInstance() {
  const id = compose("ps", "-q", "api");
  assert.ok(id);
  const [api] = JSON.parse(
    execFileSync("docker", ["inspect", id], { encoding: "utf8" }),
  );
  assert.equal(api.Config.Labels["com.docker.compose.project"], project);
  assert.equal(api.Config.Labels["com.docker.compose.service"], "api");
  return { id, startedAt: api.State.StartedAt };
}

Given("the disposable stack started normally", async function () {
  this.api = apiInstance();
  this.browser = await chromium.launch();
  this.page = await this.browser.newPage();
});

After(async function () {
  await this.browser?.close();
});

Then(
  "PostgreSQL, the API and the browser show {string}",
  // Allow four Compose calls, two Docker inspections, the fetch, and both browser waits.
  { timeout: 560_000 },
  async function (label) {
    assert.equal(
      sql("SELECT label FROM demo_records WHERE key = 'sample-return'"),
      label,
    );
    const api = origin("api", "3000");
    const response = await fetch(`${api}/api/records/sample-return`, {
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { key: "sample-return", label });
    await this.page.goto(origin("web", "5173"), { timeout: 10000 });
    await this.page
      .getByRole("status")
      .getByText(label, { exact: true })
      .waitFor({ state: "visible", timeout: 10000 });
  },
);

When("I edit the return fixture in PostgreSQL to {string}", function (label) {
  assert.equal(label, "Synthetic edited return");
  assert.equal(
    sql(
      "UPDATE demo_records SET label = 'Synthetic edited return' WHERE key = 'sample-return'",
    ),
    "UPDATE 1",
  );
});

When("I stop the database while the API is serving", async function () {
  verifyDatabase();
  const response = await fetch(`${origin("api", "3000")}/health/ready`, {
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 200);
  compose("stop", "db");
});

Then(
  "the same API container reports readiness status {int}",
  { timeout: 40_000 },
  async function (expected) {
    const url = `${origin("api", "3000")}/health/ready`;
    const deadline = Date.now() + 30_000;
    let status;
    do {
      assert.deepEqual(apiInstance(), this.api);
      const response = await fetch(url, {
        signal: AbortSignal.timeout(5000),
      });
      status = response.status;
      await response.text();
      if (status === expected) return;
      await delay(500);
    } while (Date.now() < deadline);
    assert.equal(status, expected);
  },
);

When("I start the database again", function () {
  compose("start", "db");
});

When(
  "I start the stopped stack normally with the same volume",
  { timeout: 150_000 },
  function () {
    const { CreatedAt: createdAt } = verifyDatabase();
    assert.ok(createdAt, "Docker must report the volume creation timestamp");
    compose("stop");
    compose("up", "--wait", "--wait-timeout", "120");
    assert.equal(verifyDatabase().CreatedAt, createdAt);
    assert.notEqual(apiInstance().startedAt, this.api.startedAt);
  },
);

Then("PostgreSQL contains exactly one record for each seed key", function () {
  assert.equal(
    sql("SELECT key, count(*) FROM demo_records GROUP BY key ORDER BY key"),
    "sample-extension|1\nsample-return|1",
  );
});
