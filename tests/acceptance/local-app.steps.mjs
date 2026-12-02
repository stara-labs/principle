import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Given, Then, When, setDefaultTimeout } from '@cucumber/cucumber';
import { assertFixture, assertReadiness } from '../integration/api/checks.mjs';
import { assertExampleVisible } from './browser.mjs';

setDefaultTimeout(60_000);

const exec = promisify(execFile);
let baseUrl = process.env.PRI10_APP_URL;
const project = process.env.PRI10_COMPOSE_PROJECT;

async function compose(...args) {
  return exec('docker', ['compose', '-f', 'compose.yml', '-p', project, ...args], {
    timeout: 55_000
  });
}

Given('the app has started in a fresh Compose project', async () => {
  await assertReadiness(baseUrl, true);
});

Then('the API returns exactly one synthetic example', async () => {
  await assertFixture(baseUrl);
});

Then('the web app displays the synthetic example', async () => {
  await assertExampleVisible(baseUrl);
});

When('Postgres is stopped', async () => {
  await compose('stop', 'db');
});

Then('the app reports that it is not ready', async () => {
  await assertReadiness(baseUrl, false);
});

When('the app and Postgres start again with the same volume', async () => {
  await compose('stop', 'app');
  await compose('up', '-d', '--wait', '--wait-timeout', '45');
  const { stdout } = await compose('port', 'app', '8080');
  baseUrl = `http://${stdout.trim()}`;
  await assertReadiness(baseUrl, true);
});
