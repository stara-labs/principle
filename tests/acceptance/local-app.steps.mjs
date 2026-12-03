import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { After, Given, Then, When, setDefaultTimeout } from "@cucumber/cucumber";
import { chromium } from "playwright";

setDefaultTimeout(120_000);

function compose(...args) {
  return execFileSync("docker", ["compose", ...args], {
    encoding: "utf8",
    timeout: 100_000,
  }).trim();
}

function query(sql) {
  return compose("exec", "-T", "db", "psql", "-XAt", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", "principle", "-c", sql);
}

function origin(service, port) {
  const binding = compose("port", service, port);
  assert.match(binding, /^127\.0\.0\.1:\d+$/);
  return `http://${binding}`;
}

async function readiness(expectedStatus) {
  const url = `${origin("api", "3000")}/ready`;
  const deadline = Date.now() + 30_000;
  let status;
  do {
    status = await fetch(url, { signal: AbortSignal.timeout(4000) }).then(
      (response) => response.status,
      () => undefined,
    );
    if (status === expectedStatus) return;
    await delay(500);
  } while (Date.now() < deadline);
  assert.equal(status, expectedStatus);
}

Given("the documented Compose startup has completed with a fresh volume", async function () {
  assert.match(process.env.COMPOSE_PROJECT_NAME ?? "", /^principle-verify-\d+-\d+$/);
  await readiness(200);
  this.browser = await chromium.launch();
  this.page = await this.browser.newPage();
  await this.page.goto(origin("web", "5173"));
});

After(async function () {
  await this.browser?.close();
});

Then("the browser shows the seeded synthetic practice", async function () {
  await this.page.getByRole("list", { name: "Synthetic records" })
    .getByText("Synthetic practice", { exact: true }).waitFor();
});

When("the database fixture adds a distinct synthetic record", function () {
  query("INSERT INTO public.records (id, name) VALUES (2, 'Synthetic fixture practice')");
});

Then("the browser shows the added record after reload", async function () {
  await this.page.reload();
  await this.page.getByRole("list", { name: "Synthetic records" })
    .getByText("Synthetic fixture practice", { exact: true }).waitFor();
});

When("I stop and start the full stack with the same volume", async function () {
  compose("stop");
  compose("up", "--build", "--wait");
  await this.page.goto(origin("web", "5173"));
});

Then("the seeded record is present exactly once", function () {
  assert.equal(query("SELECT count(*) FROM public.records WHERE name = 'Synthetic practice'"), "1");
});

When("the database stops while the API stays running", function () {
  compose("stop", "db");
});

Then("API readiness returns service unavailable", async function () {
  await readiness(503);
});

When("the database starts again", function () {
  compose("start", "db");
});

Then("API readiness recovers", async function () {
  await readiness(200);
});
