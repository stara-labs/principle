import { Connector } from '@google-cloud/cloud-sql-connector';

const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (callback, milliseconds, ...args) =>
  realSetTimeout(callback, milliseconds === 100_000 ? 25 : milliseconds, ...args);

Connector.prototype.getOptions = () => {
  // A pending promise alone doesn't keep Node alive. This referenced handle
  // models outstanding SDK I/O and is deliberately never closed.
  setInterval(() => {}, 60_000);
  return new Promise(() => {});
};
