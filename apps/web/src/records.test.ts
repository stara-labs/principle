import { afterEach, expect, it, vi } from "vitest";
import { loadRecords } from "./records";

afterEach(() => vi.unstubAllGlobals());

it("rejects an unsuccessful record response", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  const { signal } = new AbortController();

  await expect(loadRecords(signal)).rejects.toThrow("Record request failed");
  expect(fetch).toHaveBeenCalledWith("/api/records", { signal });
});
