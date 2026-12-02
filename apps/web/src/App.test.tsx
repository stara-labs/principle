// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "./App";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("presents API records in an accessible named list", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValue(
        Response.json([{ id: 1, name: "Synthetic practice" }]),
      ),
  );

  render(<App />);

  expect(screen.getByRole("status").textContent).toBe("Loading records…");
  const list = await screen.findByRole("list", { name: "Synthetic records" });
  expect(within(list).getByRole("listitem").textContent).toBe(
    "Synthetic practice",
  );
});

it("announces a record request failure", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Offline")));

  render(<App />);

  expect((await screen.findByRole("alert")).textContent).toBe(
    "Records are unavailable.",
  );
});
